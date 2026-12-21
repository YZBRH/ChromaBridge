import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

type MockAction = 'add' | 'remove' | 'clear' | 'list';

interface NetworkMockParams {
  action: MockAction;
  tabId?: number;
  windowId?: number;
  id?: string;
  urlContains?: string;
  regex?: boolean;
  method?: string;
  resourceType?: string;
  abort?: boolean;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  delayMs?: number;
}

interface MockRule {
  id: string;
  tabId: number;
  urlContains?: string;
  regex?: boolean;
  method?: string;
  resourceType?: string;
  abort?: boolean;
  status: number;
  headers?: Record<string, string>;
  body?: string;
  delayMs?: number;
}

const rulesByTab = new Map<number, MockRule[]>();
const interceptingTabs = new Set<number>();
let listenerInstalled = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function guessContentType(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'application/json';
  if (trimmed.startsWith('<')) return 'text/html; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

function ruleMatches(rule: MockRule, request: any, resourceType?: string): boolean {
  const url = String(request?.url || '');
  if (rule.urlContains) {
    if (rule.regex) {
      try {
        if (!new RegExp(rule.urlContains, 'i').test(url)) return false;
      } catch {
        return false;
      }
    } else if (!url.includes(rule.urlContains)) {
      return false;
    }
  }
  if (rule.method) {
    if (String(request?.method || '').toUpperCase() !== rule.method.toUpperCase()) return false;
  }
  if (rule.resourceType) {
    if (String(resourceType || '').toLowerCase() !== rule.resourceType.toLowerCase()) return false;
  }
  return true;
}

async function handleRequestPaused(tabId: number, params: any): Promise<void> {
  const requestId = params?.requestId;
  if (!requestId) return;

  const list = rulesByTab.get(tabId);
  const rule = list?.find((r) => ruleMatches(r, params.request, params.resourceType));

  try {
    if (!rule) {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueRequest', { requestId });
      return;
    }

    if (rule.delayMs && rule.delayMs > 0) {
      await sleep(Math.min(rule.delayMs, 60000));
    }

    if (rule.abort) {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.failRequest', {
        requestId,
        errorReason: 'Aborted',
      });
      return;
    }

    const headers = Object.entries(rule.headers || {}).map(([name, value]) => ({
      name,
      value: String(value),
    }));
    const hasContentType = headers.some((h) => h.name.toLowerCase() === 'content-type');
    if (rule.body !== undefined && !hasContentType) {
      headers.push({ name: 'Content-Type', value: guessContentType(rule.body) });
    }

    await cdpSessionManager.sendCommand(tabId, 'Fetch.fulfillRequest', {
      requestId,
      responseCode: Math.max(100, Math.min(rule.status || 200, 599)),
      responseHeaders: headers,
      ...(rule.body !== undefined ? { body: toBase64Utf8(rule.body) } : {}),
    });
  } catch (error) {
    // Never leave the request hanging if mocking failed.
    try {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueRequest', { requestId });
    } catch {
      // ignore
    }
  }
}

function ensureListener(): void {
  if (listenerInstalled) return;
  listenerInstalled = true;

  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (method !== 'Fetch.requestPaused') return;
    if (typeof source.tabId !== 'number') return;
    void handleRequestPaused(source.tabId, params);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!rulesByTab.has(tabId)) return;
    rulesByTab.delete(tabId);
    interceptingTabs.delete(tabId);
  });
}

async function stopIntercepting(tabId: number): Promise<void> {
  try {
    await cdpSessionManager.sendCommand(tabId, 'Fetch.disable');
  } catch {
    // ignore
  }
  try {
    await cdpSessionManager.detach(tabId, 'network-mock');
  } catch {
    // ignore
  }
  interceptingTabs.delete(tabId);
}

function publicRule(rule: MockRule) {
  return {
    id: rule.id,
    tabId: rule.tabId,
    urlContains: rule.urlContains,
    regex: rule.regex || false,
    method: rule.method,
    resourceType: rule.resourceType,
    abort: rule.abort || false,
    status: rule.status,
    headers: rule.headers || {},
    hasBody: rule.body !== undefined,
    bodyLength: rule.body?.length || 0,
    delayMs: rule.delayMs || 0,
  };
}

class NetworkMockTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.NETWORK_MOCK as any;

  async execute(args: NetworkMockParams): Promise<ToolResult> {
    const action = args?.action;
    if (!['add', 'remove', 'clear', 'list'].includes(action)) {
      return createErrorResponse('action must be one of: add, remove, clear, list');
    }

    try {
      let tabId = args?.tabId;
      if (typeof tabId !== 'number') {
        const tab = await this.getActiveTabOrThrowInWindow(args?.windowId);
        if (!tab.id) return createErrorResponse('No active tab found');
        tabId = tab.id;
      }

      const targetTabId: number = tabId;

      if (action === 'list') {
        const list = args?.tabId
          ? rulesByTab.get(targetTabId) || []
          : [...rulesByTab.values()].flat();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                tabId: targetTabId,
                rules: list.map(publicRule),
              }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'clear') {
        rulesByTab.delete(targetTabId);
        await stopIntercepting(targetTabId);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, tabId: targetTabId, cleared: true }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'remove') {
        const id = String(args?.id || '').trim();
        if (!id) return createErrorResponse('id is required for action=remove');
        const list = rulesByTab.get(targetTabId) || [];
        const index = list.findIndex((r) => r.id === id);
        if (index < 0) {
          return createErrorResponse(
            `Mock rule "${id}" not found for tab ${tabId}. ` +
              'Rules live in the service worker; if it restarted, re-add them.',
          );
        }
        list.splice(index, 1);
        if (list.length === 0) {
          rulesByTab.delete(targetTabId);
          await stopIntercepting(targetTabId);
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                tabId: targetTabId,
                removed: id,
                remaining: list.length,
              }),
            },
          ],
          isError: false,
        };
      }

      // action === 'add'
      if (!args?.urlContains) {
        return createErrorResponse('urlContains is required for action=add');
      }
      if (args?.regex && args.urlContains) {
        try {
          new RegExp(args.urlContains);
        } catch (error: any) {
          return createErrorResponse(`Invalid regex: ${error?.message || String(error)}`);
        }
      }

      ensureListener();

      if (!interceptingTabs.has(targetTabId)) {
        await cdpSessionManager.attach(targetTabId, 'network-mock');
        await cdpSessionManager.sendCommand(targetTabId, 'Fetch.enable', {
          patterns: [{ urlPattern: '*', requestStage: 'Request' }],
        });
        interceptingTabs.add(targetTabId);
      }

      const rule: MockRule = {
        id: `mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        tabId: targetTabId,
        urlContains: args.urlContains,
        regex: args.regex === true,
        method: args.method,
        resourceType: args.resourceType,
        abort: args.abort === true,
        status: Math.max(100, Math.min(Number(args.status ?? 200), 599)),
        headers: args.headers,
        body: args.body,
        delayMs: Math.max(0, Math.min(Number(args.delayMs ?? 0), 60000)),
      };

      const list = rulesByTab.get(targetTabId) || [];
      list.push(rule);
      rulesByTab.set(targetTabId, list);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              tabId: targetTabId,
              rule: publicRule(rule),
              total: list.length,
            }),
          },
        ],
        isError: false,
      };
    } catch (error: any) {
      return createErrorResponse(`Network mock failed: ${error?.message || String(error)}`);
    }
  }
}

export const networkMockTool = new NetworkMockTool();
