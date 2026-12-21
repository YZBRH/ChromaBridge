import { describe, expect, it } from 'vitest';
import {
  canForwardToNative,
  isAllowedContentFileOperation,
  isExtensionOriginSender,
  isExtensionPageSender,
} from '../entrypoints/background/runtime-sender';

const EXTENSION_ID = 'cdkefhjjhbjddbbgginjcefgiamkkghp';

function pageSender(url = `chrome-extension://${EXTENSION_ID}/popup.html`) {
  return { id: EXTENSION_ID, url };
}

function contentSender(url = 'https://example.com/app') {
  return { id: EXTENSION_ID, url, tab: { id: 7, url }, frameId: 0 };
}

/** popup.html opened as a real tab, as the background-browser bootstrap does. */
function popupTabSender(url = `chrome-extension://${EXTENSION_ID}/popup.html`) {
  return {
    id: EXTENSION_ID,
    url,
    origin: `chrome-extension://${EXTENSION_ID}`,
    tab: { id: 3, url },
    frameId: 0,
  };
}

function forwarded(action: string) {
  return {
    type: 'forward_to_native',
    message: {
      type: 'file_operation',
      requestId: 'file-op-1',
      payload: { action, filePath: '/tmp/input.bin' },
    },
  };
}

describe('extension-page sender guard', () => {
  it('accepts only tab-less senders on this extension origin', () => {
    expect(isExtensionPageSender(pageSender(), EXTENSION_ID)).toBe(true);
    expect(
      isExtensionPageSender(
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/sidepanel.html` },
        EXTENSION_ID,
      ),
    ).toBe(true);

    // Content script: has a tab.
    expect(isExtensionPageSender(contentSender(), EXTENSION_ID)).toBe(false);
    // Extension page opened in a tab is still tab-scoped.
    expect(
      isExtensionPageSender(
        {
          id: EXTENSION_ID,
          url: `chrome-extension://${EXTENSION_ID}/welcome.html`,
          tab: { id: 3 },
        },
        EXTENSION_ID,
      ),
    ).toBe(false);
    // Another extension / forged id.
    expect(
      isExtensionPageSender(
        { id: 'other', url: 'chrome-extension://other/popup.html' },
        EXTENSION_ID,
      ),
    ).toBe(false);
    // Web origin cannot pose as an extension page.
    expect(
      isExtensionPageSender(
        { id: EXTENSION_ID, url: 'https://evil.test/popup.html' },
        EXTENSION_ID,
      ),
    ).toBe(false);
    expect(isExtensionPageSender(undefined, EXTENSION_ID)).toBe(false);
    // sender.origin alone (no path) is still the extension origin.
    expect(
      isExtensionPageSender(
        { id: EXTENSION_ID, origin: `chrome-extension://${EXTENSION_ID}` },
        EXTENSION_ID,
      ),
    ).toBe(true);
  });
});

describe('extension-origin sender guard (pairing/status channel)', () => {
  it('accepts an extension page opened in a tab (background-browser popup.html)', () => {
    // CONNECT_NATIVE/ENSURE_NATIVE/PING_NATIVE/DISCONNECT_NATIVE/status are
    // driven from this tab by the bootstrap, which stamps sender.tab.
    expect(isExtensionOriginSender(popupTabSender(), EXTENSION_ID)).toBe(true);
    expect(
      isExtensionOriginSender(
        popupTabSender(`chrome-extension://${EXTENSION_ID}/sidepanel.html`),
        EXTENSION_ID,
      ),
    ).toBe(true);
    // Tab-less extension pages are accepted as well.
    expect(isExtensionOriginSender(pageSender(), EXTENSION_ID)).toBe(true);
  });

  it('rejects a content script whose sender.url is the web page', () => {
    expect(isExtensionOriginSender(contentSender(), EXTENSION_ID)).toBe(false);
    expect(
      isExtensionOriginSender(
        { id: EXTENSION_ID, url: 'https://example.com/', tab: { id: 7 } },
        EXTENSION_ID,
      ),
    ).toBe(false);
    expect(isExtensionOriginSender(contentSender('file:///tmp/evil.html'), EXTENSION_ID)).toBe(
      false,
    );
  });

  it('rejects forged ids, foreign extensions and lookalike origins', () => {
    // sender.id must match the extension being validated.
    expect(
      isExtensionOriginSender(
        { id: 'other', url: `chrome-extension://${EXTENSION_ID}/popup.html` },
        EXTENSION_ID,
      ),
    ).toBe(false);
    // Another extension's own page.
    expect(
      isExtensionOriginSender(
        { id: 'other', url: 'chrome-extension://other/popup.html' },
        EXTENSION_ID,
      ),
    ).toBe(false);
    // Host-suffix / userinfo / port tricks must not match the exact origin.
    expect(
      isExtensionOriginSender(
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}.evil/popup.html` },
        EXTENSION_ID,
      ),
    ).toBe(false);
    expect(
      isExtensionOriginSender(
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}@evil.test/popup.html` },
        EXTENSION_ID,
      ),
    ).toBe(false);
    expect(
      isExtensionOriginSender(
        { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}:443/popup.html` },
        EXTENSION_ID,
      ),
    ).toBe(false);
    // Missing id / URL cannot pass.
    expect(isExtensionOriginSender({ url: pageSender().url }, EXTENSION_ID)).toBe(false);
    expect(isExtensionOriginSender({ id: EXTENSION_ID }, EXTENSION_ID)).toBe(false);
    expect(isExtensionOriginSender(undefined, EXTENSION_ID)).toBe(false);
    expect(isExtensionOriginSender(null, EXTENSION_ID)).toBe(false);
  });

  it('keeps call_tool strict: an extension page tab is not a privileged page', () => {
    // call_tool still uses isExtensionPageSender, which refuses any sender
    // with a tab even when the URL is this extension's origin.
    expect(isExtensionPageSender(popupTabSender(), EXTENSION_ID)).toBe(false);
    expect(isExtensionPageSender(pageSender(), EXTENSION_ID)).toBe(true);
  });
});

describe('content-script native forwarding', () => {
  it('allows exactly the readBase64File file operation', () => {
    expect(isAllowedContentFileOperation(forwarded('readBase64File'))).toBe(true);
    expect(isAllowedContentFileOperation(forwarded('prepareFile'))).toBe(false);
    expect(isAllowedContentFileOperation(forwarded('cleanupFile'))).toBe(false);
    expect(isAllowedContentFileOperation({ type: 'forward_to_native' })).toBe(false);
    expect(
      isAllowedContentFileOperation({
        type: 'forward_to_native',
        message: { type: 'file_operation', requestId: '', payload: { action: 'readBase64File' } },
      }),
    ).toBe(false);
  });

  it('accepts an extension page, or a content script with the narrow action only', () => {
    expect(canForwardToNative(forwarded('cleanupFile'), pageSender(), EXTENSION_ID)).toBe(true);
    expect(canForwardToNative(forwarded('readBase64File'), contentSender(), EXTENSION_ID)).toBe(
      true,
    );
    expect(canForwardToNative(forwarded('prepareFile'), contentSender(), EXTENSION_ID)).toBe(false);
    expect(
      canForwardToNative(
        forwarded('readBase64File'),
        { id: EXTENSION_ID, url: 'https://example.com' },
        EXTENSION_ID,
      ),
    ).toBe(false);
  });
});
