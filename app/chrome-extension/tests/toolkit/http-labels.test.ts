import { describe, expect, it } from 'vitest';
import {
  cleanHeaderPairs,
  decodeBodyBase64,
  headersToText,
  looksBinary,
  parseHeadersText,
  parseRawHttpRequest,
  parseRawHttpResponse,
  normalizeWorkbenchUrl,
  textToBase64,
  base64ToText,
  bytesToBase64,
} from '@/common/toolkit/http';
import {
  MAX_TECH_EXCLUDES,
  parseTechExcludeEntries,
  techCategoryLabel,
  techConfidencePercent,
  techTone,
  techToneClass,
} from '@/common/toolkit/tech-labels';

describe('HTTP helpers', () => {
  it('parses and serializes header text', () => {
    const headers = parseHeadersText('Accept: */*\nX-Test: 1\ninvalid line\n: empty');
    expect(headers).toEqual([
      { name: 'Accept', value: '*/*' },
      { name: 'X-Test', value: '1' },
    ]);
    expect(headersToText(headers)).toBe('Accept: */*\nX-Test: 1');
  });

  it('deduplicates CDP header pairs case-insensitively', () => {
    expect(
      cleanHeaderPairs([
        { name: 'X-Test', value: '1' },
        { name: 'x-test', value: '2' },
        { name: 'Bad Header', value: '3' },
      ]),
    ).toEqual([{ name: 'X-Test', value: '1' }]);
  });

  it('round-trips text bodies through base64', () => {
    const encoded = textToBase64('你好，世界');
    expect(base64ToText(encoded)).toBe('你好，世界');
    expect(looksBinary(new Uint8Array([0, 1, 2]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode('plain text'))).toBe(false);
  });

  it('treats non-UTF-8 bodies as binary so forwarding preserves the bytes', () => {
    expect(decodeBodyBase64(textToBase64('你好'))).toEqual({ text: '你好', binary: false });
    expect(decodeBodyBase64(bytesToBase64(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])))).toEqual({
      text: '',
      binary: true,
    });
    expect(decodeBodyBase64(undefined)).toEqual({ text: '', binary: false });
  });

  it('honors a caller-supplied charset before falling back to UTF-8', () => {
    // 0xE9 is invalid UTF-8 on its own but is 'é' in Latin-1/Windows-1252.
    const latin1 = bytesToBase64(new Uint8Array([0xe9]));
    expect(decodeBodyBase64(latin1)).toEqual({ text: '', binary: true });
    expect(decodeBodyBase64(latin1, 'latin1')).toEqual({ text: 'é', binary: false });
    expect(decodeBodyBase64(latin1, 'windows-1252')).toEqual({ text: 'é', binary: false });
    // An unknown charset must not lose a perfectly readable UTF-8 body.
    expect(decodeBodyBase64(textToBase64('abc'), 'not-a-real-charset')).toEqual({
      text: 'abc',
      binary: false,
    });
  });
});

