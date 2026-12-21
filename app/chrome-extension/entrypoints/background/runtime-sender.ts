/**
 * Sender validation for privileged runtime messages.
 *
 * The background service worker hosts native-bridge control, tool execution
 * and file-operation forwarding. Those must only be driven by extension pages
 * (popup, side panel, options, extension-tab pages). Content scripts are web
 * origin adjacent and are only trusted for a narrowly validated file-read
 * operation that the injected network helper needs.
 */

/** Minimal shape of chrome.runtime.MessageSender used by the guards. */
export interface RuntimeSenderLike {
  id?: string;
  url?: string;
  origin?: string;
  tab?: { id?: number; url?: string; windowId?: number };
  frameId?: number;
  documentId?: string;
}

/** Message types that a content script may forward to the native bridge. */
export const CONTENT_FORWARDED_FILE_ACTIONS: ReadonlySet<string> = new Set(['readBase64File']);

/**
 * True when the sender is an extension page: no tab (so not a content script)
 * and a URL on this extension's chrome-extension:// origin.
 *
 * This is the strict variant for privileged execution (call_tool,
 * forward_to_native): an extension page opened in a tab also carries
 * sender.tab, so it is refused here. Use isExtensionOriginSender for the
 * pairing/status control channel instead.
 */
export function isExtensionPageSender(
  sender: RuntimeSenderLike | undefined | null,
  extensionId?: string,
): boolean {
  if (!sender) return false;
  // Any tab means a content script (or another page-scoped context), not a
  // privileged extension page.
  if (sender.tab) return false;
  return isExtensionOriginSender(sender, extensionId);
}

/**
 * True when the sender's document URL is exactly on this extension's origin,
 * regardless of whether it is a tab (e.g. popup.html opened in a tab by the
 * background-browser bootstrap) or a tab-less extension context.
 *
 * A content script's sender.url is the *web page* it runs in, never the
 * extension origin, and Chrome does not inject content scripts into
 * chrome-extension:// documents, so a web page cannot spoof this. We still
 * require an exact sender.id match and an exactly parsed chrome-extension
 * origin so a forged payload or a foreign extension can never pass.
 */
export function isExtensionOriginSender(
  sender: RuntimeSenderLike | undefined | null,
  extensionId?: string,
): boolean {
  if (!sender) return false;
  const id = extensionId || sender.id;
  if (!id) return false;
  // Sender id is stamped by Chrome; require it explicitly rather than trusting
  // a URL alone (a content script also carries our id, but only our own
  // extension documents carry the chrome-extension URL below).
  if (sender.id !== id) return false;

  const raw = typeof sender.url === 'string' ? sender.url : sender.origin;
  if (typeof raw !== 'string') return false;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  // Exact origin: protocol and host must both match; a lookalike such as
  // chrome-extension://<id>.evil/ or chrome-extension://other/ is rejected.
  if (parsed.protocol !== 'chrome-extension:') return false;
  if (parsed.host !== id) return false;

  // When Chrome reports a meaningful origin separately it must agree with the
  // URL. (Opaque/empty values are left to the URL check above.)
  if (
    typeof sender.origin === 'string' &&
    sender.origin &&
    sender.origin !== 'null' &&
    sender.origin !== `chrome-extension://${id}`
  ) {
    return false;
  }
  return true;
}

/**
 * Validate the one content-script forward the bridge supports: reading a
 * local file as base64 for network-request formData. Everything else
 * (prepareFile/write/delete/arbitrary actions) is refused.
 */
export function isAllowedContentFileOperation(message: any): boolean {
  if (!message || typeof message !== 'object') return false;
  const inner = message.message;
  if (!inner || typeof inner !== 'object' || inner.type !== 'file_operation') return false;
  if (typeof inner.requestId !== 'string' || !inner.requestId) return false;
  const payload = inner.payload;
  if (!payload || typeof payload !== 'object') return false;
  if (!CONTENT_FORWARDED_FILE_ACTIONS.has(String(payload.action))) return false;
  return typeof payload.filePath === 'string' && payload.filePath.length > 0;
}

/**
 * A forward_to_native message is accepted from an extension page, or from a
 * tab-scoped content script when it is the narrow readBase64File operation.
 */
export function canForwardToNative(
  message: any,
  sender: RuntimeSenderLike | undefined | null,
  extensionId?: string,
): boolean {
  if (isExtensionPageSender(sender, extensionId)) return true;
  return !!sender?.tab && isAllowedContentFileOperation(message);
}
