/**
 * HackerBar-style response preview.
 *
 * The tab is navigated to the request URL (so the address bar/history are the
 * real URL), but its main-document request is intercepted with CDP and
 * fulfilled with the response captured by the workbench. This keeps custom
 * methods/headers/bodies meaningful: the server already received exactly what
 * the user wrote, and the tab shows that response as if it were a normal visit.
 */
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { bytesToBase64, textToBase64 } from '@/common/toolkit/http';

export interface PreviewResponse {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  body: string;
  rawBase64?: string;
  binary?: boolean;
}

interface PreviewSession {
  tabId: number;
  finished: boolean;
  timer: ReturnType<typeof setTimeout>;
  response: PreviewResponse;
}

const sessions = new Map<number, PreviewSession>();
let listenerInstalled = false;

function cleanup(tabId: number): void {
  const session = sessions.get(tabId);
  if (!session) return;
  clearTimeout(session.timer);
  sessions.delete(tabId);
  void cdpSessionManager
    .sendCommand(tabId, 'Fetch.disable', {})
    .catch(() => undefined)
    .finally(() => {
      void cdpSessionManager.detach(tabId, 'workbench-preview').catch(() => undefined);
    });
}

function ensureListener(): void {
  if (listenerInstalled) return;
  listenerInstalled = true;
  chrome.debugger.onEvent.addListener((source, method, params: any) => {
    if (method !== 'Fetch.requestPaused') return;
    const tabId = source.tabId;
    if (typeof tabId !== 'number') return;
    const session = sessions.get(tabId);
    if (!session || session.finished) return;
    // Only the navigation document is replaced; subresources continue normally.
    if (params?.resourceType && params.resourceType !== 'Document') {
      void cdpSessionManager
        .sendCommand(tabId, 'Fetch.continueRequest', { requestId: params.requestId })
        .catch(() => undefined);
      return;
    }
    session.finished = true;
    const payload = session.response;
    const headers = Object.entries(payload.headers || {})
      .filter(([name]) => {
        const lower = name.toLowerCase();
        return !['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(
          lower,
        );
      })
      .map(([name, value]) => ({ name, value: String(value) }));
    const body = payload.rawBase64 || textToBase64(payload.body || '');
    let length = 0;
    try {
      length = atob(body).length;
    } catch {
      length = 0;
    }
    if (length) headers.push({ name: 'Content-Length', value: String(length) });
    void cdpSessionManager
      .sendCommand(tabId, 'Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: payload.status || 200,
        responsePhrase: payload.statusText || undefined,
        responseHeaders: headers,
        body,
      })
      .catch(() => {
        // Fulfil can fail if the tab closed; fall through to freeing the session.
      })
      .finally(() => setTimeout(() => cleanup(tabId), 50));
  });
}

export async function openWorkbenchPreview(
  tabId: number,
  url: string,
  response: PreviewResponse,
): Promise<{ previewed: boolean; fallback: boolean; error?: string }> {
  ensureListener();
  try {
    await cdpSessionManager.attach(tabId, 'workbench-preview');
    await cdpSessionManager.sendCommand(tabId, 'Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    });
    const timer = setTimeout(() => cleanup(tabId), 8000);
    sessions.set(tabId, { tabId, finished: false, timer, response });
    await chrome.tabs.update(tabId, { url, active: true });
    return { previewed: true, fallback: false };
  } catch (error: any) {
    cleanup(tabId);
    try {
      await chrome.tabs.update(tabId, { url, active: true });
      return {
        previewed: false,
        fallback: true,
        error: String(error?.message || error),
      };
    } catch (fallbackError: any) {
      return {
        previewed: false,
        fallback: false,
        error: String(fallbackError?.message || error?.message || error),
      };
    }
  }
}
