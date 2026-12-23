import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import { debuggerHub, type DebuggerWaitResult } from './state';
import { jsonResult, DebuggerToolBase } from './tool-base';

type ControlAction =
  'status' | 'wait' | 'pause' | 'resume' | 'step_over' | 'step_into' | 'step_out' | 'stop';

interface ControlParams {
  action: ControlAction;
  tabId?: number;
  timeoutMs?: number;
}

function formatWaitResult(result: DebuggerWaitResult): Record<string, unknown> {
  if (!result.snapshot) return { ...result };
  const { snapshot, ...rest } = result;
  return {
    ...rest,
    reason: snapshot.reason,
    pausedAt: snapshot.pausedAt,
    hitBreakpoints: snapshot.hitBreakpoints,
    ...(snapshot.data !== undefined ? { data: snapshot.data } : {}),
    ...(snapshot.topFrame ? { topFrame: snapshot.topFrame } : {}),
    callFrames: snapshot.callFrames,
  };
}

class DebuggerControlTool extends DebuggerToolBase {
  name = TOOL_NAMES.BROWSER.DEBUGGER_CONTROL as any;

  async execute(args: ControlParams): Promise<ToolResult> {
    const action = args?.action;
    const actions: ControlAction[] = [
      'status',
      'wait',
      'pause',
      'resume',
      'step_over',
      'step_into',
      'step_out',
      'stop',
    ];
    if (!actions.includes(action)) {
      return createErrorResponse(`action must be one of: ${actions.join(', ')}`);
    }
    try {
      const tabId = await this.resolveTabId(args);
      switch (action) {
        case 'status':
          return jsonResult({ success: true, ...debuggerHub.status(tabId) });
        case 'wait': {
          const result = await debuggerHub.waitForPause(tabId, args?.timeoutMs);
          return jsonResult(formatWaitResult(result));
        }
        case 'pause':
          return jsonResult(await debuggerHub.pause(tabId));
        case 'resume':
        case 'step_over':
        case 'step_into':
        case 'step_out':
          return jsonResult(await debuggerHub.step(tabId, action));
        case 'stop':
          return jsonResult(await debuggerHub.stop(tabId));
        default:
          return createErrorResponse(`Unsupported action: ${String(action)}`);
      }
    } catch (error: any) {
      return createErrorResponse(`Debugger control failed: ${error?.message || String(error)}`);
    }
  }
}

export const debuggerControlTool = new DebuggerControlTool();
