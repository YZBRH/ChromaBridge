import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeWorkbenchTabAccess } from '@/entrypoints/background/toolkit/workbench-access';

type AnyFn = (...args: any[]) => any;

const EXTENSION_ID = 'test-extension-id';

interface ChromeMockHandle {
  session: Record<string, any>;
  listeners: Record<string, AnyFn>;
}

/**
 * Minimal chrome mock for the page-request cache: webRequest listeners are
 * captured by name, storage.session is an in-memory object.
 */
function installChromeMock(): ChromeMockHandle {
  const session: Record<string, any> = {};
  const listeners: Record<string, AnyFn> = {};
  const event = (name: string) => ({
    addListener: vi.fn((callback: AnyFn) => {
      listeners[name] = callback;
    }),
    removeListener: vi.fn(),
  });

  const chromeMock = {
    storage: {
      session: {
        get: vi.fn(async (keys: unknown) => {
          if (typeof keys === 'string') {
            return keys in session ? { [keys]: session[keys] } : {};
          }
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const key of keys) {
              if (typeof key === 'string' && key in session) out[key] = session[key];
            }
            return out;
          }
          return { ...session };
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(session, items);
        }),
        remove: vi.fn(async (keys: unknown) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            if (typeof key === 'string') delete session[key];
          }
        }),
      },
    },
    webRequest: {
      onBeforeRequest: event('beforeRequest'),
      onBeforeSendHeaders: event('beforeSendHeaders'),
      onCompleted: event('completed'),
      onErrorOccurred: event('errorOccurred'),
    },
    webNavigation: {
      onBeforeNavigate: event('beforeNavigate'),
    },
    tabs: {
      onRemoved: event('tabRemoved'),
      onReplaced: event('tabReplaced'),
    },
  };

  vi.stubGlobal('chrome', chromeMock);
  return { session, listeners };
}

function mainFrameRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const body = new TextEncoder().encode('username=alice&password=s3cr3t');
  return {
    tabId: 42,
    type: 'main_frame',
    url: 'https://example.test/login',
    method: 'POST',
    requestId: 'req-1',
    frameId: 0,
    requestBody: { raw: [{ bytes: body.buffer }] },
    ...overrides,
  };
}

const REQUEST_HEADERS = [
  { name: 'Cookie', value: 'sid=raw-cookie' },
  { name: 'Authorization', value: 'Bearer raw-token' },
  { name: 'Proxy-Authorization', value: 'Basic raw-proxy' },
  { name: 'X-Api-Key', value: 'raw-api-key' },
  { name: 'Accept', value: 'text/html' },
  { name: 'User-Agent', value: 'test-agent' },
];

async function loadCache() {
  return await import('@/entrypoints/background/toolkit/page-request-cache');
}

function fireHeaders(
  listeners: Record<string, AnyFn>,
  overrides: Record<string, unknown> = {},
): void {
  listeners.beforeSendHeaders({
    ...mainFrameRequest(),
    requestHeaders: REQUEST_HEADERS,
    ...overrides,
  });
}

