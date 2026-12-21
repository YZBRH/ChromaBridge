// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_HAR_ENTRIES,
  base64ToBytes,
  bytesToBase64,
  harToWorkbenchHistory,
  historyEntriesToHar,
  networkRequestsToHar,
  parseHar,
  type HarSourceRequest,
  type HarEntry,
  type WorkbenchHistoryEntryLike,
} from '../../common/toolkit/har';

const START = Date.UTC(2026, 0, 2, 3, 4, 5);

function sampleRequest(overrides: Partial<HarSourceRequest> = {}): HarSourceRequest {
  return {
    requestId: 'req-1',
    url: 'https://api.example.com/v1/items?page=2&token=secret-token',
    method: 'post',
    type: 'Fetch',
    requestTime: START,
    responseTime: START + 120,
    requestHeaders: {
      Cookie: 'sid=abc123; theme=dark',
      Authorization: 'Bearer super-secret',
      'Content-Type': 'application/json',
    },
    responseHeaders: {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'session=deadbeef; Path=/; HttpOnly',
      Location: '/next',
    },
    requestBody: JSON.stringify({ username: 'bob', password: 'hunter2', keep: 'ok' }),
    responseBody: JSON.stringify({ token: 'abc123', data: [1, 2, 3] }),
    statusCode: 201,
    statusText: 'Created',
    mimeType: 'application/json',
    protocol: 'h2',
    timing: {
      sendStart: 0,
      sendEnd: 5,
      receiveHeadersStart: 20,
      receiveHeadersEnd: 80,
    },
    ...overrides,
  };
}

function makeEntry(i: number): HarEntry {
  const built = networkRequestsToHar([
    sampleRequest({ url: `https://api.example.com/item/${i}`, requestId: `r${i}` }),
  ]);
  return built.har.log.entries[0];
}

function entryHeader(entry: HarEntry, name: string): string {
  return (
    entry.request.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
  );
}

function timingSum(entry: HarEntry): number {
  return Object.values(entry.timings).reduce<number>(
    (total, value) => total + (typeof value === 'number' && value > 0 ? value : 0),
    0,
  );
}

