import { createErrorResponse, ToolResult, isLegacyBase64TextEnabled } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface PrintPdfParams {
  tabId?: number;
  windowId?: number;
  filePath?: string;
  landscape?: boolean;
  printBackground?: boolean;
  paperWidth?: number;
  paperHeight?: number;
  scale?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  returnBase64?: boolean;
}

class PrintPdfTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PRINT_PDF;

  async execute(args: PrintPdfParams): Promise<ToolResult> {
    const params = args || {};
    try {
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(params.windowId));
      if (!tab.id) return createErrorResponse('Target tab has no ID');
      const tabId = tab.id;

      let data = '';
      await cdpSessionManager.withSession(tabId, 'print_pdf', async () => {
        const result: any = await cdpSessionManager.sendCommand(tabId, 'Page.printToPDF', {
          landscape: params.landscape === true,
          printBackground: params.printBackground !== false,
          paperWidth: params.paperWidth ?? 8.27,
          paperHeight: params.paperHeight ?? 11.69,
          scale: params.scale ?? 1,
          marginTop: params.marginTop ?? 0.4,
          marginBottom: params.marginBottom ?? 0.4,
          marginLeft: params.marginLeft ?? 0.4,
          marginRight: params.marginRight ?? 0.4,
        });
        data = typeof result?.data === 'string' ? result.data : '';
      });

      if (!data) return createErrorResponse('Page.printToPDF returned no data');

      const bytes = atob(data).length;
      let downloadId: number | undefined;
      let url: string | null = null;
      if (params.filePath) {
        try {
          const binary = atob(data);
          const buffer = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
          url = URL.createObjectURL(new Blob([buffer], { type: 'application/pdf' }));
          downloadId = await chrome.downloads.download({
            url,
            filename: params.filePath,
            saveAs: false,
          });
        } catch (error) {
          if (url) URL.revokeObjectURL(url);
          return createErrorResponse(
            `PDF generated but saving failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        } finally {
          // Give the download a moment before releasing the blob URL.
          if (url) {
            const blobUrl = url;
            setTimeout(() => {
              try {
                URL.revokeObjectURL(blobUrl);
              } catch {
                // ignore
              }
            }, 60_000);
          }
        }
      }

      const payload: Record<string, unknown> = {
        success: true,
        tabId,
        bytes,
        saved: downloadId !== undefined,
        downloadId,
        filePath: params.filePath,
      };

      if (params.returnBase64) {
        if (isLegacyBase64TextEnabled()) {
          // Legacy callers read the base64 string from the text payload.
          payload.base64 = data;
          return {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            isError: false,
          };
        }

        const uri = `urn:chrome-mcp:print-pdf:${tabId}:${Date.now()}`;
        return {
          content: [
            {
              type: 'resource',
              resource: {
                uri,
                mimeType: 'application/pdf',
                blob: data,
              },
            },
            {
              type: 'text',
              text: JSON.stringify({
                ...payload,
                mimeType: 'application/pdf',
                uri,
                base64Bytes: bytes,
              }),
            },
          ],
          isError: false,
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `PDF generation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const printPdfTool = new PrintPdfTool();