describe('page request cache capture gating', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('captures nothing when no read session is active', async () => {
    const { listeners, session } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    expect(listeners.beforeRequest).toBeTypeOf('function');
    listeners.beforeRequest(mainFrameRequest());
    fireHeaders(listeners);
    await cache.flushPageRequestStorage();

    expect(cache.isPageRequestCaptureActive(42)).toBe(false);
    expect(await cache.getCachedPageRequest(42)).toBeNull();
    expect(session).toEqual({});
  });

  it('captures method/url/body and raw headers while armed, then clears on stop', async () => {
    const { listeners, session } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    cache.startPageRequestCapture(42);
    expect(cache.isPageRequestCaptureActive(42)).toBe(true);

    listeners.beforeRequest(mainFrameRequest());
    fireHeaders(listeners);
    await cache.flushPageRequestStorage();

    const got = await cache.getCachedPageRequest(42, 'https://example.test/login');
    expect(got?.urlMatched).toBe(true);
    const request = got!.request;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('https://example.test/login');
    expect(request.bodyText).toBe('username=alice&password=s3cr3t');
    expect(request.headers.find((h) => h.name === 'Accept')?.value).toBe('text/html');
    expect(request.headers.find((h) => h.name === 'User-Agent')?.value).toBe('test-agent');
    expect(request.headers.find((h) => h.name === 'Cookie')?.value).toBe('sid=raw-cookie');
    expect(request.headers.find((h) => h.name === 'Authorization')?.value).toBe('Bearer raw-token');
    expect(request.headers.find((h) => h.name === 'Proxy-Authorization')?.value).toBe(
      'Basic raw-proxy',
    );
    expect(request.headers.find((h) => h.name === 'X-Api-Key')?.value).toBe('raw-api-key');
    expect(request).not.toHaveProperty('redactedHeaders');

    // Persisted copy keeps the same raw headers and body.
    const persisted = session['cmp.pageRequest.42'];
    expect(persisted.headers.find((h: any) => h.name === 'Cookie')?.value).toBe('sid=raw-cookie');
    expect(persisted.bodyText).toBe('username=alice&password=s3cr3t');
    expect(request.bodyText).toBe('username=alice&password=s3cr3t');

    // SPA query change keeps the document capture but flags the URL mismatch.
    const spa = await cache.getCachedPageRequest(42, 'https://example.test/login?step=2');
    expect(spa?.urlMatched).toBe(false);

    cache.stopPageRequestCapture(42);
    await cache.flushPageRequestStorage();
    expect(cache.isPageRequestCaptureActive(42)).toBe(false);
    expect(await cache.getCachedPageRequest(42)).toBeNull();
    expect(session).toEqual({});
  });

  it('persists raw JSON and binary bodies', async () => {
    const { listeners, session } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    cache.startPageRequestCapture(42);
    const jsonBody = new TextEncoder().encode(
      JSON.stringify({ username: 'alice', password: 'json-secret' }),
    );
    listeners.beforeRequest(
      mainFrameRequest({
        requestId: 'req-json',
        requestBody: { raw: [{ bytes: jsonBody.buffer }] },
      }),
    );
    fireHeaders(listeners, {
      requestId: 'req-json',
      requestHeaders: [{ name: 'Content-Type', value: 'application/json' }],
    });
    await cache.flushPageRequestStorage();

    const persisted = session['cmp.pageRequest.42'];
    expect(persisted.bodyText).toContain('json-secret');
    expect(JSON.parse(persisted.bodyText).username).toBe('alice');

    // Non-UTF-8 bodies are persisted as base64 with the binary flag.
    cache.startPageRequestCapture(43);
    const binary = new Uint8Array([0xff, 0xfe, 0x00, 0x01]);
    listeners.beforeRequest(
      mainFrameRequest({
        tabId: 43,
        requestId: 'req-bin',
        requestBody: { raw: [{ bytes: binary.buffer }] },
      }),
    );
    listeners.beforeSendHeaders({
      tabId: 43,
      type: 'main_frame',
      requestId: 'req-bin',
      url: 'https://example.test/bin',
      method: 'POST',
      requestHeaders: [{ name: 'Content-Type', value: 'application/octet-stream' }],
    });
    await cache.flushPageRequestStorage();

    const binaryPersisted = session['cmp.pageRequest.43'];
    expect(binaryPersisted.binary).toBe(true);
    expect(binaryPersisted.bodyBase64).toBeTypeOf('string');
    expect(binaryPersisted.bodyBase64.length).toBeGreaterThan(0);
  });

  it('expires a session and drops captured data after its TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { listeners, session } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    cache.startPageRequestCapture(42, { ttlMs: 5_000 });
    listeners.beforeRequest(mainFrameRequest());
    fireHeaders(listeners);
    await cache.flushPageRequestStorage();
    expect(await cache.getCachedPageRequest(42)).not.toBeNull();

    vi.advanceTimersByTime(5_001);
    await cache.flushPageRequestStorage();

    expect(cache.isPageRequestCaptureActive(42)).toBe(false);
    expect(await cache.getCachedPageRequest(42)).toBeNull();
    expect(session).toEqual({});
  });

  it('clears captures on main-frame navigation and tab close', async () => {
    const { listeners, session } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    cache.startPageRequestCapture(42);
    listeners.beforeRequest(mainFrameRequest());
    fireHeaders(listeners);
    await cache.flushPageRequestStorage();
    expect(await cache.getCachedPageRequest(42)).not.toBeNull();

    listeners.beforeNavigate({ frameId: 0, tabId: 42, url: 'https://example.test/next' });
    await cache.flushPageRequestStorage();
    expect(await cache.getCachedPageRequest(42)).toBeNull();
    expect(session).toEqual({});

    // The session survives a navigation, but only a new main-frame request
    // while it is armed is captured.
    listeners.beforeRequest(
      mainFrameRequest({ requestId: 'req-2', url: 'https://example.test/next' }),
    );
    fireHeaders(listeners, { requestId: 'req-2', url: 'https://example.test/next' });
    await cache.flushPageRequestStorage();
    expect(await cache.getCachedPageRequest(42)).not.toBeNull();

    listeners.tabRemoved(42);
    await cache.flushPageRequestStorage();
    expect(cache.isPageRequestCaptureActive(42)).toBe(false);
    expect(await cache.getCachedPageRequest(42)).toBeNull();
    expect(session).toEqual({});
  });

  it('caps the captured body and evicts least-recently-used tabs', async () => {
    const { listeners } = installChromeMock();
    const cache = await loadCache();
    cache.installPageRequestCache();

    const big = new Uint8Array(3 * 1024 * 1024).fill(0x61);
    cache.startPageRequestCapture(100);
    listeners.beforeRequest(
      mainFrameRequest({
        tabId: 100,
        requestId: 'big',
        requestBody: { raw: [{ bytes: big.buffer }] },
      }),
    );
    listeners.beforeSendHeaders({
      tabId: 100,
      type: 'main_frame',
      requestId: 'big',
      url: 'https://example.test/big',
      method: 'POST',
      requestHeaders: [],
    });

    const bigRequest = (await cache.getCachedPageRequest(100))!.request;
    expect(bigRequest.bodyText.length).toBe(2 * 1024 * 1024);

    for (let tabId = 101; tabId <= 108; tabId += 1) {
      cache.startPageRequestCapture(tabId);
      listeners.beforeRequest(
        mainFrameRequest({ tabId, requestId: `r-${tabId}`, requestBody: undefined }),
      );
      fireHeaders(listeners, { tabId, requestId: `r-${tabId}` });
    }
    await cache.flushPageRequestStorage();

    // Nine tracked tabs with an eight-tab cap: the oldest one is gone.
    expect(cache.isPageRequestCaptureActive(100)).toBe(false);
    expect(await cache.getCachedPageRequest(100)).toBeNull();
    expect(await cache.getCachedPageRequest(108)).not.toBeNull();
  });
});

