import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { callNativeFileOperation } from '../../native-host';

interface FileUploadToolParams {
  selector: string; // CSS selector for the file input element
  filePath?: string; // Local file path
  fileUrl?: string; // URL to download file from
  base64Data?: string; // Base64 encoded file data
  fileName?: string; // Optional filename when using base64 or URL
  multiple?: boolean; // Whether to allow multiple files
  tabId?: number; // Target existing tab id
  windowId?: number; // When no tabId, pick active tab from this window
  frameId?: number; // Target frame for the file input
}

/**
 * Tool for uploading files to web forms using Chrome DevTools Protocol
 * Similar to Playwright's setInputFiles implementation
 */
class FileUploadTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.FILE_UPLOAD;
  constructor() {
    super();
  }

  /**
   * Execute file upload operation using Chrome DevTools Protocol
   */
  async execute(args: FileUploadToolParams): Promise<ToolResult> {
    const { selector, filePath, fileUrl, base64Data, fileName, multiple = false } = args;

    // Log only the shape: file paths, URLs and base64 payloads are sensitive.
    console.log('[FileUpload] start', {
      selector,
      multiple,
      source: filePath ? 'path' : fileUrl ? 'url' : base64Data ? 'base64' : 'none',
      fileName: fileName || null,
    });

    // Validate input
    if (!selector) {
      return createErrorResponse('Selector is required for file upload');
    }

    if (!filePath && !fileUrl && !base64Data) {
      return createErrorResponse('One of filePath, fileUrl, or base64Data must be provided');
    }

    try {
      // Resolve tab
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) return createErrorResponse('No active tab found');
      const tabId = tab.id;

      let frameId: number | undefined;
      if (args.frameId !== undefined) {
        const n = Number(args.frameId);
        if (!Number.isInteger(n) || n < 0) {
          return createErrorResponse('Parameter [frameId] must be a non-negative integer');
        }
        frameId = n;
      }

      // Read the bytes on the bridge side and inject File objects straight into
      // the page. DOM.setFileInputFiles needs a path that exists on the machine
      // running Chrome; with the bridge in WSL and Chrome on Windows such paths
      // are invalid and Chrome pops a native file chooser (freezing the tab).
      type PreparedFile = { name: string; base64: string };
      const prepared: PreparedFile[] = [];

      if (filePath) {
        const bridgeFile = await this.readBase64ViaBridge(filePath);
        if (!bridgeFile) {
          return createErrorResponse(
            `Cannot read "${filePath}" from the bridge host. Local paths must be inside the ` +
              `bridge uploads directory or a directory listed in CHROME_MCP_UPLOAD_DIRS ` +
              `(path-delimiter separated). Copy the file there, set CHROME_MCP_UPLOAD_DIRS, ` +
              `or pass base64Data/fileUrl.`,
          );
        }
        prepared.push(bridgeFile);
      } else if (base64Data) {
        prepared.push({
          name: fileName || 'uploaded-file',
          base64: base64Data.replace(/^data:.*?;base64,/, ''),
        });
      } else if (fileUrl) {
        const tempFilePath = await this.prepareFileFromRemote({
          fileUrl,
          fileName: fileName || 'uploaded-file',
        });
        if (!tempFilePath) {
          return createErrorResponse('Failed to download the file on the bridge host');
        }
        try {
          const bridgeFile = await this.readBase64ViaBridge(tempFilePath);
          if (!bridgeFile) {
            return createErrorResponse('Failed to read the downloaded file on the bridge host');
          }
          prepared.push(bridgeFile);
        } finally {
          // The bytes are already in memory; remove the bridge-side temp file
          // immediately so it does not linger in a world-readable directory.
          await this.cleanupBridgeFile(tempFilePath);
        }
      }

      const uploadList = multiple ? prepared : prepared.slice(0, 1);
      const files = uploadList.map((f) => f.name);

      if (frameId !== undefined) {
        // Runtime.evaluate always targets the top-level frame; route frame
        // uploads through chrome.scripting.executeScript frameIds instead.
        const results = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          world: 'MAIN',
          func: (
            sel: string,
            files: Array<{ name: string; base64: string }>,
          ): { count?: number; names?: string[]; error?: string } => {
            const input = document.querySelector(sel) as HTMLInputElement | null;
            if (!input) {
              return { error: 'Element with selector ' + sel + ' not found' };
            }
            if (input.tagName !== 'INPUT' || String(input.type).toLowerCase() !== 'file') {
              return {
                error: 'Element with selector ' + sel + ' is not a file input (type="file")',
              };
            }
            const dt = new DataTransfer();
            for (const f of files) {
              const bin = atob(f.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const lower = f.name.toLowerCase();
              const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
              const type = /^(png|jpe?g|gif|webp|svg)$/.test(ext)
                ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
                : ext === 'pdf'
                  ? 'application/pdf'
                  : /^(txt|md|csv|json|html?)$/.test(ext)
                    ? 'text/plain'
                    : 'application/octet-stream';
              dt.items.add(new File([bytes], f.name, { type }));
            }
            input.files = dt.files;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return {
              count: input.files ? input.files.length : 0,
              names: Array.from(input.files || []).map((f) => f.name),
            };
          },
          args: [selector, uploadList],
        });
        const payload = results?.[0]?.result as
          { count?: number; names?: string[]; error?: string } | undefined;
        if (!payload || payload.error) {
          return createErrorResponse(payload?.error || 'Failed to set files on the input');
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: 'File(s) uploaded successfully',
                files: payload.names || files,
                selector,
                fileCount: payload.count ?? files.length,
                tabId,
                frameId,
              }),
            },
          ],
          isError: false,
        };
      }

      await cdpSessionManager.withSession(tabId, 'file-upload', async () => {
        await cdpSessionManager.sendCommand(tabId, 'Runtime.enable', {});

        const expression = `
          (async () => {
            const input = document.querySelector(${JSON.stringify(selector)});
            if (!input) throw new Error('Element with selector ' + ${JSON.stringify(selector)} + ' not found');
            if (input.tagName !== 'INPUT' || String(input.type).toLowerCase() !== 'file') {
              throw new Error('Element with selector ' + ${JSON.stringify(selector)} + ' is not a file input (type="file")');
            }
            const files = ${JSON.stringify(uploadList)};
            const dt = new DataTransfer();
            for (const f of files) {
              const bin = atob(f.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              const type = /[.](png|jpe?g|gif|webp|svg)$/i.test(f.name) ? 'image/' + f.name.split('.').pop().toLowerCase()
                : /[.]pdf$/i.test(f.name) ? 'application/pdf'
                : /[.](txt|md|csv|json|html?)$/i.test(f.name) ? 'text/plain'
                : 'application/octet-stream';
              dt.items.add(new File([bytes], f.name, { type }));
            }
            input.files = dt.files;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return { count: input.files ? input.files.length : 0, names: Array.from(input.files || []).map(f => f.name) };
          })()
        `;
        const result = (await cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
        })) as { exceptionDetails?: { text?: string }; result?: { value?: any } };
        if (result.exceptionDetails) {
          throw new Error(
            result.exceptionDetails.text ||
              (result.result?.value && String(result.result.value)) ||
              'Failed to set files on the input',
          );
        }
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              message: 'File(s) uploaded successfully',
              files: files,
              selector: selector,
              fileCount: files.length,
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      // Do not log the raw error: it can embed paths or payload fragments.
      console.error('[FileUpload] failed', {
        selector,
        name: error instanceof Error ? error.name : typeof error,
      });

      // Session manager handles detach; nothing extra needed here

      return createErrorResponse(
        `Error uploading file: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // All debugger attach/detach is centrally managed by cdpSessionManager

  /**
   * Ask the bridge to read a local file and return its bytes as base64.
   * The bridge runs on the MCP host, which may be a different OS than Chrome.
   */
  private async readBase64ViaBridge(
    filePath: string,
  ): Promise<{ name: string; base64: string } | null> {
    const payload = await callNativeFileOperation({ action: 'readBase64File', filePath });
    if (payload?.success && payload?.base64Data) {
      return { name: payload.fileName || 'uploaded-file', base64: payload.base64Data };
    }
    return null;
  }

  /**
   * Prepare file from URL or base64 data using native messaging host
   */
  private async prepareFileFromRemote(options: {
    fileUrl?: string;
    base64Data?: string;
    fileName: string;
  }): Promise<string | null> {
    const payload = await callNativeFileOperation({
      action: 'prepareFile',
      ...options,
    });
    return payload?.success && payload?.filePath ? payload.filePath : null;
  }

  /** Best-effort removal of a temp file created by the bridge for this upload. */
  private async cleanupBridgeFile(filePath: string): Promise<void> {
    try {
      await callNativeFileOperation({ action: 'cleanupFile', filePath });
    } catch {
      // Cleanup is best effort; it must never fail the upload.
    }
  }
}

export const fileUploadTool = new FileUploadTool();
