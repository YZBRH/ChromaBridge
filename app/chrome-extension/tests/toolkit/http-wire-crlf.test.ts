import { describe, expect, it } from 'vitest';
import {
  parseRawHttpRequest,
  parseRawHttpResponse,
  toWireCrlf,
  toWireRawMessage,
  wireByteLength,
} from '@/common/toolkit/http';

/**
 * A multipart body with CRLF line endings: 107 bytes on the wire. A textarea
 * normalizes it to 102 bytes (LF), which is exactly the real-browser regression
 * this helper exists for.
 */
const MULTIPART_VALUE = '0123456789'.repeat(4) + '123456789';
const MULTIPART_BODY_CRLF =
  '--X\r\n' +
  'Content-Disposition: form-data; name="a"\r\n' +
  '\r\n' +
  `${MULTIPART_VALUE}\r\n` +
  '--X--\r\n';

const MULTIPART_RAW_CRLF =
  'POST /upload HTTP/1.1\r\n' +
  'Host: example.com\r\n' +
  'Content-Type: multipart/form-data; boundary=X\r\n' +
  'Content-Length: 107\r\n' +
  '\r\n' +
  MULTIPART_BODY_CRLF;

/** What `textarea.value` (and therefore v-model) hands back after a paste. */
function textareaValue(raw: string): string {
  return raw.replace(/\r\n/g, '\n');
}

function countCrlf(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length - 1; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) count += 1;
  }
  return count;
}

function hasLoneLf(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x0a && (i === 0 || bytes[i - 1] !== 0x0d)) return true;
  }
  return false;
}

describe('toWireRawMessage', () => {
  it('round-trips a textarea-normalized multipart request to 107 CRLF bytes', () => {
    expect(wireByteLength(MULTIPART_BODY_CRLF)).toBe(107);
    expect(new TextEncoder().encode(textareaValue(MULTIPART_BODY_CRLF)).byteLength).toBe(102);

    const restored = toWireRawMessage(textareaValue(MULTIPART_RAW_CRLF));
    // Head and body are rebuilt with CRLF; no LF survives without a CR.
    const restoredBytes = new TextEncoder().encode(restored);
    expect(hasLoneLf(restoredBytes)).toBe(false);

    const parsed = parseRawHttpRequest(restored);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const bodyBytes = new TextEncoder().encode(parsed.request.body);
    expect(bodyBytes.byteLength).toBe(107);
    expect(parsed.request.body).toBe(MULTIPART_BODY_CRLF);
    // The server observes real 0d 0a pairs at every boundary.
    expect(countCrlf(bodyBytes)).toBe(5);
    expect(hasLoneLf(bodyBytes)).toBe(false);
    expect(
      parsed.request.headers.find((header) => header.name.toLowerCase() === 'content-length')
        ?.value,
    ).toBe('107');
  });

  it('recalculates a Content-Length that the textarea corrupted to LF bytes', () => {
    const lfRaw =
      'POST /upload HTTP/1.1\n' +
      'Host: example.com\n' +
      'Content-Type: multipart/form-data; boundary=X\n' +
      'Content-Length: 102\n' +
      '\n' +
      textareaValue(MULTIPART_BODY_CRLF);

    const parsed = parseRawHttpRequest(toWireRawMessage(lfRaw));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      parsed.request.headers.find((header) => header.name.toLowerCase() === 'content-length')
        ?.value,
    ).toBe('107');
    expect(new TextEncoder().encode(parsed.request.body).byteLength).toBe(107);
  });

  it('normalizes LF-only input without inventing a body', () => {
    const parsed = parseRawHttpRequest(toWireRawMessage('GET /a HTTP/1.1\nHost: example.com\n'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.request.body).toBe('');
    expect(
      parsed.request.headers.some((header) => header.name.toLowerCase() === 'content-length'),
    ).toBe(false);
    expect(toWireRawMessage('GET /a HTTP/1.1\nHost: example.com\n').endsWith('\r\n\r\n')).toBe(
      true,
    );
  });

  it('normalizes LF-only body lines to CRLF', () => {
    const wire = toWireRawMessage('POST /a HTTP/1.1\nHost: example.com\n\nline1\nline2\n');
    expect(toWireCrlf('line1\nline2\n')).toBe('line1\r\nline2\r\n');
    expect(wire.endsWith('\r\n\r\nline1\r\nline2\r\n')).toBe(true);
    // Idempotent: applying it twice must not double the CR bytes.
    expect(toWireRawMessage(wire)).toBe(wire);
  });

  it('preserves CRLF for a textarea-normalized raw response (intercept editing)', () => {
    const responseCrlf =
      'HTTP/1.1 200 OK\r\n' +
      'Content-Type: multipart/form-data; boundary=X\r\n' +
      'Content-Length: 107\r\n' +
      '\r\n' +
      MULTIPART_BODY_CRLF;

    const parsed = parseRawHttpResponse(toWireRawMessage(textareaValue(responseCrlf)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.response.body).toBe(MULTIPART_BODY_CRLF);
    expect(new TextEncoder().encode(parsed.response.body).byteLength).toBe(107);
    expect(
      parsed.response.headers.find((header) => header.name.toLowerCase() === 'content-length')
        ?.value,
    ).toBe('107');
  });

  it('keeps an original Content-Length when a binary body is omitted from the editor', () => {
    const parsed = parseRawHttpRequest(
      toWireRawMessage('POST /bin HTTP/1.1\nHost: example.com\nContent-Length: 5000\n\n', {
        recalcContentLength: false,
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(
      parsed.request.headers.find((header) => header.name.toLowerCase() === 'content-length')
        ?.value,
    ).toBe('5000');
    expect(parsed.request.body).toBe('');
  });

  it('leaves LF bodies alone when the raw path is not used', () => {
    // Basic-mode typed bodies must not be CRLF-normalized globally.
    const parsed = parseRawHttpRequest('POST /a HTTP/1.1\nHost: example.com\n\nline1\nline2\n');
    expect(parsed.ok && parsed.request.body).toBe('line1\nline2\n');
  });
});