describe('networkRequestsToHar', () => {
  it('emits HAR 1.2 spec fields', () => {
    const result = networkRequestsToHar([sampleRequest()], {
      tabUrl: 'https://api.example.com/',
      tabTitle: 'API',
      captureStartTime: START,
      captureEndTime: START + 500,
    });

    expect(result.har.log.version).toBe('1.2');
    expect(result.har.log.creator.name).toBeTruthy();
    expect(result.har.log.pages?.[0].title).toBe('API');
    expect(result.entries).toBe(1);

    const entry = result.har.log.entries[0];
    expect(entry.startedDateTime).toBe(new Date(START).toISOString());
    expect(entry.request.method).toBe('POST');
    expect(entry.request.httpVersion).toBe('HTTP/1.1');
    expect(entry.request.headers.length).toBeGreaterThan(0);
    expect(entry.request.queryString).toEqual(
      expect.arrayContaining([
        { name: 'page', value: '2' },
        { name: 'token', value: 'secret-token' },
      ]),
    );
    expect(entry.request.cookies).toEqual(
      expect.arrayContaining([
        { name: 'sid', value: 'abc123' },
        { name: 'theme', value: 'dark' },
      ]),
    );
    expect(entry.request.postData?.mimeType).toBe('application/json');
    expect(entry.response.status).toBe(201);
    expect(entry.response.statusText).toBe('Created');
    expect(entry.response.httpVersion).toBe('HTTP/2.0');
    expect(entry.response.content.mimeType).toBe('application/json');
    expect(entry.response.redirectURL).toBe('/next');
    expect(entry.response.cookies[0]).toMatchObject({
      name: 'session',
      value: 'deadbeef',
      httpOnly: true,
    });
    expect(entry.timings.send).toBe(5);
    expect(entry.timings.wait).toBe(15);
    expect(entry.timings.receive).toBe(60);
    expect(entry.time).toBe(80);
    expect(entry.pageref).toBe('page_1');
  });

  it('keeps raw credentials and JSON bodies unchanged', () => {
    const entry = networkRequestsToHar([sampleRequest()]).har.log.entries[0];
    expect(decodeURIComponent(entry.request.url)).toContain('secret-token');
    expect(entryHeader(entry, 'Authorization')).toBe('Bearer super-secret');
    expect(entryHeader(entry, 'Cookie')).toBe('sid=abc123; theme=dark');
    expect(entry.request.postData?.text).toContain('hunter2');
    expect(entry.request.postData?.text).toContain('bob');
    expect(entry.response.content.text).toContain('abc123');
    expect(entry.response.headers.find((h) => h.name === 'Set-Cookie')?.value).toBe(
      'session=deadbeef; Path=/; HttpOnly',
    );
  });

  it('preserves nested credential objects in HAR request and response bodies', () => {
    const entry = networkRequestsToHar([
      sampleRequest({
        requestBody: JSON.stringify({
          authorization: { access_token: 'request-access-secret' },
          keep: 'req-visible',
        }),
        responseBody: JSON.stringify({
          token: { refresh_token: 'response-refresh-secret' },
          data: ['ok'],
        }),
        mimeType: 'application/json',
      }),
    ]).har.log.entries[0];

    expect(entry.request.postData?.text).toContain('request-access-secret');
    expect(entry.request.postData?.text).toContain('req-visible');
    expect(entry.response.content.text).toContain('response-refresh-secret');
    expect(entry.response.content.text).toContain('"ok"');
  });

  it('uses safe defaults when timing/protocol are absent', () => {
    const result = networkRequestsToHar([
      sampleRequest({ protocol: undefined, timing: undefined, responseTime: undefined }),
    ]);
    const entry = result.har.log.entries[0];
    expect(entry.response.httpVersion).toBe('HTTP/1.1');
    expect(entry.time).toBe(0);
    expect(entry.timings.wait).toBe(0);
    expect(entry._defaulted).toEqual(
      expect.arrayContaining([
        expect.stringContaining('protocol'),
        expect.stringContaining('response time'),
      ]),
    );
  });

  it('keeps entry.time equal to the sum of every reported timing', () => {
    const entry = networkRequestsToHar([
      sampleRequest({
        responseTime: START + 120,
        timing: {
          dnsStart: 0,
          dnsEnd: 10,
          connectStart: 10,
          connectEnd: 60,
          sslStart: 20,
          sslEnd: 40,
          sendStart: 60,
          sendEnd: 65,
          receiveHeadersStart: 70,
          receiveHeadersEnd: 120,
        },
      }),
    ]).har.log.entries[0];

    expect(entry.timings).toMatchObject({
      blocked: 0,
      dns: 10,
      connect: 30,
      send: 5,
      wait: 5,
      receive: 50,
      ssl: 20,
    });
    // connect excludes the TLS sub-phase so time = blocked+dns+connect+...+ssl.
    expect(entry.time).toBe(120);
    expect(entry.time).toBe(timingSum(entry));
    expect(entry._defaulted?.join(' ')).toMatch(/timings\.blocked/);
  });

  it('fills missing timing fields with safe defaults instead of -1', () => {
    const entry = networkRequestsToHar([
      sampleRequest({ responseTime: START + 5, timing: { sendStart: 0, sendEnd: 5 } }),
    ]).har.log.entries[0];

    for (const field of ['blocked', 'dns', 'connect', 'send', 'wait', 'receive', 'ssl'] as const) {
      expect(entry.timings[field]).toBeGreaterThanOrEqual(0);
    }
    const notes = entry._defaulted?.join(' ') ?? '';
    for (const field of ['blocked', 'dns', 'connect', 'ssl', 'wait', 'receive']) {
      expect(notes).toContain(`timings.${field}`);
    }
    expect(entry.time).toBe(timingSum(entry));
  });

  it('round-trips a binary/base64 response body and its encoding flag', () => {
    const payload = bytesToBase64(
      new TextEncoder().encode(JSON.stringify({ hello: 'world', data: [1, 2, 3] })),
    );
    const built = networkRequestsToHar([
      sampleRequest({
        responseBody: payload,
        base64Encoded: true,
        mimeType: 'application/json',
      }),
    ]);
    const content = built.har.log.entries[0].response.content;
    expect(content.encoding).toBe('base64');
    expect(content.text).toBe(payload);

    const parsed = parseHar(JSON.stringify(built.har));
    expect(parsed.entries[0].responseBodyBase64).toBe(true);
    expect(parsed.entries[0].responseBody).toBe(payload);
    expect(new TextDecoder().decode(base64ToBytes(parsed.entries[0].responseBody))).toContain(
      '"hello":"world"',
    );
  });

  it('keeps base64 JSON bodies intact on export and import', () => {
    const payload = bytesToBase64(
      new TextEncoder().encode(JSON.stringify({ password: 'hunter2', keep: 'visible' })),
    );
    const request = sampleRequest({
      responseBody: payload,
      base64Encoded: true,
      mimeType: 'application/json',
    });

    const built = networkRequestsToHar([request]);
    const exported = built.har.log.entries[0];
    const exportedContent = exported.response.content;
    expect(exportedContent.encoding).toBe('base64');
    expect(exportedContent.text).toBe(payload);
    const decodedExport = new TextDecoder().decode(base64ToBytes(exportedContent.text || ''));
    expect(decodedExport).toContain('hunter2');

    const parsed = parseHar(JSON.stringify(built.har));
    expect(parsed.entries[0].responseBodyBase64).toBe(true);
    const decodedImport = new TextDecoder().decode(
      base64ToBytes(parsed.entries[0].responseBody || ''),
    );
    expect(decodedImport).toContain('hunter2');
    expect(decodedImport).toContain('visible');
  });

  it('passes opaque base64 text bodies through on import', () => {
    const parsed = parseHar({
      log: {
        version: '1.2',
        creator: { name: 't', version: '1' },
        entries: [
          {
            startedDateTime: new Date(START).toISOString(),
            time: 1,
            request: {
              method: 'GET',
              url: 'https://api.example.com/broken',
              httpVersion: 'HTTP/1.1',
              cookies: [],
              headers: [],
              queryString: [],
              headersSize: -1,
              bodySize: 0,
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              cookies: [],
              headers: [],
              content: {
                size: 3,
                mimeType: 'application/json',
                encoding: 'base64',
                text: '!!!not-base64!!!',
              },
              redirectURL: '',
              headersSize: -1,
              bodySize: 0,
            },
            cache: {},
            timings: {
              blocked: 0,
              dns: 0,
              connect: 0,
              send: 0,
              wait: 1,
              receive: 0,
              ssl: 0,
            },
          },
        ],
      },
    });

    expect(parsed.entries[0].responseBody).toBe('!!!not-base64!!!');
    expect(parsed.entries[0].responseBodyBase64).toBe(true);
  });

  it('caps entries at the HAR limit', () => {
    const many = Array.from({ length: DEFAULT_MAX_HAR_ENTRIES + 10 }, (_, i) =>
      sampleRequest({ requestId: `r${i}`, url: `https://x.test/${i}` }),
    );
    const result = networkRequestsToHar(many);
    expect(result.entries).toBe(DEFAULT_MAX_HAR_ENTRIES);
    expect(result.warnings.join(' ')).toMatch(/truncated/);
  });
});

