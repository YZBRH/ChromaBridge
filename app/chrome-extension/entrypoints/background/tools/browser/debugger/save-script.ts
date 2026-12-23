import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { TOOL_NAMES } from 'chromabridge-shared';
import { textToBase64 } from '@/common/toolkit/http';
import { debuggerHub } from './state';
import { formatJavaScript } from './js-format';
import { utf8Bytes } from './script-registry';
import { jsonResult, DebuggerToolBase } from './tool-base';

const MAX_SAVE_SCRIPT_BYTES = 16 * 1024 * 1024;

export function sanitizeScriptFileName(
  rawFileName: string | undefined,
  url: string | undefined,
  scriptId: string,
): string {
  let name = typeof rawFileName === 'string' ? rawFileName.trim() : '';
  if (!name) {
    let base = '';
    if (url) {
      try {
        const parsed = new URL(url);
        base = decodeURIComponent(parsed.pathname.split('/').pop() || '');
      } catch {
        base = url.split('/').pop() || '';
      }
    }
    base = base
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 80);
    const fallback = base || `script-${scriptId}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    name = `${fallback}_${stamp}.js`;
  }
  // Only a basename is ever used: bridge uploads are confined to their own
  // root and downloads resolve relative to the browser Downloads directory.
  name = name.replace(/\\/g, '/').split('/').pop() || `script-${scriptId}.js`;
  name = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!name) name = `script-${scriptId}.js`;
  if (!/\.[A-Za-z0-9]+$/.test(name)) name = `${name}.js`;
  return name.slice(0, 150);
}

interface SaveScriptParams {
  tabId?: number;
  scriptId?: string;
  url?: string;
  format?: boolean;
  indentSize?: number;
  fileName?: string;
}

class DebuggerSaveScriptTool extends DebuggerToolBase {
  name = TOOL_NAMES.BROWSER.DEBUGGER_SAVE_SCRIPT as any;

  async execute(args: SaveScriptParams): Promise<ToolResult> {
    if (!args?.scriptId && !args?.url) {
      return createErrorResponse('scriptId or url is required');
    }
    try {
      const tabId = await this.resolveTabId(args);
      const { meta, source } = await debuggerHub.getScriptForSave(tabId, {
        scriptId: args?.scriptId,
        url: args?.url,
      });
      const doFormat = args?.format === true;
      const output = doFormat ? formatJavaScript(source, args?.indentSize) : source;
      const outBytes = utf8Bytes(output);
      if (outBytes > MAX_SAVE_SCRIPT_BYTES) {
        return createErrorResponse(
          `Script is ${outBytes} bytes, over the ${MAX_SAVE_SCRIPT_BYTES} byte save limit`,
        );
      }
      const fileName = sanitizeScriptFileName(args?.fileName, meta.url, meta.scriptId);
      const base64Data = textToBase64(output);
      const baseInfo = {
        tabId,
        scriptId: meta.scriptId,
        url: meta.url || '',
        fileName,
        formatted: doFormat,
        sourceLength: source.length,
        outputLength: output.length,
        sizeBytes: outBytes,
      };

      let bridgeError = '';
      try {
        const { callNativeFileOperation } = await import('../../../native-host');
        const resp = await callNativeFileOperation(
          { action: 'prepareFile', base64Data, fileName },
          60000,
        );
        if (resp?.success && resp?.filePath) {
          return jsonResult({
            success: true,
            saved: true,
            backend: 'bridge',
            ...baseInfo,
            fileName: resp.fileName || fileName,
            filePath: resp.filePath,
          });
        }
        bridgeError = resp?.error || 'bridge file operation failed';
      } catch (error: any) {
        bridgeError = error?.message || String(error);
      }

      let downloadError = '';
      try {
        const downloads = (chrome as any)?.downloads;
        if (downloads?.download) {
          const dataUrl = `data:application/javascript;base64,${base64Data}`;
          const downloadId = await downloads.download({
            url: dataUrl,
            filename: fileName,
            saveAs: false,
          });
          let fullPath: string | undefined;
          try {
            await new Promise((resolve) => setTimeout(resolve, 120));
            const [item] = await downloads.search({ id: downloadId });
            fullPath = item?.filename;
          } catch {
            // path is optional
          }
          return jsonResult({
            success: true,
            saved: true,
            backend: 'downloads',
            ...baseInfo,
            downloadId,
            ...(fullPath ? { fullPath } : {}),
          });
        }
        downloadError = 'chrome.downloads is unavailable';
      } catch (error: any) {
        downloadError = error?.message || String(error);
      }

      return createErrorResponse(
        `Failed to save script: bridge (${bridgeError || 'unavailable'}); downloads (${downloadError || 'unavailable'}). ` +
          'Ensure the bridge is connected or downloads are available, then retry.',
      );
    } catch (error: any) {
      return createErrorResponse(`Debugger save script failed: ${error?.message || String(error)}`);
    }
  }
}

export const debuggerSaveScriptTool = new DebuggerSaveScriptTool();
