import { createErrorResponse } from '@/common/tool-handler';
import { ERROR_MESSAGES } from '@/common/constants';
import { cdpSessionManager, CDPPagePausedError } from '@/utils/cdp-session-manager';
import * as browserTools from './browser';
import { flowRunTool, listPublishedFlowsTool } from './record-replay';

const tools = { ...browserTools, flowRunTool, listPublishedFlowsTool } as any;
const toolsMap = new Map(Object.values(tools).map((tool: any) => [tool.name, tool]));

/**
 * Tool call parameter interface
 */
export interface ToolCallParam {
  name: string;
  args: any;
}

/**
 * Tools that do not wait on the page's renderer main thread and therefore stay
 * callable while a tab is debugger-paused. Debugger tools are handled by prefix.
 */
const PAUSE_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'get_windows_and_tabs',
  'chrome_list_instances',
  'chrome_background_browser',
  'chrome_batch',
  'chrome_switch_tab',
  'chrome_close_tabs',
  'chrome_cookies',
  'chrome_storage',
  'chrome_history',
  'chrome_bookmark_search',
  'chrome_bookmark_add',
  'chrome_bookmark_delete',
  'chrome_http_rules',
  'chrome_proxy',
  'chrome_webrtc',
  'chrome_user_agent',
  'chrome_window',
]);

const DEBUGGER_TOOL_PREFIX = 'chrome_debugger_';

async function queryActiveTabForPauseGate(windowId?: number): Promise<number | undefined> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return undefined;
  const queries: chrome.tabs.QueryInfo[] = [];
  if (typeof windowId === 'number' && Number.isFinite(windowId)) {
    queries.push({ active: true, windowId });
  } else {
    // `currentWindow` can resolve to no tab in an MV3 service worker without a
    // focused window; fall back to the last-focused window and then any window
    //'s active tab before giving up.
    queries.push({ active: true, currentWindow: true });
    queries.push({ active: true, lastFocusedWindow: true });
    queries.push({ active: true });
  }
  for (const query of queries) {
    try {
      const tabs = await chrome.tabs.query(query);
      const active = (tabs || []).find(
        (tab) => typeof tab?.id === 'number' && Number.isFinite(tab.id),
      );
      if (active && typeof active.id === 'number') return active.id;
    } catch {
      // Try the next fallback query.
    }
  }
  return undefined;
}

async function resolvePauseGateTabId(args: any): Promise<number | undefined> {
  if (args && typeof args === 'object' && Object.prototype.hasOwnProperty.call(args, 'tabId')) {
    // A real numeric tabId is authoritative. null/undefined mean "active tab"
    // in most tools; other non-number values are ignored by tryGetTab and fall
    // back to the active tab too, so they must not bypass the gate.
    if (typeof args.tabId === 'number' && Number.isFinite(args.tabId)) return args.tabId;
  }
  const windowId =
    args && typeof args === 'object' && typeof args.windowId === 'number'
      ? args.windowId
      : undefined;
  return await queryActiveTabForPauseGate(windowId);
}

/**
 * Fast-fail renderer-dependent tools while their target tab is paused in the
 * debugger. Without this the content-script/executeScript path waits on the
 * paused renderer until the 120s MCP round-trip timeout expires.
 */
async function pauseGate(
  toolName: string,
  args: any,
): Promise<ReturnType<typeof createErrorResponse> | null> {
  if (toolName.startsWith(DEBUGGER_TOOL_PREFIX) || PAUSE_SAFE_TOOLS.has(toolName)) return null;
  let tabId = await resolvePauseGateTabId(args);
  if (tabId === undefined) {
    // Fail closed when the target cannot be resolved but some tab is paused:
    // using getPausedTabIds keeps parity with the pause registry.
    const pausedTabIds =
      typeof cdpSessionManager.getPausedTabIds === 'function'
        ? cdpSessionManager.getPausedTabIds()
        : [];
    if (pausedTabIds.length > 0) tabId = pausedTabIds[0];
  }
  if (tabId === undefined || !cdpSessionManager.isPaused(tabId)) return null;
  return createErrorResponse(new CDPPagePausedError(tabId, toolName).message);
}

/**
 * Handle tool execution
 */
export const handleCallTool = async (param: ToolCallParam) => {
  const tool = toolsMap.get(param.name);
  if (!tool) {
    return createErrorResponse(`Tool ${param.name} not found`);
  }

  try {
    const paused = await pauseGate(param.name, param.args);
    if (paused) return paused;
    return await tool.execute(param.args);
  } catch (error) {
    console.error(`Tool execution failed for ${param.name}:`, error);
    return createErrorResponse(
      error instanceof Error ? error.message : ERROR_MESSAGES.TOOL_EXECUTION_FAILED,
    );
  }
};
