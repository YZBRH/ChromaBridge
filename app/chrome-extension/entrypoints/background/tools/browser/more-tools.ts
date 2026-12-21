import type { ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import type { ElementMarker, UpsertMarkerRequest } from '@/common/element-marker-types';
import { BaseBrowserToolExecutor } from '../base-browser';
import { toggleEditorInTab, webEditorStatus } from '../../web-editor';
import {
  deleteElementMarker,
  elementMarkerStatus,
  injectMarkerHelper,
  listAllMarkers,
  listMarkersForUrl,
  saveElementMarker,
  updateElementMarker,
} from '../../element-marker';
import { callUserScriptsApi } from '../../userscripts';

function json(payload: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: true, ...payload }) }],
    isError: false,
  };
}

/**
 * New MCP tools use a JSON error envelope so clients can parse failures the
 * same way as successes. Other tools keep their existing plain-text errors.
 */
function errorJson(message: string): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: false, error: message }) }],
    isError: true,
  };
}

function isHttpUrl(url: unknown): boolean {
  return /^https?:\/\//i.test(String(url || ''));
}

/**
 * Resolve a target tab for the overlay/run tools.
 *
 * - An explicit tabId must be a positive integer and must exist as an http(s)
 *   tab; invalid input is rejected instead of silently falling back.
 * - Without tabId only the active http(s) tab is used. There is deliberately
 *   no "last used web tab" fallback: a run must never land on an unexpected
 *   page.
 */
async function resolveTargetTab(
  explicit: unknown,
  purpose: string,
): Promise<{ tabId: number; tab: chrome.tabs.Tab }> {
  let tabId: number | undefined;
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== 'number' || !Number.isInteger(explicit) || explicit <= 0) {
      throw new Error('tabId must be a positive integer');
    }
    tabId = explicit;
  }

  if (tabId !== undefined) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) {
      throw new Error(`tab ${tabId} does not exist; cannot ${purpose} (unscannable target)`);
    }
    if (!isHttpUrl(tab.url)) {
      throw new Error(
        `tab ${tabId} is not an http(s) page; cannot ${purpose} (unscannable target: ${
          tab.url || 'unknown URL'
        })`,
      );
    }
    return { tabId, tab };
  }

  const tabs = await chrome.tabs
    .query({ active: true, lastFocusedWindow: true })
    .catch(() => [] as chrome.tabs.Tab[]);
  const tab = tabs.find(
    (candidate) => typeof candidate.id === 'number' && isHttpUrl(candidate.url),
  );
  if (!tab || typeof tab.id !== 'number') {
    throw new Error(`no active http(s) tab; cannot ${purpose}`);
  }
  return { tabId: tab.id, tab };
}

function errorMessage(error: unknown): string {
  return (error as any)?.message || String(error);
}

/** 更多功能 → 网页编辑 */
class WebEditorTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.WEB_EDITOR as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || 'status');
    if (!['status', 'toggle'].includes(action)) {
      return errorJson('action must be one of: status, toggle');
    }
    try {
      const { tabId } = await resolveTargetTab(args?.tabId, 'target the web editor');
      if (action === 'status') {
        return json({ action, ...(await webEditorStatus(tabId)) });
      }
      const result = await toggleEditorInTab(tabId);
      if (typeof result.active !== 'boolean') {
        return errorJson('无法切换网页编辑器：目标页不可注入或未响应');
      }
      return json({ action, tabId, active: result.active });
    } catch (error) {
      return errorJson(`Web editor failed: ${errorMessage(error)}`);
    }
  }
}

/** 更多功能 → 元素标注（页面覆盖层） */
class ElementMarkerTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.ELEMENT_MARKER as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || 'status');
    if (!['status', 'start', 'stop', 'toggle'].includes(action)) {
      return errorJson('action must be one of: status, start, stop, toggle');
    }
    try {
      const { tabId } = await resolveTargetTab(args?.tabId, 'target the element-marker overlay');
      if (action === 'status') {
        return json({ action, ...(await elementMarkerStatus(tabId)) });
      }
      if (action === 'stop') {
        // Re-check existence so stop cannot report success for a closed tab.
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab) {
          return errorJson(`tab ${tabId} does not exist; cannot stop the element-marker overlay`);
        }
      }
      await injectMarkerHelper(tabId, action as 'start' | 'stop' | 'toggle');
      const status = await elementMarkerStatus(tabId);
      if (action !== 'stop' && !status.injected) {
        return errorJson('无法注入元素标注：目标页不可注入或未响应');
      }
      return json({ action, ...status });
    } catch (error) {
      return errorJson(`Element marker failed: ${errorMessage(error)}`);
    }
  }
}

