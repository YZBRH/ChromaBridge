import { describe, expect, it, vi } from 'vitest';
import {
  clearTechSnapshot,
  getHeadersForTab,
  headerCaptureDiagnostics,
  installTechHeaderCapture,
  noteTabDocument,
  pruneTechForTab,
} from '@/entrypoints/background/toolkit/tech';

type HeaderListener = (details: Record<string, unknown>) => unknown;

interface ChromeMock {
  chrome: Record<string, any>;
  session: Record<string, any>;
  fireHeaders: (details: Record<string, unknown>) => void;
}

/**
 * Minimal chrome mock covering the APIs tech.ts touches during header capture,
 * commit pruning and session-backed reads.
 */
function installChromeMock(): ChromeMock {
  const session: Record<string, any> = {};
  let listener: HeaderListener | undefined;

  const chrome = {
    storage: {
      session: {
        get: vi.fn(async (keys: unknown) => {
          if (keys === null || keys === undefined) return { ...session };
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
          return {};
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(session, items);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete session[key];
        }),
      },
    },
    webRequest: {
      onHeadersReceived: {
        addListener: vi.fn((callback: HeaderListener) => {
          listener = callback;
        }),
        removeListener: vi.fn(),
      },
    },
    webNavigation: {
      // Chrome 150's webRequest path under test does not depend on getFrame;
      // make the fallback explicitly unavailable.
      getFrame: vi.fn(async () => {
        throw new Error('webNavigation unavailable in this test');
      }),
    },
  };

  vi.stubGlobal('chrome', chrome);

  return {
    chrome,
    session,
    fireHeaders(details) {
      expect(listener).toBeTypeOf('function');
      listener!(details);
    },
  };
}

function mainFrameHeaders(
  tabId: number,
  url: string,
  responseHeaders: Array<{ name: string; value: string }>,
  documentId?: string,
): Record<string, unknown> {
  return {
    tabId,
    type: 'main_frame',
    url,
    statusCode: 200,
    responseHeaders,
    ...(documentId ? { documentId } : {}),
  };
}

describe('tech header capture across document commits', () => {
  it('keeps headers captured without a documentId after a commit', async () => {
    const mock = installChromeMock();
    installTechHeaderCapture();

    // Chrome 150: main-frame webRequest details has no documentId.
    mock.fireHeaders(
      mainFrameHeaders(101, 'https://nginx.test/', [{ name: 'Server', value: 'nginx' }]),
    );

    // webNavigation.onCommitted supplies the document id.
    await pruneTechForTab(101, 'doc-101');

    expect(await getHeadersForTab(101, 'doc-101')).toEqual({ server: 'nginx' });

    // Promoted to the document-scoped key; the base key was consumed.
    expect(mock.session['tk-tech-headers:101:doc-101']).toEqual({ server: 'nginx' });
    expect(mock.session['tk-tech-headers:101']).toBeUndefined();

    // Diagnostics still report captured headers for the tab.
    const diag = headerCaptureDiagnostics();
    expect(diag.tabs).toContain(101);
    expect(diag.lastUrl).toBe('https://nginx.test/');
    expect(diag.lastStatus).toBe(200);

    await clearTechSnapshot(101);
  });

  it('prunes the old document but retains the new document headers', async () => {
    const mock = installChromeMock();
    installTechHeaderCapture();

    mock.fireHeaders(
      mainFrameHeaders(
        202,
        'https://a.test/',
        [{ name: 'Server', value: 'old-server' }],
        'doc-old',
      ),
    );
    mock.fireHeaders(
      mainFrameHeaders(
        202,
        'https://b.test/',
        [
          { name: 'Server', value: 'nginx' },
          { name: 'X-Powered-By', value: 'Express' },
        ],
        'doc-new',
      ),
    );

    await pruneTechForTab(202, 'doc-new');

    expect(await getHeadersForTab(202, 'doc-new')).toEqual({
      server: 'nginx',
      'x-powered-by': 'Express',
    });
    // Per-document isolation still holds when documentId is available.
    expect(await getHeadersForTab(202, 'doc-old')).toEqual({});
    expect(mock.session['tk-tech-headers:202:doc-old']).toBeUndefined();
    expect(mock.session['tk-tech-headers:202:doc-new']).toEqual({
      server: 'nginx',
      'x-powered-by': 'Express',
    });

    await clearTechSnapshot(202);
  });

  it('does not prune the base entry when the commit cannot identify a document', async () => {
    const mock = installChromeMock();
    installTechHeaderCapture();

    mock.fireHeaders(
      mainFrameHeaders(303, 'https://example.test/', [{ name: 'Server', value: 'nginx' }]),
    );

    // No documentId argument and webNavigation.getFrame is unavailable.
    await pruneTechForTab(303);

    expect(await getHeadersForTab(303)).toEqual({ server: 'nginx' });
    expect(mock.session['tk-tech-headers:303']).toEqual({ server: 'nginx' });

    await clearTechSnapshot(303);
  });

  it('uses live content-script document evidence and falls back to the base entry', async () => {
    const mock = installChromeMock();
    installTechHeaderCapture();

    mock.fireHeaders(
      mainFrameHeaders(404, 'https://example.test/', [{ name: 'Server', value: 'nginx' }]),
    );

    // A content-script message supplies sender.documentId before the commit
    // handler runs (or before headers are promoted).
    noteTabDocument(404, 'doc-live');

    expect(await getHeadersForTab(404)).toEqual({ server: 'nginx' });

    await pruneTechForTab(404, 'doc-live');
    expect(mock.session['tk-tech-headers:404:doc-live']).toEqual({ server: 'nginx' });
    expect(mock.session['tk-tech-headers:404']).toBeUndefined();

    await clearTechSnapshot(404);
  });
});
