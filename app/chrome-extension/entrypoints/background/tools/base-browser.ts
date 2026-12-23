import { ToolExecutor } from '@/common/tool-handler';
import type { ToolResult } from '@/common/tool-handler';
import { ERROR_MESSAGES } from '@/common/constants';
import { applyFocus } from '../focus-policy';

const PING_TIMEOUT_MS = 300;
const SEND_MESSAGE_DEFAULT_TIMEOUT_MS = 30_000;
const SEND_MESSAGE_TIMEOUT_MARGIN_MS = 5_000;
const SEND_MESSAGE_MAX_TIMEOUT_MS = 130_000;

/**
 * Content-script helpers answer a fixed ping action, which does not always
 * match the tool name that injects them (e.g. chrome_get_web_content injects
 * web-fetcher-helper.js, whose ping is chrome_web_fetcher_ping). Keying the
 * probe by helper file lets injectContentScript skip re-injection without
 * waiting for a 300ms ping timeout on every call.
 */
const HELPER_PING_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  'inject-scripts/accessibility-tree-helper.js': ['chrome_read_page_ping'],
  'inject-scripts/click-helper.js': ['chrome_click_element_ping'],
  'inject-scripts/fill-helper.js': ['chrome_fill_or_select_ping', 'chrome_fill_form_ping'],
  'inject-scripts/keyboard-helper.js': ['chrome_keyboard_ping'],
  'inject-scripts/wait-helper.js': ['wait_helper_ping'],
  'inject-scripts/web-fetcher-helper.js': ['chrome_web_fetcher_ping', 'search_tabs_content_ping'],
  'inject-scripts/interactive-elements-helper.js': ['chrome_get_interactive_elements_ping'],
  'inject-scripts/network-helper.js': ['chrome_network_request_ping'],
  'inject-scripts/screenshot-helper.js': ['chrome_screenshot_ping'],
  'inject-scripts/element-picker.js': ['chrome_request_element_selection_ping'],
  'inject-scripts/dom-observer.js': ['dom_observer_ping'],
  'inject-scripts/recorder.js': ['rr_recorder_ping'],
  'inject-scripts/web-editor.js': ['web_editor_ping', 'web_editor_ping_v2'],
  'inject-scripts/element-marker.js': ['element_marker_ping'],
};

/** Each file maps to a list of ping aliases; any matching pong counts. */
function pingActionGroupsForFiles(files: string[], fallbackToolName: string): string[][] {
  const groups: string[][] = [];
  for (const file of files) {
    const mapped = HELPER_PING_ACTIONS[file];
    groups.push(mapped && mapped.length > 0 ? Array.from(mapped) : [`${fallbackToolName}_ping`]);
  }
  return groups;
}

function resolveSendMessageTimeoutMs(message: any): number {
  const messageTimeout = Number(message?.timeout);
  if (Number.isFinite(messageTimeout) && messageTimeout > 0) {
    return Math.min(
      SEND_MESSAGE_MAX_TIMEOUT_MS,
      Math.max(SEND_MESSAGE_DEFAULT_TIMEOUT_MS, messageTimeout + SEND_MESSAGE_TIMEOUT_MARGIN_MS),
    );
  }
  return SEND_MESSAGE_DEFAULT_TIMEOUT_MS;
}

/**
 * Base class for browser tool executors
 */
export abstract class BaseBrowserToolExecutor implements ToolExecutor {
  abstract name: string;
  abstract execute(args: any): Promise<ToolResult>;

  /**
   * Inject content script into tab
   */
  protected async injectContentScript(
    tabId: number,
    files: string[],
    injectImmediately = false,
    world: 'MAIN' | 'ISOLATED' = 'ISOLATED',
    allFrames: boolean = false,
    frameIds?: number[],
  ): Promise<void> {
    console.log(`Injecting ${files.join(', ')} into tab ${tabId}`);

    // check if script is already injected
    const pingGroups = pingActionGroupsForFiles(files, this.name);
    const pingFrameId = frameIds?.[0];
    let allActive = pingGroups.length > 0;
    for (const pingActions of pingGroups) {
      let matchedAction: string | null = null;
      let lastError: string | null = null;
      for (const pingAction of pingActions) {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const response = await Promise.race([
            typeof pingFrameId === 'number'
              ? chrome.tabs.sendMessage(tabId, { action: pingAction }, { frameId: pingFrameId })
              : chrome.tabs.sendMessage(tabId, { action: pingAction }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error(`${pingAction} ping to tab ${tabId} timed out`)),
                PING_TIMEOUT_MS,
              );
            }),
          ]).finally(() => {
            if (timer) clearTimeout(timer);
          });

