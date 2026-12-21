/** Request composer used by the 网络调试 → 发包 workbench. */

import { isValidHeaderName } from 'chromabridge-shared';
import { bytesToBase64, looksBinary } from '@/common/toolkit/http';
import { acquireKeepalive } from '../keepalive-manager';

export interface WorkbenchRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  followRedirects: boolean;
  timeoutMs: number;
}

export interface WorkbenchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  contentType: string;
  body: string;
  /** Base64 of the raw bytes when the body is binary (for exact save/download). */
  rawBase64?: string;
  size: number;
  elapsedMs: number;
  finalUrl: string;
  truncated: boolean;
  /** True when body is a binary/undecodable payload (viewer shows hex). */
  binary: boolean;
  warnings: string[];
}

const MAX_BODY = 2 * 1024 * 1024;

/** Sniff `<meta charset>` / BOM when the response header has no charset. */
function sniffCharset(bytes: Uint8Array, contentType: string): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (!/html|xml|text/i.test(contentType)) return '';
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const meta =
    /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(head) ||
    /<meta[^>]+content=["'][^"']*charset=([\w-]+)/i.exec(head);
  return meta?.[1] || '';
}

const activeRequests = new Map<string, AbortController>();
const cancelledRequests = new Set<string>();

/** Abort an in-flight workbench request by the id supplied by the panel. */
export function cancelWorkbenchRequest(requestId: string): boolean {
  const id = String(requestId);
  const controller = activeRequests.get(id);
  if (!controller) return false;
  cancelledRequests.add(id);
  controller.abort();
  return true;
}

/** Read at most MAX_BODY bytes without buffering an unbounded response. */
async function readLimitedBody(
  response: Response,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes: bytes.subarray(0, MAX_BODY), truncated: bytes.byteLength > MAX_BODY };
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    const remaining = MAX_BODY - total;
    if (value.byteLength > remaining) {
      if (remaining > 0) {
        parts.push(value.subarray(0, remaining));
        total += remaining;
      }
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    parts.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, truncated };
}

// fetch() silently drops these; surface it instead of pretending they were sent.
const FORBIDDEN_REQUEST_HEADERS = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'permissions-policy',
  'proxy-authorization',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
]);

