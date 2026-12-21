/**
 * MIME type used when the captured response is opened as a top-level tab.
 *
 * A blob: URL created by an extension page inherits that page's origin, so a
 * blob built with the response's own Content-Type would let untrusted
 * text/html (or SVG/XML) execute script with access to chrome.* APIs. The
 * response Content-Type must never be trusted for top-level navigation:
 * text is always plain text, and binary is an opaque download.
 */
export function safeTopLevelMime(binary: boolean): string {
  return binary ? 'application/octet-stream' : 'text/plain;charset=utf-8';
}