/** 更多功能 → 标注管理（marker 数据 CRUD） */
class ElementMarkersTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.ELEMENT_MARKERS as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || 'list');
    if (!['list', 'get', 'save', 'update', 'delete'].includes(action)) {
      return errorJson('action must be one of: list, get, save, update, delete');
    }
    try {
      if (action === 'list') {
        const url = typeof args?.url === 'string' ? args.url.trim() : '';
        const markers = url ? await listMarkersForUrl(url) : await listAllMarkers();
        return json({ markers, count: markers.length });
      }
      if (action === 'get') {
        const id = String(args?.id || '');
        if (!id) return errorJson('id is required');
        const markers = await listAllMarkers();
        const marker = markers.find((item) => item.id === id) ?? null;
        if (!marker) return errorJson('marker not found');
        return json({ marker });
      }
      if (action === 'save' || action === 'update') {
        const marker = args?.marker;
        if (!marker || typeof marker !== 'object') {
          return errorJson(`marker is required for ${action}`);
        }
        const id = String((marker as any).id || args?.id || '');
        if (action === 'update' && !id) {
          return errorJson('marker with id is required for update');
        }
        const existing = id ? (await listAllMarkers()).find((item) => item.id === id) : undefined;
        if (existing) {
          const merged = { ...existing, ...(marker as object), id } as ElementMarker;
          const persisted = await updateElementMarker(merged);
          return json({ marker: persisted });
        }
        if (action === 'update') return errorJson('marker not found');
        const saved = await saveElementMarker(marker as UpsertMarkerRequest);
        return json({ marker: saved });
      }
      const id = String(args?.id || '');
      if (!id) return errorJson('id is required');
      const deleted = await deleteElementMarker(id);
      if (!deleted) return errorJson('marker not found');
      return json({ deleted: id });
    } catch (error) {
      return errorJson(`Element markers failed: ${errorMessage(error)}`);
    }
  }
}

/** 更多功能 → 用户脚本（列表、编辑、排序、运行、导入导出） */
class UserScriptsTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.USER_SCRIPTS as any;

  private async call(payload: Record<string, unknown>): Promise<any> {
    const result = await callUserScriptsApi(payload);
    if (!result || result.success === false) {
      throw new Error(result?.error || `用户脚本操作失败：${String(payload.type)}`);
    }
    return result;
  }

  private async listScripts(): Promise<any[]> {
    const result = await this.call({ type: 'us_list' });
    return Array.isArray(result.scripts) ? result.scripts : [];
  }

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || 'list');
    const allowed = [
      'status',
      'list',
      'get',
      'save',
      'delete',
      'set_enabled',
      'reorder',
      'run',
      'import',
      'export',
    ];
    if (!allowed.includes(action)) {
      return errorJson(`action must be one of: ${allowed.join(', ')}`);
    }
    try {
      if (action === 'status') {
        return json({ status: (await this.call({ type: 'us_status' })).status });
      }
      if (action === 'list') {
        const result = await this.call({ type: 'us_list' });
        const includeCode = args?.includeCode === true;
        const scripts = (Array.isArray(result.scripts) ? result.scripts : []).map((script: any) =>
          includeCode ? script : { ...script, code: undefined },
        );
        return json({ scripts, status: result.status });
      }
      if (action === 'get') {
        const id = String(args?.id || '');
        if (!id) return errorJson('id is required');
        const script = (await this.listScripts()).find((item) => item.id === id);
        if (!script) return errorJson('script not found');
        return json({ script });
      }
      if (action === 'save') {
        const script = args?.script;
        if (!script || typeof script !== 'object') {
          return errorJson('script is required for save');
        }
        const id = typeof args?.id === 'string' ? args.id : String((script as any).id || '');
        const existing = id ? (await this.listScripts()).find((item) => item.id === id) : undefined;
        const merged = existing ? { ...existing, ...(script as object), id } : script;
        const result = await this.call({ type: 'us_save', id: id || undefined, script: merged });
        return json({ script: result.script });
      }
      if (action === 'delete') {
        const id = String(args?.id || '');
        if (!id) return errorJson('id is required');
        const result = await this.call({ type: 'us_delete', id });
        return json({ deleted: id, ...result });
      }
      if (action === 'set_enabled') {
        const id = String(args?.id || '');
        if (!id) return errorJson('id is required');
        if (typeof args?.enabled !== 'boolean') {
          return errorJson('enabled is required');
        }
        const existing = (await this.listScripts()).find((item) => item.id === id);
        if (!existing) return errorJson('script not found');
        const result = await this.call({
          type: 'us_save',
          id,
          script: { ...existing, enabled: args.enabled },
        });
        return json({ script: result.script });
      }
      if (action === 'reorder') {
        const ids = Array.isArray(args?.ids) ? args.ids.map(String) : [];
        if (!ids.length) return errorJson('ids is required');
        const result = await this.call({ type: 'us_reorder', ids });
        return json({ scripts: result.scripts });
      }
      if (action === 'run') {
        const id = String(args?.id || '');
        if (!id) return errorJson('id is required');
        // Validate the target before touching the script engine. With no
        // explicit tabId this is the active http(s) tab only.
        const { tabId } = await resolveTargetTab(args?.tabId, 'run the user script');
        const result = await this.call({ type: 'us_run', id, tabId });
        return json({ tabId: result.tabId });
      }
      if (action === 'import') {
        const text = typeof args?.text === 'string' ? [args.text] : [];
        const files = Array.isArray(args?.files) ? args.files.map(String) : [];
        if (!text.length && !files.length) {
          return errorJson('text or files is required for import');
        }
        const result = await this.call({
          type: 'us_import',
          text: text[0],
          files,
          fileNames: Array.isArray(args?.fileNames) ? args.fileNames.map(String) : undefined,
        });
        return json({ imported: result.imported, warnings: result.warnings });
      }
      const id = String(args?.id || '');
      if (!id) return errorJson('id is required');
      const result = await this.call({ type: 'us_export', id });
      return json({ fileName: result.fileName, content: result.content });
    } catch (error) {
      return errorJson(`User scripts failed: ${errorMessage(error)}`);
    }
  }
}

export const webEditorTool = new WebEditorTool();
export const elementMarkerTool = new ElementMarkerTool();
export const elementMarkersTool = new ElementMarkersTool();
export const userScriptsTool = new UserScriptsTool();