export async function sendWorkbenchRequest(
  input: unknown,
  requestId = '',
): Promise<WorkbenchResponse> {
  const request = (input && typeof input === 'object' ? input : {}) as Partial<WorkbenchRequest>;
  let url = String(request.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('URL 必须以 http:// 或 https:// 开头');
  }
  const method = String(request.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers || {})) {
    const name = String(key || '').trim();
    if (!name) continue;
    headers[name] = String(value ?? '');
  }
  const invalid = Object.keys(headers).filter((name) => !isValidHeaderName(name));
  if (invalid.length) throw new Error(`请求头名称无效：${invalid.join('、')}`);
  const requestedTimeout = Number(request.timeoutMs);
  const timeout =
    requestedTimeout === 0
      ? 120_000
      : Math.min(120_000, Math.max(1_000, requestedTimeout || 15_000));
  const warnings: string[] = [];
  const forbidden = Object.keys(headers).filter((name) => {
    const lower = name.toLowerCase();
    // Fetch also forbids any header starting with Sec- or Proxy-; flag those
    // as silently-dropped instead of letting the sender think they were sent.
    return (
      FORBIDDEN_REQUEST_HEADERS.has(lower) || lower.startsWith('sec-') || lower.startsWith('proxy-')
    );
  });
  if (forbidden.length) {
    warnings.push(
      `浏览器禁止页面脚本设置 ${forbidden.join('、')}，这些请求头会被忽略（Cookie 使用浏览器自身的 Cookie 存储）。`,
    );
  }
  // URLs with embedded credentials make fetch() throw; convert them to a
  // Basic Authorization header (imported cURL, raw HTTP and hand-typed URLs).
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      const hasAuth = Object.keys(headers).some((name) => name.toLowerCase() === 'authorization');
      if (!hasAuth) {
        const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(
          parsed.password,
        )}`;
        headers.Authorization = `Basic ${btoa(unescape(encodeURIComponent(credentials)))}`;
      }
      parsed.username = '';
      parsed.password = '';
      url = parsed.toString();
    }
  } catch {
    // The http(s) check above already rejected unparsable input.
  }
  const hasBody = !['GET', 'HEAD'].includes(method) && String(request.body ?? '').length > 0;
  const controller = new AbortController();
  const id = String(requestId || '');
  if (id) activeRequests.set(id, controller);
  const timer = setTimeout(() => controller.abort(), timeout);
  const started = Date.now();
  // fetch() cannot expose 3xx responses with redirect:'manual' (opaque status 0).
  // Observe the redirect with webRequest so the workbench can show the 3xx line
  // and Location instead of a generic error.
  let redirectInfo: { status: number; location: string; headers: Record<string, string> } | null =
    null;
  const captureRedirect = request.followRedirects === false && !!chrome.webRequest;
  const redirectTarget = (() => {
    try {
      return new URL(url).href;
    } catch {
      return url;
    }
  })();
  const onRedirect = (details: chrome.webRequest.WebRedirectionResponseDetails) => {
    // Only the extension's own fetch (tabId -1) should match, not a page
    // request to the same URL that happens to redirect in this window.
    if (details.tabId !== -1 || details.url !== redirectTarget) return;
    const responseHeaders: Record<string, string> = {};
    for (const header of details.responseHeaders || []) {
      if (header.name) responseHeaders[header.name.toLowerCase()] = header.value ?? '';
    }
    redirectInfo = {
      status: details.statusCode || 0,
      location: details.redirectUrl || responseHeaders.location || '',
      headers: responseHeaders,
    };
  };
  if (captureRedirect) {
    try {
      chrome.webRequest.onBeforeRedirect.addListener(onRedirect, { urls: ['<all_urls>'] }, [
        'responseHeaders',
      ]);
    } catch {
      chrome.webRequest.onBeforeRedirect.addListener(onRedirect, { urls: ['<all_urls>'] });
    }
  }
  // Long/streamed responses keep the service worker busy; hold keepalive for
  // the whole request and release it in the finally below.
  const releaseKeepalive = acquireKeepalive('toolkit-workbench');
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: hasBody ? String(request.body) : undefined,
      credentials: 'include',
      cache: 'no-store',
      redirect: request.followRedirects === false ? 'manual' : 'follow',
      signal: controller.signal,
    });
    if (captureRedirect && !redirectInfo) {
      // webRequest may deliver onBeforeRedirect just after fetch() resolves an
      // opaque redirect; give it a short window before giving up.
      for (let attempt = 0; attempt < 20 && !redirectInfo; attempt += 1) {
        if (response.type !== 'opaqueredirect' && response.status !== 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    // Only an opaque/zero-status response is the redirect we intercepted; a
    // same-URL subresource redirect must not replace a normal response.
    if (
      captureRedirect &&
      redirectInfo &&
      (response.type === 'opaqueredirect' || response.status === 0)
    ) {
      const info = redirectInfo as {
        status: number;
        location: string;
        headers: Record<string, string>;
      };
      const phrases: Record<number, string> = {
        301: 'Moved Permanently',
        302: 'Found',
        303: 'See Other',
        307: 'Temporary Redirect',
        308: 'Permanent Redirect',
      };
      return {
        ok: info.status < 400,
        status: info.status || 302,
        statusText: phrases[info.status] || '',
        headers: info.headers,
        contentType: info.headers['content-type'] || '',
        body: '',
        binary: false,
        rawBase64: '',
        size: 0,
        elapsedMs: Date.now() - started,
        finalUrl: info.location || url,
        truncated: false,
        warnings: [
          `已按「不跟随重定向」返回 ${info.status || 302}${
            info.location ? ` → ${info.location}` : ''
          }；浏览器不暴露 3xx 响应体，响应头来自 webRequest。`,
        ],
      };
    }
    const { bytes, truncated } = await readLimitedBody(response);
    const contentType = response.headers.get('content-type') || '';
    const headerCharset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
    const sample = bytes.subarray(0, Math.min(bytes.byteLength, 2048));
    const bomCharset =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
            ? 'utf-8'
            : '';
    // A UTF-16 BOM makes NUL bytes look binary; trust the BOM instead.
    const binary =
      !bomCharset &&
      (looksBinary(sample) ||
        /^application\/(?:octet-stream|pdf|zip)|^(?:image|audio|video)\//i.test(contentType));
    const charset = bomCharset || headerCharset || sniffCharset(bytes, contentType);
    let decoder = new TextDecoder();
    if (charset) {
      try {
        decoder = new TextDecoder(charset);
      } catch {
        warnings.push(`无法识别响应字符集 ${charset}，已按 UTF-8 显示。`);
      }
    }
    if (!headerCharset && charset) {
      warnings.push(`响应头未声明字符集，已按页面声明的 ${charset.toUpperCase()} 解码。`);
    }
    if (binary) {
      warnings.push('响应包含二进制内容，正文按文本显示可能不完整。');
    }
    const body = binary ? new TextDecoder().decode(bytes) : decoder.decode(bytes);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    if (response.type === 'opaqueredirect' || response.status === 0) {
      throw new Error('已阻止重定向：未能读取重定向信息，请开启「跟随重定向」后再试');
    }
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
      contentType,
      body,
      binary,
      // Always keep the wire bytes: saving/opening must not re-encode a
      // decoded string (which would corrupt GBK/Latin-1/UTF-16 responses).
      rawBase64: bytesToBase64(bytes),
      size: bytes.byteLength,
      elapsedMs: Date.now() - started,
      finalUrl: response.url || url,
      truncated,
      warnings,
    };
  } catch (error: any) {
    if (id && cancelledRequests.has(id)) throw new Error('请求已取消');
    if (error?.name === 'AbortError') throw new Error(`请求超时（${Math.round(timeout / 1000)}s）`);
    throw new Error(String(error?.message || error));
  } finally {
    clearTimeout(timer);
    releaseKeepalive();
    if (captureRedirect) {
      try {
        chrome.webRequest.onBeforeRedirect.removeListener(onRedirect);
      } catch {
        // ignore
      }
    }
    if (id) {
      activeRequests.delete(id);
      cancelledRequests.delete(id);
    }
  }
}
