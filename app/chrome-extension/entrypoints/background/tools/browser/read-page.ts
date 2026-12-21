import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { ERROR_MESSAGES } from '@/common/constants';
import { listMarkersForUrl } from '@/entrypoints/background/element-marker/element-marker-storage';

interface ReadPageStats {
  processed: number;
  included: number;
  durationMs: number;
  visited?: number;
  excluded?: number;
  stopped?: boolean;
}

interface ReadPageParams {
  filter?: 'interactive'; // when omitted, return all visible elements
  depth?: number; // maximum DOM depth to traverse (0 = root only)
  refId?: string; // focus on subtree rooted at this refId
  frameId?: number; // target frame for the read (default 0 = main frame)
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
  maxLines?: number; // max pageContent lines to return (default 300, 0 = all)
  offset?: number; // line offset into pageContent (default 0)
  full?: boolean; // disable line windowing (default false)
}

const DEFAULT_MAX_LINES = 300;
/** Hard cap on the serialized tool response payload (bytes). */
const MAX_RESPONSE_BYTES = 256 * 1024;

interface LineWindow {
  content: string;
  truncated: boolean;
  shownLines: number;
  totalLines: number;
  offset: number;
  nextOffset: number | null;
  stopped?: boolean;
  stopReason?: string | null;
  limits?: { maxNodes?: number; maxVisitedNodes?: number; maxAttrValue?: number };
}

/**
 * Split pageContent into physical lines, ignoring a trailing newline so it
 * does not create a phantom empty line.
 */
