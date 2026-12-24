/** Small HTTP helpers shared by the interceptor and its UI. */

export interface HeaderPair {
  name: string;
  value: string;
}

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function headersToText(headers: HeaderPair[]): string {
  return headers.map((header) => `${header.name}: ${header.value}`).join('\n');
}

export function parseHeadersText(text: string): HeaderPair[] {
  const out: HeaderPair[] = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const name = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!HEADER_NAME_RE.test(name)) continue;
    if (value.length > 64 * 1024) continue;
    out.push({ name, value });
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToText(base64: string): string {
  return new TextDecoder().decode(base64ToBytes(base64));
}

/** True when the body looks like binary rather than readable text. */
export function looksBinary(bytes: Uint8Array): boolean {
  if (!bytes.length) return false;
  let suspicious = 0;
  const sample = bytes.subarray(0, Math.min(bytes.length, 2048));
  for (const byte of sample) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32 && byte !== 27)) suspicious += 1;
  }
  return suspicious / sample.length > 0.1;
}

/** CDP accepts headers as { name, value }[]; drop duplicates and empties. */
export function cleanHeaderPairs(headers: HeaderPair[]): HeaderPair[] {
  const seen = new Set<string>();
  const out: HeaderPair[] = [];
  for (const header of headers) {
    const name = header.name.trim();
    if (!name || !HEADER_NAME_RE.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, value: String(header.value ?? '').slice(0, 64 * 1024) });
  }
  return out;
}

/**
 * Decode a base64 body for editing. A caller-supplied charset (from the
 * Content-Type header) is tried before UTF-8; non-UTF-8/binary payloads are
 * preserved as-is so forwarding never corrupts the original bytes.
 */
export function decodeBodyBase64(
  base64?: string,
  charset?: string,
): { text: string; binary: boolean } {
  if (!base64) return { text: '', binary: false };
  try {
    const bytes = base64ToBytes(base64);
    if (looksBinary(bytes)) return { text: '', binary: true };
    const declared = String(charset ?? '').trim();
    if (declared) {
      try {
        return { text: new TextDecoder(declared, { fatal: true }).decode(bytes), binary: false };
      } catch {
        // Unknown/invalid charset: fall back to UTF-8 below.
      }
    }
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), binary: false };
  } catch {
    return { text: '', binary: true };
  }
}

/** Add a scheme to a workbench URL when the user omitted one. */
export function normalizeWorkbenchUrl(value: string, scheme: 'http' | 'https' = 'http'): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  return `${scheme}://${text}`;
}

/** Absolute URL → origin-form request target (`/path?query`). */
export function originFormTarget(fullUrl: string): string {
  try {
    const parsed = new URL(fullUrl);
    return `${parsed.pathname || '/'}${parsed.search}`;
  } catch {
    return fullUrl;
  }
}

/**
 * Build a raw HTTP/1.1 request from workbench fields. Origin-form is used
 * because absolute URLs are proxy-form and most origin servers reject them.
 * Host/Content-Length are added only when the supplied rows omit them.
 */
export function rawRequestFromFields(
  reqMethod: string,
  reqUrl: string,
  rows: Array<{ key: string; value: string }>,
  reqBody: string,
): string {
  const headers = rows
    .filter((row) => String(row.key || '').trim())
    .map((row) => ({ key: String(row.key).trim(), value: String(row.value ?? '') }));
  let host = '';
  try {
    host = new URL(reqUrl).host;
  } catch {
    host = '';
  }
  const names = new Set(headers.map((row) => row.key.toLowerCase()));
  if (host && !names.has('host')) headers.push({ key: 'Host', value: host });
  if (reqBody && !names.has('content-length')) {
    headers.push({
      key: 'Content-Length',
      value: String(new TextEncoder().encode(reqBody).byteLength),
    });
  }
  const headerText = headers.map((row) => `${row.key}: ${row.value}`).join('\n');
  return `${reqMethod} ${originFormTarget(reqUrl)} HTTP/1.1\n${headerText}\n\n${reqBody}`;
}

