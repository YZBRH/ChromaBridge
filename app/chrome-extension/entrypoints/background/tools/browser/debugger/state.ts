import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { acquireKeepalive } from '../../../keepalive-manager';
import {
  buildBreakpointAddRequest,
  buildDomBreakpointParams,
  buildEventBreakpointParams,
  buildFunctionBreakpointParams,
  buildScriptBreakpointParams,
  BREAKPOINT_KINDS,
  type NormalizedBreakpointAdd,
} from './breakpoint-mapping';
import {
  buildPauseSnapshot,
  formatCallFrameDetail,
  formatScriptMeta,
  summarizePropertyDescriptor,
  summarizeRemoteObject,
  toPauseLocation,
  truncateText,
} from './format';
import {
  MAX_SCRIPT_CACHE_BYTES,
  MAX_SCRIPT_SOURCE_BYTES,
  MAX_SEARCH_SCRIPT_BYTES,
  ScriptRegistry,
  ScriptSourceCache,
  searchScripts,
  utf8Bytes,
  type ScriptSearchParams,
  type ScriptSearchOutcome,
} from './script-registry';
import type { BreakpointKind, BreakpointRecord, PauseSnapshot, ScriptMeta } from './types';

export const DEBUGGER_OWNER = 'debugger';
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
export const MAX_WAIT_TIMEOUT_MS = 110_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
export const CDP_ENABLE_TIMEOUT_MS = 15_000;
export const CDP_BREAKPOINT_TIMEOUT_MS = 15_000;
export const CDP_CONTROL_TIMEOUT_MS = 15_000;
export const CDP_EVAL_TIMEOUT_MS = 15_000;
export const CDP_SCRIPT_SOURCE_TIMEOUT_MS = 30_000;
export const CDP_SCRIPT_PUT_TIMEOUT_MS = 30_000;

const MAX_RESPONSE_BREAKPOINT_LOCATIONS = 100;

interface RawPauseState {
  callFrames: any[];
  snapshot: PauseSnapshot;
  hitBreakpoints: string[];
}

export interface DebuggerWaitResult {
  success: true;
  tabId: number;
  paused: boolean;
  timedOut?: boolean;
  stopped?: boolean;
  alreadyPaused?: boolean;
  snapshot?: PauseSnapshot;
}

interface PauseWaiter {
  timer?: ReturnType<typeof setTimeout>;
  keepaliveRelease?: () => void;
  settled: boolean;
  resolve: (value: DebuggerWaitResult) => void;
}

interface TabDebuggerState {
  tabId: number;
  enabled: boolean;
  attaching?: Promise<void>;
  scripts: ScriptRegistry;
  sourceCache: ScriptSourceCache;
  breakpoints: Map<string, BreakpointRecord>;
  pauseOnExceptions: string;
  paused?: RawPauseState;
  waiters: Set<PauseWaiter>;
  idleTimer?: ReturnType<typeof setTimeout>;
  lastUsedAt: number;
  breakpointSeq: number;
}

function mapLocations(locations: any[] | undefined) {
  if (!Array.isArray(locations)) return [];
  return locations.slice(0, MAX_RESPONSE_BREAKPOINT_LOCATIONS).map((loc) => {
    const mapped = toPauseLocation(loc);
    return {
      scriptId: mapped.scriptId,
      lineNumber: mapped.lineNumber,
      columnNumber: mapped.columnNumber,
      line: mapped.line,
      column: mapped.column,
    };
  });
}