describe('parseHar', () => {
  it('round-trips a HAR into capture-like entries', () => {
    const built = networkRequestsToHar([sampleRequest()]);
    const parsed = parseHar(JSON.stringify(built.har));
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.totalEntries).toBe(1);
    expect(parsed.entries[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.example.com/v1/items?page=2&token=secret-token',
      status: 201,
      statusText: 'Created',
      httpVersion: 'HTTP/2.0',
    });
    expect(parsed.entries[0].requestHeaders.Authorization).toBe('Bearer super-secret');
    expect(parsed.entries[0].requestBody).toContain('hunter2');
    expect(parsed.entries[0].responseBody).toContain('abc123');
  });

  it('keeps nested credential objects while importing', () => {
    const parsed = parseHar({
      log: {
        version: '1.2',
        creator: { name: 't', version: '1' },
        entries: [
          {
            startedDateTime: new Date(START).toISOString(),
            time: 1,
            request: {
              method: 'POST',
              url: 'https://api.example.com/oauth',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'Content-Type', value: 'application/json' }],
              queryString: [],
              cookies: [],
              headersSize: -1,
              bodySize: 1,
              postData: {
                mimeType: 'application/json',
                text: JSON.stringify({
                  authorization: { code: 'auth-code-secret' },
                  keep: 'req-visible',
                }),
              },
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              cookies: [],
              headers: [],
              content: {
                size: 1,
                mimeType: 'application/json',
                text: JSON.stringify({
                  client: { client_secret: 'client-secret' },
                  keep: 'res-visible',
                }),
              },
              redirectURL: '',
              headersSize: -1,
              bodySize: 1,
            },
            cache: {},
            timings: {
              blocked: -1,
              dns: -1,
              connect: -1,
              send: 0,
              wait: 0,
              receive: 0,
              ssl: -1,
            },
          },
        ],
      },
    });

    expect(parsed.entries[0].requestBody).toContain('auth-code-secret');
    expect(parsed.entries[0].requestBody).toContain('req-visible');
    expect(parsed.entries[0].responseBody).toContain('client-secret');
    expect(parsed.entries[0].responseBody).toContain('res-visible');
  });

  it('rejects malformed or non-1.x HAR documents', () => {
    expect(() => parseHar('{not json')).toThrow(/not valid JSON/);
    expect(() => parseHar({ log: { version: '1.2', entries: {} } })).toThrow(
      /entries must be an array/,
    );
    expect(() => parseHar({ log: { version: '2.0', entries: [] } })).toThrow(/1\.1 or 1\.2/);
    expect(() => parseHar({ log: { version: '1.2', entries: [{}] } })).toThrow(/no usable entries/);
  });

  it('bounds entry count and marks the result truncated', () => {
    const entries = Array.from({ length: DEFAULT_MAX_HAR_ENTRIES + 1 }, (_, i) => makeEntry(i));
    const parsed = parseHar({
      log: { version: '1.2', creator: { name: 't', version: '1' }, entries },
    });
    expect(parsed.entries).toHaveLength(DEFAULT_MAX_HAR_ENTRIES);
    expect(parsed.totalEntries).toBe(DEFAULT_MAX_HAR_ENTRIES + 1);
    expect(parsed.truncated).toBe(true);
    expect(parsed.warnings.join(' ')).toMatch(/only the first/);
  });
});

