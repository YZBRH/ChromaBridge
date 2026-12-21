import { beforeEach, describe, expect, it, vi } from 'vitest';

const EXTENSION_ID = 'test-extension-id';

type Listener = (message: any, sender: any, sendResponse: (response: any) => void) => unknown;

function installChromeMocks() {
  const chromeMock: any = globalThis.chrome as any;
  chromeMock.runtime.id = EXTENSION_ID;
  chromeMock.runtime.onMessage = {
    addListener: vi.fn(),
    removeListener: vi.fn(),
  };
  chromeMock.runtime.onStartup = { addListener: vi.fn(), removeListener: vi.fn() };
  chromeMock.runtime.onInstalled = { addListener: vi.fn(), removeListener: vi.fn() };
  chromeMock.storage.onChanged = { addListener: vi.fn(), removeListener: vi.fn() };
  chromeMock.windows = {
    onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
    onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  chromeMock.tabs.onActivated = { addListener: vi.fn(), removeListener: vi.fn() };
  chromeMock.tabs.onUpdated = { addListener: vi.fn(), removeListener: vi.fn() };
  chromeMock.storage.local.get = vi.fn().mockResolvedValue({});
  chromeMock.storage.local.set = vi.fn().mockResolvedValue(undefined);
  chromeMock.storage.local.remove = vi.fn().mockResolvedValue(undefined);
}

/** popup.html opened as a tab, as app/native-server background-browser does. */
function popupTabSender() {
  const url = `chrome-extension://${EXTENSION_ID}/popup.html`;
  return {
    id: EXTENSION_ID,
    url,
    origin: `chrome-extension://${EXTENSION_ID}`,
    tab: { id: 3, url },
    frameId: 0,
  };
}

/** A content script running in a web page; sender.url is the page origin. */
function contentScriptSender(url = 'https://example.com/app') {
  return { id: EXTENSION_ID, url, origin: 'https://example.com', tab: { id: 7, url }, frameId: 0 };
}

async function loadListener(): Promise<Listener> {
  const { initNativeHostListener } = await import('../entrypoints/background/native-host');
  let listener: Listener | undefined;
  (globalThis.chrome.runtime.onMessage.addListener as ReturnType<typeof vi.fn>).mockImplementation(
    (fn: Listener) => {
      listener = fn;
    },
  );
  initNativeHostListener();
  if (!listener) throw new Error('native-host message listener was not registered');
  return listener;
}

const SENDER_TEST_TIMEOUT = 15_000;

describe('native-host sender wiring', () => {
  beforeEach(() => {
    installChromeMocks();
    vi.resetModules();
  });

  it(
    'accepts CONNECT_NATIVE from a popup.html tab (extension origin)',
    async () => {
      const listener = await loadListener();
      const sendResponse = vi.fn();

      const handled = listener(
        { type: 'connectNative', port: 12345 },
        popupTabSender(),
        sendResponse,
      );

      expect(handled).toBe(true);
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
      const response = sendResponse.mock.calls[0][0];
      expect(response.error).not.toBe('Untrusted sender for CONNECT_NATIVE');
      expect(response.success).toBe(true);
    },
    SENDER_TEST_TIMEOUT,
  );

  it('rejects CONNECT_NATIVE from a content script on a web page', async () => {
    const listener = await loadListener();
    const sendResponse = vi.fn();

    listener({ type: 'connectNative' }, contentScriptSender(), sendResponse);

    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: 'Untrusted sender for CONNECT_NATIVE',
    });
  });

  it(
    'rejects status/pairing messages from a content script',
    async () => {
      const listener = await loadListener();
      const cases: Array<[string, string]> = [
        ['ping_native', 'PING_NATIVE'],
        ['ensure_native', 'ENSURE_NATIVE'],
        ['disconnect_native', 'DISCONNECT_NATIVE'],
        ['get_server_status', 'GET_SERVER_STATUS'],
        ['refresh_server_status', 'REFRESH_SERVER_STATUS'],
      ];
      for (const [type, label] of cases) {
        const sendResponse = vi.fn();
        listener({ type }, contentScriptSender(), sendResponse);
        expect(sendResponse).toHaveBeenCalledWith({
          success: false,
          error: `Untrusted sender for ${label}`,
        });
      }
    },
    SENDER_TEST_TIMEOUT,
  );

  it(
    'still rejects call_tool from a popup.html tab (strict privileged path)',
    async () => {
      const listener = await loadListener();
      const sendResponse = vi.fn();

      listener(
        { type: 'call_tool', name: 'chrome_get_web_content' },
        popupTabSender(),
        sendResponse,
      );

      expect(sendResponse).toHaveBeenCalledWith({
        success: false,
        error: 'Untrusted sender for call_tool',
      });
    },
    SENDER_TEST_TIMEOUT,
  );
});