          if (response && response.status === 'pong') {
            matchedAction = pingAction;
            break;
          }
          console.warn(
            `Unexpected ping response for action '${pingAction}' in tab ${tabId}:`,
            response,
          );
          lastError = `unexpected ping response for action '${pingAction}'`;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          lastError = `ping failed for action '${pingAction}': ${message}`;
        }
      }
      if (!matchedAction) {
        if (lastError) {
          console.error(`ping content script '${files.join(', ')}' failed: ${lastError}`);
        }
        allActive = false;
        break;
      }
    }
    if (allActive) {
      console.log(
        `pong received for '${files.join(', ')}' in tab ${tabId}. Assuming script is active.`,
      );
      return;
    }

    try {
      const target: { tabId: number; allFrames?: boolean; frameIds?: number[] } = { tabId };
      if (frameIds && frameIds.length > 0) {
        target.frameIds = frameIds;
      } else if (allFrames) {
        target.allFrames = true;
      }
      await chrome.scripting.executeScript({
        target,
        files,
        injectImmediately,
        world,
      } as any);
      console.log(`'${files.join(', ')}' injection successful for tab ${tabId}`);
    } catch (injectionError) {
      const errorMessage =
        injectionError instanceof Error ? injectionError.message : String(injectionError);
      console.error(
        `Content script '${files.join(', ')}' injection failed for tab ${tabId}: ${errorMessage}`,
      );
      throw new Error(
        `${ERROR_MESSAGES.TOOL_EXECUTION_FAILED}: Failed to inject content script in tab ${tabId}: ${errorMessage}`,
      );
    }
  }

  /**
   * Send message to tab
   */
  protected async sendMessageToTab(tabId: number, message: any, frameId?: number): Promise<any> {
    const action = typeof message?.action === 'string' ? message.action : 'unknown';
    const timeoutMs = resolveSendMessageTimeoutMs(message);
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const response = await Promise.race([
        typeof frameId === 'number'
          ? chrome.tabs.sendMessage(tabId, message, { frameId })
          : chrome.tabs.sendMessage(tabId, message),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Message to tab ${tabId} timed out after ${timeoutMs}ms ` +
                    `(action=${action}, stage=send_message_to_content_script` +
                    `${typeof frameId === 'number' ? `, frameId=${frameId}` : ''})`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (response && response.error) {
        throw new Error(String(response.error));
      }

      return response;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `Error sending message to tab ${tabId} for action ${action} ` +
          `(stage=send_message_to_content_script): ${errorMessage}`,
      );

      if (error instanceof Error) {
        throw error;
      }
      throw new Error(errorMessage);
    }
  }

  /**
   * Resolve an explicitly requested tab.
   *
   * An explicit numeric tabId is a hard requirement: when the tab does not
   * exist this throws TAB_NOT_FOUND instead of silently falling back to the
   * active tab. Callers may only fall back when tabId is undefined, hence the
   * `null` return value in that case.
   */
  protected async tryGetTab(tabId?: number): Promise<chrome.tabs.Tab | null> {
    if (typeof tabId !== 'number') return null;
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw new Error(`${ERROR_MESSAGES.TAB_NOT_FOUND}: ${tabId}`);
    }
  }

  /**
   * Validate an optional tabId argument. Omitted means "use the active tab";
   * any provided value must be a concrete non-negative integer. Invalid values
   * (null, strings, NaN, ...) are rejected rather than silently falling back
   * to the active tab.
   */
  protected parseOptionalTabId(value: unknown): number | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error('tabId must be a non-negative integer');
    }
    return value;
  }

  /**
   * Get the active tab in the current window. Throws when not found.
   */
  protected async getActiveTabOrThrow(): Promise<chrome.tabs.Tab> {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active || !active.id) throw new Error('Active tab not found');
    return active;
  }

  /**
   * Focus/activate the tab only when the focus policy allows it.
   * Silent mode (default) leaves the user's active tab and window untouched.
   */
  protected async ensureFocus(
    tab: chrome.tabs.Tab,
    options: { activate?: boolean; focusWindow?: boolean; takeover?: boolean } = {},
  ): Promise<boolean> {
    return applyFocus(tab, {
      activate: options.activate === true,
      focusWindow: options.focusWindow === true,
      takeover: options.takeover,
      reason: 'ensureFocus',
    });
  }

  /**
   * Get the active tab. When windowId provided, search within that window; otherwise currentWindow.
   */
  protected async getActiveTabInWindow(windowId?: number): Promise<chrome.tabs.Tab | null> {
    if (typeof windowId === 'number') {
      const tabs = await chrome.tabs.query({ active: true, windowId });
      return tabs && tabs[0] ? tabs[0] : null;
    }
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  }

  /**
   * Same as getActiveTabInWindow, but throws if not found.
   */
  protected async getActiveTabOrThrowInWindow(windowId?: number): Promise<chrome.tabs.Tab> {
    const tab = await this.getActiveTabInWindow(windowId);
    if (!tab || !tab.id) throw new Error('Active tab not found');
    return tab;
  }
}