/**
 * curl_easy_escape equivalent: unreserved chars stay, a space becomes `%20`
 * (not `+`, which only form-urlencoded bodies use), everything else is the
 * uppercase-percent encoding of its UTF-8 bytes.
 */
export function curlUrlEncode(text: string): string {
  let out = '';
  for (const ch of text) {
    if (/[A-Za-z0-9\-._~]/.test(ch)) out += ch;
    else {
      const bytes = new TextEncoder().encode(ch);
      for (const byte of bytes) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

export interface RawHttpRequest {
  method: string;
  url: string;
  headers: HeaderPair[];
  body: string;
}

export type RawHttpParseResult =
  { ok: true; request: RawHttpRequest } | { ok: false; error: string };

/**
 * Split a raw HTTP message into its head and body at the first blank line.
 * Only the head is CRLF-normalized; the body substring is returned untouched so
 * body bytes (CRLF, multipart boundaries, binary-ish text) survive round-trips.
 */
function splitRawHttpMessage(raw: string): { head: string; body: string } {
  const separator = /\r?\n[ \t]*\r?\n/.exec(raw);
  if (!separator) return { head: raw, body: '' };
  return {
    head: raw.slice(0, separator.index),
    body: raw.slice(separator.index + separator[0].length),
  };
}

/** Raw HTTP/1.x wire messages use CRLF line endings. */
export const RAW_HTTP_CRLF = '\r\n';

/** Normalize CRLF/CR/LF to CRLF. Idempotent, so it is safe to call twice. */
export function toWireCrlf(text: string): string {
  return String(text ?? '').replace(/\r\n|\r|\n/g, RAW_HTTP_CRLF);
}

/** UTF-8 byte length of a body in its raw wire (CRLF) form. */
export function wireByteLength(text: string): number {
  return new TextEncoder().encode(toWireCrlf(text)).byteLength;
}

export interface WireRawMessageOptions {
  /**
   * Rewrite an explicit Content-Length to the restored body length. Callers
   * editing a binary body leave the editor body empty, so they must pass false
   * to keep the original header instead of shrinking it to 0.
   */
  recalcContentLength?: boolean;
}

/**
 * Rebuild an editor-held raw message in its wire form.
 *
 * A `<textarea>` (and therefore `HttpMessageEditor`) always normalizes CRLF to
 * LF, so a pasted raw message loses `\r` before it reaches the parser. Raw
 * messages are only reconstructed on the send/continue path: the head and body
 * are rewritten with CRLF line endings and an explicit Content-Length header is
 * refreshed to the UTF-8 byte length of the restored body. Display text stays
 * LF-only and readable; basic-mode typed bodies are never passed through here.
 */
export function toWireRawMessage(raw: string, options: WireRawMessageOptions = {}): string {
  const recalcContentLength = options.recalcContentLength !== false;
  const { head, body } = splitRawHttpMessage(String(raw ?? ''));
  const bodyBytes = wireByteLength(body);
  const wireHead = head.replace(/\r\n?/g, '\n').split('\n');
  // A header-only message may arrive with a trailing newline; drop the empty
  // tail so the blank line is not duplicated when CRLF is restored below.
  while (wireHead.length && !wireHead[wireHead.length - 1].trim()) wireHead.pop();
  const normalizedHead = wireHead.map((line) => {
    const colon = line.indexOf(':');
    if (colon <= 0 || !recalcContentLength) return line;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (name !== 'content-length') return line;
    return `${line.slice(0, colon)}: ${bodyBytes}`;
  });
  return `${normalizedHead.join(RAW_HTTP_CRLF)}${RAW_HTTP_CRLF}${RAW_HTTP_CRLF}${toWireCrlf(body)}`;
}

function parseHeaderLines(
  lines: string[],
  error: string,
): { ok: true; headers: HeaderPair[] } | { ok: false; error: string } {
  const headers: HeaderPair[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    const name = colon > 0 ? line.slice(0, colon).trim() : '';
    if (colon <= 0 || !HEADER_NAME_RE.test(name)) {
      return { ok: false, error };
    }
    headers.push({ name, value: line.slice(colon + 1).trim() });
  }
  return { ok: true, headers };
}

/**
 * Parse a Burp/DevTools-style raw request. A relative request target is joined
 * with the Host header; browsers cannot send a Host header themselves, so a
 * path-only request without one is rejected instead of producing `https:///…`.
 */
export function parseRawHttpRequest(
  text: string,
  defaultScheme: 'http' | 'https' = 'http',
): RawHttpParseResult {
  const { head, body: rawBody } = splitRawHttpMessage(String(text ?? ''));
  const lines = head.replace(/\r\n/g, '\n').split('\n');
  const first = lines.shift()?.trim() || '';
  const match = /^([A-Za-z]+)\s+(\S+)(?:\s+HTTP\/[\d.]+)?$/.exec(first);
  if (!match) {
    return { ok: false, error: '无法解析请求行，应为 METHOD URL HTTP/1.1' };
  }

  const parsedHeaders = parseHeaderLines(
    lines,
    '请求头与包体之间缺少空行：请在不属于 “名称: 值” 的行之前插入一个空行，或检查该行格式。',
  );
  if (!parsedHeaders.ok) return parsedHeaders;
  const headers = parsedHeaders.headers;

  const target = match[2];
  let url = '';
  if (/^https?:\/\//i.test(target)) {
    url = target;
  } else if (target.startsWith('/') || target.startsWith('?')) {
    const host = headers.find((header) => header.name.toLowerCase() === 'host')?.value.trim();
    if (!host) {
      return { ok: false, error: '请求行只有路径，缺少 Host 请求头，无法拼接完整 URL' };
    }
    url = `${defaultScheme}://${host}${target.startsWith('?') ? `/${target}` : target}`;
  } else {
    return { ok: false, error: '请求行中的 URL 必须是完整地址或以 / 开头的路径' };
  }

  // Trim to Content-Length when present, but never rewrite the body's line
  // endings: `rawBody` is the original substring after the blank line.
  let body = rawBody;
  const contentLength = headers.find((header) => header.name.toLowerCase() === 'content-length');
  const length = contentLength ? Number(contentLength.value) : NaN;
  if (Number.isInteger(length) && length >= 0) {
    const bytes = new TextEncoder().encode(body);
    if (bytes.byteLength > length) {
      body = new TextDecoder().decode(bytes.subarray(0, length));
    }
  }

  return {
    ok: true,
    request: {
      method: match[1].toUpperCase(),
      url,
      headers,
      body,
    },
  };
}

export interface RawHttpResponse {
  status: number;
  statusText: string;
  headers: HeaderPair[];
  body: string;
}

export type RawHttpResponseParseResult =
  { ok: true; response: RawHttpResponse } | { ok: false; error: string };

/** Parse a raw HTTP response (status line + headers + optional body). */
export function parseRawHttpResponse(text: string): RawHttpResponseParseResult {
  const { head, body } = splitRawHttpMessage(String(text ?? ''));
  const lines = head.replace(/\r\n/g, '\n').split('\n');
  const first = lines.shift()?.trim() || '';
  const match = /^HTTP\/[\d.]+\s+(\d{3})\s*(.*)$/.exec(first);
  if (!match) {
    return { ok: false, error: '无法解析状态行，应为 HTTP/1.1 200 OK' };
  }
  const status = Number(match[1]);
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return { ok: false, error: '响应状态码需为 100–599 的整数' };
  }
  const parsedHeaders = parseHeaderLines(lines, '响应头与包体之间缺少空行，或响应头格式不正确');
  if (!parsedHeaders.ok) return parsedHeaders;
  const headers = parsedHeaders.headers;
  return {
    ok: true,
    response: { status, statusText: match[2].trim(), headers, body },
  };
}
