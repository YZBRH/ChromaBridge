/**
 * Compact CDP Network.Initiator descriptors so captured requests can carry the
 * JS call stack that triggered them without dumping the full protocol object.
 */

export interface CompactInitiatorFrame {
  functionName: string;
  url: string;
  lineNumber?: number;
  columnNumber?: number;
}

export interface CompactInitiatorStack {
  callFrames: CompactInitiatorFrame[];
  description?: string;
  parent?: CompactInitiatorStack;
}

export interface CompactInitiator {
  type?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  stack?: CompactInitiatorStack;
}

export interface CompactInitiatorOptions {
  maxFrames?: number;
  maxParentFrames?: number;
  maxParentDepth?: number;
  maxUrlLength?: number;
  maxFunctionNameLength?: number;
  maxDescriptionLength?: number;
}

const DEFAULTS = {
  maxFrames: 12,
  maxParentFrames: 8,
  maxParentDepth: 2,
  maxUrlLength: 512,
  maxFunctionNameLength: 120,
  maxDescriptionLength: 200,
};

function clip(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function compactFrames(
  stack: any,
  maxFrames: number,
  options: Required<CompactInitiatorOptions>,
): CompactInitiatorFrame[] {
  const frames: any[] = Array.isArray(stack?.callFrames) ? stack.callFrames : [];
  return frames.slice(0, maxFrames).map((frame) => {
    const out: CompactInitiatorFrame = {
      functionName: clip(frame?.functionName, options.maxFunctionNameLength) || '',
      url: clip(frame?.url, options.maxUrlLength) || '',
    };
    const lineNumber = finiteNumber(frame?.lineNumber);
    const columnNumber = finiteNumber(frame?.columnNumber);
    if (lineNumber !== undefined) out.lineNumber = lineNumber;
    if (columnNumber !== undefined) out.columnNumber = columnNumber;
    return out;
  });
}

function compactStack(
  stack: any,
  depth: number,
  options: Required<CompactInitiatorOptions>,
): CompactInitiatorStack | undefined {
  if (!stack || typeof stack !== 'object') return undefined;
  const maxFrames = depth === 0 ? options.maxFrames : options.maxParentFrames;
  const callFrames = compactFrames(stack, maxFrames, options);
  const description = clip(stack.description, options.maxDescriptionLength);
  const parent =
    depth < options.maxParentDepth && stack.parent
      ? compactStack(stack.parent, depth + 1, options)
      : undefined;
  if (callFrames.length === 0 && !description && !parent) return undefined;
  const out: CompactInitiatorStack = { callFrames };
  if (description) out.description = description;
  if (parent) out.parent = parent;
  return out;
}

/**
 * Extract a bounded initiator summary from Network.requestWillBeSent params.
 * Returns undefined when the initiator has no useful information.
 */
export function compactInitiator(
  initiator: any,
  overrides: CompactInitiatorOptions = {},
): CompactInitiator | undefined {
  if (!initiator || typeof initiator !== 'object') return undefined;
  const options: Required<CompactInitiatorOptions> = { ...DEFAULTS, ...overrides };
  const out: CompactInitiator = {};
  if (typeof initiator.type === 'string' && initiator.type) out.type = initiator.type;
  const url = clip(initiator.url, options.maxUrlLength);
  if (url) out.url = url;
  const lineNumber = finiteNumber(initiator.lineNumber);
  const columnNumber = finiteNumber(initiator.columnNumber);
  if (lineNumber !== undefined) out.lineNumber = lineNumber;
  if (columnNumber !== undefined) out.columnNumber = columnNumber;
  const stack = compactStack(initiator.stack, 0, options);
  if (stack) out.stack = stack;
  return Object.keys(out).length > 0 ? out : undefined;
}
