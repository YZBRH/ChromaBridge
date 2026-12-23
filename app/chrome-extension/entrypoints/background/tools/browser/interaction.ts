import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { TIMEOUTS, ERROR_MESSAGES } from '@/common/constants';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface Coordinates {
  x: number;
  y: number;
}

interface TrustedClickPoint {
  success: boolean;
  x: number;
  y: number;
  elementInfo?: unknown;
  clickMethod?: string;
  error?: string;
}

/**
 * Serialize trusted (CDP) clicks per window. Activation + dispatch + restore
 * mutates the window's active tab, so concurrent calls on different tabs in the
 * same window would otherwise steal focus from each other mid-click.
 */
const trustedClickWindowQueues = new Map<number, Promise<void>>();

async function withWindowTrustedClickLock<T>(
  windowId: number | undefined,
  task: () => Promise<T>,
): Promise<T> {
  const key = typeof windowId === 'number' && Number.isFinite(windowId) ? windowId : -1;
  const previous = trustedClickWindowQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.catch(() => undefined).then(() => current);
  trustedClickWindowQueues.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
    if (trustedClickWindowQueues.get(key) === chained) {
      trustedClickWindowQueues.delete(key);
    }
  }
}

interface ClickToolParams {
  selector?: string; // CSS selector or XPath for the element to click
  selectorType?: 'css' | 'xpath'; // Type of selector (default: 'css')
  ref?: string; // Element ref from accessibility tree (window.__claudeElementMap)
  label?: string; // Accessible name substring; resolves and clicks in one call
  role?: string | string[]; // Role filter for label lookup
  nth?: number; // 0-based match index for label lookup (default: 0)
  caseInsensitive?: boolean; // Case-insensitive label matching (default: false)
  strategy?: 'events' | 'native' | 'events+native'; // Click dispatch strategy
  trusted?: boolean; // Dispatch via CDP Input.dispatchMouseEvent (isTrusted=true)
  coordinates?: Coordinates; // Coordinates to click at (x, y relative to viewport)
  waitForNavigation?: boolean; // Whether to wait for navigation to complete after click
  timeout?: number; // Timeout in milliseconds for waiting for the element or navigation
  frameId?: number; // Target frame for ref/selector resolution
  double?: boolean; // Perform double click when true
  button?: 'left' | 'right' | 'middle';
  bubbles?: boolean;
  cancelable?: boolean;
  modifiers?: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
}

/**
 * Tool for clicking elements on web pages
 */
class ClickTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.CLICK;

  private async resolveTrustedClickPoint(
    tabId: number,
    target: {
      selector?: string;
      ref?: string;
      coordinates?: Coordinates;
    },
  ): Promise<TrustedClickPoint> {
    // Coordinates are already viewport-relative: don't execute page scripts,
    // which also keeps trusted coordinate clicks working on restricted pages.
    if (target.coordinates) {
      return {
        success: true,
        x: target.coordinates.x,
        y: target.coordinates.y,
        clickMethod: 'coordinates',
        elementInfo: {
          clickMethod: 'coordinates',
          clickPosition: { x: target.coordinates.x, y: target.coordinates.y },
        },
      };
    }
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (
          selector: string | null,
          ref: string | null,
          coordinates: { x: number; y: number } | null,
        ) => {
          if (
            coordinates &&
            typeof coordinates.x === 'number' &&
            typeof coordinates.y === 'number'
          ) {
            return {
              success: true,
              x: coordinates.x,
              y: coordinates.y,
              clickMethod: 'coordinates',
              elementInfo: {
                clickMethod: 'coordinates',
                clickPosition: { x: coordinates.x, y: coordinates.y },
              },
            };
          }
          let element: Element | null = null;
          const clickMethod = ref ? 'ref' : 'selector';
          if (ref) {
            try {
              const map = (window as any).__claudeElementMap;
              const weak = map && map[ref];
              const candidate = weak && typeof weak.deref === 'function' ? weak.deref() : null;
              if (candidate instanceof Element) element = candidate;
            } catch {
              element = null;
            }
            if (!element) {
              return {
                success: false,
                error: `Element ref "${ref}" not found. Please call chrome_read_page first and ensure the ref is still valid.`,
              };
            }
          } else if (selector) {
            try {
              element = document.querySelector(selector);
            } catch {
              element = null;
            }
            if (!element) {
              return { success: false, error: `Element with selector "${selector}" not found` };
            }
          } else {
            return { success: false, error: 'selector, ref or coordinates required' };
          }
          try {
            element.scrollIntoView({ block: 'center', inline: 'center' });
          } catch {
            // ignore
          }
          const rect = element.getBoundingClientRect();
          if (!(rect.width > 0) || !(rect.height > 0)) {
            return {
              success: false,
              error:
                'Element is not visible (zero layout box); cannot resolve a trusted click point',
            };
          }
          try {
            const style = window.getComputedStyle(element);
            if (style.visibility === 'hidden' || style.visibility === 'collapse') {
              return { success: false, error: 'Element is not visible (CSS visibility)' };
            }
          } catch {
            // ignore
          }
          return {
            success: true,
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            clickMethod,
            elementInfo: {
              tagName: element.tagName,
              id: element.id,
              className: String(element.className || ''),
              text: (element.textContent || '').trim().slice(0, 100),
              clickMethod,
              ref: ref ?? undefined,
              rect: {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
              },
            },
          };
        },
        args: [target.selector ?? null, target.ref ?? null, target.coordinates ?? null],
      });
      const resolved = injection?.result as
        | {
            success?: boolean;
            x?: number;
            y?: number;
            elementInfo?: unknown;
            clickMethod?: string;
            error?: string;
          }
        | undefined;
      if (
        !resolved ||
        resolved.success !== true ||
        typeof resolved.x !== 'number' ||
        typeof resolved.y !== 'number'
      ) {
        return {
          success: false,
          x: 0,
          y: 0,
          error: resolved?.error || 'Failed to resolve a clickable element point',
        };
      }
      return {
        success: true,
        x: resolved.x,
        y: resolved.y,
        elementInfo: resolved.elementInfo,
        clickMethod: resolved.clickMethod,
      };
    } catch (error) {
      return {
        success: false,
        x: 0,
        y: 0,
        error: `Failed to resolve click point: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  /**
   * CDP Input.dispatchMouseEvent only resolves for the active tab in headless
   * Chrome; activate the target and return the previously active tab id so the
   * caller can restore focus after the click. Activation failures are surfaced
   * instead of silently dispatching to an inactive tab.
   */
  private async activateTabForTrustedInput(
    tabId: number,
  ): Promise<{ restoreTabId: number | null; error?: string }> {
    try {
      const current = await chrome.tabs.get(tabId);
      if (current.active === true) return { restoreTabId: null };
      const windowId = current.windowId;
      let previousActiveId: number | null = null;
      if (typeof windowId === 'number' && chrome.tabs.query) {
        try {
          const activeTabs = await chrome.tabs.query({ windowId, active: true });
          const previous = activeTabs.find((candidate) => candidate.id !== tabId);
          if (previous && typeof previous.id === 'number') previousActiveId = previous.id;
        } catch {
          // Best-effort restore target; activation is still attempted below.
        }
      }
      await chrome.tabs.update(tabId, { active: true });
      return { restoreTabId: previousActiveId };
    } catch (error) {
      return {
        restoreTabId: null,
        error: `Failed to activate tab ${tabId} for trusted click: ${
          error instanceof Error ? error.message : String(error)
        }. Retry with trusted:false if tab activation is unavailable.`,
      };
    }
  }

  private async restoreActiveTab(restoreTabId: number | null, tabId: number): Promise<void> {
    if (restoreTabId === null || restoreTabId === tabId) return;
    try {
      await chrome.tabs.update(restoreTabId, { active: true });
    } catch {
      // Best-effort restore; the tab may have been closed by the click.
    }
  }

  private async dispatchTrustedClick(
    tabId: number,
    x: number,
    y: number,
    options: {
      button: 'left' | 'right' | 'middle';
      double: boolean;
      modifiers?: {
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        shiftKey?: boolean;
      };
    },
  ): Promise<void> {
    const modifiersMask =
      (options.modifiers?.altKey ? 1 : 0) |
      (options.modifiers?.ctrlKey ? 2 : 0) |
      (options.modifiers?.metaKey ? 4 : 0) |
      (options.modifiers?.shiftKey ? 8 : 0);
    const button = options.button;
    const buttonsMask = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    const clickCounts = options.double ? [1, 2] : [1];
    // Caller holds a cdpSessionManager session (attached before resolving the
    // point so layout matches the post-infobar viewport).
    await cdpSessionManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: 0,
      modifiers: modifiersMask,
    });
    for (const clickCount of clickCounts) {
      await cdpSessionManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button,
        buttons: buttonsMask,
        clickCount,
        modifiers: modifiersMask,
      });
      await cdpSessionManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button,
        buttons: 0,
        clickCount,
        modifiers: modifiersMask,
      });
    }
  }

  private async waitForTrustedNavigation(
    tabId: number,
    previousUrl: string | undefined,
    timeoutMs: number,
  ): Promise<boolean> {
    const waitMs = Math.max(0, timeoutMs);
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let sawLoading = false;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (pollTimer) clearTimeout(pollTimer);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        try {
          chrome.tabs.onUpdated?.removeListener?.(onUpdated);
        } catch {
          // Listener may not have been registered.
        }
      };
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const checkTab = async () => {
        if (settled) return;
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab.status === 'loading') sawLoading = true;
          if (tab.status === 'complete' && (sawLoading || tab.url !== previousUrl)) {
            finish(true);
            return;
          }
        } catch {
          finish(false);
          return;
        }
        if (!settled) pollTimer = setTimeout(() => void checkTab(), 100);
      };
      const onUpdated = (
        updatedTabId: number,
        changeInfo: { status?: string; url?: string },
        tab?: chrome.tabs.Tab,
      ) => {
        if (updatedTabId !== tabId || settled) return;
        // Event-driven: catching the `loading` transition avoids missing a
        // navigation that starts and finishes between 100ms polls.
        if (
          changeInfo?.status === 'loading' ||
          (changeInfo?.url !== undefined && changeInfo.url !== previousUrl)
        ) {
          sawLoading = true;
        }
        if (changeInfo?.status === 'complete') {
          if (sawLoading || (tab?.url !== undefined && tab.url !== previousUrl)) {
            finish(true);
          } else {
            void checkTab();
          }
        }
      };

      try {
        chrome.tabs.onUpdated?.addListener?.(onUpdated);
      } catch {
        // Fall back to polling below.
      }
      deadlineTimer = setTimeout(() => finish(false), waitMs);
      void checkTab();
    });
  }

  /**
   * Execute click operation
   */
  async execute(args: ClickToolParams): Promise<ToolResult> {
    const {
      selector,
      selectorType = 'css',
      coordinates,
      waitForNavigation = false,
      timeout = TIMEOUTS.DEFAULT_WAIT * 5,
      frameId,
      button,
      bubbles,
      cancelable,
      modifiers,
      label,
      role,
      nth,
      caseInsensitive,
      strategy = 'events',
    } = args;

    console.log(`Starting click operation with options:`, args);

    const labelQuery = typeof label === 'string' ? label.trim() : '';
    const hasLabel = labelQuery.length > 0;
    if (label !== undefined && typeof label !== 'string') {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': label must be a string');
    }
    if (
      role !== undefined &&
      typeof role !== 'string' &&
      !(Array.isArray(role) && role.every((entry) => typeof entry === 'string'))
    ) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': role must be a string or string array',
      );
    }
    if (hasLabel && coordinates) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': label cannot be combined with coordinates',
      );
    }
    if (args.trusted !== undefined && typeof args.trusted !== 'boolean') {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': trusted must be a boolean');
    }
    if (coordinates !== undefined) {
      if (
        typeof coordinates !== 'object' ||
        coordinates === null ||
        typeof coordinates.x !== 'number' ||
        !Number.isFinite(coordinates.x) ||
        typeof coordinates.y !== 'number' ||
        !Number.isFinite(coordinates.y)
      ) {
        return createErrorResponse(
          ERROR_MESSAGES.INVALID_PARAMETERS + ': coordinates must be finite numbers {x, y}',
        );
      }
    }
    if (!selector && !coordinates && !args.ref && !hasLabel) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': Provide label, ref, selector or coordinates',
      );
    }

    const clickStrategy: 'events' | 'native' | 'events+native' =
      strategy === 'native' || strategy === 'events+native' ? strategy : 'events';
    const labelNth =
      typeof nth === 'number' && Number.isFinite(nth) && nth >= 0 ? Math.floor(nth) : 0;

    try {
      // Resolve tab
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      let finalRef = args.ref;
      let finalSelector = selector;
      let labelMatch: { label: string; role: string; matchCount: number } | undefined;

      // Label lookup wins over ref/selector/coordinates: resolve it to a ref
      // against the live DOM, then use the normal click path.
      if (hasLabel) {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.FIND_REF_BY_LABEL,
              label: labelQuery,
              role,
              nth: labelNth,
              caseInsensitive: caseInsensitive === true,
            },
            frameId ?? 0,
          );
          if (!resolved || resolved.success !== true || !resolved.ref) {
            const candidates =
              Array.isArray(resolved?.candidates) && resolved.candidates.length > 0
                ? `; candidates: ${JSON.stringify(resolved.candidates)}`
                : '';
            const reason = resolved?.message || resolved?.error || 'no matching element';
            return createErrorResponse(`Label lookup failed: ${reason}${candidates}`);
          }
          finalRef = resolved.ref;
          finalSelector = undefined;
          labelMatch = {
            label: typeof resolved.label === 'string' ? resolved.label : labelQuery,
            role: typeof resolved.role === 'string' ? resolved.role : '',
            matchCount: typeof resolved.matchCount === 'number' ? resolved.matchCount : 1,
          };
        } catch (error) {
          return createErrorResponse(
            `Error resolving label: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // If selector is XPath, convert to ref first
      if (!hasLabel && selector && selectorType === 'xpath') {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.ENSURE_REF_FOR_SELECTOR,
              selector,
              isXPath: true,
            },
            frameId ?? 0,
          );
          if (resolved && resolved.success && resolved.ref) {
            finalRef = resolved.ref;
            finalSelector = undefined; // Use ref instead of selector
          } else {
            return createErrorResponse(
              `Failed to resolve XPath selector: ${resolved?.error || 'unknown error'}`,
            );
          }
        } catch (error) {
          return createErrorResponse(
            `Error resolving XPath: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // Determine actual click method used
      let clickMethod: string;
      if (hasLabel) {
        clickMethod = 'label';
      } else if (coordinates) {
        clickMethod = 'coordinates';
      } else if (finalRef) {
        clickMethod = 'ref';
      } else if (finalSelector) {
        clickMethod = 'selector';
      } else {
        clickMethod = 'unknown';
      }

      if (args.trusted === true) {
        if (frameId !== undefined && frameId !== 0) {
          return createErrorResponse(
            'trusted clicks are only supported in the top-level frame; omit frameId or use chrome_computer for iframe clicks',
          );
        }
        // Per-window mutex: activating a tab, clicking and restoring focus must
        // not interleave with another trusted click in the same window.
        const outcome = await withWindowTrustedClickLock(
          typeof tab.windowId === 'number' ? tab.windowId : undefined,
          async (): Promise<
            | { error: string }
            | {
                point: TrustedClickPoint;
                navigationOccurred: boolean;
              }
          > => {
            const activation = await this.activateTabForTrustedInput(tab.id!);
            if (activation.error) return { error: activation.error };
            try {
              try {
                return await cdpSessionManager.withSession(tab.id!, 'click-trusted', async () => {
                  // Resolve the point after chrome.debugger.attach: in headed
                  // mode the debugger infobar can change the viewport height,
                  // so coordinates computed before attach may miss.
                  const point = await this.resolveTrustedClickPoint(tab.id!, {
                    selector: finalSelector,
                    ref: finalRef,
                    coordinates,
                  });
                  if (!point.success) {
                    return { error: point.error || 'Failed to resolve click point' };
                  }
                  try {
                    await this.dispatchTrustedClick(tab.id!, point.x, point.y, {
                      button: button ?? 'left',
                      double: args.double === true,
                      modifiers,
                    });
                  } catch (error) {
                    return {
                      error: `Trusted (CDP) click failed: ${
                        error instanceof Error ? error.message : String(error)
                      }. Ensure no DevTools or another debugger is attached to this tab, or retry with trusted:false.`,
                    };
                  }
                  let navigationOccurred = false;
                  if (waitForNavigation) {
                    navigationOccurred = await this.waitForTrustedNavigation(
                      tab.id!,
                      tab.url,
                      timeout,
                    );
                  }
                  return { point, navigationOccurred };
                });
              } catch (error) {
                return {
                  error: `Trusted (CDP) click failed: ${
                    error instanceof Error ? error.message : String(error)
                  }. Ensure no DevTools or another debugger is attached to this tab, or retry with trusted:false.`,
                };
              }
            } finally {
              await this.restoreActiveTab(activation.restoreTabId, tab.id!);
            }
          },
        );
        if ('error' in outcome) {
          return createErrorResponse(outcome.error);
        }
        const { point, navigationOccurred } = outcome;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: 'Element clicked successfully (trusted CDP input)',
                elementInfo: point.elementInfo,
                navigationOccurred,
                clickMethod,
                strategy: 'trusted',
                trusted: true,
                transport: 'cdp',
                coordinates: { x: point.x, y: point.y },
                ...(labelMatch
                  ? {
                      label: labelMatch.label,
                      role: labelMatch.role,
                      matchedCount: labelMatch.matchCount,
                    }
                  : {}),
              }),
            },
          ],
          isError: false,
        };
      }

      // Only the synthetic path needs click-helper.js; trusted CDP clicks
      // resolve coordinates directly (and skip script injection entirely for
      // trusted coordinate clicks on restricted pages).
      await this.injectContentScript(
        tab.id,
        ['inject-scripts/click-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      // Send click message to content script
      const result = await this.sendMessageToTab(
        tab.id,
        {
          action: TOOL_MESSAGE_TYPES.CLICK_ELEMENT,
          selector: finalSelector,
          coordinates,
          ref: finalRef,
          waitForNavigation,
          timeout,
          double: args.double === true,
          button,
          bubbles,
          cancelable,
          modifiers,
          strategy: clickStrategy,
        },
        frameId ?? 0,
      );

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: result.message || 'Click operation successful',
              elementInfo: result.elementInfo,
              navigationOccurred: result.navigationOccurred,
              clickMethod,
              strategy: result.strategy || clickStrategy,
              ...(labelMatch
                ? {
                    label: labelMatch.label,
                    role: labelMatch.role,
                    matchedCount: labelMatch.matchCount,
                  }
                : {}),
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in click operation:', error);
      return createErrorResponse(
        `Error performing click: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const clickTool = new ClickTool();

interface FillToolParams {
  selector?: string;
  selectorType?: 'css' | 'xpath'; // Type of selector (default: 'css')
  ref?: string; // Element ref from accessibility tree
  // Accept string | number | boolean for broader form input coverage
  value: string | number | boolean;
  frameId?: number;
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
}

/**
 * Tool for filling form elements on web pages
 */
class FillTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.FILL;

  /**
   * Execute fill operation
   */
  async execute(args: FillToolParams): Promise<ToolResult> {
    const { selector, selectorType = 'css', ref, value, frameId } = args;

    console.log(`Starting fill operation with options:`, args);

    if (!selector && !ref) {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': Provide ref or selector');
    }

    if (value === undefined || value === null) {
      return createErrorResponse(ERROR_MESSAGES.INVALID_PARAMETERS + ': Value must be provided');
    }

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      let finalRef = ref;
      let finalSelector = selector;

      // If selector is XPath, convert to ref first
      if (selector && selectorType === 'xpath') {
        await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);
        try {
          const resolved = await this.sendMessageToTab(
            tab.id,
            {
              action: TOOL_MESSAGE_TYPES.ENSURE_REF_FOR_SELECTOR,
              selector,
              isXPath: true,
            },
            frameId ?? 0,
          );
          if (resolved && resolved.success && resolved.ref) {
            finalRef = resolved.ref;
            finalSelector = undefined; // Use ref instead of selector
          } else {
            return createErrorResponse(
              `Failed to resolve XPath selector: ${resolved?.error || 'unknown error'}`,
            );
          }
        } catch (error) {
          return createErrorResponse(
            `Error resolving XPath: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      await this.injectContentScript(
        tab.id,
        ['inject-scripts/fill-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      // Send fill message to content script
      const result = await this.sendMessageToTab(
        tab.id,
        {
          action: TOOL_MESSAGE_TYPES.FILL_ELEMENT,
          selector: finalSelector,
          ref: finalRef,
          value,
        },
        frameId ?? 0,
      );

      if (result && result.error) {
        return createErrorResponse(result.error);
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: result.message || 'Fill operation successful',
              elementInfo: result.elementInfo,
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in fill operation:', error);
      return createErrorResponse(
        `Error filling element: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const fillTool = new FillTool();

type FillFormScalar = string | number | boolean;
type FillFormAction = 'fill' | 'click' | 'check' | 'uncheck' | 'select' | 'upload';

interface FillFormElement {
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  value: FillFormScalar;
}

interface FillFormField {
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  value: FillFormScalar;
  action?: FillFormAction;
}

interface FillFormAdvanceTarget {
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
}

interface FillFormParams {
  elements?: FillFormElement[];
  fields?: FillFormField[];
  fillJson?: Record<string, FillFormScalar>;
  advance?: FillFormAdvanceTarget;
  probe?: boolean;
  dryRun?: boolean;
  stopOnError?: boolean;
  frameId?: number;
  tabId?: number;
  windowId?: number;
}

interface FillFormBatchTarget {
  kind: 'field' | 'fillJson' | 'element';
  index: number;
  label?: string;
  name?: string;
  selector?: string;
  selectorType?: 'css' | 'xpath';
  ref?: string;
  key?: string;
  value?: FillFormScalar;
  action?: FillFormAction;
}

function readResultText(res: ToolResult): any {
  const text = res.content?.find((c) => c.type === 'text')?.text;
  try {
    return JSON.parse(text || '');
  } catch {
    return text;
  }
}

/**
 * Tool for filling form elements on web pages.
 *
 * The legacy `elements` path is preserved byte-for-byte in behaviour and result
 * shape. The newer batch capabilities (`fields` / `fillJson` / `advance` /
 * `probe` / `dryRun`) are resolved and executed in a single page-side call so
 * label lookups, duplicate disambiguation and custom widgets all run against
 * the live DOM.
 */
class FillFormTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.FILL_FORM;

  async execute(args: FillFormParams): Promise<ToolResult> {
    const elements = Array.isArray(args?.elements) ? args.elements : [];
    const fields = Array.isArray(args?.fields) ? args.fields : [];
    const fillJson =
      args?.fillJson && typeof args.fillJson === 'object' && !Array.isArray(args.fillJson)
        ? args.fillJson
        : {};
    const fillJsonEntries = Object.entries(fillJson);
    const probe = args?.probe === true;
    const dryRun = args?.dryRun === true;
    const hasBatch =
      fields.length > 0 || fillJsonEntries.length > 0 || !!args?.advance || probe || dryRun;

    if (!hasBatch && elements.length === 0) {
      return createErrorResponse(
        'elements must be a non-empty array (or provide fields, fillJson, or advance)',
      );
    }

    if (!hasBatch) {
      // Legacy path: one fillTool.execute per element, unchanged result shape.
      return this.runLegacyElements(elements, args);
    }

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      const tabId = tab.id;
      const frameId = typeof args.frameId === 'number' ? args.frameId : undefined;
      const results: Array<Record<string, unknown>> = [];
      let failed = 0;

      // In normal mode the legacy elements keep their exact old code path.
      // In probe/dryRun they are folded into the batch as read-only targets.
      const legacyElements = probe || dryRun ? [] : elements;
      if (legacyElements.length > 0) {
        const legacy = await this.runLegacyElements(legacyElements, args);
        const parsed = readResultText(legacy);
        if (Array.isArray(parsed?.results)) {
          for (const item of parsed.results) results.push(item);
        }
        failed += Number(parsed?.failed) || 0;
        if (args.stopOnError && failed > 0) {
          return this.formatBatchResponse(results, failed, probe || dryRun);
        }
      }

      const targets: FillFormBatchTarget[] = [];
      const indexOffset = results.length;
      let nextIndex = indexOffset;

      if (probe || dryRun) {
        for (const element of elements) {
          targets.push({
            kind: 'element',
            index: nextIndex++,
            selector: element.selector,
            selectorType: element.selectorType,
            ref: element.ref,
            value: element.value,
          });
        }
      }
      for (const field of fields) {
        targets.push({
          kind: 'field',
          index: nextIndex++,
          label: field.label,
          name: field.name,
          selector: field.selector,
          selectorType: field.selectorType,
          ref: field.ref,
          value: field.value,
          action: field.action,
        });
      }
      for (const [key, value] of fillJsonEntries) {
        targets.push({ kind: 'fillJson', index: nextIndex++, key, value });
      }

      if (targets.length === 0 && !args.advance) {
        return createErrorResponse(
          'No targets to fill. Provide elements, fields, fillJson, or advance.',
        );
      }

      await this.injectContentScript(
        tabId,
        ['inject-scripts/fill-helper.js'],
        false,
        'ISOLATED',
        false,
        frameId === undefined ? undefined : [frameId],
      );

      const response = await this.sendMessageToTab(
        tabId,
        {
          action: TOOL_MESSAGE_TYPES.FILL_FORM_BATCH,
          mode: probe ? 'probe' : dryRun ? 'dryRun' : 'fill',
          stopOnError: args.stopOnError === true,
          targets,
          advance: args.advance,
        },
        frameId ?? 0,
      );

      if (!response || response.ok !== true) {
        return createErrorResponse(
          `Fill form failed: ${response?.error || 'unexpected page helper response'}`,
        );
      }

      const batchResults = Array.isArray(response.results) ? response.results : [];
      for (const item of batchResults) {
        results.push(item);
        if (!item?.success) failed += 1;
      }

      return this.formatBatchResponse(results, failed, probe || dryRun);
    } catch (error) {
      return createErrorResponse(
        `Error filling form: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private formatBatchResponse(
    results: Array<Record<string, unknown>>,
    failed: number,
    readOnly: boolean,
  ): ToolResult {
    const filled = readOnly ? 0 : results.length - failed;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: failed === 0,
            filled,
            failed,
            results,
          }),
        },
      ],
      isError: false,
    };
  }

  private async runLegacyElements(
    elements: FillFormElement[],
    args: FillFormParams,
  ): Promise<ToolResult> {
    const results: Array<Record<string, unknown>> = [];
    let failed = 0;

    for (let index = 0; index < elements.length; index++) {
      const element = elements[index];
      if (!element || element.value === undefined || element.value === null) {
        failed += 1;
        results.push({ index, success: false, error: 'value is required', element });
        if (args.stopOnError) break;
        continue;
      }
      if (!element.selector && !element.ref) {
        failed += 1;
        results.push({ index, success: false, error: 'selector or ref is required', element });
        if (args.stopOnError) break;
        continue;
      }

      const res = await fillTool.execute({
        selector: element.selector,
        selectorType: element.selectorType,
        ref: element.ref,
        value: element.value,
        frameId: args.frameId,
        tabId: args.tabId,
        windowId: args.windowId,
      });
      const parsed: any = readResultText(res);
      const ok = !res.isError;
      if (!ok) failed += 1;
      results.push({
        index,
        success: ok,
        selector: element.selector,
        ref: element.ref,
        ...(ok
          ? { message: parsed?.message, elementInfo: parsed?.elementInfo }
          : { error: parsed }),
      });
      if (!ok && args.stopOnError) break;
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: failed === 0,
            filled: results.length - failed,
            failed,
            results,
          }),
        },
      ],
      isError: false,
    };
  }
}

export const fillFormTool = new FillFormTool();
