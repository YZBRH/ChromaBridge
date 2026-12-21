import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { truncateUtf8, utf8ByteLength } from './network-capture-budget';

const DEFAULT_NETWORK_REQUEST_TIMEOUT = 30000; // For sending a single request via content script
const DEFAULT_MAX_RESPONSE_BYTES = 65536;

/** Origin + path only: query strings can carry credentials. */
function describeUrlForLog(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

function clampBytes(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}

function serializedBodyText(body: unknown): string | null {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body);
  } catch {
    return null;
  }
}

/**
 * Bound the response body returned by the content-script helper.
 *
 * The helper returns `{ success, response: { status, statusText, headers, body } }`.
 * JSON bodies arrive as objects, text bodies as strings, so both are measured by
 * their serialized JSON/UTF-8 form. A truncated body is replaced by a string with
 * an explicit marker; untruncated bodies keep their original type.
 */
export function compactNetworkResponseBody(
  result: any,
  maxResponseBytes: unknown = DEFAULT_MAX_RESPONSE_BYTES,
  fullResponse: unknown = false,
): { bodyBytes: number; totalBytes: number; bodyTruncated: boolean } {
  const response = result && typeof result === 'object' ? result.response : null;
  if (!response || typeof response !== 'object') {
    return { bodyBytes: 0, totalBytes: 0, bodyTruncated: false };
  }

  const cap = clampBytes(maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
  const disabled = fullResponse === true || cap === 0;
  const text = serializedBodyText(response.body);
  if (text === null) {
    response.bodyBytes = 0;
    response.totalBytes = 0;
    response.bodyTruncated = false;
    return { bodyBytes: 0, totalBytes: 0, bodyTruncated: false };
  }

  const totalBytes = utf8ByteLength(text);
  if (disabled || totalBytes <= cap) {
    response.bodyBytes = totalBytes;
    response.totalBytes = totalBytes;
    response.bodyTruncated = false;
    return { bodyBytes: totalBytes, totalBytes, bodyTruncated: false };
  }

  const cut = truncateUtf8(text, cap);
  response.body =
    `${cut.text}\n...[truncated: ${cut.bytes} of ${totalBytes} bytes; ` +
    `set fullResponse=true or raise maxResponseBytes to see more]`;
  response.bodyBytes = cut.bytes;
  response.totalBytes = totalBytes;
  response.bodyTruncated = true;
  return { bodyBytes: cut.bytes, totalBytes, bodyTruncated: true };
}

interface NetworkRequestToolParams {
  url: string; // URL is always required
  method?: string; // Defaults to GET
  headers?: Record<string, string>; // User-provided headers
  body?: any; // User-provided body
  timeout?: number; // Timeout for the network request itself
  // Optional multipart/form-data descriptor. When provided, overrides body and lets the helper build FormData.
  // Shape: { fields?: Record<string, string|number|boolean>, files?: Array<{ name: string, fileUrl?: string, filePath?: string, base64Data?: string, filename?: string, contentType?: string }> }
  // Or a compact array: [ [name, fileSpec, filename?], ... ] where fileSpec can be 'url:...', 'file:/abs/path', 'base64:...'
  formData?: any;
  /** Response body cap in bytes (default 65536). 0 disables truncation. */
  maxResponseBytes?: number;
  /** Return the full response body without truncation. */
  fullResponse?: boolean;
}

/**
 * NetworkRequestTool - Sends network requests based on provided parameters.
 */
class NetworkRequestTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.NETWORK_REQUEST;

  async execute(args: NetworkRequestToolParams): Promise<ToolResult> {
    const {
      url,
      method = 'GET',
      headers = {},
      body,
      timeout = DEFAULT_NETWORK_REQUEST_TIMEOUT,
      maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
      fullResponse = false,
    } = args;

    // Shape only: never log header values, bodies, or full URLs (tokens live
    // in query strings, Authorization/Cookie headers and multipart payloads).
    console.log('[NetworkRequest] start', {
      url: describeUrlForLog(url),
      method,
      headerCount: Object.keys(headers).length,
      bodyType: typeof body,
      hasFormData: !!args.formData,
    });

    if (!url) {
      return createErrorResponse('URL parameter is required.');
    }

    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tabs[0]?.id) {
        return createErrorResponse('No active tab found or tab has no ID.');
      }
      const activeTabId = tabs[0].id;

      // Ensure content script is available in the target tab
      await this.injectContentScript(activeTabId, ['inject-scripts/network-helper.js']);

      const resultFromContentScript = await this.sendMessageToTab(activeTabId, {
        action: TOOL_MESSAGE_TYPES.NETWORK_SEND_REQUEST,
        url: url,
        method: method,
        headers: headers,
        body: body,
        formData: args.formData || null,
        timeout: timeout,
      });

      // Bound the response body. Request plumbing (including formData/file
      // uploads) is untouched; only the returned body is compacted.
      const bodyStats = compactNetworkResponseBody(
        resultFromContentScript,
        maxResponseBytes,
        fullResponse,
      );

      // Shape only: response bodies and headers can contain credentials.
      console.log('[NetworkRequest] response', {
        success: resultFromContentScript?.success === true,
        status: resultFromContentScript?.response?.status,
        bodyBytes: bodyStats.bodyBytes,
        totalBytes: bodyStats.totalBytes,
        bodyTruncated: bodyStats.bodyTruncated,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ...resultFromContentScript,
              bodyBytes: bodyStats.bodyBytes,
              totalBytes: bodyStats.totalBytes,
              bodyTruncated: bodyStats.bodyTruncated,
            }),
          },
        ],
        isError: !resultFromContentScript?.success,
      };
    } catch (error: any) {
      // The raw error can embed the request URL; log its shape only.
      console.error('[NetworkRequest] failed', {
        url: describeUrlForLog(url),
        name: error instanceof Error ? error.name : typeof error,
      });
      return createErrorResponse(
        `Error sending network request: ${error.message || String(error)}`,
      );
    }
  }
}

export const networkRequestTool = new NetworkRequestTool();
