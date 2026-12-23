import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import { debuggerHub } from './state';
import { jsonResult, DebuggerToolBase } from './tool-base';

type ScriptAction = 'list' | 'search' | 'get';

interface ScriptParams {
  action: ScriptAction;
  tabId?: number;
  urlContains?: string;
  regex?: boolean;
  scriptId?: string;
  url?: string;
  query?: string;
  literal?: boolean;
  ignoreCase?: boolean;
  urlRegex?: boolean;
  offset?: number;
  limit?: number;
  maxMatches?: number;
  maxBytes?: number;
}

class DebuggerScriptTool extends DebuggerToolBase {
  name = TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT as any;

  async execute(args: ScriptParams): Promise<ToolResult> {
    const action = args?.action;
    if (action !== 'list' && action !== 'search' && action !== 'get') {
      return createErrorResponse('action must be one of: list, search, get');
    }
    try {
      const tabId = await this.resolveTabId(args);
      if (action === 'list') {
        const result = await debuggerHub.listScripts(tabId, {
          urlContains: args?.urlContains,
          regex: args?.regex,
          offset: args?.offset,
          limit: args?.limit,
        });
        return jsonResult({ success: true, ...result });
      }
      if (action === 'search') {
        if (typeof args?.query !== 'string' || !args.query) {
          return createErrorResponse('query is required for action=search');
        }
        const result = await debuggerHub.searchScripts(tabId, {
          query: args.query,
          literal: args?.literal,
          ignoreCase: args?.ignoreCase,
          scriptId: args?.scriptId,
          urlContains: args?.urlContains,
          urlRegex: args?.urlRegex,
          offset: args?.offset,
          limit: args?.limit,
          maxMatches: args?.maxMatches,
        });
        return jsonResult({ success: true, tabId, ...result });
      }
      if (!args?.scriptId && !args?.url) {
        return createErrorResponse('scriptId or url is required for action=get');
      }
      const result = await debuggerHub.getScript(tabId, {
        scriptId: args?.scriptId,
        url: args?.url,
        offset: args?.offset,
        maxBytes: args?.maxBytes,
      });
      return jsonResult({ success: true, ...result });
    } catch (error: any) {
      return createErrorResponse(`Debugger script failed: ${error?.message || String(error)}`);
    }
  }
}

export const debuggerScriptTool = new DebuggerScriptTool();
