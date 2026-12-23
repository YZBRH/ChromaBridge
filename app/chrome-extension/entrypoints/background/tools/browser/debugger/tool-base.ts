import { ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../../base-browser';

export function jsonResult(payload: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: false,
  };
}

export abstract class DebuggerToolBase extends BaseBrowserToolExecutor {
  protected async resolveTabId(args: any): Promise<number> {
    if (args?.tabId !== undefined) {
      const tabId = args.tabId;
      if (
        typeof tabId !== 'number' ||
        !Number.isFinite(tabId) ||
        !Number.isInteger(tabId) ||
        tabId <= 0
      ) {
        throw new Error('tabId must be a positive integer');
      }
      return tabId;
    }
    const tab = await this.getActiveTabOrThrowInWindow(args?.windowId);
    if (!tab.id) throw new Error('No active tab found');
    return tab.id;
  }
}
