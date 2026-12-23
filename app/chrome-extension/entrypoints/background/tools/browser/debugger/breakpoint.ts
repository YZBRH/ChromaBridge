import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import { debuggerHub } from './state';
import { jsonResult, DebuggerToolBase } from './tool-base';

interface BreakpointParams {
  action: 'add' | 'remove' | 'list';
  tabId?: number;
  type?: string;
  breakpointId?: string | string[];
  all?: boolean;
  url?: string;
  urlRegex?: string;
  scriptId?: string;
  text?: string;
  lineNumber?: number;
  columnNumber?: number;
  condition?: string;
  nodeId?: number;
  selector?: string;
  mutationType?: string;
  domType?: string;
  eventName?: string;
  targetName?: string;
  state?: string;
  exceptionState?: string;
  expression?: string;
  functionDeclaration?: string;
}

class DebuggerBreakpointTool extends DebuggerToolBase {
  name = TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT as any;

  async execute(args: BreakpointParams): Promise<ToolResult> {
    const action = args?.action;
    if (action !== 'add' && action !== 'remove' && action !== 'list') {
      return createErrorResponse('action must be one of: add, remove, list');
    }
    try {
      const tabId = await this.resolveTabId(args);
      if (action === 'list') {
        return jsonResult({ success: true, ...debuggerHub.listBreakpoints(tabId) });
      }
      if (action === 'remove') {
        const breakpointId = args?.breakpointId ?? (args as any)?.breakpointIds;
        const result = await debuggerHub.removeBreakpoints(tabId, {
          breakpointId,
          type: args?.type,
          all: args?.all === true,
        });
        return jsonResult(result);
      }
      const record = await debuggerHub.addBreakpoint(tabId, args);
      return jsonResult({
        success: true,
        tabId,
        breakpointId: record.breakpointId,
        breakpointIds: [record.breakpointId],
        breakpoint: { ...record, type: record.kind },
      });
    } catch (error: any) {
      return createErrorResponse(`Debugger breakpoint failed: ${error?.message || String(error)}`);
    }
  }
}

export const debuggerBreakpointTool = new DebuggerBreakpointTool();
