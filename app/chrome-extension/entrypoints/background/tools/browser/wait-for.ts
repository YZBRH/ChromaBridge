import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

interface WaitForParams {
  selector?: string;
  text?: string;
  urlContains?: string;
  navigation?: boolean;
  timeoutMs?: number;
  intervalMs?: number;
  tabId?: number;
  windowId?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_INTERVAL_MS = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class WaitForTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.WAIT_FOR;

  async execute(args: WaitForParams): Promise<ToolResult> {
    const {
      selector,
      text,
      urlContains,
      navigation = false,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      intervalMs = DEFAULT_INTERVAL_MS,
      tabId,
      windowId,
    } = args || {};

    if (!selector && !text && !urlContains && !navigation) {
      return createErrorResponse(
        'Provide at least one condition: selector, text, urlContains or navigation:true',
      );
    }

    try {
      const explicit = await this.tryGetTab(tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(windowId));
      if (!tab.id) return createErrorResponse('Target tab has no ID');

      const targetTabId = tab.id;
      const startedAt = Date.now();
      const deadline = startedAt + Math.max(50, Math.min(timeoutMs, MAX_TIMEOUT_MS));
      const pollMs = Math.max(50, intervalMs);
      const lastState: {
        url?: string;
        status?: string;
        selectorFound?: boolean;
        textFound?: boolean;
      } = {};

      while (Date.now() < deadline) {
        const current = await chrome.tabs.get(targetTabId).catch(() => null);
        lastState.url = current?.url;
        lastState.status = current?.status;

        const urlOk =
          !urlContains || (typeof current?.url === 'string' && current.url.includes(urlContains));
        const navOk = !navigation || current?.status === 'complete';

        let domOk = !selector && !text;
        if (!domOk) {
          try {
            const [result] = await chrome.scripting.executeScript({
              target: { tabId: targetTabId },
              func: (sel: string | null, needle: string | null) => {
                let selectorFound = false;
                let textFound = false;
                if (sel) {
                  try {
                    selectorFound = document.querySelector(sel) !== null;
                  } catch {
                    selectorFound = false;
                  }
                }
                if (needle) {
                  textFound = (document.body?.innerText || '').includes(needle);
                }
                return { selectorFound, textFound };
              },
              args: [selector ?? null, text ?? null],
            });
            lastState.selectorFound = result?.result?.selectorFound;
            lastState.textFound = result?.result?.textFound;
            domOk =
              (!selector || lastState.selectorFound === true) &&
              (!text || lastState.textFound === true);
          } catch {
            domOk = false;
          }
        }

        if (urlOk && navOk && domOk) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  elapsedMs: Date.now() - startedAt,
                  tabId: targetTabId,
                  url: lastState.url,
                  status: lastState.status,
                }),
              },
            ],
            isError: false,
          };
        }

        await sleep(pollMs);
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: false,
              error: 'Timed out waiting for the condition',
              elapsedMs: Date.now() - startedAt,
              tabId: targetTabId,
              lastState,
            }),
          },
        ],
        isError: true,
      };
    } catch (error) {
      return createErrorResponse(
        `Wait failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const waitForTool = new WaitForTool();