describe('raw HTTP request parser', () => {
  it('joins a path-only request target with the Host header', () => {
    const parsed = parseRawHttpRequest(
      'POST /api/login?x=1 HTTP/1.1\r\nHost: 127.0.0.1:8099\r\nContent-Type: application/json\r\n\r\n{"user":"lin"}',
    );
    expect(parsed).toEqual({
      ok: true,
      request: {
        method: 'POST',
        url: 'http://127.0.0.1:8099/api/login?x=1',
        headers: [
          { name: 'Host', value: '127.0.0.1:8099' },
          { name: 'Content-Type', value: 'application/json' },
        ],
        body: '{"user":"lin"}',
      },
    });
  });

  it('uses the explicit scheme, or the caller-provided default', () => {
    const plain = parseRawHttpRequest('GET /a HTTP/1.1\nHost: example.com:8443\n');
    expect(plain.ok && plain.request.url).toBe('http://example.com:8443/a');
    const secure = parseRawHttpRequest('GET /a HTTP/1.1\nHost: example.com:8443\n', 'https');
    expect(secure.ok && secure.request.url).toBe('https://example.com:8443/a');
    const absolute = parseRawHttpRequest('GET https://example.com/b HTTP/1.1\n');
    expect(absolute.ok && absolute.request.url).toBe('https://example.com/b');
  });

  it('trims the body to Content-Length instead of keeping the trailing newline', () => {
    const parsed = parseRawHttpRequest(
      'POST /a HTTP/1.1\nHost: example.com\nContent-Length: 3\n\nabcdef\n',
    );
    expect(parsed.ok && parsed.request.body).toBe('abc');
  });

  it('preserves body newlines when no Content-Length is present', () => {
    const parsed = parseRawHttpRequest(
      'POST /a HTTP/1.1\nHost: example.com\nContent-Type: text/plain\n\nhello\n',
    );
    expect(parsed.ok && parsed.request.body).toBe('hello\n');
  });

  it('rejects a body that starts before the mandatory blank line', () => {
    const parsed = parseRawHttpRequest(
      'POST http://example.com/a HTTP/1.1\nHost: example.com\nContent-Type: application/json\n{"a":1}',
    );
    expect(parsed.ok).toBe(false);
    const plain = parseRawHttpRequest(
      'POST http://example.com/a HTTP/1.1\nHost: example.com\nhello',
    );
    expect(plain.ok).toBe(false);
  });

  it('rejects a path-only request without Host and malformed request lines', () => {
    expect(parseRawHttpRequest('GET /a HTTP/1.1\n')).toEqual({
      ok: false,
      error: '请求行只有路径，缺少 Host 请求头，无法拼接完整 URL',
    });
    expect(parseRawHttpRequest('nonsense').ok).toBe(false);
  });

  it('adds HTTP by default and honors an explicit or requested scheme', () => {
    expect(normalizeWorkbenchUrl('127.0.0.1:8099/api')).toBe('http://127.0.0.1:8099/api');
    expect(normalizeWorkbenchUrl('example.com:8443/a')).toBe('http://example.com:8443/a');
    expect(normalizeWorkbenchUrl('example.com:8443/a', 'https')).toBe('https://example.com:8443/a');
    expect(normalizeWorkbenchUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(normalizeWorkbenchUrl('http://example.com/a')).toBe('http://example.com/a');
  });
});

describe('raw HTTP body preservation', () => {
  it('keeps CRLF bytes in a request body (multipart)', () => {
    const raw =
      'POST /upload HTTP/1.1\r\n' +
      'Host: example.com\r\n' +
      'Content-Type: multipart/form-data; boundary=X\r\n' +
      '\r\n' +
      '--X\r\n' +
      'Content-Disposition: form-data; name="a"\r\n' +
      '\r\n' +
      '1\r\n' +
      '--X--\r\n';
    const parsed = parseRawHttpRequest(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.request.body).toBe(
      '--X\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--X--\r\n',
    );
  });

  it('only splits the head at the first blank line, not later blank lines', () => {
    const parsed = parseRawHttpRequest(
      'POST /a HTTP/1.1\r\nHost: example.com\r\n\r\nA\r\n\r\nB\r\n',
    );
    expect(parsed.ok && parsed.request.body).toBe('A\r\n\r\nB\r\n');
  });

  it('keeps CRLF bytes in a response body', () => {
    const parsed = parseRawHttpResponse(
      'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nline1\r\nline2\r\n',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.response.status).toBe(200);
    expect(parsed.response.headers).toEqual([{ name: 'Content-Type', value: 'text/plain' }]);
    expect(parsed.response.body).toBe('line1\r\nline2\r\n');
  });

  it('still tolerates LF-only messages', () => {
    const parsed = parseRawHttpResponse('HTTP/1.1 204 No Content\nX-Test: 1\n\n');
    expect(parsed.ok && parsed.response.body).toBe('');
    expect(parsed.ok && parsed.response.statusText).toBe('No Content');
  });
});

describe('tech label tones', () => {
  it('maps known categories to stable tones', () => {
    expect(techTone('Web servers')).toBe('green');
    expect(techTone('JavaScript frameworks')).toBe('blue');
    expect(techTone('CMS')).toBe('purple');
    expect(techTone('CDN')).toBe('orange');
    expect(techTone('Analytics')).toBe('yellow');
    expect(techTone('Programming languages')).toBe('teal');
    expect(techTone('Databases')).toBe('pink');
    expect(techTone('Security')).toBe('red');
    expect(techTone('Unknown thing')).toBe('gray');
    expect(techToneClass('CMS')).toBe('tone-purple');
  });

  it('clamps confidence percentages', () => {
    expect(techConfidencePercent(120)).toBe(100);
    expect(techConfidencePercent(-5)).toBe(0);
    expect(techConfidencePercent(Number.NaN)).toBe(0);
  });

  it('localizes category labels while keeping proper names', () => {
    expect(techCategoryLabel('Web servers')).toBe('Web 服务器');
    expect(techCategoryLabel('JavaScript frameworks')).toBe('JavaScript 框架');
    expect(techCategoryLabel('CMS')).toBe('内容管理系统（CMS）');
    expect(techCategoryLabel('WordPress plugins')).toBe('WordPress 插件');
    expect(techCategoryLabel('Unknown thing')).toBe('Unknown thing');
    expect(techCategoryLabel('')).toBe('未分类');
  });

  it('parses the exclusion textarea into unique domains and IPs', () => {
    expect(
      parseTechExcludeEntries(
        ' Example.COM \nhttps://*.example.org/path\n10.0.0.1:8080\n\nexample.com\n[::1]\n2001:db8::1',
      ),
    ).toEqual(['example.com', 'example.org', '10.0.0.1', '::1', '2001:db8::1']);
    const many = Array.from({ length: MAX_TECH_EXCLUDES + 20 }, (_, index) => `h${index}.test`);
    expect(parseTechExcludeEntries(many.join('\n'))).toHaveLength(MAX_TECH_EXCLUDES);
  });
});
