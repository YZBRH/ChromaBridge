import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

const DEFAULT_WINDOW_TAB_LIMIT = 100;
const MAX_WINDOW_TAB_LIMIT = 5000;
const MAX_URL_CHARS = 2048;
const MAX_TITLE_CHARS = 300;

interface WindowToolParams {
  /** Maximum tabs to return across all windows (default 100). */
  limit?: number;
  /** Include tab titles (default true). */
  includeTitles?: boolean;
  /** Return full URLs/titles without character caps (default false). */
  full?: boolean;
}

function clampLimit(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_WINDOW_TAB_LIMIT;
  return Math.max(1, Math.min(MAX_WINDOW_TAB_LIMIT, Math.floor(n)));
}

function capText(value: string, maxChars: number): { text: string; truncated: boolean } {
  if (value.length <= maxChars) return { text: value, truncated: false };
  return { text: value.slice(0, maxChars), truncated: true };
}

class WindowTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.GET_WINDOWS_AND_TABS;

  async execute(args?: WindowToolParams): Promise<ToolResult> {
    try {
      const limit = clampLimit(args?.limit);
      const includeTitles = args?.includeTitles !== false;
      const full = args?.full === true;

      const windows = await chrome.windows.getAll({ populate: true });
      let totalTabCount = 0;
      let returnedTabCount = 0;
      let truncated = false;

      const structuredWindows = windows.map((window) => {
        const tabs: Array<Record<string, unknown>> = [];

        for (const tab of window.tabs || []) {
          totalTabCount += 1;
          if (returnedTabCount >= limit) {
            truncated = true;
            continue;
          }
          returnedTabCount += 1;

          const rawUrl = tab.url || '';
          const url = full ? { text: rawUrl, truncated: false } : capText(rawUrl, MAX_URL_CHARS);
          const entry: Record<string, unknown> = {
            tabId: tab.id || 0,
            url: url.text,
            active: tab.active || false,
          };
          if (url.truncated) entry.urlTruncated = true;

          if (includeTitles) {
            const title = full
              ? { text: tab.title || '', truncated: false }
              : capText(tab.title || '', MAX_TITLE_CHARS);
            entry.title = title.text;
            if (title.truncated) entry.titleTruncated = true;
          }

          tabs.push(entry);
        }

        return {
          windowId: window.id || 0,
          tabs,
        };
      });

      const result = {
        windowCount: windows.length,
        tabCount: totalTabCount,
        returnedTabCount,
        truncated,
        windows: structuredWindows,
      };

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in WindowTool.execute:', error);
      return createErrorResponse(
        `Error getting windows and tabs information: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const windowTool = new WindowTool();
