import type { BreakpointKind } from './types';

export const BREAKPOINT_KINDS: BreakpointKind[] = [
  'url',
  'script',
  'xhr',
  'dom',
  'event',
  'exception',
  'function',
];

export const DOM_MUTATION_TYPES = ['subtree-modified', 'attribute-modified', 'node-removed'];
export const EXCEPTION_STATES = ['none', 'uncaught', 'all'];

export interface NormalizedBreakpointAdd {
  kind: BreakpointKind;
  url?: string;
  urlRegex?: string;
  scriptId?: string;
  text?: string;
  lineNumber?: number;
  columnNumber?: number;
  condition?: string;
  xhrUrl?: string;
  nodeId?: number;
  selector?: string;
  mutationType?: string;
  eventName?: string;
  targetName?: string;
  exceptionState?: string;
  expression?: string;
  cdpMethod?: string;
  cdpParams?: Record<string, unknown>;
}

function requireLineNumber(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw new Error('lineNumber must be a non-negative integer (0-based, CDP line number)');
  }
  return num;
}

function optionalColumn(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw new Error('columnNumber must be a non-negative integer (0-based, CDP column number)');
  }
  return num;
}

function optionalCondition(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error('condition must be a string');
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

/**
 * Validate and normalize chrome_debugger_breakpoint action=add arguments into
 * CDP-ready parameters (or resolution instructions for script/dom/function).
 */
export function buildBreakpointAddRequest(args: any): NormalizedBreakpointAdd {
  const rawType = typeof args?.type === 'string' ? args.type.trim().toLowerCase() : '';
  if (!BREAKPOINT_KINDS.includes(rawType as BreakpointKind)) {
    throw new Error(`type must be one of: ${BREAKPOINT_KINDS.join(', ')}`);
  }
  const kind = rawType as BreakpointKind;
  const condition = optionalCondition(args?.condition);

  switch (kind) {
    case 'url': {
      const url = typeof args?.url === 'string' ? args.url.trim() : '';
      const urlRegex = typeof args?.urlRegex === 'string' ? args.urlRegex.trim() : '';
      if (url && urlRegex) throw new Error('provide either url or urlRegex for type=url, not both');
      if (!url && !urlRegex) throw new Error('url or urlRegex is required for type=url');
      if (urlRegex) {
        try {
          new RegExp(urlRegex);
        } catch (error: any) {
          throw new Error(`urlRegex is not a valid regular expression: ${error?.message ?? error}`);
        }
      }
      const lineNumber = requireLineNumber(args?.lineNumber);
      const columnNumber = optionalColumn(args?.columnNumber);
      const cdpParams: Record<string, unknown> = { lineNumber };
      if (url) cdpParams.url = url;
      else cdpParams.urlRegex = urlRegex;
      if (columnNumber !== undefined) cdpParams.columnNumber = columnNumber;
      if (condition) cdpParams.condition = condition;
      return {
        kind,
        url: url || undefined,
        urlRegex: urlRegex || undefined,
        lineNumber,
        columnNumber,
        condition,
        cdpMethod: 'Debugger.setBreakpointByUrl',
        cdpParams,
      };
    }
    case 'script': {
      const scriptId =
        typeof args?.scriptId === 'string' && args.scriptId.trim()
          ? args.scriptId.trim()
          : undefined;
      const text =
        typeof args?.text === 'string' && args.text.trim() ? args.text.trim() : undefined;
      if (!scriptId && !text) throw new Error('scriptId or text is required for type=script');
      const lineNumber = requireLineNumber(args?.lineNumber);
      const columnNumber = optionalColumn(args?.columnNumber);
      return {
        kind,
        scriptId,
        text,
        lineNumber,
        columnNumber,
        condition,
        cdpMethod: 'Debugger.setBreakpoint',
      };
    }
    case 'xhr': {
      const url = args?.url ?? args?.xhrUrl;
      if (typeof url !== 'string') {
        throw new Error('url is required for type=xhr (use "" to match every XHR)');
      }
      const xhrUrl = url.trim();
      return {
        kind,
        xhrUrl,
        cdpMethod: 'DOMDebugger.setXHRBreakpoint',
        cdpParams: { url: xhrUrl },
      };
    }
    case 'dom': {
      const mutationTypeRaw = String(
        args?.mutationType ?? args?.domType ?? 'subtree-modified',
      ).trim();
      if (!DOM_MUTATION_TYPES.includes(mutationTypeRaw)) {
        throw new Error(`mutationType must be one of: ${DOM_MUTATION_TYPES.join(', ')}`);
      }
      const selector =
        typeof args?.selector === 'string' && args.selector.trim()
          ? args.selector.trim()
          : undefined;
      let nodeId: number | undefined;
      if (args?.nodeId !== undefined && args?.nodeId !== null) {
        const parsed = Number(args.nodeId);
        if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
          throw new Error('nodeId must be a positive integer');
        }
        nodeId = parsed;
      }
      if (!nodeId && !selector) {
        throw new Error('nodeId or selector is required for type=dom');
      }
      return {
        kind,
        nodeId,
        selector,
        mutationType: mutationTypeRaw,
        cdpMethod: 'DOMDebugger.setDOMBreakpoint',
        ...(nodeId ? { cdpParams: { nodeId, type: mutationTypeRaw } } : {}),
      };
    }
    case 'event': {
      const eventName = requireNonEmptyString(args?.eventName, 'eventName');
      const targetName =
        typeof args?.targetName === 'string' && args.targetName.trim()
          ? args.targetName.trim()
          : undefined;
      const cdpParams: Record<string, unknown> = { eventName };
      if (targetName) cdpParams.targetName = targetName;
      return {
        kind,
        eventName,
        targetName,
        cdpMethod: 'DOMDebugger.setEventListenerBreakpoint',
        cdpParams,
      };
    }
    case 'exception': {
      const raw = String(args?.state ?? args?.exceptionState ?? 'uncaught')
        .trim()
        .toLowerCase();
      const normalized = raw === 'caught' ? 'all' : raw;
      if (!EXCEPTION_STATES.includes(normalized)) {
        throw new Error(`state must be one of: ${EXCEPTION_STATES.join(', ')}`);
      }
      return {
        kind,
        exceptionState: normalized,
        cdpMethod: 'Debugger.setPauseOnExceptions',
        cdpParams: { state: normalized },
      };
    }
    case 'function': {
      const expressionRaw = args?.expression ?? args?.functionDeclaration;
      const expression = requireNonEmptyString(
        expressionRaw,
        'expression (or functionDeclaration)',
      );
      return {
        kind,
        expression,
        condition,
        cdpMethod: 'Debugger.setBreakpointOnFunctionCall',
      };
    }
    default:
      throw new Error(`type must be one of: ${BREAKPOINT_KINDS.join(', ')}`);
  }
}

export function buildScriptBreakpointParams(
  scriptId: string,
  lineNumber: number,
  columnNumber?: number,
  condition?: string,
): Record<string, unknown> {
  const location: Record<string, unknown> = { scriptId, lineNumber };
  if (columnNumber !== undefined) location.columnNumber = columnNumber;
  const params: Record<string, unknown> = { location };
  if (condition) params.condition = condition;
  return params;
}

export function buildFunctionBreakpointParams(
  objectId: string,
  condition?: string,
): Record<string, unknown> {
  const params: Record<string, unknown> = { objectId };
  if (condition) params.condition = condition;
  return params;
}

export function buildDomBreakpointParams(
  nodeId: number,
  mutationType: string,
): Record<string, unknown> {
  return { nodeId, type: mutationType };
}

export function buildEventBreakpointParams(
  eventName: string,
  targetName?: string,
): Record<string, unknown> {
  const params: Record<string, unknown> = { eventName };
  if (targetName) params.targetName = targetName;
  return params;
}
