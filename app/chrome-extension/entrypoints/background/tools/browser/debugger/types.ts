/**
 * Shared types for the CDP Debugger toolset (breakpoints, pause inspection,
 * script source access). Kept free of chrome.* references so the formatting
 * and registry helpers can be unit-tested in isolation.
 */

export type BreakpointKind = 'url' | 'script' | 'xhr' | 'dom' | 'event' | 'exception' | 'function';

export interface ScriptMeta {
  scriptId: string;
  url: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  executionContextId?: number;
  hash?: string;
  /** Source length reported by V8 (characters), when available. */
  length?: number;
  sourceMapURL?: string;
  isModule?: boolean;
  isLiveEdit?: boolean;
  embedderName?: string;
  parsedAt: number;
}

export interface PauseLocation {
  scriptId: string;
  /** 0-based, matching CDP. */
  lineNumber: number;
  /** 0-based, matching CDP. */
  columnNumber: number;
  /** 1-based convenience line. */
  line: number;
  /** 1-based convenience column. */
  column: number;
}

export interface CallFrameSummary {
  /** 0-based index into Debugger.paused callFrames. */
  index: number;
  callFrameId: string;
  functionName: string;
  url: string;
  location: PauseLocation;
  scopeCount: number;
}

export interface PauseSnapshot {
  tabId: number;
  pausedAt: number;
  reason: string;
  hitBreakpoints: string[];
  data?: string;
  topFrame?: CallFrameSummary;
  callFrames: CallFrameSummary[];
  /** True when the original stack had more frames than were summarized. */
  truncated?: boolean;
  /** Original number of call frames in the CDP paused event, when truncated. */
  totalCallFrames?: number;
}

export interface BreakpointRecord {
  breakpointId: string;
  kind: BreakpointKind;
  createdAt: number;
  /** CDP-side id for Debugger.setBreakpoint* breakpoints. */
  cdpBreakpointId?: string;
  url?: string;
  urlRegex?: string;
  scriptId?: string;
  lineNumber?: number;
  columnNumber?: number;
  condition?: string;
  locations?: Array<{
    scriptId: string;
    lineNumber: number;
    columnNumber: number;
    line: number;
    column: number;
    url?: string;
  }>;
  xhrUrl?: string;
  nodeId?: number;
  mutationType?: string;
  eventName?: string;
  targetName?: string;
  exceptionState?: string;
  expression?: string;
  objectId?: string;
}
