import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { networkCaptureStartTool, networkCaptureStopTool } from './network-capture-web-request';
import { networkDebuggerStartTool, networkDebuggerStopTool } from './network-capture-debugger';
import {
  buildCompletedCaptureToolResult,
  getCompletedCapture,
  getLatestAutoStoppedCapture,
  rememberCompletedCapture,
} from './network-capture-store';
import { base64ToText, textToBase64 } from '@/common/toolkit/http';
import {
  MAX_HAR_BYTES,
  INLINE_HAR_BYTES,
  WORKBENCH_HISTORY_KEY,
  WORKBENCH_HISTORY_LIMIT,
  harToWorkbenchHistory,
  networkRequestsToHar,
  parseHar,
  type WorkbenchHistoryEntryLike,
} from '@/common/toolkit/har';

type NetworkCaptureBackend = 'webRequest' | 'debugger';

interface NetworkCaptureToolParams {
  action: 'start' | 'stop' | 'export_har' | 'import_har';
  tabId?: number; // target tab for start / stored capture lookup
  needResponseBody?: boolean;
  url?: string;
  maxCaptureTime?: number;
  inactivityTimeout?: number;
  includeStatic?: boolean;
  /** Stop-time per-body cap in bytes (default 8192). 0 disables. */
  maxBodyBytes?: number;
  /** Stop-time total body cap in bytes (default 262144). 0 disables. */
  maxTotalBytes?: number;
  /** Keep bodies verbatim (no caps, no binary/base64 marker conversion). */
  fullBodies?: boolean;
  /** Debugger backend: capture WebSocket sessions and frames (default true). */
  includeWebSockets?: boolean;
  /** Per-frame retained text payload cap in bytes (default 2048). */
  maxFrameBytes?: number;
  /** Total retained WebSocket payload cap in bytes (default 262144). */
  maxTotalFrameBytes?: number;
  /** Keep full text/binary frames, still bounded by the total frame cap. */
  fullFrames?: boolean;
  /** Debugger backend: add WebSocket payload pattern/JSON-field analysis. */
  analyze_ws?: boolean;
  /** Payload substring or /regex/ filter for WS analysis. */
  ws_analysis_filter?: string;
  /** Max WS analysis pattern groups (default 20). */
  ws_analysis_limit?: number;
  /** import_har: inline HAR object (or JSON string). */
  har?: unknown;
  /** import_har: bridge-allowlisted path. */
  filePath?: string;
  /** import_har: HTTPS URL downloaded into bridge uploads first. */
  fileUrl?: string;
}

/**
 * Load the bridge file helper lazily. native-host imports the whole tool
 * registry, so a static import here creates an evaluation cycle:
 * tools -> browser tools -> network capture -> native host -> tools.
 */
async function callNativeFileOperation(
  payload: Record<string, unknown>,
  timeoutMs = 30000,
): Promise<any> {
  const { callNativeFileOperation: call } = await import('../../native-host');
  return call(payload, timeoutMs);
}

/**
 * Extract text content from ToolResult
 */
function getFirstText(result: ToolResult): string | undefined {
  const first = result.content?.[0];
  return first && first.type === 'text' ? first.text : undefined;
}

/**
 * Decorate JSON result with additional fields
 */
function decorateJsonResult(result: ToolResult, extra: Record<string, unknown>): ToolResult {
  const text = getFirstText(result);
  if (typeof text !== 'string') return result;

  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        ...result,
        content: [{ type: 'text', text: JSON.stringify({ ...parsed, ...extra }) }],
      };
    }
  } catch {
    // If the underlying tool didn't return JSON, keep it as-is
  }
  return result;
}

/**
 * Check if debugger-based capture is active
 */
function isDebuggerCaptureActive(): boolean {
  const captureData = (
    networkDebuggerStartTool as unknown as { captureData?: Map<number, unknown> }
  ).captureData;
  return captureData instanceof Map && captureData.size > 0;
}

/**
 * Check if webRequest-based capture is active
 */
