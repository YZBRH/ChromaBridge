import { createErrorResponse, ToolResult, isLegacyBase64TextEnabled } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES, resolveDevicePreset } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import {
  applyDevicePreset,
  getEmulationSnapshot,
  restoreEmulation,
  SCREENSHOT_DEVICE_OWNER,
  type EmulationSnapshot,
} from './device-emulation';
import {
  canvasToDataURL,
  createImageBitmapFromBase64,
  createImageBitmapFromUrl,
  cropAndResizeImage,
  stitchImages,
  compressBase64Image,
  readImageDimensions,
  resizeAndEncodeImage,
  type StitchImagePart,
} from '../../../../utils/image-utils';
import { screenshotContextManager } from '@/utils/screenshot-context';
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { isTabActive } from '../../focus-policy';
import { withTimeout } from '@/utils/screenshot-queue';
import {
  createScreenshotTimings,
  formatScreenshotTimings,
  isScreenshotTimingEnabled,
  type ScreenshotTimingRecorder,
} from '@/utils/screenshot-timing';

// Screenshot-specific constants
const SCREENSHOT_CONSTANTS = {
  SCROLL_DELAY_MS: 350, // Time to wait after scroll for rendering and lazy loading
  CAPTURE_STITCH_DELAY_MS: 50, // Small delay between captures in a scroll sequence
  MAX_CAPTURE_PARTS: 50, // Maximum number of parts to capture (for infinite scroll pages)
  /**
   * Chrome caps canvas / GPU texture dimensions at 32,767px per side
   * (MAX_TEXTURE_SIZE). Stay well below that so full-page capture and
   * scroll-and-stitch never allocate an unrenderable surface or emit a
   * multi-megabyte base64 payload.
   */
  MAX_CANVAS_HEIGHT_PX: 16384,
  PIXEL_TOLERANCE: 1,
  SCRIPT_INIT_DELAY: 100, // Delay for script initialization
  /** Whole CDP session (attach + commands + detach). */
  CDP_SESSION_TIMEOUT_MS: 9000,
  /** Multi-part scroll capture runs several viewport captures in one session. */
  CDP_STITCH_SESSION_TIMEOUT_MS: 13000,
  /** A single Page.captureScreenshot command. */
  CDP_CAPTURE_TIMEOUT_MS: 4500,
  /** captureVisibleTab is quota-limited and can occasionally stall. */
  VISIBLE_CAPTURE_TIMEOUT_MS: 4000,
  /** Minimum spacing between captureVisibleTab calls for one window. */
  VISIBLE_CAPTURE_MIN_INTERVAL_MS: 550,
  DOWNLOAD_TIMEOUT_MS: 5000,
  DOWNLOAD_SEARCH_TIMEOUT_MS: 1500,
  /** Keep the tool result inside the MCP client's 15s request budget. */
  TOTAL_TIMEOUT_MS: 14000,
  /** Batch captures run serially; six devices need more than one 14s window. */
  BATCH_TOTAL_TIMEOUT_MS: 60000,
  MAX_BATCH_DEVICES: 6,
  /** Upper bound on numbered annotation boxes drawn on one screenshot. */
  MAX_ANNOTATIONS: 40,
} as const;

interface ScreenshotToolParams {
  name: string;
  selector?: string;
  device?: string;
  devices?: string[];
  tabId?: number;
  background?: boolean;
  windowId?: number;
  width?: number;
  height?: number;
  storeBase64?: boolean;
  /**
   * Also embed the base64 payload in the text metadata block. Off by default:
   * the image content block already carries the bytes, so duplicating them
   * doubles the response size.
   */
  includeTextBase64?: boolean;
  fullPage?: boolean;
  /** Opt-in: also save the encoded image to downloads. Default false. */
  savePng?: boolean;
  /**
   * Draw numbered boxes over visible interactive elements and return a legend
   * in the metadata. Implies a viewport capture (fullPage is ignored).
   */
  annotate?: boolean;
  /** Output encoding. Default png preserves the previous behaviour. */
  format?: 'png' | 'jpeg';
  /** JPEG quality (1-100). Ignored for png. */
  quality?: number;
  maxHeight?: number; // Maximum height to capture in pixels (for infinite scroll pages)
  takeover?: boolean; // allow this call to activate the tab / focus the window
  /** Attach a timing breakdown to the result (default false; never logs). */
  debugTimings?: boolean;
}

/** Byte length of a base64 payload without decoding it. */
function base64DecodedByteLength(base64: string): number {
  if (!base64) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * Resolve the explicit output format/quality requested by the caller.
 * `undefined` means "keep the legacy storeBase64 compression heuristic".
 */
function resolveRequestedOutput(args: ScreenshotToolParams): {
  format?: 'png' | 'jpeg';
  quality?: number;
} {
  const format = args.format === 'jpeg' ? 'jpeg' : args.format === 'png' ? 'png' : undefined;
  let quality: number | undefined;
  if (format === 'jpeg' && typeof args.quality === 'number' && Number.isFinite(args.quality)) {
    quality = Math.min(100, Math.max(1, Math.round(args.quality)));
  }
  return { format, quality };
}

/** Page details returned by screenshot-helper content script */
interface ScreenshotPageDetails {
  totalWidth: number;
  totalHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  currentScrollX: number;
  currentScrollY: number;
}

const PAGE_DETAILS_REQUIRED_FIELDS: Array<keyof ScreenshotPageDetails> = [
  'totalWidth',
  'totalHeight',
  'viewportWidth',
  'viewportHeight',
  'devicePixelRatio',
  'currentScrollX',
  'currentScrollY',
];

/**
 * Validates and asserts that the response from content script contains valid page details
 */
function assertValidPageDetails(details: unknown): ScreenshotPageDetails {
  if (!details || typeof details !== 'object') {
    throw new Error(
      'Screenshot helper did not respond. The content script may not be injected or cannot run on this page.',
    );
  }

  const candidate = details as Partial<ScreenshotPageDetails>;
  const invalidFields = PAGE_DETAILS_REQUIRED_FIELDS.filter(
    (field) => typeof candidate[field] !== 'number' || !Number.isFinite(candidate[field]),
  );

  if (invalidFields.length > 0) {
    throw new Error(
      `Screenshot helper returned invalid page details (missing/invalid: ${invalidFields.join(', ')}).`,
    );
  }

  return candidate as ScreenshotPageDetails;
}

interface CaptureSettings {
  selector?: string;
  fullPage: boolean;
  format: 'png' | 'jpeg';
  quality?: number;
  /** CDP clip/format scale. Always 1 when post-processing will resize. */
  scale: number;
  widthCss?: number;
  heightCss?: number;
  maxHeightPx?: number;
  /** True when args.width/height requires a resize pass after capture. */
  postResize: boolean;
}

interface CapturedImage {
  base64: string;
  mimeType: 'image/png' | 'image/jpeg';
  /** Output pixel dimensions. */
  width: number;
  height: number;
  /** CSS dimensions of the captured region before DPR/scale. */
  cssWidth: number;
  cssHeight: number;
  devicePixelRatio?: number;
  source: 'cdp' | 'visible' | 'helper';
  /** True when the backend already applied args.width/height. */
  postProcessed?: boolean;
  cleanup?: () => Promise<void>;
}

interface ElementProbe {
  pageX: number;
  pageY: number;
  width: number;
  height: number;
  devicePixelRatio: number;
}

export interface AnnotationRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AnnotationItem {
  n: number;
  tag: string;
  role?: string;
  name: string;
  selectorPath: string;
  rect: AnnotationRect;
}

export interface AnnotationCollection {
  items: AnnotationItem[];
  total: number;
  truncated: boolean;
  scanned: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
}

/**
 * Collect visible interactive elements in the current viewport for
 * annotation. Self-contained because Chrome serializes this function for
 * `chrome.scripting.executeScript`; it must not close over module scope.
 * Read-only: it never mutates the page DOM.
 */
export function collectAnnotationCandidates(payload?: {
  limit?: number;
  viewportWidth?: number;
  viewportHeight?: number;
}): AnnotationCollection {
  const DEFAULT_LIMIT = 40;
  const MAX_SCAN = 4000;
  const SELECTOR =
    'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[contenteditable]:not([contenteditable="false"])';
  const doc = document;
  const win = window as any;
  const vw =
    payload && typeof payload.viewportWidth === 'number' && payload.viewportWidth > 0
      ? Math.round(payload.viewportWidth)
      : Math.round(win.innerWidth || 0);
  const vh =
    payload && typeof payload.viewportHeight === 'number' && payload.viewportHeight > 0
      ? Math.round(payload.viewportHeight)
      : Math.round(win.innerHeight || 0);
  const rawLimit = payload && typeof payload.limit === 'number' ? payload.limit : DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(Math.round(rawLimit), 200));
  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();
  const NAME_READ_CAP = 160;
  // Control characters that must never reach the legend: bidi embeddings /
  // overrides / isolates, zero-width characters, the BOM, and C0/C1 controls.
  // Kept in-function because Chrome serializes this function for executeScript.
  const INVISIBLE_RE =
    // eslint-disable-next-line no-control-regex -- C0/C1 must never reach the legend
    /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  const clean = (value: string): string => value.replace(INVISIBLE_RE, '');
  const hiddenByMarkup = (node: any): boolean => {
    if (!node || node.nodeType !== 1) return false;
    if (node.hidden) return true;
    if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return true;
    return !!(node.closest && node.closest('[hidden],[inert],[aria-hidden="true"]'));
  };
  const hiddenByCss = (node: any): boolean => {
    const style = win.getComputedStyle ? win.getComputedStyle(node) : null;
    if (!style) return false;
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return true;
    }
    const opacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity < 0.01) return true;
    const fontSize = Number.parseFloat(style.fontSize);
    return Number.isFinite(fontSize) && fontSize === 0;
  };
  // Visible text only: walk descendants and skip hidden subtrees so a label
  // hidden with display:none / aria-hidden cannot spoof the annotation legend.
  // Bounded by depth and accumulated characters.
  const visibleText = (root: any, cap: number): string => {
    let out = '';
    const walk = (node: any, depth: number) => {
      if (!node || out.length >= cap || depth > 8) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1) return;
      if (hiddenByMarkup(node) || hiddenByCss(node)) return;
      if (typeof node.getBoundingClientRect === 'function') {
        const rect = node.getBoundingClientRect();
        if (rect && (rect.width < 1 || rect.height < 1)) return;
      }
      const children = node.childNodes || [];
      for (let index = 0; index < children.length && out.length < cap; index += 1) {
        walk(children[index], depth + 1);
      }
    };
    const children = root.childNodes || [];
    for (let index = 0; index < children.length && out.length < cap; index += 1) {
      walk(children[index], 0);
    }
    return out.slice(0, cap);
  };
  // CSS.escape when available (real Chrome); otherwise a bounded attribute
  // selector so ids containing quotes/spaces/control chars stay intact instead
  // of being silently stripped.
  const idSelector = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return '#' + css.escape(id);
    let escaped = '';
    for (const ch of id) {
      const code = ch.codePointAt(0) || 0;
      if (code < 0x20 || code === 0x7f || ch === '"' || ch === '\\') {
        escaped += '\\' + code.toString(16) + ' ';
      } else {
        escaped += ch;
      }
    }
    return '[id="' + escaped + '"]';
  };
  // Accessible-name sources only. Raw textContent is never read: the visible
  // text fallback skips hidden descendants, and everything is whitespace
  // compacted and bounded.
  const accessibleNameFor = (el: any): string => {
    let name = norm(el.getAttribute && el.getAttribute('aria-label'));
    if (!name) {
      const labelledBy = norm(el.getAttribute && el.getAttribute('aria-labelledby'));
      if (labelledBy) {
        const parts: string[] = [];
        for (const id of labelledBy.split(' ').filter(Boolean).slice(0, 8)) {
          const ref = doc.getElementById(id);
          // Hidden referenced nodes must not leak into the accessible name.
          const refVisible = ref && !hiddenByMarkup(ref) && !hiddenByCss(ref);
          const text = refVisible
            ? norm(visibleText(ref, NAME_READ_CAP)).slice(0, NAME_READ_CAP)
            : '';
          if (text) parts.push(text);
          if (parts.join(' ').length >= NAME_READ_CAP) break;
        }
        name = parts.join(' ');
      }
    }
    if (!name) {
      name = norm(
        el.getAttribute &&
          (el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder')),
      );
    }
    if (!name) name = norm(visibleText(el, NAME_READ_CAP));
    return clean(name.slice(0, 80));
  };
  const roleFor = (el: any, tag: string): string => {
    const explicit = norm(el.getAttribute && el.getAttribute('role'));
    if (explicit) return explicit;
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'summary') return 'summary';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = norm(el.getAttribute && el.getAttribute('type')).toLowerCase() || 'text';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'hidden') return '';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return '';
  };
  const pathFor = (el: any): string => {
    const parts: string[] = [];
    let current: any = el;
    let depth = 0;
    while (current && current.nodeType === 1 && depth < 12) {
      const id = current.getAttribute && current.getAttribute('id');
      let part = String(current.tagName || '').toLowerCase();
      if (id && doc.getElementById(id) === current) {
        // Ids are unique; mirror pageFocusAudit and use an escaped id segment.
        part = idSelector(id);
      } else {
        const classes = norm(current.getAttribute && current.getAttribute('class'))
          .split(' ')
          .filter(Boolean)
          .slice(0, 2);
        if (classes.length) part += '.' + classes.join('.');
        const parent = current.parentElement;
        if (parent) {
          const siblings = Array.prototype.filter.call(
            parent.children || [],
            (child: any) => child.tagName === current.tagName,
          );
          if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')';
        }
      }
      parts.unshift(part);
      current = current.parentElement;
      depth += 1;
    }
    const path = parts.join(' > ');
    // Truncate from the root so the leaf segment (the element itself) survives.
    return path.length > 160 ? path.slice(path.length - 160) : path;
  };
  const filtered: AnnotationItem[] = [];
  let scanned = 0;
  const nodes = doc.querySelectorAll(SELECTOR);
  for (let i = 0; i < nodes.length; i += 1) {
    if (scanned >= MAX_SCAN) break;
    scanned += 1;
    const el: any = nodes[i];
    try {
      if (el.hidden) continue;
      if (el.disabled === true) continue;
      if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') continue;
      if (el.closest && el.closest('[hidden],[inert],[aria-hidden="true"]')) continue;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width < 1 || rect.height < 1) continue;
      if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) continue;
      const style = win.getComputedStyle ? win.getComputedStyle(el) : null;
      if (style) {
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse'
        ) {
          continue;
        }
        const opacity = Number.parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity < 0.05) continue;
      }
      if (typeof el.checkVisibility === 'function') {
        try {
          if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        } catch {
          // Older Chrome: fall back to the manual checks above.
        }
      }
      const x = Math.max(0, rect.left);
      const y = Math.max(0, rect.top);
      const w = Math.min(rect.right, vw) - x;
      const h = Math.min(rect.bottom, vh) - y;
      if (w < 1 || h < 1) continue;
      const tag = clean(String(el.tagName || '').toLowerCase());
      const name = accessibleNameFor(el);
      const role = clean(roleFor(el, tag));
      filtered.push({
        n: 0,
        tag,
        ...(role ? { role } : {}),
        name,
        selectorPath: pathFor(el),
        rect: { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) },
      });
    } catch {
      // One bad element must not abort collection.
    }
  }
  const items = filtered.slice(0, limit).map((item, index) => ({ ...item, n: index + 1 }));
  return {
    items,
    total: filtered.length,
    truncated: filtered.length > limit,
    scanned,
    viewportWidth: vw,
    viewportHeight: vh,
    devicePixelRatio: win.devicePixelRatio || 1,
  };
}

