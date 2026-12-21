import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface HandleDialogParams {
  action: 'accept' | 'dismiss';
  promptText?: string;
  tabId?: number;
  waitMs?: number; // wait up to this long for a dialog to open (default 0)
}

/**
 * Handle JavaScript dialogs (alert/confirm/prompt) via CDP Page.handleJavaScriptDialog
 */
class HandleDialogTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.HANDLE_DIALOG;

  async execute(args: HandleDialogParams): Promise<ToolResult> {
    const { action, promptText } = args || ({} as HandleDialogParams);
    if (!action || (action !== 'accept' && action !== 'dismiss')) {
      return createErrorResponse('action must be "accept" or "dismiss"');
    }

    try {
      let tabId: number;
      if (typeof args?.tabId === 'number') {
        tabId = args.tabId;
      } else {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab?.id) return createErrorResponse('No active tab found');
        tabId = activeTab.id;
      }

      const waitMs = Math.max(0, Math.min(Number(args?.waitMs ?? 0), 60000));

      // Use shared CDP session manager for safe attach/detach with refcount
      await cdpSessionManager.withSession(tabId, 'dialog', async () => {
        await cdpSessionManager.sendCommand(tabId, 'Page.enable');

        if (waitMs > 0) {
          // A dialog is auto-dismissed by Chrome while no debugger listens, so
          // callers that trigger it right before this tool need a short window
          // in which the Page domain is already attached.
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              chrome.debugger.onEvent.removeListener(listener);
              resolve();
            };
            const listener = (source: chrome.debugger.Debuggee, method: string) => {
              if (source.tabId === tabId && method === 'Page.javascriptDialogOpening') finish();
            };
            const timer = setTimeout(finish, waitMs);
            chrome.debugger.onEvent.addListener(listener);
          });
        }

        await cdpSessionManager.sendCommand(tabId, 'Page.handleJavaScriptDialog', {
          accept: action === 'accept',
          promptText: action === 'accept' ? promptText : undefined,
        });
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, action, promptText: promptText || null, waitMs }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no dialog|not showing|No dialog/i.test(message)) {
        return createErrorResponse(
          `No JavaScript dialog is open on tab ${args?.tabId ?? 'the active tab'}. ` +
            'Chrome auto-dismisses dialogs when no debugger is attached, so open the dialog ' +
            'while the tool is about to run (e.g. trigger it in the same step) and retry.',
        );
      }
      return createErrorResponse(`Failed to handle dialog: ${message}`);
    }
  }
}

export const handleDialogTool = new HandleDialogTool();
