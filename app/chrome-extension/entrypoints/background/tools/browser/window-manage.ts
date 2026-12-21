import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { shouldTakeover } from '../../focus-policy';

type WindowAction =
  'create' | 'resize' | 'move' | 'focus' | 'minimize' | 'maximize' | 'restore' | 'close';

interface WindowParams {
  action: WindowAction;
  windowId?: number;
  url?: string;
  width?: number;
  height?: number;
  left?: number;
  top?: number;
  focused?: boolean;
  state?: 'normal' | 'minimized' | 'maximized' | 'fullscreen';
  takeover?: boolean;
}

/**
 * Some chrome.windows.update calls (resize/move/maximize/...) implicitly focus
 * the target window. In silent mode remember the previously focused window and
 * give the focus back afterwards.
 */
async function keepFocus(
  params: WindowParams,
  targetWindowId: number,
  fn: () => Promise<chrome.windows.Window>,
): Promise<{ updated: chrome.windows.Window; focusRestored: boolean }> {
  const takeover = await shouldTakeover(params.takeover);
  let previous: chrome.windows.Window | undefined;
  if (!takeover) {
    try {
      previous = await chrome.windows.getLastFocused();
    } catch {
      previous = undefined;
    }
  }

  const updated = await fn();

  let focusRestored = false;
  if (!takeover && previous?.id != null && previous.id !== targetWindowId) {
    try {
      await chrome.windows.update(previous.id, { focused: true });
      focusRestored = true;
    } catch {
      // The previous window may have been closed meanwhile; nothing to restore.
    }
  }
  return { updated, focusRestored };
}

function summarize(window: chrome.windows.Window) {
  return {
    windowId: window.id,
    state: window.state,
    focused: window.focused,
    left: window.left,
    top: window.top,
    width: window.width,
    height: window.height,
    tabs: window.tabs?.map((tab) => ({ tabId: tab.id, url: tab.url })),
  };
}

class WindowTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.WINDOW;

  async execute(args: WindowParams): Promise<ToolResult> {
    const params = args || ({} as WindowParams);
    const { action } = params;
    const valid: WindowAction[] = [
      'create',
      'resize',
      'move',
      'focus',
      'minimize',
      'maximize',
      'restore',
      'close',
    ];
    if (!valid.includes(action)) {
      return createErrorResponse(`action must be one of: ${valid.join(', ')}`);
    }

    try {
      if (action === 'create') {
        const focused = params.focused ?? (await shouldTakeover(params.takeover));
        const created = await chrome.windows.create({
          url: params.url,
          width: params.width,
          height: params.height,
          left: params.left,
          top: params.top,
          focused,
          type: 'normal',
        });
        return {
          content: [
            { type: 'text', text: JSON.stringify({ success: true, window: summarize(created) }) },
          ],
          isError: false,
        };
      }

      if (typeof params.windowId !== 'number') {
        return createErrorResponse(`windowId is required for action=${action}`);
      }
      const windowId = params.windowId;

      if (action === 'close') {
        await chrome.windows.remove(windowId);
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: true, closed: windowId }) }],
          isError: false,
        };
      }

      if (action === 'focus') {
        const allowed = params.focused ?? (await shouldTakeover(params.takeover));
        if (!allowed) {
          return createErrorResponse(
            'Focusing a window changes the user focus. Pass takeover:true (or focused:true) to allow it.',
          );
        }
        const updated = await chrome.windows.update(windowId, { focused: true });
        return {
          content: [
            { type: 'text', text: JSON.stringify({ success: true, window: summarize(updated) }) },
          ],
          isError: false,
        };
      }

      if (action === 'minimize') {
        const { updated, focusRestored } = await keepFocus(params, windowId, () =>
          chrome.windows.update(windowId, { state: 'minimized' }),
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, window: summarize(updated), focusRestored }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'maximize') {
        const { updated, focusRestored } = await keepFocus(params, windowId, () =>
          chrome.windows.update(windowId, { state: 'maximized' }),
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, window: summarize(updated), focusRestored }),
            },
          ],
          isError: false,
        };
      }

      if (action === 'restore') {
        const { updated, focusRestored } = await keepFocus(params, windowId, () =>
          chrome.windows.update(windowId, {
            state: params.state ?? 'normal',
          }),
        );
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, window: summarize(updated), focusRestored }),
            },
          ],
          isError: false,
        };
      }

      // resize / move
      const update: chrome.windows.UpdateInfo = {};
      if (typeof params.width === 'number') update.width = params.width;
      if (typeof params.height === 'number') update.height = params.height;
      if (typeof params.left === 'number') update.left = params.left;
      if (typeof params.top === 'number') update.top = params.top;
      if (params.state) update.state = params.state;
      const { updated, focusRestored } = await keepFocus(params, windowId, () =>
        chrome.windows.update(windowId, update),
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, window: summarize(updated), focusRestored }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `Window operation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const windowManageTool = new WindowTool();
