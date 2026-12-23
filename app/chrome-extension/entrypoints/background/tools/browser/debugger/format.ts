import type { CallFrameSummary, PauseLocation, PauseSnapshot, ScriptMeta } from './types';

export const MAX_PAUSE_DATA_CHARS = 512;
export const MAX_DESCRIPTION_CHARS = 1000;
export const MAX_PREVIEW_PROPERTIES = 20;
/** Cap frames summarized into the compact pause snapshot (deep recursion guard). */
export const MAX_PAUSE_SNAPSHOT_FRAMES = 50;

export function truncateText(value: unknown, maxChars: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : String(value);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function toPauseLocation(location: any): PauseLocation {
  const scriptId = String(location?.scriptId ?? '');
  const lineNumber = Number.isFinite(location?.lineNumber) ? Number(location.lineNumber) : 0;
  const columnNumber = Number.isFinite(location?.columnNumber) ? Number(location.columnNumber) : 0;
  return {
    scriptId,
    lineNumber,
    columnNumber,
    line: lineNumber + 1,
    column: columnNumber + 1,
  };
}

/**
 * Build the compact pause snapshot returned by control status/wait and
 * persisted in the CDP session manager pause registry.
 */
export function buildPauseSnapshot(
  tabId: number,
  params: any,
  pausedAt: number = Date.now(),
): PauseSnapshot {
  const rawFrames: any[] = Array.isArray(params?.callFrames) ? params.callFrames : [];
  const totalFrames = rawFrames.length;
  const callFrames: CallFrameSummary[] = rawFrames
    .slice(0, MAX_PAUSE_SNAPSHOT_FRAMES)
    .map((frame, index) => ({
      index,
      callFrameId: String(frame?.callFrameId ?? ''),
      functionName:
        typeof frame?.functionName === 'string' && frame.functionName
          ? frame.functionName
          : '(anonymous)',
      url: typeof frame?.url === 'string' ? frame.url : '',
      location: toPauseLocation(frame?.location),
      scopeCount: Array.isArray(frame?.scopeChain) ? frame.scopeChain.length : 0,
    }));
  const snapshot: PauseSnapshot = {
    tabId,
    pausedAt,
    reason: typeof params?.reason === 'string' && params.reason ? params.reason : 'unknown',
    hitBreakpoints: Array.isArray(params?.hitBreakpoints)
      ? params.hitBreakpoints.filter((id: unknown): id is string => typeof id === 'string')
      : [],
    callFrames,
  };
  if (totalFrames > MAX_PAUSE_SNAPSHOT_FRAMES) {
    snapshot.truncated = true;
    snapshot.totalCallFrames = totalFrames;
  }
  if (callFrames.length > 0) snapshot.topFrame = callFrames[0];
  if (params?.data !== undefined && params?.data !== null) {
    let dataText: string;
    try {
      dataText = typeof params.data === 'string' ? params.data : JSON.stringify(params.data);
    } catch {
      dataText = String(params.data);
    }
    snapshot.data = truncateText(dataText, MAX_PAUSE_DATA_CHARS);
  }
  return snapshot;
}

export interface RemoteObjectSummary {
  type?: string;
  subtype?: string;
  className?: string;
  description?: string;
  value?: unknown;
  unserializableValue?: string;
  objectId?: string;
  preview?: unknown;
}

/** Compact a CDP RemoteObject without dropping primitive values. */
export function summarizeRemoteObject(
  remote: any,
  options: { includeObjectId?: boolean; includePreview?: boolean; includeValue?: boolean } = {},
): RemoteObjectSummary | undefined {
  if (!remote || typeof remote !== 'object') return undefined;
  const includeObjectId = options.includeObjectId !== false;
  const includeValue = options.includeValue !== false;
  const summary: RemoteObjectSummary = {};
  if (typeof remote.type === 'string') summary.type = remote.type;
  if (typeof remote.subtype === 'string') summary.subtype = remote.subtype;
  if (typeof remote.className === 'string') summary.className = remote.className;
  if (typeof remote.description === 'string') {
    summary.description = truncateText(remote.description, MAX_DESCRIPTION_CHARS);
  }
  if (includeValue && remote.value !== undefined) summary.value = remote.value;
  if (typeof remote.unserializableValue === 'string') {
    summary.unserializableValue = remote.unserializableValue;
  }
  if (includeObjectId && typeof remote.objectId === 'string') summary.objectId = remote.objectId;
  if (options.includePreview !== false && remote.preview && typeof remote.preview === 'object') {
    summary.preview = compactPreview(remote.preview);
  }
  return summary;
}

function compactPreview(preview: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof preview.type === 'string') out.type = preview.type;
  if (typeof preview.subtype === 'string') out.subtype = preview.subtype;
  if (typeof preview.description === 'string') {
    out.description = truncateText(preview.description, MAX_DESCRIPTION_CHARS);
  }
  if (preview.overflow === true) out.overflow = true;
  if (Array.isArray(preview.properties)) {
    out.properties = preview.properties.slice(0, MAX_PREVIEW_PROPERTIES).map((prop: any) => ({
      name: String(prop?.name ?? ''),
      type: prop?.type,
      ...(prop?.value !== undefined ? { value: prop.value } : {}),
      ...(typeof prop?.description === 'string'
        ? { description: truncateText(prop.description, 200) }
        : {}),
    }));
    if (preview.properties.length > MAX_PREVIEW_PROPERTIES) out.truncated = true;
  }
  return out;
}

