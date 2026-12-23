import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import { debuggerHub } from './state';
import { jsonResult, DebuggerToolBase } from './tool-base';

type InspectAction = 'frames' | 'scopes' | 'scope_props' | 'evaluate';

interface InspectParams {
  action: InspectAction;
  tabId?: number;
  callFrameId?: string;
  frameIndex?: number;
  scopeIndex?: number;
  objectId?: string;
  expression?: string;
  returnByValue?: boolean;
  awaitPromise?: boolean;
  throwOnSideEffect?: boolean;
  silent?: boolean;
  generatePreview?: boolean;
  includeCommandLineAPI?: boolean;
  objectGroup?: string;
  ownProperties?: boolean;
  offset?: number;
  limit?: number;
}

class DebuggerInspectTool extends DebuggerToolBase {
  name = TOOL_NAMES.BROWSER.DEBUGGER_INSPECT as any;

  async execute(args: InspectParams): Promise<ToolResult> {
    const action = args?.action;
    if (
      action !== 'frames' &&
      action !== 'scopes' &&
      action !== 'scope_props' &&
      action !== 'evaluate'
    ) {
      return createErrorResponse('action must be one of: frames, scopes, scope_props, evaluate');
    }
    try {
      const tabId = await this.resolveTabId(args);
      switch (action) {
        case 'frames':
          return jsonResult({
            success: true,
            ...debuggerHub.inspectFrames(tabId, {
              limit: args?.limit,
              offset: args?.offset,
            }),
          });
        case 'scopes':
          return jsonResult({
            success: true,
            ...debuggerHub.inspectScopes(tabId, {
              callFrameId: args?.callFrameId,
              frameIndex: args?.frameIndex,
            }),
          });
        case 'scope_props':
          return jsonResult({
            success: true,
            ...(await debuggerHub.inspectScopeProps(tabId, {
              objectId: args?.objectId,
              callFrameId: args?.callFrameId,
              frameIndex: args?.frameIndex,
              scopeIndex: args?.scopeIndex,
              ownProperties: args?.ownProperties,
              offset: args?.offset,
              limit: args?.limit,
            })),
          });
        case 'evaluate': {
          if (typeof args?.expression !== 'string' || !args.expression.trim()) {
            return createErrorResponse('expression is required for action=evaluate');
          }
          return jsonResult({
            success: true,
            ...(await debuggerHub.evaluateOnCallFrame(tabId, {
              expression: args.expression,
              callFrameId: args?.callFrameId,
              frameIndex: args?.frameIndex,
              returnByValue: args?.returnByValue,
              awaitPromise: args?.awaitPromise,
              throwOnSideEffect: args?.throwOnSideEffect,
              silent: args?.silent,
              generatePreview: args?.generatePreview,
              includeCommandLineAPI: args?.includeCommandLineAPI,
              objectGroup: args?.objectGroup,
            })),
          });
        }
        default:
          return createErrorResponse(`Unsupported action: ${String(action)}`);
      }
    } catch (error: any) {
      return createErrorResponse(`Debugger inspect failed: ${error?.message || String(error)}`);
    }
  }
}

export const debuggerInspectTool = new DebuggerInspectTool();
