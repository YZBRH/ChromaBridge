/**
 * Output formatting and truncation helpers for JavaScript execution results.
 *
 * Provides depth/size-limited serialization of evaluated values and caps the
 * returned text (default 50 KB). Values are returned as-is: no credential
 * redaction or content rewriting is applied.
 */

export const DEFAULT_MAX_OUTPUT_BYTES = 50 * 1024;

export interface OutputSanitizerOptions {
  maxBytes?: number;
  maxDepth?: number;
  maxArrayLength?: number;
  maxObjectKeys?: number;
  maxStringLength?: number;
}

export interface SanitizedOutput {
  text: string;
  truncated: boolean;
  originalBytes: number;
}

const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_ARRAY_LENGTH = 200;
const DEFAULT_MAX_OBJECT_KEYS = 200;
const DEFAULT_MAX_STRING_LENGTH = 10_000;

/**
 * Serialize a value for output and enforce the byte budget.
 */
export function sanitizeAndLimitOutput(
  value: unknown,
  options: OutputSanitizerOptions = {},
): SanitizedOutput {
  const maxBytes = normalizePositiveInt(options.maxBytes, DEFAULT_MAX_OUTPUT_BYTES);
  const maxDepth = normalizePositiveInt(options.maxDepth, DEFAULT_MAX_DEPTH);
  const maxArrayLength = normalizePositiveInt(options.maxArrayLength, DEFAULT_MAX_ARRAY_LENGTH);
  const maxObjectKeys = normalizePositiveInt(options.maxObjectKeys, DEFAULT_MAX_OBJECT_KEYS);
  const maxStringLength = normalizePositiveInt(options.maxStringLength, DEFAULT_MAX_STRING_LENGTH);

  const { limited, exhausted } = limitValue(value, {
    maxBytes,
    maxDepth,
    maxArrayLength,
    maxObjectKeys,
    maxStringLength,
  });

  const formatted = formatValueForOutput(limited);
  const truncated = truncateTextBytes(formatted, maxBytes);

  return {
    text: truncated.text,
    truncated: exhausted || truncated.truncated,
    originalBytes: truncated.originalBytes,
  };
}

function limitValue(
  value: unknown,
  limits: {
    maxBytes: number;
    maxDepth: number;
    maxArrayLength: number;
    maxObjectKeys: number;
    maxStringLength: number;
  },
): { limited: unknown; exhausted: boolean } {
  const { maxDepth, maxArrayLength, maxObjectKeys, maxStringLength } = limits;
  // Track only the current ancestor chain: repeated references to the same
  // object are valid JSON data and must not be reported as circular.
  const ancestors = new WeakSet<object>();

  // Bound expansion before JSON.stringify: even cached shared objects would
  // be serialized once per path. Charge each visit plus key/string lengths.
  let remaining = Math.min(1_000_000, Math.max(1024, limits.maxBytes * 2));
  let exhausted = false;
  const walk = (v: unknown, depth: number): unknown => {
    remaining--;
    if (depth < 0) return '[MaxDepth]';

    if (typeof v === 'string') {
      remaining -= Math.min(v.length, maxStringLength);
      if (v.length > maxStringLength) {
        return `${v.slice(0, maxStringLength)}... [truncated ${v.length - maxStringLength} chars]`;
      }
      return v;
    }

    if (
      v === null ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      typeof v === 'bigint' ||
      typeof v === 'undefined'
    ) {
      return v;
    }

    if (typeof v === 'symbol') return v.toString();
    if (typeof v === 'function') return `[Function${v.name ? `: ${v.name}` : ''}]`;

    if (typeof v !== 'object') return String(v);

    const obj = v as Record<string, unknown>;

    if (ancestors.has(obj)) return '[Circular]';

    if (Array.isArray(obj)) {
      const out: unknown[] = [];
      ancestors.add(obj);
      try {
        const len = Math.min(obj.length, maxArrayLength);
        for (let i = 0; i < len; i++) {
          if (remaining <= 0) {
            exhausted = true;
            out.push('[...truncated]');
            break;
          }
          out.push(walk(obj[i], depth - 1));
        }
        if (!exhausted && obj.length > maxArrayLength) out.push('[...truncated]');
      } finally {
        ancestors.delete(obj);
      }
      return out;
    }

    // Null prototype keeps literal keys such as `__proto__` as data instead
    // of mutating the output object's prototype.
    const out: Record<string, unknown> = Object.create(null);
    ancestors.add(obj);
    try {
      const keys = Object.keys(obj);
      const len = Math.min(keys.length, maxObjectKeys);
      for (let i = 0; i < len; i++) {
        const key = keys[i];
        if (remaining <= key.length) {
          remaining = 0;
          exhausted = true;
          out.__truncated__ = true;
          break;
        }
        remaining -= key.length;
        out[key] = walk(obj[key], depth - 1);
      }
      if (keys.length > maxObjectKeys) out.__truncated__ = true;
    } finally {
      ancestors.delete(obj);
    }

    return out;
  };

  const limited = walk(value, maxDepth);
  return { limited, exhausted };
}

function formatValueForOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'undefined') return 'undefined';

  try {
    return safeJsonStringify(value);
  } catch {
    return String(value);
  }
}

function safeJsonStringify(value: unknown): string {
  // `value` comes from limitValue(), which already broke cycles and copies
  // shared references, so no second cycle pass is needed here.
  return JSON.stringify(value, (_key, val) => {
    if (typeof val === 'bigint') return `${val.toString()}n`;
    if (typeof val === 'symbol') return val.toString();
    if (typeof val === 'function') return `[Function${val.name ? `: ${val.name}` : ''}]`;
    return val;
  });
}

function truncateTextBytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; originalBytes: number } {
  const originalBytes = byteLength(text);
  if (originalBytes <= maxBytes) {
    return { text, truncated: false, originalBytes };
  }

  const suffix = `\n... [truncated to ${maxBytes} bytes; original ${originalBytes} bytes]`;
  const suffixBytes = byteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);

  // Binary search for the largest prefix that fits the byte budget.
  let lo = 0;
  let hi = text.length;

  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid);
    if (byteLength(candidate) <= budget) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const prefix = text.slice(0, lo);
  return { text: prefix + suffix, truncated: true, originalBytes };
}

function byteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, n);
}