function splitPageLines(content: string): string[] {
  if (!content) return [];
  const lines = content.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Return a window of pageContent lines. `full` or `maxLines === 0` disables
 * windowing. The offset is clamped to the available range; `nextOffset` is
 * only populated when more lines remain.
 */
function applyLineWindow(
  content: string,
  options: { maxLines: number; offset: number; full: boolean },
): LineWindow {
  const lines = splitPageLines(content);
  const totalLines = lines.length;

  if (options.full || options.maxLines === 0) {
    return {
      content: lines.join('\n'),
      truncated: false,
      shownLines: totalLines,
      totalLines,
      offset: 0,
      nextOffset: null,
    };
  }

  const start = Math.min(Math.max(0, options.offset), totalLines);
  const end = Math.min(start + options.maxLines, totalLines);
  const truncated = end < totalLines;

  return {
    content: lines.slice(start, end).join('\n'),
    truncated,
    shownLines: end - start,
    totalLines,
    offset: start,
    nextOffset: truncated ? end : null,
  };
}

function parseNonNegativeInteger(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return null;
  return n;
}

/**
 * Accept the window metadata produced by the content-script helper. When
 * present it is authoritative (the helper already built only this window), so
 * the handler must not window the content a second time. Older helpers return
 * no `windowed` flag and fall back to local windowing.
 */
function parseHelperWindow(resp: any): LineWindow | null {
  if (!resp || resp.windowed !== true) return null;
  const totalLines = Number(resp.totalLines);
  const shownLines = Number(resp.shownLines);
  const offset = Number(resp.offset);
  if (!Number.isInteger(totalLines) || totalLines < 0) return null;
  if (!Number.isInteger(shownLines) || shownLines < 0 || shownLines > totalLines) return null;
  if (!Number.isInteger(offset) || offset < 0 || offset > totalLines) return null;
  const stopped = resp.stopped === true;
  const stopReason = typeof resp.stopReason === 'string' ? resp.stopReason : null;
  const truncated = resp.truncated === true || stopped;
  let nextOffset: number | null = null;
  if (resp.nextOffset !== null && resp.nextOffset !== undefined) {
    nextOffset = Number(resp.nextOffset);
    if (!Number.isInteger(nextOffset) || nextOffset <= offset) nextOffset = null;
  } else if (truncated && !stopped) {
    return null;
  }
  if (truncated && nextOffset === null && !stopped) return null;
  const rawLimits = resp.limits && typeof resp.limits === 'object' ? resp.limits : undefined;
  const limits = rawLimits
    ? {
        ...(Number.isFinite(Number(rawLimits.maxNodes))
          ? { maxNodes: Number(rawLimits.maxNodes) }
          : {}),
        ...(Number.isFinite(Number(rawLimits.maxVisitedNodes))
          ? { maxVisitedNodes: Number(rawLimits.maxVisitedNodes) }
          : {}),
        ...(Number.isFinite(Number(rawLimits.maxAttrValue))
          ? { maxAttrValue: Number(rawLimits.maxAttrValue) }
          : {}),
      }
    : undefined;
  return {
    content: typeof resp.pageContent === 'string' ? resp.pageContent : '',
    truncated,
    shownLines,
    totalLines,
    offset,
    nextOffset,
    stopped,
    stopReason,
    limits,
  };
}

function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Enforce a hard serialized-size budget on the returned payload. Line windows
 * are trimmed first (preserving pagination metadata), then fallback element
 * lists. The returned object is always valid JSON and never exceeds maxBytes.
 */
function enforcePayloadByteBudget<T extends Record<string, any>>(payload: T, maxBytes: number): T {
  if (jsonByteLength(payload) <= maxBytes) return payload;

  const out: Record<string, any> = { ...payload };
  const offset = Number.isFinite(out.offset) ? Number(out.offset) : 0;
  const totalLines = Number.isFinite(out.totalLines) ? Number(out.totalLines) : 0;
  const bytesTruncatedNotes: string[] = [];

  // 1. Trim pageContent lines to the largest prefix that fits.
  const content = typeof out.pageContent === 'string' ? out.pageContent : '';
  const lines = splitPageLines(content);
  if (lines.length > 0) {
    const noteFor = (kept: number) =>
      `Response capped at ${maxBytes} bytes; showing lines ${offset}-${offset + kept} of ${totalLines}. ` +
      `Call chrome_read_page again with offset=${offset + kept}.`;
    let low = 0;
    let high = lines.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = {
        ...out,
        pageContent: lines.slice(0, mid).join('\n'),
        shownLines: mid,
        truncated: true,
        nextOffset: offset + mid,
        hint: noteFor(mid),
        bytesTruncated: true,
      };
      if (jsonByteLength(candidate) <= maxBytes) low = mid;
      else high = mid - 1;
    }
    out.pageContent = lines.slice(0, low).join('\n');
    out.shownLines = low;
    out.truncated = true;
    out.nextOffset = offset + low;
    bytesTruncatedNotes.push(noteFor(low));
  }

  // 2. Trim fallback elements or marked elements if the envelope is still over.
  for (const key of ['elements', 'markedElements'] as const) {
    const list = out[key];
    if (!Array.isArray(list) || list.length === 0) continue;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = {
        ...out,
        [key]: list.slice(0, mid),
        [`${key}Truncated`]: true,
      };
      if (jsonByteLength(candidate) <= maxBytes) low = mid;
      else high = mid - 1;
    }
    out[key] = list.slice(0, low);
    out[`${key}Truncated`] = true;
    bytesTruncatedNotes.push(
      `${key} trimmed to ${low} of ${list.length} entries to fit the response cap.`,
    );
  }

  // 3. Last resort: drop free-form hint/marked metadata while keeping the
  // success + pagination contract valid.
  if (jsonByteLength(out) > maxBytes) {
    delete out.hint;
    delete out.markedElements;
    delete out.elements;
    out.bytesTruncated = true;
  }
  if (bytesTruncatedNotes.length > 0) {
    out.bytesTruncated = true;
    const baseHint = typeof out.hint === 'string' ? `${out.hint} ` : '';
    out.hint = `${baseHint}${bytesTruncatedNotes.join(' ')}`.trim();
  }
  if (jsonByteLength(out) > maxBytes) {
    // Final safety net: minimal contract payload.
    return {
      success: true,
      filter: out.filter ?? 'all',
      pageContent: '',
      viewport: out.viewport ?? { width: null, height: null, dpr: null },
      stats: out.stats ?? { processed: 0, included: 0, durationMs: 0 },
      refMapCount: out.refMapCount ?? 0,
      sparse: out.sparse ?? false,
      truncated: true,
      shownLines: 0,
      totalLines,
      offset,
      nextOffset: null,
      bytesTruncated: true,
      hint: `Response exceeded the ${maxBytes} byte cap; content omitted. Narrow the read.`,
    } as unknown as T;
  }
  return out as T;
}

class ReadPageTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.READ_PAGE;

  // Execute read page
  async execute(args: ReadPageParams): Promise<ToolResult> {
    const { filter, depth, refId, full = false } = args || {};

    // Validate frameId parameter (0 = main frame)
    let targetFrameId: number | undefined;
    if (args?.frameId !== undefined) {
      const n = Number(args.frameId);
      if (!Number.isInteger(n) || n < 0) {
        return createErrorResponse(
          `${ERROR_MESSAGES.INVALID_PARAMETERS}: frameId must be a non-negative integer`,
        );
      }
      targetFrameId = n;
    }
    const messageFrameId = targetFrameId ?? 0;

    // Validate refId parameter
    const focusRefId = typeof refId === 'string' ? refId.trim() : '';
    if (refId !== undefined && !focusRefId) {
      return createErrorResponse(
        `${ERROR_MESSAGES.INVALID_PARAMETERS}: refId must be a non-empty string`,
      );
    }

    // Validate depth parameter
    const requestedDepth = depth === undefined ? undefined : Number(depth);
    if (requestedDepth !== undefined && (!Number.isInteger(requestedDepth) || requestedDepth < 0)) {
      return createErrorResponse(
        `${ERROR_MESSAGES.INVALID_PARAMETERS}: depth must be a non-negative integer`,
      );
    }

    // Validate line-window parameters
    const maxLines = parseNonNegativeInteger(args?.maxLines, DEFAULT_MAX_LINES);
    if (maxLines === null) {
      return createErrorResponse(
        `${ERROR_MESSAGES.INVALID_PARAMETERS}: maxLines must be a non-negative integer (0 = all)`,
      );
    }
    const requestedOffset = parseNonNegativeInteger(args?.offset, 0);
    if (requestedOffset === null) {
      return createErrorResponse(
        `${ERROR_MESSAGES.INVALID_PARAMETERS}: offset must be a non-negative integer`,
      );
    }

    // Track if user explicitly controlled the output (skip sparse heuristics)
    const userControlled = requestedDepth !== undefined || !!focusRefId || requestedOffset > 0;

    // full:true and maxLines:0 both mean "no line window".
    const useFullTraversal = full || maxLines === 0;
    const isDefaultWindow =
      !useFullTraversal && requestedOffset === 0 && maxLines === DEFAULT_MAX_LINES;

    try {
      const explicit = await this.tryGetTab(args?.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args?.windowId));
      if (!tab.id)
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');

      // Load any user-marked elements for this URL (priority hints)
      const currentUrl = String(tab.url || '');
      const userMarkers = currentUrl ? await listMarkersForUrl(currentUrl) : [];

      // Inject helper in ISOLATED world to enable chrome.runtime messaging.
      // A specific frameId targets only that frame; otherwise keep the legacy
      // all-frames injection so same-origin iframe workflows still work.
      await this.injectContentScript(
        tab.id,
        ['inject-scripts/accessibility-tree-helper.js'],
        false,
        'ISOLATED',
        targetFrameId === undefined,
        targetFrameId === undefined ? undefined : [targetFrameId],
      );

      // Ask content script to generate accessibility tree. The window params
      // let the helper stop building details past the requested page instead
      // of materialising the whole (up to 4000-line) tree first.
      const resp = await this.sendMessageToTab(
        tab.id,
        {
          action: TOOL_MESSAGE_TYPES.GENERATE_ACCESSIBILITY_TREE,
          filter: filter || null,
          depth: requestedDepth,
          refId: focusRefId || undefined,
          maxLines: useFullTraversal ? 0 : maxLines,
          offset: useFullTraversal ? 0 : requestedOffset,
          full: useFullTraversal,
          // Default window (300 lines at offset 0) skips the extra ref margin.
          fastPath: isDefaultWindow,
        },
        messageFrameId,
      );

      // Evaluate tree result and decide whether to fallback
      const treeOk = resp && resp.success === true;
      const pageContent: string =
        resp && typeof resp.pageContent === 'string' ? resp.pageContent : '';

      // Extract stats from response
      const stats: ReadPageStats | null =
        treeOk && resp?.stats
          ? {
              processed: resp.stats.processed ?? 0,
              included: resp.stats.included ?? 0,
              durationMs: resp.stats.durationMs ?? 0,
              ...(typeof resp.stats.visited === 'number' ? { visited: resp.stats.visited } : {}),
              ...(typeof resp.stats.excluded === 'number' ? { excluded: resp.stats.excluded } : {}),
              ...(resp.stats.stopped === true ? { stopped: true } : {}),
            }
          : null;

      // When the helper already applied the window, its metadata is
      // authoritative and the content must not be windowed again.
      const helperWindow = treeOk ? parseHelperWindow(resp) : null;

      const nonEmptyLineCount = helperWindow
        ? helperWindow.shownLines
        : pageContent
          ? pageContent.split('\n').filter((l: string) => l.trim().length > 0).length
          : 0;
      const refCount = Array.isArray(resp?.refMap) ? resp.refMap.length : 0;

      // Skip sparse heuristics when user explicitly controls output
      const isSparse = !userControlled && nonEmptyLineCount < 10 && refCount < 3;

      // Build user-marked elements for inclusion
      const markedElements = userMarkers.map((m) => ({
        name: m.name,
        selector: m.selector,
        selectorType: m.selectorType || 'css',
        urlMatch: { type: m.matchType, origin: m.origin, path: m.path },
        source: 'marker',
        priority: 'highest',
      }));

      // Helper to convert elements array to pageContent format
      const formatElementsAsPageContent = (elements: any[]): string => {
        const out: string[] = [];
        for (const e of elements || []) {
          const type = typeof e?.type === 'string' && e.type ? e.type : 'element';
          const rawText = typeof e?.text === 'string' ? e.text.trim() : '';
          const text =
            rawText.length > 0
              ? ` "${rawText.replace(/\s+/g, ' ').slice(0, 100).replace(/"/g, '\\"')}"`
              : '';
          const selector =
            typeof e?.selector === 'string' && e.selector ? ` selector="${e.selector}"` : '';
          const coords =
            e?.coordinates && Number.isFinite(e.coordinates.x) && Number.isFinite(e.coordinates.y)
              ? ` (x=${Math.round(e.coordinates.x)},y=${Math.round(e.coordinates.y)})`
              : '';
          out.push(`- ${type}${text}${selector}${coords}`);
          if (out.length >= 150) break;
        }
        return out.join('\n');
      };

      // Unified base payload structure - compact, stable keys.
      // Null/empty optional fields are omitted to keep the envelope small.
      const basePayload: Record<string, any> = {
        success: true,
        filter: filter || 'all',
        pageContent: '',
        viewport: treeOk ? resp.viewport : { width: null, height: null, dpr: null },
        stats: stats || { processed: 0, included: 0, durationMs: 0 },
        refMapCount: refCount,
        sparse: treeOk ? isSparse : false,
      };
      if (requestedDepth !== undefined) basePayload.depth = requestedDepth;
      if (focusRefId) basePayload.focus = { refId: focusRefId, found: treeOk };
      if (markedElements.length > 0) basePayload.markedElements = markedElements;
      if (targetFrameId !== undefined) basePayload.frameId = targetFrameId;
      // Stop metadata from the helper (node-limit / visited-work-budget caps).
      const helperStopped = treeOk && (resp?.stopped === true || helperWindow?.stopped === true);
      const helperStopReason =
        treeOk && typeof resp?.stopReason === 'string'
          ? resp.stopReason
          : helperWindow?.stopReason || null;
      const helperLimits =
        helperWindow?.limits ||
        (treeOk && resp?.limits && typeof resp.limits === 'object' ? resp.limits : undefined);
      if (helperStopped) {
        basePayload.stopped = true;
        if (helperStopReason) basePayload.stopReason = helperStopReason;
        if (helperLimits) basePayload.limits = helperLimits;
      }

      // Apply the line window and attach pagination metadata. Runs for every
      // return path (normal, fallback, sparse) so explicit refId/depth calls
      // stay bounded too, without affecting ref resolution (refMap is intact).
      // `windowOverride` is used when the content was already windowed by the
      // helper, to avoid slicing it twice.
      const finalizePayload = (
        content: string,
        windowOverride?: LineWindow | null,
      ): Record<string, any> => {
        const window =
          windowOverride ??
          applyLineWindow(content, {
            maxLines,
            offset: requestedOffset,
            full,
          });
        basePayload.pageContent = window.content;
        basePayload.truncated = window.truncated || helperStopped;
        basePayload.shownLines = window.shownLines;
        basePayload.totalLines = window.totalLines;
        basePayload.offset = window.offset;
        basePayload.nextOffset = window.nextOffset;
        if (helperStopped) {
          const stopReason = helperStopReason || 'node_limit';
          const cap =
            stopReason === 'visited_limit'
              ? (helperLimits?.maxVisitedNodes ?? 20000)
              : (helperLimits?.maxNodes ?? 4000);
          const reasonText =
            stopReason === 'visited_limit'
              ? `visited-node work budget (${cap})`
              : `included-node limit (${cap})`;
          let hint = `Traversal stopped at the ${reasonText}; results are incomplete.`;
          if (window.shownLines > 0) {
            hint += ` Showing lines ${window.offset}-${window.offset + window.shownLines} of ${window.totalLines}.`;
          }
          if (window.truncated && window.nextOffset !== null) {
            hint += ` Continue with offset=${window.nextOffset}.`;
          }
          hint += ' Narrow the read with depth, refId or filter="interactive".';
          basePayload.hint = hint;
        } else if (window.truncated && window.nextOffset !== null) {
          basePayload.hint =
            `Output truncated to lines ${window.offset}-${window.offset + window.shownLines} of ` +
            `${window.totalLines}. Call chrome_read_page again with offset=${window.nextOffset}, ` +
            `or pass full:true (or maxLines:0) to return all lines.`;
        }
        return basePayload;
      };

      const boundedResult = (payload: Record<string, any>): ToolResult => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify(enforcePayloadByteBudget(payload, MAX_RESPONSE_BYTES)),
          },
        ],
        isError: false,
      });

      // Normal path: return tree
      if (treeOk && !isSparse) {
        return boundedResult(finalizePayload(pageContent, helperWindow));
      }

      // When refId is explicitly provided, do not fallback (refs are frame-local and may expire)
      if (focusRefId) {
        return createErrorResponse(resp?.error || `refId "${focusRefId}" not found or expired`);
      }

      // When user explicitly controls depth, do not override with fallback heuristics
      if (requestedDepth !== undefined) {
        return createErrorResponse(resp?.error || 'Failed to generate accessibility tree');
      }

      // Fallback path: try get_interactive_elements once
      try {
        await this.injectContentScript(
          tab.id,
          ['inject-scripts/interactive-elements-helper.js'],
          false,
          'ISOLATED',
          targetFrameId === undefined,
          targetFrameId === undefined ? undefined : [targetFrameId],
        );
        const fallback = await this.sendMessageToTab(
          tab.id,
          {
            action: TOOL_MESSAGE_TYPES.GET_INTERACTIVE_ELEMENTS,
            includeCoordinates: true,
          },
          messageFrameId,
        );

        if (fallback && fallback.success && Array.isArray(fallback.elements)) {
          const limited = fallback.elements.slice(0, 150);
          // Merge user markers at the front, de-duplicated by selector
          const markerEls = userMarkers.map((m) => ({
            type: 'marker',
            selector: m.selector,
            text: m.name,
            selectorType: m.selectorType || 'css',
            isInteractive: true,
            source: 'marker',
            priority: 'highest',
          }));
          const seen = new Set(markerEls.map((e) => e.selector));
          const merged = [...markerEls, ...limited.filter((e: any) => !seen.has(e.selector))];

          const fallbackContent = pageContent || formatElementsAsPageContent(merged);

          basePayload.fallbackUsed = true;
          basePayload.fallbackSource = 'get_interactive_elements';
          basePayload.reason = treeOk ? 'sparse_tree' : resp?.error || 'tree_failed';
          basePayload.elements = merged;
          basePayload.count = fallback.elements.length;

          return boundedResult(finalizePayload(fallbackContent, pageContent ? helperWindow : null));
        }
      } catch (fallbackErr) {
        console.warn('read_page fallback failed:', fallbackErr);
      }

      // A sparse but valid tree is still useful: small pages (example.com) have
      // just a heading and a link. Return it instead of failing the tool.
      if (treeOk) {
        basePayload.sparse = true;
        basePayload.reason = 'sparse_tree';
        return boundedResult(finalizePayload(pageContent, helperWindow));
      }

      // Both the tree and the fallback failed.
      return createErrorResponse(
        resp?.error || 'Failed to generate accessibility tree and fallback failed',
      );
    } catch (error) {
      console.error('Error in read page tool:', error);
      return createErrorResponse(
        `Error generating accessibility tree: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const readPageTool = new ReadPageTool();