function createTabState(tabId: number): TabDebuggerState {
  return {
    tabId,
    enabled: false,
    scripts: new ScriptRegistry(),
    sourceCache: new ScriptSourceCache(MAX_SCRIPT_CACHE_BYTES),
    breakpoints: new Map(),
    pauseOnExceptions: 'none',
    waiters: new Set(),
    lastUsedAt: Date.now(),
    breakpointSeq: 0,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function exceptionSummary(details: any): Record<string, unknown> | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  if (typeof details.text === 'string') out.text = truncateText(details.text, 500);
  if (details.exception) {
    out.exception = summarizeRemoteObject(details.exception, { includePreview: false });
  }
  if (typeof details.stackTrace === 'object') out.hasStackTrace = true;
  return out;
}

/** Identity of a CDP rule shared by xhr/dom/event/function local records. */
function localRuleSignature(record: BreakpointRecord): string | undefined {
  switch (record.kind) {
    case 'xhr':
      return `xhr:${record.xhrUrl ?? ''}`;
    case 'dom':
      return `dom:${record.nodeId ?? ''}:${record.mutationType ?? 'subtree-modified'}`;
    case 'event':
      return `event:${record.eventName ?? ''}:${record.targetName ?? ''}`;
    case 'function':
      return `function:${record.objectId ?? ''}:${record.condition ?? ''}`;
    default:
      return undefined;
  }
}

export class DebuggerHub {
  private states = new Map<number, TabDebuggerState>();
  private idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
  private initialized = false;

  constructor() {
    this.ensureInitialized();
  }

  /** Register chrome.debugger + session lifecycle listeners exactly once. */
  ensureInitialized(): void {
    if (this.initialized) return;
    if (typeof chrome === 'undefined') return;
    this.initialized = true;
    if (chrome.debugger?.onEvent?.addListener) {
      chrome.debugger.onEvent.addListener((source, method, params) => {
        this.handleDebuggerEvent(source, method, params);
      });
    }
    if (typeof cdpSessionManager.onSessionCleared === 'function') {
      cdpSessionManager.onSessionCleared((tabId) => this.cleanupTab(tabId));
    }
    if (typeof cdpSessionManager.onPauseEnded === 'function') {
      cdpSessionManager.onPauseEnded((tabId) => this.handlePauseEndedExternally(tabId));
    }
  }

  /** Test/config seam: keepalive unattended debugger sessions for this long. */
  setIdleTimeoutMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.idleTimeoutMs = Math.floor(ms);
    for (const state of this.states.values()) this.scheduleIdle(state);
  }

  getIdleTimeoutMs(): number {
    return this.idleTimeoutMs;
  }

  /** Drop all in-memory state without issuing CDP calls (tests). */
  resetForTests(): void {
    for (const state of this.states.values()) {
      if (state.idleTimer) clearTimeout(state.idleTimer);
      this.settleWaiters(state, {
        success: true,
        tabId: state.tabId,
        paused: false,
        stopped: true,
      });
    }
    this.states.clear();
    // Also drop the shared pause registry so a previous test's paused tabs /
    // keepalive references / TTL timers cannot leak into the next one.
    const manager = cdpSessionManager as unknown as { resetForTests?: () => void };
    if (typeof manager.resetForTests === 'function') manager.resetForTests();
  }

  private clearIdle(state: TabDebuggerState): void {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = undefined;
    }
  }

  private scheduleIdle(state: TabDebuggerState): void {
    this.clearIdle(state);
    if (!state.enabled) return;
    if (state.paused || state.waiters.size > 0) return;
    state.idleTimer = setTimeout(() => {
      state.idleTimer = undefined;
      void this.handleIdleTimeout(state.tabId);
    }, this.idleTimeoutMs);
  }

  private touch(state: TabDebuggerState): void {
    state.lastUsedAt = Date.now();
    if (state.enabled) this.scheduleIdle(state);
  }

  /** Reset the idle timer for a tab if the debugger tools are active on it. */
  touchTab(tabId: number): void {
    const state = this.states.get(tabId);
    if (state) this.touch(state);
  }

  private async handleIdleTimeout(tabId: number): Promise<void> {
    const state = this.states.get(tabId);
    if (!state) return;
    if (state.paused || state.waiters.size > 0) {
      this.scheduleIdle(state);
      return;
    }
    await this.stop(tabId).catch(() => undefined);
  }

  // ==================== Session lifecycle ====================

  async ensureEnabled(tabId: number): Promise<TabDebuggerState> {
    this.ensureInitialized();
    let state = this.states.get(tabId);
    if (!state) {
      state = createTabState(tabId);
      this.states.set(tabId, state);
    }
    if (state.enabled) {
      this.touch(state);
      return state;
    }
    if (state.attaching) {
      await state.attaching;
      if (this.states.get(tabId) !== state || !state.enabled) {
        throw new Error(`CDP Debugger is not enabled on tab ${tabId}`);
      }
      this.touch(state);
      return state;
    }

    const target = state;
    const enabling = (async () => {
      await cdpSessionManager.attach(tabId, DEBUGGER_OWNER);
      await cdpSessionManager.sendCommand(tabId, 'Debugger.enable', undefined, {
        timeoutMs: CDP_ENABLE_TIMEOUT_MS,
      });
      if (this.states.get(tabId) !== target) {
        throw new Error(`Tab ${tabId} closed while enabling the debugger`);
      }
      target.enabled = true;
      target.lastUsedAt = Date.now();
      this.scheduleIdle(target);
    })()
      .catch(async (error) => {
        if (this.states.get(tabId) === target) this.states.delete(tabId);
        await cdpSessionManager.detach(tabId, DEBUGGER_OWNER).catch(() => undefined);
        throw new Error(`Failed to enable CDP Debugger on tab ${tabId}: ${errorMessage(error)}`);
      })
      .finally(() => {
        target.attaching = undefined;
      });
    target.attaching = enabling;
    await enabling;
    this.touch(target);
    return target;
  }

  /** Manager already dropped the debugger attachment: clear local state only. */
  private cleanupTab(tabId: number): void {
    const state = this.states.get(tabId);
    if (!state) return;
    this.clearIdle(state);
    this.settleWaiters(state, { success: true, tabId, paused: false, stopped: true });
    state.paused = undefined;
    state.enabled = false;
    this.states.delete(tabId);
  }

  /** Pause TTL or an external resume cleared the manager pause registry. */
  private handlePauseEndedExternally(tabId: number): void {
    const state = this.states.get(tabId);
    if (!state?.paused) return;
    state.paused = undefined;
    if (state.enabled) this.scheduleIdle(state);
  }

  private settleWaiter(waiter: PauseWaiter, result: DebuggerWaitResult): void {
    if (waiter.settled) return;
    waiter.settled = true;
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.timer = undefined;
    const release = waiter.keepaliveRelease;
    waiter.keepaliveRelease = undefined;
    if (release) {
      try {
        release();
      } catch {
        // ignore
      }
    }
    waiter.resolve(result);
  }

  private settleWaiters(state: TabDebuggerState, result: DebuggerWaitResult): void {
    const waiters = Array.from(state.waiters);
    state.waiters.clear();
    for (const waiter of waiters) this.settleWaiter(waiter, result);
  }

  /** Dispatch a chrome.debugger.onEvent payload for a tab. */
  handleDebuggerEvent(source: { tabId?: number } | undefined, method: string, params?: any): void {
    const tabId = source?.tabId;
    if (typeof tabId !== 'number') return;
    const state = this.states.get(tabId);
    if (!state) return;
    if (method === 'Debugger.scriptParsed') {
      state.scripts.record(params);
      return;
    }
    if (method === 'Debugger.breakpointResolved') {
      const id = typeof params?.breakpointId === 'string' ? params.breakpointId : '';
      const record = id ? state.breakpoints.get(id) : undefined;
      if (record && params?.location) {
        const loc = toPauseLocation(params.location);
        const locations = record.locations ?? [];
        if (
          !locations.some(
            (item) => item.scriptId === loc.scriptId && item.lineNumber === loc.lineNumber,
          )
        ) {
          locations.push({
            scriptId: loc.scriptId,
            lineNumber: loc.lineNumber,
            columnNumber: loc.columnNumber,
            line: loc.line,
            column: loc.column,
          });
          record.locations = locations;
        }
      }
      return;
    }
    if (method === 'Debugger.paused') {
      this.handlePausedEvent(state, params);
      return;
    }
    if (method === 'Debugger.resumed') {
      if (state.paused) {
        state.paused = undefined;
        cdpSessionManager.markResumed(tabId);
        if (state.enabled) this.scheduleIdle(state);
      }
    }
  }

  private handlePausedEvent(state: TabDebuggerState, params: any): void {
    const pausedAt = Date.now();
    const sourceFrames: any[] = Array.isArray(params?.callFrames) ? params.callFrames : [];
    // Real Chrome can omit CallFrame.url (only scriptId is populated); fill it
    // from the parsed-script registry so summaries stay actionable.
    const rawFrames = sourceFrames.map((frame) => {
      if (frame?.url) return frame;
      const scriptId = frame?.location?.scriptId;
      const url = typeof scriptId === 'string' ? state.scripts.get(scriptId)?.url : undefined;
      return url ? { ...frame, url } : frame;
    });
    const snapshot = buildPauseSnapshot(
      state.tabId,
      { ...params, callFrames: rawFrames },
      pausedAt,
    );
    state.paused = {
      callFrames: rawFrames,
      snapshot,
      hitBreakpoints: snapshot.hitBreakpoints,
    };
    this.clearIdle(state);
    cdpSessionManager.markPaused(state.tabId, { reason: snapshot.reason, snapshot });
    const waiters = Array.from(state.waiters);
    state.waiters.clear();
    for (const waiter of waiters) {
      this.settleWaiter(waiter, {
        success: true,
        tabId: state.tabId,
        paused: true,
        snapshot,
      });
    }
  }

  getState(tabId: number): TabDebuggerState | undefined {
    return this.states.get(tabId);
  }

  getPausedState(tabId: number): { snapshot: PauseSnapshot; callFrames: any[] } | undefined {
    const state = this.states.get(tabId);
    if (!state?.paused) return undefined;
    return { snapshot: state.paused.snapshot, callFrames: state.paused.callFrames };
  }

  // ==================== Breakpoints ====================

  async addBreakpoint(tabId: number, args: any): Promise<BreakpointRecord> {
    const request = buildBreakpointAddRequest(args);
    const state = await this.ensureEnabled(tabId);
    return this.addBreakpointWithState(state, request);
  }

  private async addBreakpointWithState(
    state: TabDebuggerState,
    request: NormalizedBreakpointAdd,
  ): Promise<BreakpointRecord> {
    const tabId = state.tabId;
    const createdAt = Date.now();

    switch (request.kind) {
      case 'url': {
        const res = await cdpSessionManager.sendCommand<{
          breakpointId?: string;
          locations?: any[];
        }>(tabId, 'Debugger.setBreakpointByUrl', request.cdpParams, {
          timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS,
        });
        const id = res?.breakpointId || `url:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          cdpBreakpointId: res?.breakpointId,
          kind: 'url',
          createdAt,
          url: request.url,
          urlRegex: request.urlRegex,
          lineNumber: request.lineNumber,
          columnNumber: request.columnNumber,
          condition: request.condition,
          locations: mapLocations(res?.locations),
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'script': {
        let scriptId = request.scriptId;
        if (!scriptId && request.text) {
          scriptId = await this.resolveScriptIdByText(state, request.text);
        }
        if (!scriptId) throw new Error('scriptId or text is required for type=script');
        const params = buildScriptBreakpointParams(
          scriptId,
          request.lineNumber ?? 0,
          request.columnNumber,
          request.condition,
        );
        const res = await cdpSessionManager.sendCommand<{
          breakpointId?: string;
          actualLocation?: any;
        }>(tabId, 'Debugger.setBreakpoint', params, {
          timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS,
        });
        const id = res?.breakpointId || `script:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          cdpBreakpointId: res?.breakpointId,
          kind: 'script',
          createdAt,
          scriptId,
          lineNumber: request.lineNumber,
          columnNumber: request.columnNumber,
          condition: request.condition,
          locations: res?.actualLocation ? mapLocations([res.actualLocation]) : [],
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'xhr': {
        const existingXhr = Array.from(state.breakpoints.values()).find(
          (record) => record.kind === 'xhr' && (record.xhrUrl ?? '') === (request.xhrUrl ?? ''),
        );
        if (existingXhr) return existingXhr;
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.setXHRBreakpoint',
          { url: request.xhrUrl ?? '' },
          { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
        );
        const id = `xhr:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          kind: 'xhr',
          createdAt,
          xhrUrl: request.xhrUrl ?? '',
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'dom': {
        let nodeId = request.nodeId;
        if (!nodeId && request.selector) {
          nodeId = await this.resolveNodeIdBySelector(state.tabId, request.selector);
        }
        if (!nodeId) throw new Error('nodeId or selector is required for type=dom');
        const mutationType = request.mutationType ?? 'subtree-modified';
        const existingDom = Array.from(state.breakpoints.values()).find(
          (record) =>
            record.kind === 'dom' &&
            record.nodeId === nodeId &&
            (record.mutationType ?? 'subtree-modified') === mutationType,
        );
        if (existingDom) return existingDom;
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.setDOMBreakpoint',
          buildDomBreakpointParams(nodeId, mutationType),
          { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
        );
        const id = `dom:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          kind: 'dom',
          createdAt,
          nodeId,
          mutationType,
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'event': {
        const existingEvent = Array.from(state.breakpoints.values()).find(
          (record) =>
            record.kind === 'event' &&
            record.eventName === request.eventName &&
            record.targetName === request.targetName,
        );
        if (existingEvent) return existingEvent;
        const params = buildEventBreakpointParams(request.eventName ?? '', request.targetName);
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.setEventListenerBreakpoint',
          params,
          { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
        );
        const id = `event:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          kind: 'event',
          createdAt,
          eventName: request.eventName,
          targetName: request.targetName,
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'exception': {
        const exceptionState = request.exceptionState ?? 'uncaught';
        await cdpSessionManager.sendCommand(
          tabId,
          'Debugger.setPauseOnExceptions',
          { state: exceptionState },
          { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
        );
        for (const [id, record] of state.breakpoints) {
          if (record.kind === 'exception') state.breakpoints.delete(id);
        }
        state.pauseOnExceptions = exceptionState;
        const id = `exception:${exceptionState}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          kind: 'exception',
          createdAt,
          exceptionState,
        };
        state.breakpoints.set(id, record);
        return record;
      }
      case 'function': {
        const expression = request.expression ?? '';
        const existingFunction = Array.from(state.breakpoints.values()).find(
          (record) =>
            record.kind === 'function' &&
            record.expression === expression &&
            (record.condition ?? undefined) === (request.condition ?? undefined),
        );
        if (existingFunction) return existingFunction;
        const objectId = await this.evaluateExpressionToObjectId(state, expression);
        const params = buildFunctionBreakpointParams(objectId, request.condition);
        const res = await cdpSessionManager.sendCommand<{ breakpointId?: string }>(
          tabId,
          'Debugger.setBreakpointOnFunctionCall',
          params,
          { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
        );
        const id = res?.breakpointId || `function:${++state.breakpointSeq}`;
        const record: BreakpointRecord = {
          breakpointId: id,
          cdpBreakpointId: res?.breakpointId,
          kind: 'function',
          createdAt,
          expression,
          objectId,
          condition: request.condition,
        };
        state.breakpoints.set(id, record);
        return record;
      }
      default:
        throw new Error(`Unsupported breakpoint type: ${String(request.kind)}`);
    }
  }

  private async evaluateExpressionToObjectId(
    state: TabDebuggerState,
    expression: string,
  ): Promise<string> {
    let remote: any;
    if (state.paused && state.paused.callFrames.length > 0) {
      const frame = state.paused.callFrames[0];
      const res = await cdpSessionManager.sendCommand<any>(
        state.tabId,
        'Debugger.evaluateOnCallFrame',
        {
          callFrameId: frame.callFrameId,
          expression,
          silent: true,
          generatePreview: false,
        },
        { timeoutMs: CDP_EVAL_TIMEOUT_MS },
      );
      if (res?.exceptionDetails) {
        throw new Error(
          `Failed to evaluate function expression: ${res.exceptionDetails.text ?? 'exception'}`,
        );
      }
      remote = res?.result;
    } else {
      const res = await cdpSessionManager.sendCommand<any>(
        state.tabId,
        'Runtime.evaluate',
        { expression, silent: true, includeCommandLineAPI: true },
        { timeoutMs: CDP_EVAL_TIMEOUT_MS },
      );
      if (res?.exceptionDetails) {
        throw new Error(
          `Failed to evaluate function expression: ${res.exceptionDetails.text ?? 'exception'}`,
        );
      }
      remote = res?.result;
    }
    if (!remote?.objectId) {
      throw new Error('Function expression did not evaluate to a function object');
    }
    return remote.objectId;
  }

  private async resolveNodeIdBySelector(tabId: number, selector: string): Promise<number> {
    try {
      await cdpSessionManager.sendCommand(tabId, 'DOM.enable', undefined, {
        timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS,
      });
    } catch {
      // DOM.enable is idempotent; continue and let DOM.getDocument report errors.
    }
    const doc = await cdpSessionManager.sendCommand<{ root?: { nodeId?: number } }>(
      tabId,
      'DOM.getDocument',
      { depth: 0 },
      { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
    );
    const rootNodeId = doc?.root?.nodeId;
    if (!rootNodeId) throw new Error('DOM.getDocument did not return a root node');
    const queried = await cdpSessionManager.sendCommand<{ nodeId?: number }>(
      tabId,
      'DOM.querySelector',
      { nodeId: rootNodeId, selector },
      { timeoutMs: CDP_BREAKPOINT_TIMEOUT_MS },
    );
    if (!queried?.nodeId) throw new Error(`No DOM node matches selector "${selector}"`);
    return queried.nodeId;
  }

  private async resolveScriptIdByText(state: TabDebuggerState, text: string): Promise<string> {
    const byUrl = state.scripts.findByUrl(text);
    if (byUrl) return byUrl.scriptId;
    // Fallback: scan sources (bounded) for a literal match.
    let scannedBytes = 0;
    const maxScanBytes = 16 * 1024 * 1024;
    for (const meta of state.scripts.values()) {
      if (scannedBytes > maxScanBytes) break;
      if (meta.length !== undefined && meta.length > MAX_SEARCH_SCRIPT_BYTES) continue;
      let source: string;
      try {
        source = await this.fetchScriptSource(state, meta.scriptId);
      } catch {
        continue;
      }
      scannedBytes += utf8Bytes(source);
      if (source.includes(text)) return meta.scriptId;
    }
    throw new Error(
      `No script matching "${text}" by URL or source text. Use chrome_debugger_script action=list/search first.`,
    );
  }

  private async removeCdpBreakpoint(tabId: number, record: BreakpointRecord): Promise<void> {
    const timeoutMs = CDP_BREAKPOINT_TIMEOUT_MS;
    switch (record.kind) {
      case 'url':
      case 'script':
      case 'function': {
        const id = record.cdpBreakpointId;
        if (!id) return;
        await cdpSessionManager.sendCommand(
          tabId,
          'Debugger.removeBreakpoint',
          { breakpointId: id },
          { timeoutMs },
        );
        return;
      }
      case 'xhr':
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.removeXHRBreakpoint',
          { url: record.xhrUrl ?? '' },
          { timeoutMs },
        );
        return;
      case 'dom':
        if (record.nodeId) {
          await cdpSessionManager.sendCommand(
            tabId,
            'DOMDebugger.removeDOMBreakpoint',
            { nodeId: record.nodeId, type: record.mutationType ?? 'subtree-modified' },
            { timeoutMs },
          );
        }
        return;
      case 'event': {
        const params: Record<string, unknown> = { eventName: record.eventName ?? '' };
        if (record.targetName) params.targetName = record.targetName;
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.removeEventListenerBreakpoint',
          params,
          { timeoutMs },
        );
        return;
      }
      case 'exception':
        await cdpSessionManager.sendCommand(
          tabId,
          'Debugger.setPauseOnExceptions',
          { state: 'none' },
          { timeoutMs },
        );
        return;
      default:
        return;
    }
  }

  /** Re-send the CDP rule for an existing local record (after a shared rule removal). */
  private async reapplyRecordRule(tabId: number, record: BreakpointRecord): Promise<void> {
    const timeoutMs = CDP_BREAKPOINT_TIMEOUT_MS;
    switch (record.kind) {
      case 'xhr':
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.setXHRBreakpoint',
          { url: record.xhrUrl ?? '' },
          { timeoutMs },
        );
        return;
      case 'dom':
        if (record.nodeId !== undefined) {
          await cdpSessionManager.sendCommand(
            tabId,
            'DOMDebugger.setDOMBreakpoint',
            buildDomBreakpointParams(record.nodeId, record.mutationType ?? 'subtree-modified'),
            { timeoutMs },
          );
        }
        return;
      case 'event':
        await cdpSessionManager.sendCommand(
          tabId,
          'DOMDebugger.setEventListenerBreakpoint',
          buildEventBreakpointParams(record.eventName ?? '', record.targetName),
          { timeoutMs },
        );
        return;
      case 'function':
        if (record.objectId) {
          await cdpSessionManager.sendCommand(
            tabId,
            'Debugger.setBreakpointOnFunctionCall',
            buildFunctionBreakpointParams(record.objectId, record.condition),
            { timeoutMs },
          );
        }
        return;
      case 'exception':
        await cdpSessionManager.sendCommand(
          tabId,
          'Debugger.setPauseOnExceptions',
          { state: record.exceptionState ?? 'uncaught' },
          { timeoutMs },
        );
        return;
      default:
        return;
    }
  }

  async removeBreakpoints(
    tabId: number,
    options: { breakpointId?: string | string[]; type?: string; all?: boolean },
  ): Promise<{
    success: true;
    tabId: number;
    removed: string[];
    failed: Array<{ breakpointId: string; error: string }>;
    remaining: number;
  }> {
    const state = this.states.get(tabId);
    if (!state) {
      return { success: true, tabId, removed: [], failed: [], remaining: 0 };
    }
    this.touch(state);
    const targets: BreakpointRecord[] = [];
    const rawIds = options.breakpointId;
    const ids = Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [];
    if (ids.length > 0) {
      for (const id of ids) {
        const key = String(id).trim();
        if (!key) continue;
        const record = state.breakpoints.get(key);
        if (record) targets.push(record);
        else {
          // Maybe caller passed a CDP id stored separately.
          const match = Array.from(state.breakpoints.values()).find(
            (item) => item.cdpBreakpointId === key || item.breakpointId === key,
          );
          if (match) targets.push(match);
        }
      }
    } else if (options.type) {
      const type = String(options.type).trim().toLowerCase();
      if (!BREAKPOINT_KINDS.includes(type as BreakpointKind)) {
        throw new Error(`type must be one of: ${BREAKPOINT_KINDS.join(', ')}`);
      }
      for (const record of state.breakpoints.values()) {
        if (record.kind === type) targets.push(record);
      }
    } else if (options.all === true) {
      targets.push(...state.breakpoints.values());
    } else {
      throw new Error('Provide breakpointId, type, or all:true to remove breakpoints');
    }

    const removed: string[] = [];
    const failed: Array<{ breakpointId: string; error: string }> = [];
    const unique = Array.from(new Map(targets.map((r) => [r.breakpointId, r])).values());
    for (const record of unique) {
      try {
        await this.removeCdpBreakpoint(tabId, record);
      } catch (error) {
        // Keep the local record when CDP removal failed so the caller can retry.
        failed.push({ breakpointId: record.breakpointId, error: errorMessage(error) });
        continue;
      }
      state.breakpoints.delete(record.breakpointId);
      removed.push(record.breakpointId);
      if (record.kind === 'exception') {
        const remainingException = Array.from(state.breakpoints.values()).find(
          (item) => item.kind === 'exception',
        );
        if (remainingException) {
          state.pauseOnExceptions = remainingException.exceptionState ?? 'uncaught';
          try {
            await this.reapplyRecordRule(tabId, remainingException);
          } catch (error) {
            failed.push({
              breakpointId: remainingException.breakpointId,
              error: `failed to restore remaining exception rule: ${errorMessage(error)}`,
            });
          }
        } else {
          state.pauseOnExceptions = 'none';
        }
      } else {
        const signature = localRuleSignature(record);
        if (signature) {
          const shared = Array.from(state.breakpoints.values()).find(
            (item) => localRuleSignature(item) === signature,
          );
          if (shared) {
            try {
              await this.reapplyRecordRule(tabId, shared);
            } catch (error) {
              failed.push({
                breakpointId: shared.breakpointId,
                error: `failed to restore shared breakpoint rule: ${errorMessage(error)}`,
              });
            }
          }
        }
      }
    }
    return {
      success: true,
      tabId,
      removed,
      failed,
      remaining: state.breakpoints.size,
    };
  }

  listBreakpoints(tabId: number): {
    tabId: number;
    enabled: boolean;
    count: number;
    pauseOnExceptions: string;
    breakpoints: Array<Record<string, unknown>>;
  } {
    const state = this.states.get(tabId);
    if (!state) {
      return { tabId, enabled: false, count: 0, pauseOnExceptions: 'none', breakpoints: [] };
    }
    const breakpoints = Array.from(state.breakpoints.values()).map((record) => ({
      breakpointId: record.breakpointId,
      type: record.kind,
      ...(record.url ? { url: record.url } : {}),
      ...(record.urlRegex ? { urlRegex: record.urlRegex } : {}),
      ...(record.scriptId ? { scriptId: record.scriptId } : {}),
      ...(record.lineNumber !== undefined ? { lineNumber: record.lineNumber } : {}),
      ...(record.columnNumber !== undefined ? { columnNumber: record.columnNumber } : {}),
      ...(record.condition ? { condition: record.condition } : {}),
      ...(record.locations && record.locations.length ? { locations: record.locations } : {}),
      ...(record.xhrUrl !== undefined ? { xhrUrl: record.xhrUrl } : {}),
      ...(record.nodeId !== undefined ? { nodeId: record.nodeId } : {}),
      ...(record.mutationType ? { mutationType: record.mutationType } : {}),
      ...(record.eventName ? { eventName: record.eventName } : {}),
      ...(record.targetName ? { targetName: record.targetName } : {}),
      ...(record.exceptionState ? { state: record.exceptionState } : {}),
      ...(record.expression ? { expression: record.expression } : {}),
    }));
    return {
      tabId,
      enabled: true,
      count: breakpoints.length,
      pauseOnExceptions: state.pauseOnExceptions,
      breakpoints,
    };
  }

  // ==================== Control ====================

  status(tabId: number): Record<string, unknown> {
    this.ensureInitialized();
    const state = this.states.get(tabId);
    const pauseInfo = cdpSessionManager.getPauseInfo(tabId);
    const paused = Boolean(state?.paused) || Boolean(pauseInfo);
    const snapshot = state?.paused?.snapshot ?? pauseInfo?.snapshot;
    return {
      tabId,
      enabled: Boolean(state?.enabled),
      paused,
      ...(paused && snapshot ? { snapshot } : {}),
      ...(pauseInfo?.pausedAt ? { pausedAt: pauseInfo.pausedAt } : {}),
      scriptCount: state?.scripts.size ?? 0,
      breakpointCount: state?.breakpoints.size ?? 0,
      breakpoints: this.listBreakpoints(tabId).breakpoints,
      pauseOnExceptions: state?.pauseOnExceptions ?? 'none',
      idleTimeoutMs: this.idleTimeoutMs,
      managerPauseTtlMs: cdpSessionManager.getPauseTtlMs(),
    };
  }

  async waitForPause(
    tabId: number,
    timeoutMs: number = DEFAULT_WAIT_TIMEOUT_MS,
  ): Promise<DebuggerWaitResult> {
    const state = await this.ensureEnabled(tabId);
    this.touch(state);
    if (state.paused) {
      return {
        success: true,
        tabId,
        paused: true,
        alreadyPaused: true,
        snapshot: state.paused.snapshot,
      };
    }
    const requested = Number(timeoutMs);
    const bounded = Number.isFinite(requested)
      ? Math.max(1, Math.min(MAX_WAIT_TIMEOUT_MS, Math.floor(requested)))
      : DEFAULT_WAIT_TIMEOUT_MS;
    this.clearIdle(state);
    return new Promise<DebuggerWaitResult>((resolve) => {
      const waiter: PauseWaiter = { settled: false, resolve };
      try {
        waiter.keepaliveRelease = acquireKeepalive(`debugger-wait:${tabId}`);
      } catch {
        waiter.keepaliveRelease = undefined;
      }
      waiter.timer = setTimeout(() => {
        if (waiter.settled) return;
        state.waiters.delete(waiter);
        this.settleWaiter(waiter, { success: true, tabId, paused: false, timedOut: true });
        if (state.enabled) this.scheduleIdle(state);
      }, bounded);
      state.waiters.add(waiter);
    });
  }

  async pause(tabId: number): Promise<Record<string, unknown>> {
    const state = await this.ensureEnabled(tabId);
    await cdpSessionManager.sendCommand(tabId, 'Debugger.pause', undefined, {
      timeoutMs: CDP_CONTROL_TIMEOUT_MS,
    });
    this.touch(state);
    return {
      success: true,
      tabId,
      action: 'pause',
      note: 'Pause requested; call chrome_debugger_control action="wait" to receive the paused snapshot.',
    };
  }

  async step(
    tabId: number,
    action: 'resume' | 'step_over' | 'step_into' | 'step_out',
  ): Promise<Record<string, unknown>> {
    const state = this.states.get(tabId);
    const paused = Boolean(state?.paused) || cdpSessionManager.isPaused(tabId);
    if (!paused) {
      throw new Error(
        `Page is not paused on tab ${tabId}; action=${action} requires a paused page. Use wait/pause first.`,
      );
    }
    const method =
      action === 'resume'
        ? 'Debugger.resume'
        : action === 'step_over'
          ? 'Debugger.stepOver'
          : action === 'step_into'
            ? 'Debugger.stepInto'
            : 'Debugger.stepOut';
    await cdpSessionManager.sendCommand(tabId, method, undefined, {
      timeoutMs: CDP_CONTROL_TIMEOUT_MS,
    });
    if (state) this.touch(state);
    return {
      success: true,
      tabId,
      action,
      method,
      note:
        action === 'resume'
          ? 'Resume requested; Debugger.resumed will clear the pause state.'
          : 'Step requested; use chrome_debugger_control action="wait" for the next pause.',
    };
  }

  async stop(tabId: number): Promise<Record<string, unknown>> {
    const state = this.states.get(tabId);
    const wasPaused = Boolean(state?.paused) || cdpSessionManager.isPaused(tabId);
    let clearedBreakpoints = 0;
    if (state) this.clearIdle(state);
    if (state || wasPaused) {
      if (wasPaused) {
        try {
          await cdpSessionManager.sendCommand(tabId, 'Debugger.resume', undefined, {
            timeoutMs: 3000,
          });
        } catch {
          // best effort
        }
      }
      if (state) {
        for (const record of state.breakpoints.values()) {
          try {
            await this.removeCdpBreakpoint(tabId, record);
            clearedBreakpoints += 1;
          } catch {
            // best effort; Debugger.disable below drops remaining breakpoints
          }
        }
        state.breakpoints.clear();
        state.pauseOnExceptions = 'none';
      }
      try {
        await cdpSessionManager.sendCommand(tabId, 'Debugger.disable', undefined, {
          timeoutMs: 5000,
        });
      } catch {
        // best effort
      }
    }
    if (state) {
      state.paused = undefined;
      state.enabled = false;
    }
    cdpSessionManager.markResumed(tabId);
    if (state) {
      this.settleWaiters(state, { success: true, tabId, paused: false, stopped: true });
      this.states.delete(tabId);
    }
    const ownsAttachment =
      typeof (cdpSessionManager as any).hasOwner === 'function'
        ? cdpSessionManager.hasOwner(tabId, DEBUGGER_OWNER)
        : Boolean(state);
    if (ownsAttachment) {
      await cdpSessionManager.detach(tabId, DEBUGGER_OWNER).catch(() => undefined);
    }
    return {
      success: true,
      tabId,
      action: 'stop',
      wasPaused,
      clearedBreakpoints,
      detached: ownsAttachment,
    };
  }

  // ==================== Scripts ====================

  async listScripts(
    tabId: number,
    options: { urlContains?: string; regex?: boolean; offset?: number; limit?: number } = {},
  ): Promise<{
    tabId: number;
    scripts: Array<Record<string, unknown>>;
    total: number;
    offset: number;
    limit: number;
    hasMore: boolean;
  }> {
    const state = await this.ensureEnabled(tabId);
    this.touch(state);
    const result = state.scripts.list(options);
    return {
      tabId,
      scripts: result.scripts.map(formatScriptMeta),
      total: result.total,
      offset: result.offset,
      limit: result.limit,
      hasMore: result.hasMore,
    };
  }

  async fetchScriptSource(state: TabDebuggerState, scriptId: string): Promise<string> {
    const cached = state.sourceCache.get(scriptId);
    if (cached !== undefined) return cached;
    const meta = state.scripts.get(scriptId);
    if (meta?.length !== undefined && meta.length > MAX_SCRIPT_SOURCE_BYTES) {
      throw new Error(
        `Script ${scriptId} source is ${meta.length} characters, over the ` +
          `${MAX_SCRIPT_SOURCE_BYTES}-character source limit; refusing to fetch it`,
      );
    }
    const res = await cdpSessionManager.sendCommand<{ scriptSource?: string }>(
      state.tabId,
      'Debugger.getScriptSource',
      { scriptId },
      { timeoutMs: CDP_SCRIPT_SOURCE_TIMEOUT_MS },
    );
    const source = typeof res?.scriptSource === 'string' ? res.scriptSource : '';
    const bytes = utf8Bytes(source);
    if (bytes > MAX_SCRIPT_SOURCE_BYTES) {
      throw new Error(
        `Script ${scriptId} source is ${bytes} bytes, over the ` +
          `${MAX_SCRIPT_SOURCE_BYTES}-byte source limit; refusing to retain it`,
      );
    }
    state.sourceCache.set(scriptId, source);
    return source;
  }

  async searchScripts(tabId: number, params: ScriptSearchParams): Promise<ScriptSearchOutcome> {
    const state = await this.ensureEnabled(tabId);
    this.touch(state);
    return searchScripts(
      state.scripts,
      (scriptId) => this.fetchScriptSource(state, scriptId),
      params,
    );
  }

  async getScript(
    tabId: number,
    options: { scriptId?: string; url?: string; offset?: number; maxBytes?: number },
  ): Promise<Record<string, unknown>> {
    const state = await this.ensureEnabled(tabId);
    this.touch(state);
    const meta = this.resolveScriptMeta(state, options);
    const source = await this.fetchScriptSource(state, meta.scriptId);
    const offsetRaw = Number(options.offset);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
    const maxRaw = Number(options.maxBytes);
    const maxBytes = Number.isFinite(maxRaw)
      ? Math.max(1024, Math.min(2 * 1024 * 1024, Math.floor(maxRaw)))
      : 200 * 1024;
    const slice = offset > 0 ? source.slice(offset) : source;
    const encoded = new TextEncoder().encode(slice);
    let returned = slice;
    let truncated = false;
    if (encoded.length > maxBytes) {
      returned = new TextDecoder().decode(encoded.slice(0, maxBytes));
      truncated = true;
    }
    return {
      tabId,
      scriptId: meta.scriptId,
      url: meta.url,
      ...(meta.sourceMapURL ? { sourceMapURL: meta.sourceMapURL } : {}),
      totalLength: source.length,
      totalBytes: utf8Bytes(source),
      offset,
      returnedLength: returned.length,
      maxBytes,
      truncated,
      source: returned,
    };
  }

  private resolveScriptMeta(
    state: TabDebuggerState,
    options: { scriptId?: string; url?: string },
  ): Pick<ScriptMeta, 'scriptId' | 'url' | 'sourceMapURL'> & Partial<ScriptMeta> {
    if (options.scriptId) {
      const meta = state.scripts.get(options.scriptId);
      return meta ?? { scriptId: options.scriptId, url: '' };
    }
    const url = typeof options.url === 'string' ? options.url.trim() : '';
    if (!url) throw new Error('scriptId or url is required');
    const meta = state.scripts.findByUrl(url);
    if (!meta) {
      throw new Error(
        `No script matching url "${url}" (${state.scripts.size} scripts parsed). ` +
          'Use chrome_debugger_script action=list/search after the debugger has seen the page.',
      );
    }
    return meta;
  }

  /** Resolve and fetch a script source for saving. */
  async getScriptForSave(
    tabId: number,
    options: { scriptId?: string; url?: string },
  ): Promise<{ meta: Pick<ScriptMeta, 'scriptId' | 'url'> & Partial<ScriptMeta>; source: string }> {
    const state = await this.ensureEnabled(tabId);
    this.touch(state);
    const meta = this.resolveScriptMeta(state, options);
    const source = await this.fetchScriptSource(state, meta.scriptId);
    return { meta, source };
  }

  // ==================== Paused frame inspection ====================

  private requirePausedState(tabId: number): TabDebuggerState & { paused: RawPauseState } {
    const state = this.states.get(tabId);
    if (!state?.paused) {
      throw new Error(
        `Page is not paused on tab ${tabId}. Call chrome_debugger_control action="wait" or set a breakpoint and trigger it first.`,
      );
    }
    return state as TabDebuggerState & { paused: RawPauseState };
  }

  private resolvePausedFrame(
    state: TabDebuggerState & { paused: RawPauseState },
    options: { callFrameId?: string; frameIndex?: number },
  ): { frame: any; index: number } {
    const frames = state.paused.callFrames;
    if (frames.length === 0) throw new Error('Paused state has no call frames');
    if (typeof options.callFrameId === 'string' && options.callFrameId) {
      const index = frames.findIndex((frame) => frame.callFrameId === options.callFrameId);
      if (index < 0) throw new Error(`callFrameId "${options.callFrameId}" was not found`);
      return { frame: frames[index], index };
    }
    const rawIndex = options.frameIndex;
    const index = Number.isFinite(Number(rawIndex)) ? Math.floor(Number(rawIndex)) : 0;
    if (index < 0 || index >= frames.length) {
      throw new Error(`frameIndex ${index} is out of range (0..${frames.length - 1})`);
    }
    return { frame: frames[index], index };
  }

  inspectFrames(
    tabId: number,
    options: { limit?: number; offset?: number } = {},
  ): Record<string, unknown> {
    const state = this.requirePausedState(tabId);
    const limitRaw = Number(options.limit);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(200, Math.floor(limitRaw)))
      : 100;
    const offsetRaw = Number(options.offset);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
    const frames = state.paused.callFrames;
    const page = frames.slice(offset, offset + limit);
    return {
      tabId,
      reason: state.paused.snapshot.reason,
      pausedAt: state.paused.snapshot.pausedAt,
      hitBreakpoints: state.paused.hitBreakpoints,
      frameCount: frames.length,
      offset,
      limit,
      frames: page.map((frame, index) => formatCallFrameDetail(frame, offset + index)),
      ...(offset + page.length < frames.length ? { truncated: true } : {}),
    };
  }

  inspectScopes(
    tabId: number,
    options: { callFrameId?: string; frameIndex?: number } = {},
  ): Record<string, unknown> {
    const state = this.requirePausedState(tabId);
    const { frame, index } = this.resolvePausedFrame(state, options);
    const scopeChain: any[] = Array.isArray(frame?.scopeChain) ? frame.scopeChain : [];
    const scopes = scopeChain.map((scope, scopeIndex) => ({
      scopeIndex,
      type: String(scope?.type ?? 'unknown'),
      ...(typeof scope?.name === 'string' && scope.name ? { name: scope.name } : {}),
      object: summarizeRemoteObject(scope?.object, {
        includeObjectId: true,
        includePreview: false,
        includeValue: false,
      }),
    }));
    return {
      tabId,
      callFrameId: String(frame?.callFrameId ?? ''),
      frameIndex: index,
      functionName: frame?.functionName || '(anonymous)',
      url: frame?.url || '',
      scopes,
    };
  }

  async inspectScopeProps(
    tabId: number,
    options: {
      objectId?: string;
      callFrameId?: string;
      frameIndex?: number;
      scopeIndex?: number;
      ownProperties?: boolean;
      offset?: number;
      limit?: number;
    } = {},
  ): Promise<Record<string, unknown>> {
    const state = this.requirePausedState(tabId);
    let objectId = typeof options.objectId === 'string' ? options.objectId.trim() : '';
    if (!objectId) {
      const { frame } = this.resolvePausedFrame(state, options);
      const scopeIndexRaw = Number(options.scopeIndex);
      const scopeIndex = Number.isFinite(scopeIndexRaw) ? Math.floor(scopeIndexRaw) : 0;
      const scopes: any[] = Array.isArray(frame?.scopeChain) ? frame.scopeChain : [];
      const scope = scopes[scopeIndex];
      if (!scope) {
        throw new Error(
          `scopeIndex ${scopeIndex} is out of range (0..${Math.max(0, scopes.length - 1)})`,
        );
      }
      objectId = scope?.object?.objectId;
      if (!objectId) {
        throw new Error(
          `Scope ${scopeIndex} (${scope?.type ?? 'unknown'}) has no objectId to inspect`,
        );
      }
    }
    const res = await cdpSessionManager.sendCommand<any>(
      tabId,
      'Runtime.getProperties',
      {
        objectId,
        ownProperties: options.ownProperties !== false,
        accessorPropertiesOnly: false,
        generatePreview: true,
      },
      { timeoutMs: CDP_EVAL_TIMEOUT_MS },
    );
    if (res?.exceptionDetails) {
      throw new Error(`Runtime.getProperties failed: ${res.exceptionDetails.text ?? 'exception'}`);
    }
    const all = (Array.isArray(res?.result) ? res.result : []).map(summarizePropertyDescriptor);
    const offsetRaw = Number(options.offset);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
    const limitRaw = Number(options.limit);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, Math.floor(limitRaw))) : 50;
    const page = all.slice(offset, offset + limit);
    const internal = Array.isArray(res?.internalProperties)
      ? res.internalProperties.slice(0, 20).map((prop: any) => ({
          name: String(prop?.name ?? ''),
          value: summarizeRemoteObject(prop?.value),
        }))
      : [];
    return {
      tabId,
      objectId,
      total: all.length,
      offset,
      limit,
      hasMore: offset + page.length < all.length,
      properties: page,
      ...(internal.length ? { internalProperties: internal } : {}),
    };
  }

  async evaluateOnCallFrame(
    tabId: number,
    options: {
      expression: string;
      callFrameId?: string;
      frameIndex?: number;
      returnByValue?: boolean;
      awaitPromise?: boolean;
      throwOnSideEffect?: boolean;
      silent?: boolean;
      generatePreview?: boolean;
      includeCommandLineAPI?: boolean;
      objectGroup?: string;
    },
  ): Promise<Record<string, unknown>> {
    const state = this.requirePausedState(tabId);
    const expression = typeof options.expression === 'string' ? options.expression.trim() : '';
    if (!expression) throw new Error('expression is required');
    const { frame, index } = this.resolvePausedFrame(state, options);
    const callFrameId = String(frame.callFrameId);
    const awaitPromise = options.awaitPromise === true;
    const returnByValue = options.returnByValue === true;
    // Evaluate the expression directly: wrapping it in an async IIFE creates
    // a new promise whose adoption microtask cannot run while paused, leaving
    // an already-fulfilled inner promise looking pending.
    const evalExpression = expression;
    const cdpParams: Record<string, unknown> = {
      callFrameId,
      expression: evalExpression,
      silent: options.silent === true,
      returnByValue: awaitPromise ? false : returnByValue,
      generatePreview: options.generatePreview !== false,
      throwOnSideEffect: options.throwOnSideEffect === true,
    };
    if (options.includeCommandLineAPI === true) cdpParams.includeCommandLineAPI = true;
    if (typeof options.objectGroup === 'string' && options.objectGroup) {
      cdpParams.objectGroup = options.objectGroup;
    }
    const res = await cdpSessionManager.sendCommand<any>(
      tabId,
      'Debugger.evaluateOnCallFrame',
      cdpParams,
      { timeoutMs: CDP_EVAL_TIMEOUT_MS },
    );
    let remote = res?.result;
    let exceptionDetails = res?.exceptionDetails;
    let awaitedState: string | undefined;
    if (awaitPromise && !exceptionDetails && remote?.objectId) {
      // Awaiting via Runtime.awaitPromise deadlocks while the renderer is paused
      // (microtasks do not run until execution resumes). Inspect the promise's
      // internal state instead: fulfilled values are returned synchronously,
      // rejected ones surface as exception details, pending ones report a note.
      const inspected = await cdpSessionManager.sendCommand<any>(
        tabId,
        'Runtime.getProperties',
        { objectId: remote.objectId, ownProperties: false, generatePreview: false },
        { timeoutMs: CDP_EVAL_TIMEOUT_MS },
      );
      const internal: any[] = Array.isArray(inspected?.internalProperties)
        ? inspected.internalProperties
        : [];
      const stateProp = internal.find((prop) => prop?.name === '[[PromiseState]]');
      const resultProp = internal.find((prop) => prop?.name === '[[PromiseResult]]');
      const detectedState =
        typeof stateProp?.value?.value === 'string' ? stateProp.value.value : undefined;
      // Only promise objects (subtype=promise or carrying [[PromiseState]]) are
      // awaited; a plain object returned by the expression is NOT pending.
      const isPromise = remote?.subtype === 'promise' || detectedState !== undefined;
      if (isPromise) {
        const state = detectedState ?? 'pending';
        awaitedState = state;
        if (state === 'fulfilled') {
          remote = resultProp ? resultProp.value : { type: 'undefined' };
        } else if (state === 'rejected') {
          exceptionDetails = {
            text: 'Uncaught (in promise)',
            exception: resultProp?.value ?? { type: 'undefined' },
          };
          remote = undefined;
        }
      }
    }
    const out: Record<string, unknown> = {
      tabId,
      callFrameId,
      frameIndex: index,
      awaitPromise,
      result: summarizeRemoteObject(remote, {
        includeObjectId: true,
        includePreview: options.generatePreview !== false,
        includeValue: true,
      }),
    };
    if (awaitPromise) {
      if (awaitedState) out.awaitPromiseState = awaitedState;
      if (awaitedState === 'pending') {
        out.awaitPromisePending = true;
        out.note =
          'Promise is still pending; microtasks do not run while the renderer is paused. ' +
          'Resume execution or evaluate without awaitPromise.';
      }
    }
    const exception = exceptionSummary(exceptionDetails);
    if (exception) out.exceptionDetails = exception;
    return out;
  }
}

export const debuggerHub = new DebuggerHub();