describe('workbench read sender authorization', () => {
  const contentSender = (tabId: number) => ({
    id: EXTENSION_ID,
    url: 'https://web.example/page',
    tab: { id: tabId },
  });
  const extensionTabSender = (tabId: number) => ({
    id: EXTENSION_ID,
    url: `chrome-extension://${EXTENSION_ID}/sidepanel.html`,
    tab: { id: tabId },
  });
  const extensionPageSender = {
    id: EXTENSION_ID,
    url: `chrome-extension://${EXTENSION_ID}/sidepanel.html`,
  };

  it('rejects cross-tab reads from a tab-scoped sender', () => {
    expect(authorizeWorkbenchTabAccess(contentSender(7), 42, EXTENSION_ID)).toEqual({
      allowed: false,
      tabId: null,
      error: '拒绝跨标签页读取请求数据',
    });
    expect(authorizeWorkbenchTabAccess(contentSender(7), 7, EXTENSION_ID)).toMatchObject({
      allowed: true,
      tabId: 7,
    });
    // Omitting the id resolves to the sender's own tab, never the active tab.
    expect(authorizeWorkbenchTabAccess(contentSender(7), undefined, EXTENSION_ID)).toMatchObject({
      allowed: true,
      tabId: 7,
    });
  });

  it('allows only the own tab for an extension page opened as a tab', () => {
    expect(authorizeWorkbenchTabAccess(extensionTabSender(7), 42, EXTENSION_ID).allowed).toBe(
      false,
    );
    expect(authorizeWorkbenchTabAccess(extensionTabSender(7), 7, EXTENSION_ID)).toMatchObject({
      allowed: true,
      tabId: 7,
    });
  });

  it('allows a tab-less extension page to choose any tab', () => {
    expect(authorizeWorkbenchTabAccess(extensionPageSender, 42, EXTENSION_ID)).toMatchObject({
      allowed: true,
      tabId: 42,
    });
    expect(authorizeWorkbenchTabAccess(extensionPageSender, undefined, EXTENSION_ID)).toMatchObject(
      {
        allowed: true,
        tabId: null,
      },
    );
  });

  it('rejects untrusted senders and foreign extension ids', () => {
    expect(authorizeWorkbenchTabAccess(undefined, 42, EXTENSION_ID).allowed).toBe(false);
    expect(
      authorizeWorkbenchTabAccess({ id: 'other', url: 'https://x.test/' }, 42, EXTENSION_ID)
        .allowed,
    ).toBe(false);
    expect(
      authorizeWorkbenchTabAccess(contentSender(7), 7, EXTENSION_ID).allowed &&
        authorizeWorkbenchTabAccess({ ...contentSender(7), id: 'other' }, 7, EXTENSION_ID).allowed,
    ).toBe(false);
    expect(
      authorizeWorkbenchTabAccess(
        {
          id: EXTENSION_ID,
          url: `chrome-extension://other/sidepanel.html`,
        },
        42,
        EXTENSION_ID,
      ).allowed,
    ).toBe(false);
  });
});
