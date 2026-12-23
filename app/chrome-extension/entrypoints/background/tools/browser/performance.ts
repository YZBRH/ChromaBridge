import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { ERROR_MESSAGES } from '@/common/constants';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { callNativeFileOperation } from '../../native-host';

type _OwnerTag = 'performance';

interface StartTraceParams {
  reload?: boolean; // whether to reload the page after starting trace
  autoStop?: boolean; // whether to auto stop after a short duration
  durationMs?: number; // custom duration when autoStop is true (default 5000)
  tabId?: number; // target tab (defaults to the active tab)
}

interface StopTraceParams {
  saveToDownloads?: boolean; // also save trace to Downloads as JSON (default false)
  filenamePrefix?: string; // filename prefix (default 'performance_trace')
  tabId?: number; // target tab; when omitted, matches the only recording session
}

interface AnalyzeInsightParams {
  insightName?: string; // placeholder for future deep insights
  tabId?: number; // read the result for this tab (defaults to the latest one)
}

type DebuggeeEvent = (source: chrome.debugger.Debuggee, method: string, params?: any) => void;

interface TraceSessionState {
  recording: boolean;
  events: any[];
  startedAt: number;
  pageUrl?: string;
  listener: DebuggeeEvent;
  stopResolver?: (value: { completed: boolean }) => void;
  stopPromise?: Promise<{ completed: boolean }>;
}

const sessions = new Map<number, TraceSessionState>();
const LAST_RESULTS = new Map<
  number,
  {
    events: any[];
    startedAt: number;
    endedAt: number;
    tabUrl: string;
    saved?: {
      downloadId?: number;
      filename?: string;
      fullPath?: string;
      /** Uploads-root copy used for native deep analysis. */
      analysisPath?: string;
    };
    metrics?: Record<string, number>;
  }
>();

async function tabsOnRemovedCleanup(tabId: number) {
  const session = sessions.get(tabId);
  if (!session) return;
  try {
    chrome.debugger.onEvent.removeListener(session.listener);
  } catch {
    // ignore
  }
  sessions.delete(tabId);
  LAST_RESULTS.delete(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void tabsOnRemovedCleanup(tabId);
});

async function resolveTab(tabId?: number): Promise<chrome.tabs.Tab> {
  if (typeof tabId === 'number') {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      // An explicit tab is a hard requirement; never fall back to the active tab.
      throw new Error(`${ERROR_MESSAGES.TAB_NOT_FOUND}: ${tabId}`);
    }
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id) throw new Error('No active tab found');
  return activeTab;
}

function isTracingAlreadyStarted(error: unknown): boolean {
  return /already been started|already started/i.test(String((error as any)?.message || error));
}

function isTracingNotStarted(error: unknown): boolean {
  return /not started|has not been started/i.test(String((error as any)?.message || error));
}

function tracingCategories(): string[] {
  // Keep broadly consistent with other project
  return [
    '-*',
    'blink.console',
    'blink.user_timing',
    'devtools.timeline',
    'disabled-by-default-devtools.screenshot',
    'disabled-by-default-devtools.timeline',
    'disabled-by-default-devtools.timeline.invalidationTracking',
    'disabled-by-default-devtools.timeline.frame',
    'disabled-by-default-devtools.timeline.stack',
    'disabled-by-default-v8.cpu_profiler',
    'disabled-by-default-v8.cpu_profiler.hires',
    'latencyInfo',
    'loading',
    'disabled-by-default-lighthouse',
    'v8.execute',
    'v8',
  ];
}

async function enablePerformanceMetrics(tabId: number): Promise<Record<string, number>> {
  try {
    await cdpSessionManager.sendCommand(tabId, 'Performance.enable');
    const result = (await cdpSessionManager.sendCommand(tabId, 'Performance.getMetrics')) as {
      metrics: Array<{ name: string; value: number }>;
    };
    await cdpSessionManager.sendCommand(tabId, 'Performance.disable');
    const map: Record<string, number> = {};
    for (const m of result.metrics || []) map[m.name] = m.value;
    return map;
  } catch (e) {
    return {};
  }
}