export interface AnnotationDrawResult {
  base64: string;
  mimeType: 'image/png' | 'image/jpeg';
  annotated: boolean;
  reason?: string;
}

async function encodeOffscreenCanvasToBase64(canvas: OffscreenCanvas): Promise<string> {
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Draw red/yellow numbered boxes onto a captured image. Never throws: when the
 * canvas API is unavailable or drawing fails, the original image is returned
 * unchanged with annotated:false and a reason.
 */
export async function drawAnnotationOverlay(params: {
  base64: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  items: AnnotationItem[];
}): Promise<AnnotationDrawResult> {
  const original: AnnotationDrawResult = {
    base64: params.base64,
    mimeType: params.mimeType,
    annotated: false,
  };
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
      return { ...original, reason: 'OffscreenCanvas unavailable in this context' };
    }
    const bitmap = await createImageBitmapFromBase64(params.base64, params.mimeType);
    try {
      const canvas = new OffscreenCanvas(params.width, params.height);
      const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null;
      if (!ctx) return { ...original, reason: 'No 2D canvas context available' };
      ctx.drawImage(bitmap as unknown as CanvasImageSource, 0, 0, params.width, params.height);
      const sx = params.cssWidth > 0 ? params.width / params.cssWidth : 1;
      const sy = params.cssHeight > 0 ? params.height / params.cssHeight : 1;
      const thickness = Math.max(
        1,
        Math.min(3, Math.round(Math.min(params.width, params.height) / 400)),
      );
      const fontSize = Math.max(
        10,
        Math.min(20, Math.round(Math.min(params.width, params.height) / 40)),
      );
      ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.textBaseline = 'top';
      for (const item of params.items) {
        const x = item.rect.x * sx;
        const y = item.rect.y * sy;
        const w = item.rect.w * sx;
        const h = item.rect.h * sy;
        if (w < 1 || h < 1) continue;
        ctx.lineWidth = thickness + 2;
        ctx.strokeStyle = 'rgba(255,214,0,0.95)';
        ctx.strokeRect(x, y, w, h);
        ctx.lineWidth = thickness;
        ctx.strokeStyle = 'rgba(255,45,45,0.98)';
        ctx.strokeRect(x, y, w, h);
        const label = String(item.n);
        const textWidth = ctx.measureText(label).width;
        const badgeW = Math.max(fontSize, Math.ceil(textWidth + fontSize * 0.6));
        const badgeH = Math.ceil(fontSize * 1.3);
        const lx = Math.max(0, Math.min(x, params.width - badgeW));
        const ly = Math.max(0, Math.min(y, params.height - badgeH));
        ctx.fillStyle = 'rgba(255,214,0,0.98)';
        ctx.fillRect(lx, ly, badgeW, badgeH);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(200,40,40,0.9)';
        ctx.strokeRect(lx, ly, badgeW, badgeH);
        ctx.fillStyle = '#111111';
        ctx.fillText(
          label,
          lx + (badgeW - textWidth) / 2,
          ly + Math.max(0, (badgeH - fontSize) / 2 - 1),
        );
      }
      const encoded = await encodeOffscreenCanvasToBase64(canvas);
      if (!encoded) return { ...original, reason: 'Canvas encoding returned no data' };
      return { base64: encoded, mimeType: 'image/png', annotated: true };
    } finally {
      (bitmap as unknown as { close?: () => void })?.close?.();
    }
  } catch (error) {
    return {
      ...original,
      reason: `Annotation failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// captureVisibleTab is window-scoped and quota-limited. Serialize and pace
// calls per window so bursts cannot trip Chrome's per-second quota.
const visibleCaptureState = new Map<number, { tail: Promise<void>; lastAt: number }>();

/**
 * Tool for capturing screenshots of web pages
 */
class ScreenshotTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.SCREENSHOT;

  /**
   * Execute screenshot operation.
   *
   * All work for one tab is serialized: overlapping Page.captureScreenshot /
   * captureVisibleTab calls contending for the same surface can stall for
   * many seconds. The queue also bounds the whole operation so a wedged
   * capture returns an error instead of hanging until the MCP timeout.
   */
  async execute(args: ScreenshotToolParams): Promise<ToolResult> {
    const timings = createScreenshotTimings(isScreenshotTimingEnabled(args.debugTimings));
    const executeStart = Date.now();

    // Resolve target tab (explicit or active). An explicit tabId that does not
    // exist is a hard error from tryGetTab, not a reason to capture the active tab.
    let tab: chrome.tabs.Tab;
    const tabResolveStart = Date.now();
    try {
      const explicit = await this.tryGetTab(args.tabId);
      tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
    } catch (error) {
      return createErrorResponse(
        `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    timings.mark('resolveTab', Date.now() - tabResolveStart);

    // Check URL restrictions
    if (
      tab.url?.startsWith('chrome://') ||
      tab.url?.startsWith('edge://') ||
      tab.url?.startsWith('https://chrome.google.com/webstore') ||
      tab.url?.startsWith('https://microsoftedge.microsoft.com/')
    ) {
      return createErrorResponse(
        'Cannot capture special browser pages or web store pages due to security restrictions.',
      );
    }

    let batchDeviceCount = 0;
    if (args.devices !== undefined) {
      if (!Array.isArray(args.devices) || args.devices.length === 0) {
        return createErrorResponse('devices must be a non-empty array of device preset ids.');
      }
      if (args.devices.length > SCREENSHOT_CONSTANTS.MAX_BATCH_DEVICES) {
        return createErrorResponse(
          `devices accepts at most ${SCREENSHOT_CONSTANTS.MAX_BATCH_DEVICES} presets.`,
        );
      }
      if (args.device !== undefined) {
        return createErrorResponse('Use either device (single) or devices (batch), not both.');
      }
      try {
        batchDeviceCount = new Set(args.devices).size;
        args.devices.forEach((id) => resolveDevicePreset(id));
      } catch (error) {
        return createErrorResponse(
          `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } else if (args.device !== undefined) {
      try {
        resolveDevicePreset(args.device);
      } catch (error) {
        return createErrorResponse(
          `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const { screenshotQueue } = await import('@/utils/screenshot-queue');
    const queueKey = `screenshot:tab:${tab.id}`;
    try {
      return await screenshotQueue.run(
        queueKey,
        () => this._executeInQueue(tab, args, timings, executeStart),
        {
          timeoutMs:
            batchDeviceCount > 0
              ? SCREENSHOT_CONSTANTS.BATCH_TOTAL_TIMEOUT_MS
              : SCREENSHOT_CONSTANTS.TOTAL_TIMEOUT_MS,
          onWait: (waitedMs) => timings.mark('queueWait', waitedMs),
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (timings.enabled) {
        timings.mark('total', Date.now() - executeStart);
        console.debug(`[Screenshot Tool] ${formatScreenshotTimings(timings.snapshot())}`);
      }
      return createErrorResponse(`Screenshot error: ${message}`);
    }
  }

  private async _executeInQueue(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    timings: ScreenshotTimingRecorder,
    executeStart: number,
  ): Promise<ToolResult> {
    if (args.devices !== undefined) {
      if (args.annotate === true) {
        return createErrorResponse(
          'annotate is not supported with devices; request a single viewport capture.',
        );
      }
      return this._executeDeviceBatch(tab, args, timings, executeStart);
    }

    if (args.annotate === true && args.selector) {
      return createErrorResponse(
        'annotate requires a viewport capture; remove selector or set annotate:false.',
      );
    }

    const { name = 'screenshot', storeBase64 = true, savePng = false } = args;
    const background = args.background === true;
    const takeoverIntent = background ? false : args.takeover;
    const devicePreset = args.device !== undefined ? resolveDevicePreset(args.device) : undefined;
    const annotate = args.annotate === true;
    // Annotation draws viewport-relative rects, so a full-page capture would
    // need a page-to-image mapping we do not have. Capture the viewport and
    // tell the caller the requested fullPage was ignored.
    const annotationWarnings: string[] = [];
    let captureArgs = args;
    if (annotate && args.fullPage === true) {
      captureArgs = { ...args, fullPage: false };
      annotationWarnings.push('fullPage was ignored because annotate implies a viewport capture.');
    }

    let captured: CapturedImage | undefined;
    let outputWidth: number | undefined;
    let outputHeight: number | undefined;
    let outputBase64: string | undefined;
    let outputMimeType: 'image/png' | 'image/jpeg' = 'image/png';
    let finalViewportWidthCss: number | undefined;
    let finalViewportHeightCss: number | undefined;
    let annotationPayload: Record<string, unknown> | undefined;
    let finalDevicePixelRatio: number | undefined;
    const results: any = { base64: null, fileSaved: false };
    let deviceSnapshot: EmulationSnapshot | undefined;
    let deviceSession = false;

    try {
      if (devicePreset) {
        // Hold our own debugger owner through capture so the overrides are not
        // dropped by the capture session's detach.
        deviceSnapshot = getEmulationSnapshot(tab.id!);
        await cdpSessionManager.attach(tab.id!, SCREENSHOT_DEVICE_OWNER);
        deviceSession = true;
        await applyDevicePreset(tab.id!, devicePreset);
        results.device = devicePreset.id;
        results.deviceLabel = devicePreset.label;
      }

      const captureStart = Date.now();
      captured = await this._captureImage(tab, captureArgs, takeoverIntent, timings);
      timings.mark('capture', Date.now() - captureStart);
      finalViewportWidthCss = captured.cssWidth;
      finalViewportHeightCss = captured.cssHeight;
      finalDevicePixelRatio = captured.devicePixelRatio;

      // Resolve final dimensions / encoding. CDP already produced JPEG at the
      // requested scale for the common base64 case, so this normally costs
      // nothing beyond reading the image header.
      const finalizeStart = Date.now();
      const finalized = await this._finalizeImage(captured, captureArgs, storeBase64, timings);
      timings.mark('finalizeImage', Date.now() - finalizeStart);
      outputBase64 = finalized.base64;
      outputMimeType = finalized.mimeType;
      outputWidth = finalized.width;
      outputHeight = finalized.height;
      if (finalized.devicePixelRatio) finalDevicePixelRatio = finalized.devicePixelRatio;

      // Optional annotation pass. Runs after finalize so the boxes are drawn on
      // the exact image bytes being returned/saved (no second downscale).
      if (annotate) {
        const annotateStart = Date.now();
        if (outputBase64 && typeof outputWidth === 'number' && typeof outputHeight === 'number') {
          const cssWidth = finalViewportWidthCss ?? outputWidth;
          const cssHeight = finalViewportHeightCss ?? outputHeight;
          const collection = await this._collectAnnotationElements(tab, cssWidth, cssHeight);
          if (collection) {
            const drawn = await drawAnnotationOverlay({
              base64: outputBase64,
              mimeType: outputMimeType,
              width: outputWidth,
              height: outputHeight,
              cssWidth,
              cssHeight,
              items: collection.items,
            });
            if (drawn.annotated) {
              outputBase64 = drawn.base64;
              outputMimeType = 'image/png';
            }
            annotationPayload = {
              annotated: drawn.annotated,
              count: collection.items.length,
              truncated: collection.truncated,
              total: collection.total,
              ...(drawn.reason ? { reason: drawn.reason } : {}),
              ...(annotationWarnings.length ? { warning: annotationWarnings.join(' ') } : {}),
              items: collection.items,
            };
          } else {
            annotationPayload = {
              annotated: false,
              count: 0,
              truncated: false,
              total: 0,
              reason: 'Could not collect interactive elements from the page.',
              ...(annotationWarnings.length ? { warning: annotationWarnings.join(' ') } : {}),
              items: [],
            };
          }
        } else {
          annotationPayload = {
            annotated: false,
            count: 0,
            truncated: false,
            total: 0,
            reason: 'No image data available to annotate.',
            ...(annotationWarnings.length ? { warning: annotationWarnings.join(' ') } : {}),
            items: [],
          };
        }
        results.annotated = annotationPayload.annotated;
        results.annotations = annotationPayload;
        timings.mark('annotate', Date.now() - annotateStart);
      }

      // Update screenshot context for coordinate scaling by tools like chrome_computer
      const contextStart = Date.now();
      try {
        if (typeof outputWidth === 'number' && typeof outputHeight === 'number') {
          let hostname = '';
          try {
            hostname = tab.url ? new URL(tab.url).hostname : '';
          } catch {
            // ignore
          }
          const viewportWidth = finalViewportWidthCss ?? outputWidth;
          const viewportHeight = finalViewportHeightCss ?? outputHeight;
          screenshotContextManager.setContext(tab.id!, {
            screenshotWidth: outputWidth,
            screenshotHeight: outputHeight,
            viewportWidth,
            viewportHeight,
            devicePixelRatio: finalDevicePixelRatio,
            hostname,
          });
        }
      } catch (e) {
        console.warn('Failed to set screenshot context:', e);
      }
      timings.mark('context', Date.now() - contextStart);

      results.imageWidth = outputWidth;
      results.imageHeight = outputHeight;

      // Save first so an image-block response can also report the saved file.
      if (savePng === true && outputBase64) {
        this.logInfo('Saving screenshot...');
        const dataUrl = `data:${outputMimeType};base64,${outputBase64}`;
        const saveName =
          annotate && annotationPayload?.annotated === true ? `${name}_annotated` : name;
        await this._savePng(tab, saveName, dataUrl, results, timings);
      }

      if (storeBase64 === true && outputBase64) {
        const includeTextBase64 = args.includeTextBase64 === true || isLegacyBase64TextEnabled();
        const metadata: Record<string, unknown> = {
          success: true,
          mimeType: outputMimeType,
          width: outputWidth,
          height: outputHeight,
          tabId: tab.id,
          url: tab.url,
          base64Bytes: base64DecodedByteLength(outputBase64),
          ...(annotationPayload
            ? { annotated: annotationPayload.annotated, annotations: annotationPayload }
            : {}),
          ...(devicePreset ? { device: devicePreset.id, deviceLabel: devicePreset.label } : {}),
          ...(results.fileSaved
            ? {
                fileSaved: results.fileSaved,
                filename: results.filename,
                fullPath: results.fullPath,
              }
            : {}),
        };
        if (includeTextBase64) metadata.base64Data = outputBase64;
        if (timings.enabled) {
          timings.mark('total', Date.now() - executeStart);
          metadata.timings = timings.snapshot();
          console.debug(`[Screenshot Tool] ${formatScreenshotTimings(timings.snapshot())}`);
        }

        return {
          content: [
            // MCP image content is the single source of the image bytes.
            { type: 'image', data: outputBase64, mimeType: outputMimeType },
            // Metadata only by default; base64Data is opt-in/legacy.
            { type: 'text', text: JSON.stringify(metadata) },
          ],
          isError: false,
        };
      }
    } catch (error) {
      console.error('Error during screenshot execution:', error);
      const timedOut = error instanceof Error && /timed out/i.test(error.message);
      return createErrorResponse(
        `Screenshot error: ${error instanceof Error ? error.message : JSON.stringify(error)}` +
          (timedOut ? ' (capture pipeline stalled; try again or use a different tab)' : ''),
      );
    } finally {
      if (deviceSession && typeof tab.id === 'number') {
        try {
          const warnings = await withTimeout(
            restoreEmulation(tab.id, deviceSnapshot),
            3000,
            'Restore device emulation',
          );
          if (warnings.length > 0) {
            console.warn(`Screenshot emulation restore warnings: ${warnings.join('; ')}`);
          }
        } catch (err) {
          console.warn('Failed to restore device emulation:', err);
        }
        try {
          await cdpSessionManager.detach(tab.id, SCREENSHOT_DEVICE_OWNER);
        } catch (err) {
          console.warn('Failed to detach screenshot device session:', err);
        }
      }
      if (captured?.cleanup) {
        try {
          await withTimeout(captured.cleanup(), 2000, 'Screenshot page cleanup');
        } catch (err) {
          console.warn('Failed to reset page, tab might have closed:', err);
        }
      }
    }

    this.logInfo('Screenshot completed!');
    if (timings.enabled) {
      timings.mark('total', Date.now() - executeStart);
      const snapshot = timings.snapshot();
      results.timings = snapshot;
      console.debug(`[Screenshot Tool] ${formatScreenshotTimings(snapshot)}`);
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            message: `Screenshot [${name}] captured successfully`,
            tabId: tab.id,
            url: tab.url,
            name: name,
            ...results,
          }),
        },
      ],
      isError: false,
    };
  }

  /**
   * Log information
   */
  private logInfo(message: string) {
    console.log(`[Screenshot Tool] ${message}`);
  }

  /**
   * Capture one image per device preset, serially on this tab. Image bytes are
   * returned as MCP image blocks (JPEG-compressed for a bounded payload);
   * dimensions and save results live once in a trailing metadata block.
   */
  private async _executeDeviceBatch(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    timings: ScreenshotTimingRecorder,
    executeStart: number,
  ): Promise<ToolResult> {
    const ids = [...new Set(args.devices ?? [])];
    if (ids.length === 0) {
      return createErrorResponse('devices must be a non-empty array of device preset ids.');
    }
    if (ids.length > SCREENSHOT_CONSTANTS.MAX_BATCH_DEVICES) {
      return createErrorResponse(
        `devices accepts at most ${SCREENSHOT_CONSTANTS.MAX_BATCH_DEVICES} presets.`,
      );
    }

    const presets = ids.map((id) => resolveDevicePreset(id)!);
    const tabId = tab.id!;
    const snapshot = getEmulationSnapshot(tabId);
    const takeoverIntent = args.background === true ? false : args.takeover;
    const baseName = args.name || 'screenshot';
    const savePng = args.savePng === true;
    const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
    const metadata: Array<Record<string, unknown>> = [];
    let deviceSession = false;
    let lastContext:
      | {
          imageWidth: number;
          imageHeight: number;
          dpr: number;
          cssWidth: number;
          cssHeight: number;
        }
      | undefined;

    try {
      await cdpSessionManager.attach(tabId, SCREENSHOT_DEVICE_OWNER);
      deviceSession = true;

      for (const preset of presets) {
        const deviceStart = Date.now();
        await applyDevicePreset(tabId, preset);
        const captured = await this._captureImage(tab, args, takeoverIntent, timings);
        try {
          const finalized = await this._finalizeImage(captured, args, false, timings);

          // Full-quality bytes go to savePng; the returned image block is
          // compressed so six devices cannot flood the client context.
          let imageBase64 = finalized.base64;
          let imageMimeType: string = finalized.mimeType;
          let imageWidth = finalized.width;
          let imageHeight = finalized.height;
          try {
            const compressed = await compressBase64Image(finalized.base64, finalized.mimeType, {
              scale: 0.7,
              quality: 0.8,
              format: 'image/jpeg',
            });
            imageBase64 = compressed.base64;
            imageMimeType = 'image/jpeg';
            imageWidth = compressed.width;
            imageHeight = compressed.height;
          } catch (error) {
            console.warn('Batch screenshot compression failed; returning original bytes:', error);
          }

          const item: Record<string, unknown> = {
            device: preset.id,
            label: preset.label,
            width: preset.width,
            height: preset.height,
            deviceScaleFactor: preset.deviceScaleFactor,
            mobile: preset.mobile,
            touch: preset.touch,
            imageWidth,
            imageHeight,
            mimeType: imageMimeType,
            base64Bytes: base64DecodedByteLength(imageBase64),
            durationMs: Date.now() - deviceStart,
          };

          if (savePng) {
            const saveResults: Record<string, unknown> = {};
            await this._savePng(
              tab,
              `${baseName}_${preset.id}`,
              `data:${finalized.mimeType};base64,${finalized.base64}`,
              saveResults,
              timings,
            );
            Object.assign(item, saveResults);
          }

          images.push({ type: 'image', data: imageBase64, mimeType: imageMimeType });
          metadata.push(item);
          lastContext = {
            imageWidth,
            imageHeight,
            dpr: preset.deviceScaleFactor,
            cssWidth: preset.width,
            cssHeight: preset.height,
          };
        } finally {
          if (captured.cleanup) {
            try {
              await withTimeout(captured.cleanup(), 2000, 'Screenshot page cleanup');
            } catch (err) {
              console.warn('Failed to reset page after batch capture:', err);
            }
          }
        }
      }
    } catch (error) {
      return createErrorResponse(
        `Screenshot error: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
      );
    } finally {
      if (deviceSession) {
        try {
          const warnings = await withTimeout(
            restoreEmulation(tabId, snapshot),
            3000,
            'Restore device emulation',
          );
          if (warnings.length > 0) {
            console.warn(`Screenshot emulation restore warnings: ${warnings.join('; ')}`);
          }
        } catch (err) {
          console.warn('Failed to restore device emulation:', err);
        }
        try {
          await cdpSessionManager.detach(tabId, SCREENSHOT_DEVICE_OWNER);
        } catch (err) {
          console.warn('Failed to detach screenshot device session:', err);
        }
      }
    }

    if (lastContext) {
      try {
        let hostname = '';
        try {
          hostname = tab.url ? new URL(tab.url).hostname : '';
        } catch {
          // ignore
        }
        screenshotContextManager.setContext(tabId, {
          screenshotWidth: lastContext.imageWidth,
          screenshotHeight: lastContext.imageHeight,
          viewportWidth: lastContext.cssWidth,
          viewportHeight: lastContext.cssHeight,
          devicePixelRatio: lastContext.dpr,
          hostname,
        });
      } catch (e) {
        console.warn('Failed to set screenshot context:', e);
      }
    }

    if (timings.enabled) timings.mark('total', Date.now() - executeStart);
    return {
      content: [
        ...images,
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            batch: true,
            tabId,
            url: tab.url,
            count: metadata.length,
            devices: metadata,
            ...(timings.enabled ? { timings: timings.snapshot() } : {}),
          }),
        },
      ],
      isError: false,
    };
  }

  /** Pick the capture backend from selector/fullPage, preserving selector priority. */
  private async _captureImage(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    takeoverIntent?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    if (args.selector) {
      this.logInfo(`Capturing element: ${args.selector}`);
      return this._captureSelector(tab, args, takeoverIntent, timings);
    }
    // Viewport is the default: only an explicit fullPage:true captures the
    // whole document. A selector always wins over fullPage.
    if (args.fullPage === true) {
      this.logInfo('Capturing full page...');
      return this._captureFullPage(tab, args, takeoverIntent, timings);
    }
    this.logInfo('Capturing visible area...');
    return this._captureViewport(tab, args, takeoverIntent, timings);
  }

  // === Capture backends =====================================================

  /** Capture the visible viewport. CDP first, captureVisibleTab as fallback. */
  private async _captureViewport(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const requested = resolveRequestedOutput(args);
    const wantsCompressed = args.storeBase64 === true && requested.format === undefined;
    const format = requested.format ?? (wantsCompressed ? 'jpeg' : 'png');
    const settings: CaptureSettings = {
      fullPage: false,
      format,
      quality:
        format === 'jpeg' ? (requested.quality ?? (wantsCompressed ? 80 : undefined)) : undefined,
      scale: wantsCompressed ? 0.7 : 1,
      postResize: false,
    };

    try {
      return await this._captureViaCdp(tab, settings, timings);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A background tab can still miss the first frame after the lifecycle
      // nudge. One bounded retry recovers instead of returning an error.
      if (/timed out/i.test(message)) {
        try {
          return await this._captureViaCdp(tab, settings, timings);
        } catch (retryError) {
          console.warn('CDP viewport retry failed:', retryError);
        }
      }
      console.warn('CDP viewport capture failed, falling back to captureVisibleTab:', e);
      return await this._captureVisibleFallback(tab, takeover, settings);
    }
  }

  /**
   * Capture an element. CDP clip avoids capture-then-crop; the helper path is
   * retained as a fallback for pages where Runtime.evaluate is unavailable.
   */
  private async _captureSelector(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const postResize = args.width !== undefined || args.height !== undefined;
    const requested = resolveRequestedOutput(args);
    const wantsCompressed =
      args.storeBase64 === true && !postResize && requested.format === undefined;
    const format = requested.format ?? (wantsCompressed ? 'jpeg' : 'png');
    const settings: CaptureSettings = {
      selector: args.selector,
      fullPage: false,
      format,
      quality:
        format === 'jpeg' ? (requested.quality ?? (wantsCompressed ? 80 : undefined)) : undefined,
      scale: wantsCompressed ? 0.7 : 1,
      widthCss: args.width,
      heightCss: args.height,
      postResize,
    };

    try {
      const captured = await this._captureViaCdp(tab, settings, timings);
      return captured;
    } catch (e) {
      console.warn('CDP element capture failed, falling back to helper crop:', e);
      return await this._captureElementFallback(tab, args, takeover, timings);
    }
  }

  /** Capture the full page in a single CDP shot where the tab can render it. */
  private async _captureFullPage(
    tab: chrome.tabs.Tab,
    args: ScreenshotToolParams,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const postResize = args.width !== undefined || args.height !== undefined;
    const requested = resolveRequestedOutput(args);
    const wantsCompressed =
      args.storeBase64 === true && !postResize && requested.format === undefined;
    const format = requested.format ?? (wantsCompressed ? 'jpeg' : 'png');
    const settings: CaptureSettings = {
      fullPage: true,
      format,
      quality:
        format === 'jpeg' ? (requested.quality ?? (wantsCompressed ? 80 : undefined)) : undefined,
      scale: wantsCompressed ? 0.7 : 1,
      widthCss: args.width,
      heightCss: args.height,
      maxHeightPx: args.maxHeight,
      postResize,
    };

    // A background tab has no compositor frame to capture beyond the viewport.
    // Activating it is allowed only for the dedicated background browser or an
    // explicit takeover. When activation is not allowed, a single CDP full-page
    // shot reliably stalls for seconds, so go straight to scroll-and-stitch.
    try {
      let active = await isTabActive(tab.id!);
      if (!active) {
        await this.ensureFocus(tab, { activate: true, focusWindow: false, takeover });
        active = await isTabActive(tab.id!);
      }
      if (!active) {
        timings?.mark('fullPageBackgroundFallback', 0);
        try {
          return await this._captureFullPageCdpStitch(tab, args, takeover, timings);
        } catch (stitchError) {
          console.warn('CDP full-page stitching failed, falling back to helper:', stitchError);
          return await this._captureFullPageFallback(tab, args, takeover, timings);
        }
      }
      return await this._captureViaCdp(tab, settings, timings);
    } catch (e) {
      console.warn('CDP full-page capture failed, falling back to stitching:', e);
      try {
        return await this._captureFullPageCdpStitch(tab, args, takeover, timings);
      } catch (stitchError) {
        console.warn('CDP full-page stitching failed, falling back to helper:', stitchError);
        return await this._captureFullPageFallback(tab, args, takeover, timings);
      }
    }
  }

  /**
   * Single CDP attach per capture. Commands are bounded so a stalled surface
   * returns an error instead of holding the tab queue for 15s+.
   */
  private async _captureViaCdp(
    tab: chrome.tabs.Tab,
    settings: CaptureSettings,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const tabId = tab.id!;
    const sessionStart = Date.now();
    const result = await withTimeout(
      (async () => {
        let capture:
          | {
              base64: string;
              viewportWidth: number;
              viewportHeight: number;
              cssWidth: number;
              cssHeight: number;
              dpr?: number;
            }
          | undefined;

        await cdpSessionManager.withSession(tabId, 'screenshot', async () => {
          const stabilizeStart = Date.now();
          // Unfreeze background renderers: without this a background tab can
          // wait many seconds for a compositor frame.
          try {
            await cdpSessionManager.sendCommand(tabId, 'Page.setWebLifecycleState', {
              state: 'active',
            });
          } catch {
            // Older Chrome / non-page targets: ignore.
          }
          timings?.mark('stabilize', Date.now() - stabilizeStart);

          const metricsStart = Date.now();
          const metrics: any = await cdpSessionManager.sendCommand(
            tabId,
            'Page.getLayoutMetrics',
            {},
          );
          timings?.mark('layoutMetrics', Date.now() - metricsStart);

          const viewport = metrics?.cssLayoutViewport ||
            metrics?.layoutViewport ||
            metrics?.visualViewport || { clientWidth: 800, clientHeight: 600, pageX: 0, pageY: 0 };
          const rawViewportWidth = Number(viewport.clientWidth) || 800;
          const rawViewportHeight = Number(viewport.clientHeight) || 600;
          const viewportWidth = Math.round(rawViewportWidth);
          const viewportHeight = Math.round(rawViewportHeight);
          const content = metrics?.cssContentSize || metrics?.contentSize;

          // Background tabs do not produce a compositor frame on demand, so
          // Page.captureScreenshot alternates between a cached frame and a
          // ~seconds-long wait. Re-applying identical device metrics forces a
          // frame. Skipped for elements/full-page (their clip path is different)
          // and when another tool holds a persistent emulation session.
          let nudged = false;
          if (
            !settings.selector &&
            !settings.fullPage &&
            !(await isTabActive(tabId)) &&
            !cdpSessionManager.hasOwner(tabId, 'emulate') &&
            !cdpSessionManager.hasOwner(tabId, SCREENSHOT_DEVICE_OWNER)
          ) {
            const nudgeStart = Date.now();
            try {
              const dpr = await this._evaluateDevicePixelRatio(tabId);
              // Clear first: a leftover override from an earlier timed-out
              // capture would make an identical set a no-op (no frame).
              try {
                await withTimeout(
                  cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
                  1000,
                  'Emulation.clearDeviceMetricsOverride',
                );
              } catch {
                // ignore
              }
              await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
                width: Math.max(1, viewportWidth),
                height: Math.max(1, viewportHeight + 1),
                deviceScaleFactor: dpr || 1,
                mobile: false,
              });
              // Give the renderer a frame to commit the 1px change, then
              // restore. A no-op set is coalesced and does not force frames.
              await new Promise((resolve) => setTimeout(resolve, 16));
              await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
                width: Math.max(1, viewportWidth),
                height: Math.max(1, viewportHeight),
                deviceScaleFactor: dpr || 1,
                mobile: false,
              });
              await new Promise((resolve) => setTimeout(resolve, 8));
              nudged = true;
              timings?.mark('frameNudge', Date.now() - nudgeStart);
            } catch {
              nudged = false;
            }
          }

          let clip:
            { x: number; y: number; width: number; height: number; scale: number } | undefined;
          let cssWidth = viewportWidth;
          let cssHeight = viewportHeight;
          let dpr: number | undefined;

          if (settings.selector) {
            const probeStart = Date.now();
            const probe = await this._probeElement(tabId, settings.selector);
            timings?.mark('elementProbe', Date.now() - probeStart);
            if (!probe) {
              throw new Error(`Element with selector "${settings.selector}" was not found`);
            }
            dpr = probe.devicePixelRatio || 1;
            cssWidth = probe.width;
            cssHeight = probe.height;
            clip = {
              x: probe.pageX,
              y: probe.pageY,
              width: Math.max(1, probe.width),
              height: Math.max(1, probe.height),
              scale: settings.scale,
            };
          } else if (settings.fullPage) {
            // Always capture the document's full width; args.width/height are
            // applied in the resize pass so no content is cropped.
            const width = content?.width || viewportWidth;
            let height = content?.height || viewportHeight;
            const pageDpr = await this._evaluateDevicePixelRatio(tabId);
            const scale = settings.scale || 1;
            // Cap the captured CSS height so the output surface stays within
            // Chrome's canvas/texture limit. maxHeight is in device pixels.
            const canvasLimitCss = Math.max(
              1,
              Math.floor(SCREENSHOT_CONSTANTS.MAX_CANVAS_HEIGHT_PX / (pageDpr * scale)),
            );
            const requestedLimitCss = settings.maxHeightPx
              ? settings.maxHeightPx / (pageDpr || 1)
              : Number.POSITIVE_INFINITY;
            height = Math.min(height, canvasLimitCss, requestedLimitCss);
            cssWidth = Math.ceil(width);
            cssHeight = Math.ceil(Math.max(1, height));
            clip = {
              x: 0,
              y: 0,
              width: cssWidth,
              height: cssHeight,
              scale: settings.scale,
            };
          } else if (settings.scale !== 1) {
            // Scale requires an explicit clip.
            clip = {
              x: Number(viewport.pageX) || 0,
              y: Number(viewport.pageY) || 0,
              width: viewportWidth,
              height: viewportHeight,
              scale: settings.scale,
            };
          }

          const params: Record<string, unknown> = {
            format: settings.format,
            fromSurface: true,
            captureBeyondViewport: Boolean(settings.selector || settings.fullPage),
          };
          if (settings.quality !== undefined) params.quality = settings.quality;
          if (clip) params.clip = clip;

          const captureStart = Date.now();
          let shot: any;
          try {
            shot = await withTimeout(
              cdpSessionManager.sendCommand(tabId, 'Page.captureScreenshot', params),
              SCREENSHOT_CONSTANTS.CDP_CAPTURE_TIMEOUT_MS,
              'Page.captureScreenshot',
            );
          } finally {
            if (nudged) {
              const clearStart = Date.now();
              try {
                await withTimeout(
                  cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
                  1000,
                  'Emulation.clearDeviceMetricsOverride',
                );
              } catch {
                // Best effort: the session detach resets overrides anyway.
              }
              timings?.mark('clearFrameNudge', Date.now() - clearStart);
            }
          }
          timings?.mark('cdpCapture', Date.now() - captureStart);
          const base64 = typeof shot?.data === 'string' ? shot.data : '';
          if (!base64) throw new Error('CDP Page.captureScreenshot returned empty data');

          capture = {
            base64,
            viewportWidth,
            viewportHeight,
            cssWidth,
            cssHeight,
            dpr,
          };
        });

        if (!capture) throw new Error('CDP screenshot produced no image');
        return capture;
      })(),
      SCREENSHOT_CONSTANTS.CDP_SESSION_TIMEOUT_MS,
      'CDP screenshot session',
    );
    timings?.mark('cdpSession', Date.now() - sessionStart);

    const mimeType = settings.format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const dims = await this._imageDimensions(result.base64, mimeType);
    // Infer DPR from the real output pixels when the page did not provide it.
    const dpr =
      result.dpr ||
      (result.cssWidth > 0 ? dims.width / (result.cssWidth * settings.scale) : undefined);
    return {
      base64: result.base64,
      mimeType,
      width: dims.width,
      height: dims.height,
      cssWidth: result.cssWidth,
      cssHeight: result.cssHeight,
      devicePixelRatio: dpr ? Math.round(dpr * 100) / 100 : undefined,
      source: 'cdp',
    };
  }

  /** Scroll an element into view and read its page-space rect via CDP. */
  private async _probeElement(tabId: number, selector: string): Promise<ElementProbe | null> {
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      return {
        pageX: rect.left + (window.scrollX || 0),
        pageY: rect.top + (window.scrollY || 0),
        width: rect.width,
        height: rect.height,
        devicePixelRatio: window.devicePixelRatio || 1,
      };
    })()`;
    const response: any = await withTimeout(
      cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: false,
      }),
      2000,
      'Runtime.evaluate',
    );
    if (response?.exceptionDetails) return null;
    const value = response?.result?.value;
    if (!value || typeof value.width !== 'number' || typeof value.height !== 'number') {
      return null;
    }
    if (value.width <= 0 || value.height <= 0) return null;
    return {
      pageX: Number(value.pageX) || 0,
      pageY: Number(value.pageY) || 0,
      width: value.width,
      height: value.height,
      devicePixelRatio: Number(value.devicePixelRatio) || 1,
    };
  }

  private async _evaluateDevicePixelRatio(tabId: number): Promise<number> {
    try {
      const response: any = await withTimeout(
        cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
          expression: 'window.devicePixelRatio || 1',
          returnByValue: true,
        }),
        1500,
        'Runtime.evaluate',
      );
      const value = response?.result?.value;
      return typeof value === 'number' && value > 0 ? value : 1;
    } catch {
      return 1;
    }
  }

  // === Fallbacks ============================================================

  private async _captureVisibleFallback(
    tab: chrome.tabs.Tab,
    takeover: boolean | undefined,
    _settings: CaptureSettings,
  ): Promise<CapturedImage> {
    const tabId = tab.id!;
    await this.ensureFocus(tab, { activate: true, focusWindow: false, takeover });
    const active = await isTabActive(tabId);
    if (!active) {
      throw new Error('Failed to capture viewport from a background tab');
    }
    const dataUrl = await this._captureVisibleTabThrottled(tab.windowId);
    const raw = await this._dimsFromDataUrl(dataUrl);
    const viewport = await this._readViewportCss(tabId);
    const cssWidth = viewport?.width || raw.width;
    const cssHeight = viewport?.height || raw.height;
    const pngBase64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
    return {
      base64: pngBase64,
      mimeType: 'image/png',
      width: raw.width,
      height: raw.height,
      cssWidth,
      cssHeight,
      devicePixelRatio: viewport?.devicePixelRatio,
      source: 'visible',
    };
  }

  /** Cheap viewport metrics for the captureVisibleTab fallback. */
  private async _readViewportCss(
    tabId: number,
  ): Promise<{ width: number; height: number; devicePixelRatio: number } | null> {
    try {
      const [result] = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId },
          func: () => ({
            width: window.innerWidth,
            height: window.innerHeight,
            devicePixelRatio: window.devicePixelRatio || 1,
          }),
        }) as unknown as Promise<Array<{ result?: any }>>,
        2000,
        'scripting.executeScript',
      );
      const value = result?.result;
      if (value && typeof value.width === 'number' && value.width > 0) {
        return {
          width: value.width,
          height: value.height,
          devicePixelRatio: value.devicePixelRatio || 1,
        };
      }
    } catch {
      // Fall back to the captured pixel dimensions.
    }
    return null;
  }

  /**
   * Collect annotation candidates from the main frame via an isolated-world
   * script (read-only; never touches the page DOM). Returns null, never
   * throws, when the page cannot be scripted.
   */
  private async _collectAnnotationElements(
    tab: chrome.tabs.Tab,
    viewportWidth: number,
    viewportHeight: number,
  ): Promise<AnnotationCollection | null> {
    if (typeof tab.id !== 'number') return null;
    try {
      const results = (await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          func: collectAnnotationCandidates,
          args: [
            {
              limit: SCREENSHOT_CONSTANTS.MAX_ANNOTATIONS,
              viewportWidth: Math.max(1, Math.round(viewportWidth)),
              viewportHeight: Math.max(1, Math.round(viewportHeight)),
            },
          ],
        }) as unknown as Promise<Array<{ result?: AnnotationCollection }>>,
        2500,
        'scripting.executeScript(annotations)',
      )) as Array<{ result?: AnnotationCollection }>;
      const value = results?.[0]?.result;
      if (!value || !Array.isArray(value.items)) return null;
      return value;
    } catch (error) {
      console.warn('Annotation element collection failed:', error);
      return null;
    }
  }

  private async _captureElementFallback(
    tab: chrome.tabs.Tab,
    options: ScreenshotToolParams,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const tabId = tab.id!;
    const injectStart = Date.now();
    await this.injectContentScript(tabId, ['inject-scripts/screenshot-helper.js']);
    await new Promise((resolve) => setTimeout(resolve, SCREENSHOT_CONSTANTS.SCRIPT_INIT_DELAY));
    timings?.mark('helperInject', Date.now() - injectStart);

    const prepared = await this._prepareHelperPage(tabId, false, timings);
    const cleanup = prepared.cleanup;
    const pageDetails = prepared.pageDetails;

    const elementDetails = await this.sendMessageToTab(tabId, {
      action: TOOL_MESSAGE_TYPES.SCREENSHOT_GET_ELEMENT_DETAILS,
      selector: options.selector,
    });
    const dpr = elementDetails.devicePixelRatio || pageDetails.devicePixelRatio || 1;
    const cropRectPx = {
      x: elementDetails.rect.x * dpr,
      y: elementDetails.rect.y * dpr,
      width: elementDetails.rect.width * dpr,
      height: elementDetails.rect.height * dpr,
    };

    await new Promise((resolve) => setTimeout(resolve, SCREENSHOT_CONSTANTS.SCRIPT_INIT_DELAY));
    const visibleCaptureDataUrl = await this._captureViewportPng(
      tab,
      takeover,
      pageDetails,
      timings,
    );
    if (!visibleCaptureDataUrl) {
      throw new Error('Failed to capture visible tab for element cropping');
    }

    const croppedCanvas = await cropAndResizeImage(
      visibleCaptureDataUrl,
      cropRectPx,
      dpr,
      options.width,
      options.height,
    );
    const dataUrl = await canvasToDataURL(croppedCanvas);
    const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
    const dims = await this._imageDimensions(base64, 'image/png');
    return {
      base64,
      mimeType: 'image/png',
      width: dims.width,
      height: dims.height,
      cssWidth: elementDetails.rect.width,
      cssHeight: elementDetails.rect.height,
      devicePixelRatio: dpr,
      source: 'helper',
      postProcessed: options.width !== undefined || options.height !== undefined,
      cleanup,
    };
  }

  private async _captureFullPageFallback(
    tab: chrome.tabs.Tab,
    options: ScreenshotToolParams,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const tabId = tab.id!;
    const injectStart = Date.now();
    await this.injectContentScript(tabId, ['inject-scripts/screenshot-helper.js']);
    await new Promise((resolve) => setTimeout(resolve, SCREENSHOT_CONSTANTS.SCRIPT_INIT_DELAY));
    timings?.mark('helperInject', Date.now() - injectStart);

    const prepared = await this._prepareHelperPage(tabId, true, timings);
    const cleanup = prepared.cleanup;
    const pageDetails = prepared.pageDetails;

    try {
      const dataUrl = await this._captureFullPageStitch(
        tab,
        options,
        pageDetails,
        takeover,
        timings,
      );
      const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
      const dims = await this._imageDimensions(base64, 'image/png');
      return {
        base64,
        mimeType: 'image/png',
        width: dims.width,
        height: dims.height,
        cssWidth: pageDetails.viewportWidth,
        cssHeight: pageDetails.viewportHeight,
        devicePixelRatio: pageDetails.devicePixelRatio,
        source: 'helper',
        postProcessed: options.width !== undefined || options.height !== undefined,
        cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  /** Inject + prepare/reset wrapper shared by the helper fallbacks. */
  private async _prepareHelperPage(
    tabId: number,
    fullPage: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<{ cleanup: () => Promise<void>; pageDetails: ScreenshotPageDetails }> {
    const prepareStart = Date.now();
    const prepareResp = await this.sendMessageToTab(tabId, {
      action: TOOL_MESSAGE_TYPES.SCREENSHOT_PREPARE_PAGE_FOR_CAPTURE,
      options: { fullPage },
    });
    if (!prepareResp || prepareResp.success !== true) {
      throw new Error(
        'Screenshot helper did not acknowledge page preparation. The content script may not be injected or cannot run on this page.',
      );
    }
    timings?.mark('helperPrepare', Date.now() - prepareStart);

    const detailsStart = Date.now();
    const pageDetails = assertValidPageDetails(
      await this.sendMessageToTab(tabId, {
        action: TOOL_MESSAGE_TYPES.SCREENSHOT_GET_PAGE_DETAILS,
      }),
    );
    timings?.mark('pageDetails', Date.now() - detailsStart);
    const originalScroll = {
      x: pageDetails.currentScrollX,
      y: pageDetails.currentScrollY,
    };
    const cleanup = async () => {
      try {
        await this.sendMessageToTab(tabId, {
          action: TOOL_MESSAGE_TYPES.SCREENSHOT_RESET_PAGE_AFTER_CAPTURE,
          scrollX: originalScroll.x,
          scrollY: originalScroll.y,
        });
      } catch (err) {
        console.warn('Failed to reset page, tab might have closed:', err);
      }
    };
    return { cleanup, pageDetails };
  }

  /**
   * Full-page fallback for a background tab that cannot be activated.
   *
   * Rather than injecting the helper and paying background-timer throttling
   * (scroll waits and prepare delays get rounded up to ~1s), scroll and capture
   * entirely through CDP. Each viewport capture is preceded by the same
   * identical-metrics frame nudge used by the viewport path.
   */
  private async _captureFullPageCdpStitch(
    tab: chrome.tabs.Tab,
    options: ScreenshotToolParams,
    _takeover: boolean | undefined,
    timings?: ScreenshotTimingRecorder,
  ): Promise<CapturedImage> {
    const tabId = tab.id!;
    const captureStart = Date.now();
    const sessionResult = await withTimeout(
      (async () => {
        const state: {
          parts: StitchImagePart[];
          totalWidthPx: number;
          totalHeightPx: number;
          viewportWidth: number;
          viewportHeight: number;
          dpr: number;
        } = {
          parts: [],
          totalWidthPx: 0,
          totalHeightPx: 0,
          viewportWidth: 0,
          viewportHeight: 0,
          dpr: 1,
        };

        await cdpSessionManager.withSession(tabId, 'screenshot', async () => {
          const send = (method: string, params?: object) =>
            cdpSessionManager.sendCommand(tabId, method, params as any);
          const metrics: any = await send('Page.getLayoutMetrics', {});
          const viewport = metrics?.cssLayoutViewport ||
            metrics?.layoutViewport ||
            metrics?.visualViewport || { clientWidth: 800, clientHeight: 600 };
          const content = metrics?.cssContentSize || metrics?.contentSize;
          const vw = Math.max(1, Math.round(Number(viewport.clientWidth) || 800));
          const vh = Math.max(1, Math.round(Number(viewport.clientHeight) || 600));
          const contentWidth = Math.max(1, Number(content?.width) || vw);
          const contentHeight = Math.max(1, Number(content?.height) || vh);
          const dpr = await this._evaluateDevicePixelRatio(tabId);
          // Both limits are in device pixels; the canvas cap wins so the
          // stitched OffscreenCanvas stays below Chrome's texture limit.
          const maxHeightPx = Math.min(
            options.maxHeight ?? SCREENSHOT_CONSTANTS.MAX_CANVAS_HEIGHT_PX,
            SCREENSHOT_CONSTANTS.MAX_CANVAS_HEIGHT_PX,
          );
          const maxHeightCss = maxHeightPx / (dpr || 1);
          const totalHeightCss = Math.min(contentHeight, maxHeightCss);
          state.viewportWidth = vw;
          state.viewportHeight = vh;
          state.dpr = dpr;
          state.totalWidthPx = contentWidth * dpr;
          state.totalHeightPx = totalHeightCss * dpr;

          let originalScroll = { x: 0, y: 0 };
          try {
            const scrollInfo: any = await send('Runtime.evaluate', {
              expression: '({x: window.scrollX || 0, y: window.scrollY || 0})',
              returnByValue: true,
            });
            originalScroll = {
              x: Number(scrollInfo?.result?.value?.x) || 0,
              y: Number(scrollInfo?.result?.value?.y) || 0,
            };
          } catch {
            // ignore
          }

          const maxParts = Math.min(
            SCREENSHOT_CONSTANTS.MAX_CAPTURE_PARTS,
            Math.ceil(totalHeightCss / vh) + 1,
          );
          try {
            for (let index = 0; index < maxParts; index += 1) {
              const y = Math.min(index * vh, Math.max(0, totalHeightCss - vh));
              if (index > 0) {
                const scrollStart = Date.now();
                try {
                  await send('Runtime.evaluate', {
                    expression: `window.scrollTo(0, ${Math.round(y)})`,
                    returnByValue: true,
                  });
                } catch {
                  // ignore
                }
                timings?.mark('fullPageScroll', Date.now() - scrollStart);
              }

              const nudgeStart = Date.now();
              let nudged = false;
              try {
                await send('Emulation.clearDeviceMetricsOverride', {});
                await send('Emulation.setDeviceMetricsOverride', {
                  width: vw,
                  height: vh + 1,
                  deviceScaleFactor: dpr,
                  mobile: false,
                });
                await new Promise((resolve) => setTimeout(resolve, 16));
                await send('Emulation.setDeviceMetricsOverride', {
                  width: vw,
                  height: vh,
                  deviceScaleFactor: dpr,
                  mobile: false,
                });
                await new Promise((resolve) => setTimeout(resolve, 8));
                nudged = true;
              } catch {
                nudged = false;
              }
              timings?.mark('frameNudge', Date.now() - nudgeStart);

              const partStart = Date.now();
              let shot: any;
              try {
                try {
                  shot = await withTimeout(
                    send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
                    SCREENSHOT_CONSTANTS.CDP_CAPTURE_TIMEOUT_MS,
                    'Page.captureScreenshot',
                  );
                } catch (partError) {
                  if (!(partError instanceof Error) || !/timed out/i.test(partError.message)) {
                    throw partError;
                  }
                  shot = await withTimeout(
                    send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
                    SCREENSHOT_CONSTANTS.CDP_CAPTURE_TIMEOUT_MS,
                    'Page.captureScreenshot',
                  );
                }
              } finally {
                if (nudged) {
                  try {
                    await withTimeout(
                      send('Emulation.clearDeviceMetricsOverride', {}),
                      1000,
                      'Emulation.clearDeviceMetricsOverride',
                    );
                  } catch {
                    // ignore
                  }
                }
              }
              timings?.mark('fullPagePartCapture', Date.now() - partStart);
              const data = typeof shot?.data === 'string' ? shot.data : '';
              if (!data) break;
              // Decode each part now and drop the base64 string immediately;
              // retaining every raw part doubles peak memory on tall pages.
              const yPx = y * dpr;
              try {
                const bitmap = await createImageBitmapFromUrl(`data:image/png;base64,${data}`);
                state.parts.push({ bitmap, y: yPx });
              } catch (decodeError) {
                console.warn(
                  'Failed to decode full-page part, deferring decode to stitch:',
                  decodeError,
                );
                state.parts.push({ dataUrl: `data:image/png;base64,${data}`, y: yPx });
              }

              if (y >= totalHeightCss - vh) break;
            }
          } finally {
            try {
              await send('Runtime.evaluate', {
                expression: `window.scrollTo(${Math.round(originalScroll.x)}, ${Math.round(
                  originalScroll.y,
                )})`,
                returnByValue: true,
              });
            } catch {
              // ignore
            }
            try {
              await withTimeout(
                send('Emulation.clearDeviceMetricsOverride', {}),
                1000,
                'Emulation.clearDeviceMetricsOverride',
              );
            } catch {
              // ignore
            }
          }
        });
        return state;
      })(),
      SCREENSHOT_CONSTANTS.CDP_STITCH_SESSION_TIMEOUT_MS,
      'CDP full-page capture',
    );
    timings?.mark('fullPageCdpStitch', Date.now() - captureStart);

    if (!sessionResult.parts.length) {
      throw new Error('CDP full-page stitching produced no parts');
    }

    const stitched = await stitchImages(
      sessionResult.parts,
      sessionResult.totalWidthPx,
      sessionResult.totalHeightPx,
    );
    let outputCanvas = stitched;
    const dpr = sessionResult.dpr || 1;
    if (options.width && !options.height) {
      const targetWidthPx = options.width * dpr;
      const aspectRatio = stitched.height / stitched.width;
      const targetHeightPx = targetWidthPx * aspectRatio;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(stitched, 0, 0, targetWidthPx, targetHeightPx);
    } else if (options.height && !options.width) {
      const targetHeightPx = options.height * dpr;
      const aspectRatio = stitched.width / stitched.height;
      const targetWidthPx = targetHeightPx * aspectRatio;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(stitched, 0, 0, targetWidthPx, targetHeightPx);
    } else if (options.width && options.height) {
      const targetWidthPx = options.width * dpr;
      const targetHeightPx = options.height * dpr;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(stitched, 0, 0, targetWidthPx, targetHeightPx);
    }

    const dataUrl = await canvasToDataURL(outputCanvas);
    const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
    const dims = await this._imageDimensions(base64, 'image/png');
    return {
      base64,
      mimeType: 'image/png',
      width: dims.width,
      height: dims.height,
      cssWidth: sessionResult.viewportWidth,
      cssHeight: sessionResult.viewportHeight,
      devicePixelRatio: sessionResult.dpr,
      source: 'helper',
      postProcessed: options.width !== undefined || options.height !== undefined,
    };
  }

  /**
   * Scroll-and-stitch full-page fallback. Kept for pages/tabs where a single
   * CDP capture cannot be produced.
   */
  private async _captureFullPageStitch(
    tab: chrome.tabs.Tab,
    options: ScreenshotToolParams,
    initialPageDetails: ScreenshotPageDetails,
    takeover?: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<string> {
    const tabId = tab.id!;
    const dpr = initialPageDetails.devicePixelRatio;
    const totalWidthCss = options.width || initialPageDetails.totalWidth;
    const totalHeightCss = initialPageDetails.totalHeight;
    // Canvas/texture-safe bound; maxHeight is in device pixels.
    const maxHeightPx = Math.min(
      options.maxHeight ?? SCREENSHOT_CONSTANTS.MAX_CANVAS_HEIGHT_PX,
      SCREENSHOT_CONSTANTS.MAX_CANVAS_HEIGHT_PX,
    );
    const limitedHeightCss = Math.min(totalHeightCss, maxHeightPx / dpr);
    const totalWidthPx = totalWidthCss * dpr;
    const totalHeightPx = limitedHeightCss * dpr;
    const viewportHeightCss = initialPageDetails.viewportHeight;

    const capturedParts: StitchImagePart[] = [];
    let currentScrollYCss = 0;
    let capturedHeightPx = 0;
    let partIndex = 0;

    while (capturedHeightPx < totalHeightPx && partIndex < SCREENSHOT_CONSTANTS.MAX_CAPTURE_PARTS) {
      const partStart = Date.now();
      this.logInfo(
        `Capturing part ${partIndex + 1}... (${Math.round((capturedHeightPx / totalHeightPx) * 100)}%)`,
      );

      if (currentScrollYCss > 0) {
        const scrollStart = Date.now();
        const scrollResp = await this.sendMessageToTab(tabId, {
          action: TOOL_MESSAGE_TYPES.SCREENSHOT_SCROLL_PAGE,
          x: 0,
          y: currentScrollYCss,
          scrollDelay: SCREENSHOT_CONSTANTS.SCROLL_DELAY_MS,
        });
        currentScrollYCss = scrollResp.newScrollY;
        timings?.mark('fullPageScroll', Date.now() - scrollStart);
      }

      const stitchDelayStart = Date.now();
      await new Promise((resolve) =>
        setTimeout(resolve, SCREENSHOT_CONSTANTS.CAPTURE_STITCH_DELAY_MS),
      );
      timings?.mark('fullPageStitchDelay', Date.now() - stitchDelayStart);

      const partCaptureStart = Date.now();
      let dataUrl: string;
      try {
        dataUrl = await this._captureViewportPng(tab, takeover, initialPageDetails, timings);
      } catch (partError) {
        if (!(partError instanceof Error) || !/timed out/i.test(partError.message)) throw partError;
        // One retry after a stalled frame.
        dataUrl = await this._captureViewportPng(tab, takeover, initialPageDetails, timings);
      }
      if (!dataUrl) throw new Error('captureVisibleTab returned empty during full page capture');
      timings?.mark('fullPagePartCapture', Date.now() - partCaptureStart);

      const yOffsetPx = currentScrollYCss * dpr;

      const heightDecodeStart = Date.now();
      // Decode each part immediately and keep only the bitmap so tall pages do
      // not retain every part as a base64 string until stitching.
      let partDims: { width: number; height: number };
      try {
        const bitmap = await createImageBitmapFromUrl(dataUrl);
        partDims = { width: bitmap.width, height: bitmap.height };
        capturedParts.push({ bitmap, y: yOffsetPx });
      } catch (decodeError) {
        console.warn('Failed to decode viewport part, deferring decode to stitch:', decodeError);
        partDims = await this._dimsFromDataUrl(dataUrl);
        capturedParts.push({ dataUrl, y: yOffsetPx });
      }
      const lastPartEffectiveHeightPx = Math.min(partDims.height, totalHeightPx - yOffsetPx);
      timings?.mark('fullPagePartDecode', Date.now() - heightDecodeStart);

      capturedHeightPx = yOffsetPx + lastPartEffectiveHeightPx;
      if (capturedHeightPx >= totalHeightPx - SCREENSHOT_CONSTANTS.PIXEL_TOLERANCE) break;

      currentScrollYCss += viewportHeightCss;
      if (
        currentScrollYCss > totalHeightCss - viewportHeightCss &&
        currentScrollYCss < totalHeightCss
      ) {
        currentScrollYCss = totalHeightCss - viewportHeightCss;
      }
      partIndex++;
    }

    if (partIndex >= SCREENSHOT_CONSTANTS.MAX_CAPTURE_PARTS) {
      this.logInfo(
        `Reached maximum number of capture parts (${SCREENSHOT_CONSTANTS.MAX_CAPTURE_PARTS}). This may be an infinite scroll page.`,
      );
    }
    if (totalHeightCss > limitedHeightCss) {
      this.logInfo(
        `Page height (${totalHeightCss}px) exceeds maximum capture height (${maxHeightPx / dpr}px). Capturing limited portion.`,
      );
    }

    this.logInfo('Stitching image...');
    const stitchStart = Date.now();
    const finalCanvas = await stitchImages(capturedParts, totalWidthPx, totalHeightPx);
    timings?.mark('fullPageStitch', Date.now() - stitchStart);

    let outputCanvas = finalCanvas;
    if (options.width && !options.height) {
      const targetWidthPx = options.width * dpr;
      const aspectRatio = finalCanvas.height / finalCanvas.width;
      const targetHeightPx = targetWidthPx * aspectRatio;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(finalCanvas, 0, 0, targetWidthPx, targetHeightPx);
    } else if (options.height && !options.width) {
      const targetHeightPx = options.height * dpr;
      const aspectRatio = finalCanvas.width / finalCanvas.height;
      const targetWidthPx = targetHeightPx * aspectRatio;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(finalCanvas, 0, 0, targetWidthPx, targetHeightPx);
    } else if (options.width && options.height) {
      const targetWidthPx = options.width * dpr;
      const targetHeightPx = options.height * dpr;
      outputCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
      const ctx = outputCanvas.getContext('2d');
      if (ctx) ctx.drawImage(finalCanvas, 0, 0, targetWidthPx, targetHeightPx);
    }

    return canvasToDataURL(outputCanvas);
  }

  /**
   * Capture one viewport for the stitch fallback. Uses captureVisibleTab when
   * the tab is active, CDP otherwise.
   */
  private async _captureViewportPng(
    tab: chrome.tabs.Tab,
    takeover?: boolean,
    _pageDetails?: ScreenshotPageDetails,
    timings?: ScreenshotTimingRecorder,
  ): Promise<string> {
    const tabId = tab.id!;
    await this.ensureFocus(tab, { activate: true, focusWindow: false, takeover });
    if (await isTabActive(tabId)) {
      return await this._captureVisibleTabThrottled(tab.windowId);
    }

    // Background tab: capture through CDP, stabilized with a lifecycle nudge
    // and an identical device-metrics reapply (forces a compositor frame).
    const cdpStart = Date.now();
    let data = '';
    await withTimeout(
      cdpSessionManager.withSession(tabId, 'screenshot', async () => {
        let nudged = false;
        try {
          await cdpSessionManager.sendCommand(tabId, 'Page.setWebLifecycleState', {
            state: 'active',
          });
        } catch {
          // ignore
        }
        if (!cdpSessionManager.hasOwner(tabId, 'emulate')) {
          try {
            const metrics: any = await cdpSessionManager.sendCommand(
              tabId,
              'Page.getLayoutMetrics',
              {},
            );
            const viewport =
              metrics?.cssLayoutViewport || metrics?.layoutViewport || metrics?.visualViewport;
            const width = Math.max(1, Math.round(Number(viewport?.clientWidth) || 800));
            const height = Math.max(1, Math.round(Number(viewport?.clientHeight) || 600));
            const response: any = await cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
              expression: 'window.devicePixelRatio || 1',
              returnByValue: true,
            });
            const dpr = Number(response?.result?.value) || 1;
            try {
              await withTimeout(
                cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
                1000,
                'Emulation.clearDeviceMetricsOverride',
              );
            } catch {
              // ignore
            }
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
              width,
              height: height + 1,
              deviceScaleFactor: dpr,
              mobile: false,
            });
            await new Promise((resolve) => setTimeout(resolve, 16));
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
              width,
              height,
              deviceScaleFactor: dpr,
              mobile: false,
            });
            await new Promise((resolve) => setTimeout(resolve, 8));
            nudged = true;
          } catch {
            nudged = false;
          }
        }
        try {
          const shot: any = await withTimeout(
            cdpSessionManager.sendCommand(tabId, 'Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
            }),
            SCREENSHOT_CONSTANTS.CDP_CAPTURE_TIMEOUT_MS,
            'Page.captureScreenshot',
          );
          data = typeof shot?.data === 'string' ? shot.data : '';
        } finally {
          if (nudged) {
            try {
              await withTimeout(
                cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {}),
                1000,
                'Emulation.clearDeviceMetricsOverride',
              );
            } catch {
              // ignore
            }
          }
        }
      }),
      SCREENSHOT_CONSTANTS.CDP_SESSION_TIMEOUT_MS,
      'CDP viewport capture',
    );
    timings?.mark('viewportCdpCapture', Date.now() - cdpStart);
    if (!data) throw new Error('Failed to capture viewport from a background tab');
    return `data:image/png;base64,${data}`;
  }

  private async _captureVisibleTabThrottled(windowId: number): Promise<string> {
    let state = visibleCaptureState.get(windowId);
    if (!state) {
      state = { tail: Promise.resolve(), lastAt: 0 };
      visibleCaptureState.set(windowId, state);
    }
    const current = state;
    const capture = current.tail.then(async () => {
      const wait =
        current.lastAt + SCREENSHOT_CONSTANTS.VISIBLE_CAPTURE_MIN_INTERVAL_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      current.lastAt = Date.now();
      return await withTimeout(
        chrome.tabs.captureVisibleTab(windowId, { format: 'png' }),
        SCREENSHOT_CONSTANTS.VISIBLE_CAPTURE_TIMEOUT_MS,
        'captureVisibleTab',
      );
    });
    current.tail = capture.then(
      () => undefined,
      () => undefined,
    );
    return await capture;
  }

  // === Output processing ====================================================

  private async _finalizeImage(
    captured: CapturedImage,
    args: ScreenshotToolParams,
    storeBase64: boolean,
    timings?: ScreenshotTimingRecorder,
  ): Promise<{
    base64: string;
    mimeType: 'image/png' | 'image/jpeg';
    width: number;
    height: number;
    devicePixelRatio?: number;
  }> {
    const hasSizing = args.width !== undefined || args.height !== undefined;
    // Sizing only applies to element and full-page captures in the public
    // schema; viewport captures ignore width/height.
    const sizingApplies = Boolean(args.selector) || args.fullPage === true;
    const postResize = sizingApplies && hasSizing && !captured.postProcessed;
    const requested = resolveRequestedOutput(args);
    const explicitFormat = requested.format;
    const needJpeg = explicitFormat === 'jpeg' && captured.mimeType !== 'image/jpeg';
    const needPng = explicitFormat === 'png' && captured.mimeType !== 'image/png';

    if (!postResize) {
      if (!storeBase64 && !needJpeg && !needPng) {
        return {
          base64: captured.base64,
          mimeType: captured.mimeType,
          width: captured.width,
          height: captured.height,
          devicePixelRatio: captured.devicePixelRatio,
        };
      }
      if (explicitFormat === 'jpeg') {
        if (!needJpeg) {
          return {
            base64: captured.base64,
            mimeType: 'image/jpeg',
            width: captured.width,
            height: captured.height,
            devicePixelRatio: captured.devicePixelRatio,
          };
        }
        const compressStart = Date.now();
        const compressed = await compressBase64Image(captured.base64, captured.mimeType, {
          scale: 1,
          quality: (requested.quality ?? 90) / 100,
          format: 'image/jpeg',
        });
        timings?.mark('compress', Date.now() - compressStart);
        return {
          base64: compressed.base64,
          mimeType: 'image/jpeg',
          width: compressed.width,
          height: compressed.height,
          devicePixelRatio: captured.devicePixelRatio,
        };
      }
      if (explicitFormat === 'png') {
        if (!needPng) {
          return {
            base64: captured.base64,
            mimeType: 'image/png',
            width: captured.width,
            height: captured.height,
            devicePixelRatio: captured.devicePixelRatio,
          };
        }
        const encodeStart = Date.now();
        const encoded = await resizeAndEncodeImage(
          captured.base64,
          captured.mimeType,
          captured.width,
          captured.height,
          'image/png',
          undefined,
        );
        timings?.mark('resizeEncode', Date.now() - encodeStart);
        return {
          base64: encoded.base64,
          mimeType: 'image/png',
          width: encoded.width,
          height: encoded.height,
          devicePixelRatio: captured.devicePixelRatio,
        };
      }
      // Directly captured JPEG at the requested scale: nothing else to do.
      if (captured.mimeType === 'image/jpeg') {
        return {
          base64: captured.base64,
          mimeType: 'image/jpeg',
          width: captured.width,
          height: captured.height,
          devicePixelRatio: captured.devicePixelRatio,
        };
      }
      const compressStart = Date.now();
      const compressed = await compressBase64Image(captured.base64, captured.mimeType, {
        scale: 0.7,
        quality: 0.8,
        format: 'image/jpeg',
      });
      timings?.mark('compress', Date.now() - compressStart);
      return {
        base64: compressed.base64,
        mimeType: 'image/jpeg',
        width: compressed.width,
        height: compressed.height,
        devicePixelRatio: captured.devicePixelRatio,
      };
    }

    // Explicit width/height: resize once and encode once.
    const dpr =
      captured.devicePixelRatio ||
      (captured.cssWidth > 0 ? captured.width / captured.cssWidth : 1) ||
      1;
    let targetWidthCss: number;
    let targetHeightCss: number;
    if (args.width !== undefined && args.height !== undefined) {
      targetWidthCss = args.width;
      targetHeightCss = args.height;
    } else if (args.width !== undefined) {
      targetWidthCss = args.width;
      targetHeightCss = captured.cssWidth
        ? (args.width * captured.cssHeight) / captured.cssWidth
        : args.width;
    } else {
      targetHeightCss = args.height as number;
      targetWidthCss = captured.cssHeight
        ? ((args.height as number) * captured.cssWidth) / captured.cssHeight
        : (args.height as number);
    }

    const outputScale = storeBase64 ? 0.7 : 1;
    const targetWidthPx = Math.max(1, Math.round(targetWidthCss * dpr * outputScale));
    const targetHeightPx = Math.max(1, Math.round(targetHeightCss * dpr * outputScale));
    const outputFormat =
      explicitFormat === 'jpeg'
        ? 'image/jpeg'
        : explicitFormat === 'png'
          ? 'image/png'
          : storeBase64
            ? 'image/jpeg'
            : 'image/png';
    const outputQuality =
      outputFormat === 'image/jpeg'
        ? requested.quality !== undefined
          ? requested.quality / 100
          : storeBase64
            ? 0.8
            : undefined
        : undefined;
    const resizeStart = Date.now();
    const resized = await resizeAndEncodeImage(
      captured.base64,
      captured.mimeType,
      targetWidthPx,
      targetHeightPx,
      outputFormat,
      outputQuality,
    );
    timings?.mark('resizeEncode', Date.now() - resizeStart);
    return {
      base64: resized.base64,
      mimeType: resized.mimeType as 'image/png' | 'image/jpeg',
      width: resized.width,
      height: resized.height,
      devicePixelRatio: dpr,
    };
  }

  private async _savePng(
    tab: chrome.tabs.Tab,
    name: string,
    dataUrl: string,
    results: any,
    timings: ScreenshotTimingRecorder,
  ): Promise<void> {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const mimeMatch = /^data:([^;,]+)/i.exec(dataUrl);
      const extension = mimeMatch && /jpeg/i.test(mimeMatch[1]) ? 'jpg' : 'png';
      const filename = `${name.replace(/[^a-z0-9_-]/gi, '_') || 'screenshot'}_${timestamp}.${extension}`;

      const downloadStart = Date.now();
      const downloadId = await withTimeout(
        chrome.downloads.download({
          url: dataUrl,
          filename: filename,
          saveAs: false,
        }),
        SCREENSHOT_CONSTANTS.DOWNLOAD_TIMEOUT_MS,
        'downloads.download',
      );
      timings.mark('download', Date.now() - downloadStart);

      results.downloadId = downloadId;
      results.filename = filename;
      results.fileSaved = true;

      // Best-effort full path. Search immediately: waiting a fixed 100ms and
      // then blocking on search doubled save latency for no benefit.
      const searchStart = Date.now();
      try {
        const [downloadItem] = await withTimeout(
          chrome.downloads.search({ id: downloadId }),
          SCREENSHOT_CONSTANTS.DOWNLOAD_SEARCH_TIMEOUT_MS,
          'downloads.search',
        );
        if (downloadItem && downloadItem.filename) {
          results.fullPath = downloadItem.filename;
        }
      } catch (pathError) {
        console.warn('Could not get full file path:', pathError);
      }
      timings.mark('downloadSearch', Date.now() - searchStart);
    } catch (error) {
      console.error('Error saving screenshot file:', error);
      results.saveError = String(error instanceof Error ? error.message : error);
    }
  }

  // === Small helpers ========================================================

  private async _imageDimensions(
    base64: string,
    mimeType: string,
  ): Promise<{ width: number; height: number }> {
    const header = readImageDimensions(base64, mimeType);
    if (header) return { width: header.width, height: header.height };
    try {
      const bitmap = await createImageBitmapFromUrl(`data:${mimeType};base64,${base64}`);
      const dims = { width: bitmap.width, height: bitmap.height };
      (bitmap as { close?: () => void }).close?.();
      return dims;
    } catch {
      return { width: 0, height: 0 };
    }
  }

  private async _dimsFromDataUrl(dataUrl: string): Promise<{ width: number; height: number }> {
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
    if (match) return await this._imageDimensions(match[2], match[1]);
    return { width: 0, height: 0 };
  }
}

export const screenshotTool = new ScreenshotTool();
