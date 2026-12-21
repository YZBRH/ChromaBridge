/**
 * Shared body-budget compaction for network capture stop results.
 *
 * Capture backends (webRequest and debugger) collect bodies while a capture is
 * running. Applying the budget only at stop time keeps the hot path cheap and
 * lets callers decide, per stop call, how much payload they actually want.
 */

export interface BinaryBodyMarker {
  binary: true;
  byteLength: number;
}

export type CaptureBodyValue = string | BinaryBodyMarker;

export interface CaptureBodyBudgetOptions {
  /** Per-body cap in bytes (default 8192). 0 disables the per-body cap. */
  maxBodyBytes?: number;
  /** Total cap across every captured body in bytes (default 262144). 0 disables. */
  maxTotalBytes?: number;
  /** Keep bodies verbatim: no caps and no binary/base64 marker conversion. */
  fullBodies?: boolean;
}

export interface CaptureBodyBudgetTotals {
  /** Original bytes of every body (request + response) before compaction. */
  bodyBytes: number;
  /** Bytes actually retained after compaction. */
  bodyBytesIncluded: number;
  /** Number of individual bodies that were truncated, marker-converted or omitted. */
  bodiesTruncated: number;
  /** Number of individual bodies dropped entirely because the total budget ran out. */
  omittedBodyCount: number;
}

export const DEFAULT_MAX_BODY_BYTES = 8192;
export const DEFAULT_MAX_TOTAL_BYTES = 262144;

function clampInt(
  value: unknown,
  fallback: number,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Byte length of a base64 payload once decoded (without materialising it). */
export function base64ByteLength(value: string): number {
  if (!value) return 0;
  const clean = value.replace(/[\r\n\t ]+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function truncateUtf8(
  text: string,
  maxBytes: number,
): { text: string; bytes: number; truncated: boolean } {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= maxBytes) {
    return { text, bytes: encoded.length, truncated: false };
  }
  const sliced = encoded.slice(0, Math.max(0, maxBytes));
  const decoded = new TextDecoder().decode(sliced);
  return { text: decoded, bytes: sliced.length, truncated: true };
}

function serializedBodyBytes(body: unknown, base64Encoded: boolean): number {
  if (typeof body === 'string') {
    return base64Encoded ? base64ByteLength(body) : utf8ByteLength(body);
  }
  try {
    return utf8ByteLength(JSON.stringify(body));
  } catch {
    return 0;
  }
}

/**
 * Apply `maxBodyBytes` / `maxTotalBytes` / `fullBodies` to capture requests.
 *
 * Mutates each request in place:
 * - binary/base64 bodies become `{ binary: true, byteLength }` unless fullBodies
 * - oversized text bodies are cut at a UTF-8 boundary and get a clear marker
 * - bodies beyond the total budget are removed
 * - every request gains `bodyBytes` (original combined body bytes) and
 *   `bodyTruncated` (true when anything was cut, converted or removed)
 *
 * Returns totals to merge into the stop response.
 */
export function applyCaptureBodyBudget(
  requests: Array<Record<string, any>>,
  options: CaptureBodyBudgetOptions = {},
): CaptureBodyBudgetTotals {
  const maxBodyBytes = clampInt(options.maxBodyBytes, DEFAULT_MAX_BODY_BYTES, 0);
  const maxTotalBytes = clampInt(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, 0);
  const fullBodies = options.fullBodies === true;

  let remaining = maxTotalBytes > 0 ? maxTotalBytes : Number.POSITIVE_INFINITY;
  let bodyBytes = 0;
  let bodyBytesIncluded = 0;
  let bodiesTruncated = 0;
  let omittedBodyCount = 0;

  for (const request of requests) {
    if (!request || typeof request !== 'object') continue;

    let requestBodyBytes = 0;
    let requestBodyTruncated = false;

    const compactField = (field: 'requestBody' | 'responseBody', base64Encoded: boolean) => {
      const raw = request[field];
      if (raw === undefined || raw === null || raw === '') return;

      // Already compacted at capture time (e.g. webRequest binary request body):
      // preserve the marker and its decoded byte count instead of re-measuring
      // the tiny marker JSON.
      if (
        typeof raw === 'object' &&
        raw !== null &&
        (raw as BinaryBodyMarker).binary === true &&
        typeof (raw as BinaryBodyMarker).byteLength === 'number'
      ) {
        requestBodyBytes += (raw as BinaryBodyMarker).byteLength;
        bodyBytes += (raw as BinaryBodyMarker).byteLength;
        return;
      }

      const originalBytes = serializedBodyBytes(raw, base64Encoded);
      requestBodyBytes += originalBytes;
      bodyBytes += originalBytes;

      if (fullBodies) {
        bodyBytesIncluded += originalBytes;
        if (Number.isFinite(remaining)) remaining -= originalBytes;
        return;
      }

      // Binary/base64 payloads are useless as text and dominate output size.
      if (base64Encoded) {
        request[field] = { binary: true, byteLength: originalBytes } satisfies BinaryBodyMarker;
        bodiesTruncated += 1;
        requestBodyTruncated = true;
        return;
      }

      const perBodyLimit = maxBodyBytes > 0 ? maxBodyBytes : Number.POSITIVE_INFINITY;
      const allowed = Math.min(perBodyLimit, remaining);

      if (allowed <= 0) {
        delete request[field];
        omittedBodyCount += 1;
        bodiesTruncated += 1;
        requestBodyTruncated = true;
        return;
      }

      if (originalBytes > allowed) {
        const cut = truncateUtf8(String(raw), allowed);
        request[field] =
          `${cut.text}\n...[truncated: ${cut.bytes} of ${originalBytes} bytes; ` +
          `set fullBodies=true or raise maxBodyBytes/maxTotalBytes to see more]`;
        bodyBytesIncluded += cut.bytes;
        if (Number.isFinite(remaining)) remaining -= cut.bytes;
        bodiesTruncated += 1;
        requestBodyTruncated = true;
      } else {
        bodyBytesIncluded += originalBytes;
        if (Number.isFinite(remaining)) remaining -= originalBytes;
      }
    };

    compactField('requestBody', false);
    compactField('responseBody', request.base64Encoded === true);

    request.bodyBytes = requestBodyBytes;
    request.bodyTruncated = requestBodyTruncated;
  }

  return { bodyBytes, bodyBytesIncluded, bodiesTruncated, omittedBodyCount };
}
