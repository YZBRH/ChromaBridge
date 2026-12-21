import { describe, expect, it } from 'vitest';
import { curlUrlEncode, originFormTarget, rawRequestFromFields } from '@/common/toolkit/http';

describe('curl_easy_escape compatible encoding', () => {
  it('encodes spaces as %20, not +', () => {
    expect(curlUrlEncode('hello world')).toBe('hello%20world');
    expect(curlUrlEncode('a b c')).toBe('a%20b%20c');
  });

  it('leaves unreserved characters untouched', () => {
    expect(curlUrlEncode('A-Z_a-z.0-9~')).toBe('A-Z_a-z.0-9~');
  });

  it('encodes reserved characters and UTF-8 bytes with uppercase hex', () => {
    expect(curlUrlEncode('a+b&c=d/e?f')).toBe('a%2Bb%26c%3Dd%2Fe%3Ff');
    expect(curlUrlEncode('你')).toBe('%E4%BD%A0');
  });
});

describe('originFormTarget', () => {
  it('reduces an absolute URL to path + query and keeps a bare path', () => {
    expect(originFormTarget('https://example.com/api/items?x=1#frag')).toBe('/api/items?x=1');
    expect(originFormTarget('https://example.com')).toBe('/');
    expect(originFormTarget('/already-a-path')).toBe('/already-a-path');
  });
});

describe('rawRequestFromFields', () => {
  it('builds an origin-form request from the current fields', () => {
    const raw = rawRequestFromFields(
      'POST',
      'https://example.com/api/items?x=1',
      [{ key: 'Accept', value: '*/*' }],
      'hello',
    );
    expect(raw).toContain('POST /api/items?x=1 HTTP/1.1');
    expect(raw).toContain('Accept: */*');
    expect(raw).toContain('Host: example.com');
    expect(raw).toContain('Content-Length: 5');
    expect(raw.endsWith('\n\nhello')).toBe(true);
  });

  it('regenerates from new values instead of reusing a stale snapshot', () => {
    const first = rawRequestFromFields('GET', 'https://one.example/a', [], '');
    const second = rawRequestFromFields(
      'PUT',
      'https://two.example/b?q=2',
      [{ key: 'Content-Type', value: 'application/json' }],
      '{"n":1}',
    );
    expect(first).toContain('GET /a HTTP/1.1');
    expect(second).toContain('PUT /b?q=2 HTTP/1.1');
    expect(second).toContain('Host: two.example');
    expect(second).not.toContain('one.example');
    expect(second).toContain('Content-Length: 7');
  });

  it('does not duplicate Host/Content-Length and drops empty header rows', () => {
    const raw = rawRequestFromFields(
      'POST',
      'https://example.com/x',
      [
        { key: 'Host', value: 'override.example' },
        { key: 'Content-Length', value: '99' },
        { key: '', value: 'ignored' },
      ],
      'abc',
    );
    expect(raw.match(/Host:/g)).toHaveLength(1);
    expect(raw).toContain('Host: override.example');
    expect(raw.match(/Content-Length:/g)).toHaveLength(1);
    expect(raw).toContain('Content-Length: 99');
    expect(raw).not.toContain('ignored');
  });
});