async function saveTraceToDownloads(
  json: string,
  filenamePrefix = 'performance_trace',
): Promise<{ downloadId?: number; filename?: string; fullPath?: string }> {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${filenamePrefix}_${timestamp}.json`;
    const dataUrl = `data:application/json;base64,${btoa(unescape(encodeURIComponent(json)))}`;
    const downloadId = await chrome.downloads.download({ url: dataUrl, filename, saveAs: false });
    // Attempt to resolve full path
    try {
      await new Promise((r) => setTimeout(r, 120));
      const [item] = await chrome.downloads.search({ id: downloadId });
      return { downloadId, filename, fullPath: item?.filename };
    } catch {
      return { downloadId, filename };
    }
  } catch {
    return {};
  }
}

async function saveTraceToNativeTemp(
  json: string,
  filenamePrefix = 'performance_trace',
): Promise<{ filename?: string; fullPath?: string } | undefined> {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${filenamePrefix}_${timestamp}.json`;
    const base64 = btoa(unescape(encodeURIComponent(json)));

    const resp = await callNativeFileOperation(
      { action: 'prepareFile', base64Data: base64, fileName: filename },
      30000,
    );
    if (resp?.success && resp.filePath) {
      return { filename, fullPath: resp.filePath };
    }
  } catch {
    // ignore, fallback will apply
  }
  return undefined;
}

async function cleanupNativeTempFile(filePath: string): Promise<void> {
  if (!filePath) return;
  await callNativeFileOperation({ action: 'cleanupFile', filePath }, 10000).catch(() => undefined);
}

function getOrCreateStopPromise(session: TraceSessionState): Promise<{ completed: boolean }> {
  if (session.stopPromise) return session.stopPromise;
  session.stopPromise = new Promise((resolve) => {
    session.stopResolver = resolve;
  });
  return session.stopPromise;
}

/**
 * Start performance trace
 */
class PerformanceStartTraceTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PERFORMANCE_START_TRACE;

  async execute(args: StartTraceParams): Promise<ToolResult> {
    const { reload = false, autoStop = false, durationMs = 5000 } = args || {};
    // Tracked outside the try so the failure path can clean up even when the
    // caller did not pass an explicit tabId.
    let startedTabId: number | undefined;

    try {
      const activeTab = await resolveTab(args?.tabId);
      if (!activeTab.id) {
        return createErrorResponse('No active tab found');
      }
      const tabId = activeTab.id;
      startedTabId = tabId;
      const existed = sessions.get(tabId);
      if (existed?.recording) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: a performance trace is already running on tab ${tabId}.`,
            },
          ],
          isError: false,
        };
      }

      await cdpSessionManager.attach(tabId, 'performance');

      const state: TraceSessionState = {
        recording: true,
        events: [],
        startedAt: Date.now(),
        pageUrl: activeTab.url || '',
        listener: (source, method, params) => {
          if (source.tabId !== tabId) return;
          if (method === 'Tracing.dataCollected' && params?.value) {
            try {
              state.events.push(...(params.value as any[]));
            } catch {
              // ignore
            }
          } else if (method === 'Tracing.tracingComplete') {
            state.recording = false;
            state.stopResolver?.({ completed: true });
          }
        },
      };
      chrome.debugger.onEvent.addListener(state.listener);
      sessions.set(tabId, state);

      // Start tracing with categories. Chrome keeps tracing state globally, so a
      // previous interrupted run can leave "already started" behind; end it once
      // and retry instead of leaving a phantom session in our map.
      const cats = tracingCategories().join(',');
      const startTracing = () =>
        cdpSessionManager.sendCommand(tabId, 'Tracing.start', {
          categories: cats,
          options: 'record-as-much-as-possible',
          transferMode: 'ReportEvents',
        });
      try {
        await startTracing();
      } catch (error) {
        if (!isTracingAlreadyStarted(error)) throw error;
        try {
          await cdpSessionManager.sendCommand(tabId, 'Tracing.end');
        } catch {
          // ignore; retry below regardless
        }
        await new Promise((r) => setTimeout(r, 250));
        await startTracing();
      }

      if (reload) {
        try {
          await cdpSessionManager.sendCommand(tabId, 'Page.reload', { ignoreCache: true });
        } catch {
          // best effort; ignore if fails
        }
      }

      if (autoStop) {
        setTimeout(
          async () => {
            try {
              await cdpSessionManager.sendCommand(tabId, 'Tracing.end');
            } catch {
              // ignore
            }
          },
          Math.max(1000, Math.min(durationMs, 60000)),
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: 'Performance trace is recording. Use performance_stop_trace to stop it.',
              reload,
              autoStop,
            }),
          },
        ],
        isError: false,
      };
    } catch (e: any) {
      // Never leave a phantom "recording" entry behind when start failed,
      // including when the tab was resolved from the active tab.
      try {
        if (typeof startedTabId === 'number') {
          const broken = sessions.get(startedTabId);
          if (broken) {
            chrome.debugger.onEvent.removeListener(broken.listener);
            sessions.delete(startedTabId);
            await cdpSessionManager.detach(startedTabId, 'performance').catch(() => {});
          }
        }
      } catch {
        // ignore
      }
      return createErrorResponse(`Failed to start performance trace: ${e?.message || e}`);
    }
  }
}

/**
 * Stop performance trace
 */
class PerformanceStopTraceTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PERFORMANCE_STOP_TRACE;

  async execute(args: StopTraceParams): Promise<ToolResult> {
    const { saveToDownloads = false, filenamePrefix } = args || {};
    try {
      let tabId: number | undefined = args?.tabId;
      if (typeof tabId !== 'number') {
        // Silent mode means the traced tab is usually NOT the active tab.
        // Fall back to the sole recording session before looking at the active tab.
        const recording = [...sessions.entries()].filter(([, s]) => s.recording);
        if (recording.length === 1) {
          tabId = recording[0][0];
        } else if (recording.length > 1) {
          return createErrorResponse(
            `Multiple performance traces are recording (tabs ${recording
              .map(([id]) => id)
              .join(', ')}); pass tabId to choose one.`,
          );
        } else {
          tabId = (await resolveTab()).id!;
        }
      }
      const session = sessions.get(tabId);
      if (!session) {
        return {
          content: [
            {
              type: 'text',
              text:
                `No performance trace session found for tab ${tabId}.` +
                (LAST_RESULTS.has(tabId)
                  ? ' The last trace was already stopped; use performance_analyze_insight.'
                  : ''),
            },
          ],
          isError: false,
        };
      }

      let stopResult: { completed: boolean } = { completed: false };
      if (session.recording) {
        // End tracing and wait for the completion signal, but never hang forever.
        try {
          await cdpSessionManager.sendCommand(tabId, 'Tracing.end');
        } catch (error) {
          if (!isTracingNotStarted(error)) throw error;
          session.recording = false;
        }
        if (session.recording) {
          await getOrCreateStopPromise(session);
          stopResult = await Promise.race([
            session.stopPromise!,
            new Promise<{ completed: boolean }>((resolve) =>
              setTimeout(() => resolve({ completed: false }), 30000),
            ),
          ]);
        } else {
          stopResult = { completed: true };
        }
      } else {
        // Already auto-stopped; proceed to finalize without waiting
        stopResult = { completed: true };
      }
      // Fetch metrics before detach
      const metrics = await enablePerformanceMetrics(tabId);

      // Cleanup event listener and detach
      try {
        chrome.debugger.onEvent.removeListener(session.listener);
      } catch {
        // ignore
      }
      try {
        await cdpSessionManager.detach(tabId, 'performance');
      } catch {
        // ignore
      }

      const endedAt = Date.now();
      const trace = { traceEvents: session.events };
      const json = JSON.stringify(trace);

      let saved:
        | {
            downloadId?: number;
            filename?: string;
            fullPath?: string;
            analysisPath?: string;
          }
        | undefined;
      const prefix = filenamePrefix || 'performance_trace';
      // Always stage a copy under the bridge uploads root. The native read
      // allowlist intentionally rejects arbitrary paths (such as Chrome's
      // Downloads directory), so this staged copy is what deep analysis reads.
      const tempSaved = await saveTraceToNativeTemp(json, prefix);
      let downloaded: { downloadId?: number; filename?: string; fullPath?: string } | undefined;
      if (saveToDownloads) {
        downloaded = await saveTraceToDownloads(json, prefix);
      }
      if (downloaded || tempSaved) {
        saved = {
          ...(downloaded || {}),
          ...(tempSaved
            ? {
                filename: downloaded?.filename || tempSaved.filename,
                analysisPath: tempSaved.fullPath,
                // Prefer the staged path when no download was requested.
                fullPath: downloaded?.fullPath || tempSaved.fullPath,
              }
            : {}),
        };
      }

      LAST_RESULTS.set(tabId, {
        events: session.events,
        startedAt: session.startedAt,
        endedAt,
        tabUrl: session.pageUrl || '',
        saved,
        metrics,
      });

      sessions.delete(tabId);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: 'The performance trace has been stopped.',
              eventCount: session.events.length,
              saved,
              metrics,
              startedAt: session.startedAt,
              endedAt,
              durationMs: endedAt - session.startedAt,
              url: session.pageUrl || '',
              tracingCompleted: stopResult?.completed === true,
            }),
          },
        ],
        isError: false,
      };
    } catch (e: any) {
      return createErrorResponse(`Failed to stop performance trace: ${e?.message || e}`);
    }
  }
}

/**
 * Analyze last trace (lightweight)
 * Note: Deep insights require DevTools front-end trace engine on the native side; this is a
 * pragmatic first step returning basic metrics and a quick event histogram.
 */
class PerformanceAnalyzeInsightTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PERFORMANCE_ANALYZE_INSIGHT;

  async execute(args: AnalyzeInsightParams & { timeoutMs?: number }): Promise<ToolResult> {
    const { insightName } = args || {};
    try {
      let tabId: number | undefined = args?.tabId;
      if (typeof tabId !== 'number') {
        // Prefer the most recent trace; the active tab is often the user's own
        // tab rather than the one the agent traced.
        let latest: { id: number; at: number } | undefined;
        for (const [id, r] of LAST_RESULTS) {
          if (!latest || r.endedAt > latest.at) latest = { id, at: r.endedAt };
        }
        tabId = latest?.id ?? (await resolveTab()).id!;
      }
      const result = LAST_RESULTS.get(tabId);
      if (!result) {
        return {
          content: [
            {
              type: 'text',
              text: 'No recorded traces found. Start and stop a performance trace first.',
            },
          ],
          isError: false,
        };
      }

      // Prefer native-side deep analysis when we have a staged file path.
      // `analysisPath` lives under the bridge uploads root; `fullPath` may be a
      // Downloads path the bridge allowlist rejects.
      const savedAny = result.saved as { analysisPath?: string; fullPath?: string } | undefined;
      const fullPath = savedAny?.analysisPath || savedAny?.fullPath || undefined;
      if (fullPath) {
        try {
          const timeoutMs = Math.max(10000, Math.min((args as any)?.timeoutMs ?? 60000, 300000));
          const resp = await callNativeFileOperation(
            { action: 'analyzeTrace', traceFilePath: fullPath, insightName },
            timeoutMs,
          );
          if (resp && resp.success) {
            // Best-effort cleanup for the staged temp file.
            await cleanupNativeTempFile(fullPath);
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    success: true,
                    url: result.tabUrl,
                    startedAt: result.startedAt,
                    endedAt: result.endedAt,
                    durationMs: result.endedAt - result.startedAt,
                    metrics: result.metrics || {},
                    saved: result.saved,
                    summary: resp.summary,
                    insight: resp.insight,
                  }),
                },
              ],
              isError: false,
            };
          }
          // If native returned error, fall through to lightweight analysis
        } catch (e) {
          // Fallback to lightweight analysis below
        }
      }

      // Lightweight fallback (when no saved file path)
      const counts = new Map<string, number>();
      for (const ev of result.events.slice(0, 100000)) {
        const n = typeof (ev as any)?.name === 'string' ? (ev as any).name : 'unknown';
        counts.set(n, (counts.get(n) || 0) + 1);
      }
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([name, count]) => ({ name, count }));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              info: 'Lightweight analysis (no saved file path). Native-side deep analysis unavailable.',
              requestedInsight: insightName || null,
              url: result.tabUrl,
              startedAt: result.startedAt,
              endedAt: result.endedAt,
              durationMs: result.endedAt - result.startedAt,
              metrics: result.metrics || {},
              topEventNames: top,
              saved: result.saved,
            }),
          },
        ],
        isError: false,
      };
    } catch (e: any) {
      return createErrorResponse(`Failed to analyze trace: ${e?.message || e}`);
    }
  }
}

export const performanceStartTraceTool = new PerformanceStartTraceTool();
export const performanceStopTraceTool = new PerformanceStopTraceTool();
export const performanceAnalyzeInsightTool = new PerformanceAnalyzeInsightTool();