describe('workbench HAR conversion', () => {
  const historyEntry: WorkbenchHistoryEntryLike = {
    id: 'h1',
    time: START,
    method: 'POST',
    url: 'https://api.example.com/login',
    status: 200,
    elapsedMs: 45,
    headers: [
      { key: 'Authorization', value: 'Bearer raw-token' },
      { key: 'Content-Type', value: 'application/json' },
    ],
    body: '{"username":"bob","password":"hunter2"}',
    followRedirects: true,
    timeout: 15,
    response: {
      status: 200,
      statusText: 'OK',
      headers: { 'Content-Type': 'application/json' },
      contentType: 'application/json',
      body: '{"access_token":"raw-token"}',
      binary: false,
      size: 25,
      elapsedMs: 45,
      finalUrl: 'https://api.example.com/login',
      truncated: false,
      warnings: [],
    },
  };

  it('exports history and re-imports it into the storage shape', () => {
    const built = historyEntriesToHar([historyEntry]);
    expect(built.entries).toBe(1);
    expect(
      built.har.log.entries[0].request.headers.find((h) => h.name === 'Authorization')?.value,
    ).toBe('Bearer raw-token');
    expect(built.har.log.entries[0].response.content.text).toContain('raw-token');

    const parsed = parseHar(JSON.stringify(built.har));
    const imported = harToWorkbenchHistory(parsed, 20);
    expect(imported).toHaveLength(1);
    expect(imported[0].method).toBe('POST');
    expect(imported[0].status).toBe(200);
    expect(imported[0].headers.find((h) => h.key === 'Authorization')?.value).toBe(
      'Bearer raw-token',
    );
    expect(imported[0].response?.contentType).toBe('application/json');
  });

  it('caps imported history at the requested limit', () => {
    const entries = Array.from({ length: 25 }, (_, i) => makeEntry(i));
    const parsed = parseHar({
      log: { version: '1.2', creator: { name: 't', version: '1' }, entries },
    });
    expect(harToWorkbenchHistory(parsed, 20)).toHaveLength(20);
  });
});
