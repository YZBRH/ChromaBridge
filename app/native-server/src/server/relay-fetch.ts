/**
 * Helpers for the FOFA /internal/relay-fetch route.
 *
 * Redirects are followed manually so every hop is re-validated, and the body is
 * read with a hard cap instead of buffering an unbounded response and slicing
 * it afterwards. Pure helpers live here so they can be tested in isolation.
 */

export const RELAY_FETCH_MAX_BYTES = 2_000_000;
export const RELAY_FETCH_ALLOWED_HOST = 'fofa.info';
export const RELAY_FETCH_MAX_REDIRECTS = 3;

/** Only http(s) URLs whose exact host is fofa.info are relayed. */
export function isAllowedRelayUrl(target: URL): boolean {
  return (
    (target.protocol === 'http:' || target.protocol === 'https:') &&
    target.hostname === RELAY_FETCH_ALLOWED_HOST
  );
}

/** Resolve a Location header against the current URL; null when malformed. */
export function resolveRelayRedirect(current: URL, location: string): URL | null {
  try {
    return new URL(location, current);
  } catch {
    return null;
  }
}

export function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Read a Response body, stopping at `maxBytes`. The reader is cancelled as soon
 * as the cap is reached, so an oversized or endless stream is never buffered.
 */
export async function readCappedBody(
  response: Response,
  maxBytes: number = RELAY_FETCH_MAX_BYTES,
): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }

  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let finished = false;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(Buffer.from(value.subarray(0, remaining)));
        total += remaining;
        break;
      }
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } finally {
    // The cap can land exactly on a chunk boundary; cancel in that case too so
    // an endless/streaming body is not left open.
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}