function isWebRequestCaptureActive(): boolean {
  return networkCaptureStartTool.captureData.size > 0;
}

/**
 * Serialize start/stop operations.
 *
 * The active-backend check and the backend's own startup both await Chrome
 * APIs, so two concurrent `start` calls could each observe "nothing active" and
 * then activate different backends (webRequest + debugger). A module-level
 * promise chain makes the check-then-act sequence atomic: each operation only
 * begins after the previous one has fully settled.
 */
let captureOperationChain: Promise<unknown> = Promise.resolve();

function serializeCaptureOperation<T>(operation: () => Promise<T>): Promise<T> {
  const run = captureOperationChain.then(operation, operation);
  // Keep the chain alive after failures so one rejected operation does not
  // poison every later call.
  captureOperationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Unified Network Capture Tool
 *
 * Provides a single entry point for network capture, automatically selecting
 * the appropriate backend based on the `needResponseBody` parameter:
 * - needResponseBody=false (default): uses webRequest API (lightweight, no debugger conflict)
 * - needResponseBody=true: uses Debugger API (captures response body, may conflict with DevTools)
 */
class NetworkCaptureTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.NETWORK_CAPTURE;

  async execute(args: NetworkCaptureToolParams): Promise<ToolResult> {
    const action = args?.action;
    if (
      action !== 'start' &&
      action !== 'stop' &&
      action !== 'export_har' &&
      action !== 'import_har'
    ) {
      return createErrorResponse(
        'Parameter [action] is required and must be one of: start, stop, export_har, import_har',
      );
    }

    // HAR actions read/write captured data only; they do not touch a capture
    // backend, so they must not queue behind a long-running start/stop.
    if (action === 'export_har') return this.handleExportHar(args);
    if (action === 'import_har') return this.handleImportHar(args);

    // Read the active maps *inside* the serialized operation so the
    // check-then-act sequence cannot interleave with another start/stop.
    return serializeCaptureOperation(() =>
      action === 'start' ? this.handleStart(args) : this.handleStop(args),
    );
  }

  private async handleStart(args: NetworkCaptureToolParams): Promise<ToolResult> {
    // WebSocket frames/analysis only exist on the debugger backend. Any
    // WebSocket-specific option must not silently fall back to webRequest.
    const wantsWebSocketFeatures =
      args?.includeWebSockets === true ||
      args?.analyze_ws === true ||
      args?.fullFrames === true ||
      args?.ws_analysis_filter !== undefined ||
      args?.ws_analysis_limit !== undefined ||
      args?.maxFrameBytes !== undefined ||
      args?.maxTotalFrameBytes !== undefined;
    const wantDebugger = args?.needResponseBody === true || wantsWebSocketFeatures;
    const debuggerActive = isDebuggerCaptureActive();
    const webActive = isWebRequestCaptureActive();

    // Prevent any capture conflict (cross-mode or same-mode)
    if (debuggerActive || webActive) {
      const activeMode = debuggerActive ? 'debugger' : 'webRequest';
      return createErrorResponse(
        `Network capture is already active in ${activeMode} mode. Stop it before starting a new capture.`,
      );
    }

    const delegate = wantDebugger ? networkDebuggerStartTool : networkCaptureStartTool;
    const backend: NetworkCaptureBackend = wantDebugger ? 'debugger' : 'webRequest';

    const delegateArgs: any = {
      url: args.url,
      tabId: args.tabId,
      maxCaptureTime: args.maxCaptureTime,
      inactivityTimeout: args.inactivityTimeout,
      includeStatic: args.includeStatic,
      maxBodyBytes: args.maxBodyBytes,
      maxTotalBytes: args.maxTotalBytes,
      fullBodies: args.fullBodies,
      includeWebSockets: args.includeWebSockets,
      maxFrameBytes: args.maxFrameBytes,
      maxTotalFrameBytes: args.maxTotalFrameBytes,
      fullFrames: args.fullFrames,
      analyze_ws: args.analyze_ws,
      ws_analysis_filter: args.ws_analysis_filter,
      ws_analysis_limit: args.ws_analysis_limit,
    };
    const result = await delegate.execute(delegateArgs);

    // Re-check both maps after the await. Serialization above should make a
    // dual-active state impossible, but a direct backend call (or a future
    // caller bypassing this tool) could still race us. Roll back the backend we
    // just started rather than leaving two captures active at once.
    if (isDebuggerCaptureActive() && isWebRequestCaptureActive()) {
      try {
        if (backend === 'debugger') {
          await networkDebuggerStopTool.execute({});
        } else {
          await networkCaptureStopTool.execute({});
        }
      } catch (error) {
        console.warn('NetworkCaptureTool: failed to roll back conflicting capture backend:', error);
      }
      return createErrorResponse(
        'Network capture conflict detected: both capture backends became active. ' +
          'The newly started capture was rolled back. Stop any existing capture and retry.',
      );
    }

    return decorateJsonResult(result, {
      backend,
      needResponseBody: wantDebugger,
      ...(wantsWebSocketFeatures && !args?.needResponseBody
        ? { websocketOptionsSelectedDebugger: true }
        : {}),
    });
  }

  private async handleStop(args: NetworkCaptureToolParams): Promise<ToolResult> {
    const debuggerActive = isDebuggerCaptureActive();
    const webActive = isWebRequestCaptureActive();

    // Determine which backend to stop
    let backendToStop: NetworkCaptureBackend | null = null;

    // If user explicitly specified needResponseBody, try to stop that specific backend
    if (args?.needResponseBody === true) {
      backendToStop = debuggerActive ? 'debugger' : null;
    } else if (args?.needResponseBody === false) {
      backendToStop = webActive ? 'webRequest' : null;
    }

    // If no explicit preference or the specified backend isn't active, auto-detect
    if (!backendToStop) {
      if (debuggerActive) {
        backendToStop = 'debugger';
      } else if (webActive) {
        backendToStop = 'webRequest';
      }
    }

    if (!backendToStop) {
      // Auto-stop (max time/inactivity) stores the completed capture; return it
      // instead of failing with "No active captures".
      const completed = getLatestAutoStoppedCapture(args?.tabId);
      if (completed) {
        return decorateJsonResult(buildCompletedCaptureToolResult(completed), {
          backend: completed.backend ?? 'webRequest',
          needResponseBody: completed.backend === 'debugger',
          alreadyStopped: true,
        });
      }
      return createErrorResponse(
        'No active network captures found in any tab. If a capture was started earlier, the ' +
          "extension's service worker may have restarted (which drops in-memory capture state); " +
          'start a new capture and stop it in the same session.',
      );
    }

    const delegateStop =
      backendToStop === 'debugger' ? networkDebuggerStopTool : networkCaptureStopTool;
    const result = await delegateStop.execute({
      maxBodyBytes: args?.maxBodyBytes,
      maxTotalBytes: args?.maxTotalBytes,
      fullBodies: args?.fullBodies,
      includeWebSockets: args?.includeWebSockets,
      maxFrameBytes: args?.maxFrameBytes,
      maxTotalFrameBytes: args?.maxTotalFrameBytes,
      fullFrames: args?.fullFrames,
      analyze_ws: args?.analyze_ws,
      ws_analysis_filter: args?.ws_analysis_filter,
      ws_analysis_limit: args?.ws_analysis_limit,
      tabId: args?.tabId,
    } as any);

    if (!result.isError) this.rememberCapture(result, backendToStop);

    const wsOptionsRequested =
      args?.includeWebSockets === true ||
      args?.analyze_ws === true ||
      args?.fullFrames === true ||
      args?.ws_analysis_filter !== undefined ||
      args?.ws_analysis_limit !== undefined ||
      args?.maxFrameBytes !== undefined ||
      args?.maxTotalFrameBytes !== undefined;
    const extra: Record<string, unknown> = {
      backend: backendToStop,
      needResponseBody: backendToStop === 'debugger',
    };
    if (backendToStop === 'webRequest' && !result.isError && wsOptionsRequested) {
      extra.warnings = [
        'WebSocket frame options (analyze_ws/fullFrames/ws_analysis_*/maxFrame*) require the ' +
          'debugger backend; this webRequest capture could not capture or analyze frames. ' +
          'Pass needResponseBody:true or one of those options at action="start".',
      ];
    }
    return decorateJsonResult(result, extra);
  }

  /** Remember the last stopped capture so export_har can run as a separate call. */
  private rememberCapture(result: ToolResult, backend: NetworkCaptureBackend): void {
    const text = getFirstText(result);
    if (typeof text !== 'string') return;
    try {
      const parsed = JSON.parse(text);
      const tabId = Number(parsed?.tabId);
      if (!Number.isFinite(tabId)) return;
      rememberCompletedCapture(tabId, parsed, {
        backend,
        stoppedBy: parsed?.stoppedBy,
        autoStopped: parsed?.autoStopped === true,
      });
    } catch {
      // A non-JSON stop result cannot be exported; leave the previous capture.
    }
  }

  private async handleExportHar(args: NetworkCaptureToolParams): Promise<ToolResult> {
    const requestedTab = Number.isFinite(args?.tabId) ? Number(args.tabId) : undefined;
    const capture = getCompletedCapture(requestedTab);
    if (!capture) {
      return createErrorResponse(
        requestedTab !== undefined
          ? `No stored capture for tab ${requestedTab}. Run action="start" then action="stop" first ` +
              'in the same service-worker lifetime.'
          : 'No stored capture. Run action="start" then action="stop" first in the same ' +
              'service-worker lifetime.',
      );
    }

    const built = networkRequestsToHar(capture.requests, {
      commonRequestHeaders: capture.commonRequestHeaders,
      commonResponseHeaders: capture.commonResponseHeaders,
      captureStartTime: capture.captureStartTime,
      captureEndTime: capture.captureEndTime,
      tabUrl: capture.tabUrl,
      tabTitle: capture.tabTitle,
      maxBytes: MAX_HAR_BYTES,
    });
    const json = JSON.stringify(built.har);
    const bytes = new TextEncoder().encode(json).length;

    if (bytes <= INLINE_HAR_BYTES) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              tabId: capture.tabId,
              entries: built.entries,
              bytes,
              inline: true,
              warnings: built.warnings,
              stoppedBy: capture.stoppedBy,
              autoStopped: capture.autoStopped,
              har: built.har,
            }),
          },
        ],
        isError: false,
      };
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `network-capture-tab${capture.tabId}-${timestamp}.har`;
    const payload = await callNativeFileOperation(
      {
        action: 'prepareFile',
        base64Data: textToBase64(json),
        fileName,
      },
      60000,
    );
    if (!payload?.success || !payload?.filePath) {
      return createErrorResponse(
        `HAR is ${bytes} bytes (over the ${INLINE_HAR_BYTES} byte inline limit) and could not be ` +
          `staged in the bridge uploads directory: ${payload?.error || 'bridge unavailable'}`,
      );
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            tabId: capture.tabId,
            entries: built.entries,
            bytes,
            inline: false,
            filePath: payload.filePath,
            fileName,
            warnings: built.warnings,
            stoppedBy: capture.stoppedBy,
            autoStopped: capture.autoStopped,
            note: 'HAR written to the bridge uploads directory; fetch it with filePath.',
          }),
        },
      ],
      isError: false,
    };
  }

  private async handleImportHar(args: NetworkCaptureToolParams): Promise<ToolResult> {
    let text = '';
    let sourceLabel = '';
    let downloadedPath: string | undefined;

    try {
      if (typeof args?.har === 'string') {
        text = args.har;
        sourceLabel = 'inline string';
      } else if (args?.har && typeof args.har === 'object') {
        text = JSON.stringify(args.har);
        sourceLabel = 'inline object';
      } else if (args?.filePath) {
        const payload = await callNativeFileOperation(
          { action: 'readBase64File', filePath: args.filePath, maxBytes: MAX_HAR_BYTES },
          60000,
        );
        if (!payload?.success || typeof payload?.base64Data !== 'string') {
          return createErrorResponse(
            `Failed to read HAR file: ${payload?.error || 'bridge unavailable'}`,
          );
        }
        if (Number(payload.size) > MAX_HAR_BYTES) {
          return createErrorResponse(
            `HAR file is ${payload.size} bytes, over the ${MAX_HAR_BYTES} byte limit.`,
          );
        }
        text = base64ToText(payload.base64Data);
        sourceLabel = payload.fileName || args.filePath;
      } else if (args?.fileUrl) {
        const prepared = await callNativeFileOperation(
          { action: 'prepareFile', fileUrl: args.fileUrl },
          60000,
        );
        if (!prepared?.success || !prepared?.filePath) {
          return createErrorResponse(
            `Failed to download HAR: ${prepared?.error || 'bridge unavailable'}`,
          );
        }
        downloadedPath = prepared.filePath;
        if (Number(prepared.size) > MAX_HAR_BYTES) {
          return createErrorResponse(
            `HAR file is ${prepared.size} bytes, over the ${MAX_HAR_BYTES} byte limit.`,
          );
        }
        const payload = await callNativeFileOperation(
          { action: 'readBase64File', filePath: prepared.filePath, maxBytes: MAX_HAR_BYTES },
          60000,
        );
        if (!payload?.success || typeof payload?.base64Data !== 'string') {
          return createErrorResponse(
            `Failed to read downloaded HAR: ${payload?.error || 'bridge unavailable'}`,
          );
        }
        text = base64ToText(payload.base64Data);
        sourceLabel = payload.fileName || args.fileUrl;
      } else {
        return createErrorResponse(
          'import_har requires one of: har (inline HAR object), filePath, or fileUrl.',
        );
      }

      if (new TextEncoder().encode(text).length > MAX_HAR_BYTES) {
        return createErrorResponse(`HAR exceeds the ${MAX_HAR_BYTES} byte limit.`);
      }

      const parsed = parseHar(text);
      const imported = harToWorkbenchHistory(parsed, WORKBENCH_HISTORY_LIMIT);
      const existing = await this.readWorkbenchHistory();
      const merged = [...imported, ...existing]
        .filter((entry): entry is WorkbenchHistoryEntryLike => !!entry)
        .slice(0, WORKBENCH_HISTORY_LIMIT);
      await chrome.storage.local.set({ [WORKBENCH_HISTORY_KEY]: merged });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              source: sourceLabel,
              imported: imported.length,
              totalEntries: merged.length,
              totalInHar: parsed.totalEntries,
              truncated: parsed.truncated,
              warnings: parsed.warnings,
              storageKey: WORKBENCH_HISTORY_KEY,
              note: 'Imported into workbench history. Requests are not replayed automatically.',
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return createErrorResponse(`Invalid HAR: ${message}`);
    } finally {
      if (downloadedPath) {
        await callNativeFileOperation(
          { action: 'cleanupFile', filePath: downloadedPath },
          10000,
        ).catch(() => undefined);
      }
    }
  }

  /** Read the panel's history key, tolerating the legacy object-map shape. */
  private async readWorkbenchHistory(): Promise<WorkbenchHistoryEntryLike[]> {
    try {
      const stored = await chrome.storage.local.get(WORKBENCH_HISTORY_KEY);
      const list = stored?.[WORKBENCH_HISTORY_KEY];
      const raw = Array.isArray(list)
        ? list
        : list && typeof list === 'object'
          ? Object.values(list as Record<string, unknown>)
          : [];
      return raw
        .filter(
          (entry): entry is WorkbenchHistoryEntryLike =>
            !!entry &&
            typeof entry === 'object' &&
            typeof (entry as any).url === 'string' &&
            !!(entry as any).url,
        )
        .slice(0, WORKBENCH_HISTORY_LIMIT);
    } catch {
      return [];
    }
  }
}

export const networkCaptureTool = new NetworkCaptureTool();