/** Format a property descriptor returned by Runtime.getProperties. */
export function summarizePropertyDescriptor(descriptor: any): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: String(descriptor?.name ?? ''),
  };
  if (descriptor?.enumerable === true) out.enumerable = true;
  if (descriptor?.configurable === true) out.configurable = true;
  if (typeof descriptor?.isOwn === 'boolean') out.isOwn = descriptor.isOwn;
  if (descriptor?.value) out.value = summarizeRemoteObject(descriptor.value);
  if (descriptor?.get) out.get = summarizeRemoteObject(descriptor.get, { includeObjectId: true });
  if (descriptor?.set) out.set = summarizeRemoteObject(descriptor.set, { includeObjectId: true });
  if (descriptor?.symbol) out.symbol = summarizeRemoteObject(descriptor.symbol);
  if (typeof descriptor?.wasThrown === 'boolean') out.wasThrown = descriptor.wasThrown;
  return out;
}

/** Detailed call frame view (used by chrome_debugger_inspect action=frames). */
export function formatCallFrameDetail(frame: any, index: number): Record<string, unknown> {
  const location = toPauseLocation(frame?.location);
  const scopes = Array.isArray(frame?.scopeChain)
    ? frame.scopeChain.map((scope: any, scopeIndex: number) => ({
        scopeIndex,
        type: String(scope?.type ?? 'unknown'),
        ...(typeof scope?.name === 'string' && scope.name ? { name: scope.name } : {}),
        object: summarizeRemoteObject(scope?.object, {
          includeObjectId: true,
          includePreview: false,
        }),
      }))
    : [];
  return {
    index,
    callFrameId: String(frame?.callFrameId ?? ''),
    functionName:
      typeof frame?.functionName === 'string' && frame.functionName
        ? frame.functionName
        : '(anonymous)',
    url: typeof frame?.url === 'string' ? frame.url : '',
    location,
    scopeChain: scopes,
    ...(frame?.this ? { this: summarizeRemoteObject(frame.this, { includePreview: true }) } : {}),
    ...(frame?.returnValue
      ? { returnValue: summarizeRemoteObject(frame.returnValue, { includePreview: true }) }
      : {}),
  };
}

/** Compact script metadata for chrome_debugger_script action=list. */
export function formatScriptMeta(meta: ScriptMeta): Record<string, unknown> {
  return {
    scriptId: meta.scriptId,
    url: meta.url,
    length: meta.length ?? null,
    startLine: meta.startLine,
    startColumn: meta.startColumn,
    endLine: meta.endLine,
    endColumn: meta.endColumn,
    ...(meta.executionContextId !== undefined
      ? { executionContextId: meta.executionContextId }
      : {}),
    ...(meta.sourceMapURL ? { sourceMapURL: meta.sourceMapURL, hasSourceMap: true } : {}),
    hasSourceMap: Boolean(meta.sourceMapURL),
    ...(meta.isModule ? { isModule: true } : {}),
  };
}
