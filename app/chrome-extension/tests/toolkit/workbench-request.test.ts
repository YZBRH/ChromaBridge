import { describe, expect, it } from 'vitest';
import {
  appendWorkbenchParams,
  buildEffectiveWorkbenchRequest,
  rawRequestFromWorkbenchFields,
} from '@/common/toolkit/workbench-request';

describe('rawRequestFromWorkbenchFields', () => {
  it('rebuilds from the latest basic-mode fields every call', () => {
    const first = rawRequestFromWorkbenchFields({
      method: 'GET',
      url: 'https://example.com/a',
      headers: [{ key: 'Accept', value: '*/*' }],
      body: '',
    });
    const second = rawRequestFromWorkbenchFields({
      method: 'POST',
      url: 'https://api.example.com:8443/v2/items?tag=a',
      headers: [{ key: 'X-Token', value: 't' }],
      body: '{"n":1}',
    });
    expect(first).toContain('GET /a HTTP/1.1');
    expect(first).toContain('Host: example.com');
    expect(second).toContain('POST /v2/items?tag=a HTTP/1.1');
    expect(second).toContain('Host: api.example.com:8443');
    expect(second).toContain('X-Token: t');
    expect(second).toContain('Content-Length: 7');
    expect(second.endsWith('\n\n{"n":1}')).toBe(true);
    expect(second).not.toContain('example.com/a');
  });

  it('appends param rows and follows the HTTP/HTTPS scheme toggle', () => {
    const http = rawRequestFromWorkbenchFields({
      method: 'GET',
      url: 'example.com/search?old=1',
      useHttps: false,
      params: [
        { key: 'tag', value: 'a' },
        { key: 'tag', value: 'b' },
        { key: '', value: 'ignored' },
      ],
      headers: [],
      body: '',
    });
    expect(http).toContain('GET /search?old=1&tag=a&tag=b HTTP/1.1');
    expect(http).toContain('Host: example.com');

    const effective = buildEffectiveWorkbenchRequest({
      method: 'GET',
      url: 'example.com/search',
      useHttps: true,
      headers: [],
      body: '',
    });
    expect(effective.url).toBe('https://example.com/search');
    expect(effective.urlValid).toBe(true);
  });

  it('substitutes environment variables consistently with the send path', () => {
    const raw = rawRequestFromWorkbenchFields({
      method: 'POST',
      url: '{{base}}/api/users/{{id}}',
      params: [{ key: 'token', value: '{{token}}' }],
      headers: [
        { key: 'Authorization', value: 'Bearer {{token}}' },
        { key: 'X-Env', value: '{{env}}' },
      ],
      body: '{"user":"{{user}}"}',
      variables: {
        base: 'https://api.example.com:8443',
        id: '42',
        token: 'abc',
        env: 'staging',
        user: 'lin',
      },
    });
    expect(raw).toContain('POST /api/users/42?token=abc HTTP/1.1');
    expect(raw).toContain('Host: api.example.com:8443');
    expect(raw).toContain('Authorization: Bearer abc');
    expect(raw).toContain('X-Env: staging');
    expect(raw).toContain('Content-Length: 14');
    expect(raw.endsWith('\n\n{"user":"lin"}')).toBe(true);
    expect(raw).not.toContain('{{');
  });

  it('derives Host and Content-Length for {{host}} templates', () => {
    const raw = rawRequestFromWorkbenchFields({
      method: 'POST',
      url: 'https://{{host}}/login',
      headers: [],
      body: '用户{{user}}',
      variables: { host: 'example.com', user: '林' },
    });
    expect(raw).toContain('POST /login HTTP/1.1');
    expect(raw).toContain('Host: example.com');
    // "用户" is 6 UTF-8 bytes + "林" is 3 = 9 bytes.
    expect(raw).toContain('Content-Length: 9');
    expect(raw.endsWith('\n\n用户林')).toBe(true);
  });

  it('never templates a binary body and leaves unresolved variables literal', () => {
    const raw = rawRequestFromWorkbenchFields({
      method: 'POST',
      url: 'https://example.com/{{missing}}',
      headers: [{ key: 'X-Key', value: '{{missing}}' }],
      body: '{{secret}}',
      bodyBinary: true,
      variables: { secret: 'should-not-appear' },
    });
    expect(raw).toContain('POST /%7B%7Bmissing%7D%7D HTTP/1.1');
    expect(raw).toContain('X-Key: {{missing}}');
    expect(raw.endsWith('\n\n{{secret}}')).toBe(true);
    expect(raw).not.toContain('should-not-appear');

    const effective = buildEffectiveWorkbenchRequest({
      method: 'GET',
      url: 'https://example.com/{{missing}}',
      headers: [],
      body: '',
      variables: {},
    });
    expect(effective.unresolved).toEqual(['missing']);
    expect(effective.urlValid).toBe(true);
  });

  it('reports invalid/empty URLs without throwing so previews stay live', () => {
    const empty = buildEffectiveWorkbenchRequest({
      method: 'GET',
      url: '',
      headers: [],
      body: '',
    });
    expect(empty.urlValid).toBe(false);
    expect(empty.url).toBe('');
    expect(rawRequestFromWorkbenchFields({ method: 'GET', url: '', headers: [], body: '' })).toBe(
      'GET  HTTP/1.1\n\n\n',
    );

    const invalid = buildEffectiveWorkbenchRequest({
      method: 'GET',
      url: 'http://',
      headers: [],
      body: '',
    });
    expect(invalid.urlValid).toBe(false);
    expect(invalid.url).toBe('http://');
  });
});

describe('appendWorkbenchParams', () => {
  it('preserves repeated keys and existing query values', () => {
    expect(
      appendWorkbenchParams('https://example.com/a?x=1', [
        { key: 'tag', value: 'a b' },
        { key: 'tag', value: 'c' },
      ]),
    ).toBe('https://example.com/a?x=1&tag=a+b&tag=c');
  });
});
