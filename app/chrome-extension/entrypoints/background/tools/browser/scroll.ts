import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

interface ScrollParams {
  selector?: string;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  behavior?: 'auto' | 'smooth' | 'instant';
  tabId?: number;
  windowId?: number;
}

class ScrollTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.SCROLL;

  async execute(args: ScrollParams): Promise<ToolResult> {
    const params = args || {};
    try {
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(params.windowId));
      if (!tab.id) return createErrorResponse('Target tab has no ID');
      const tabId = tab.id;

      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (
          selector: string | null,
          x: number | null,
          y: number | null,
          deltaX: number,
          deltaY: number,
          behavior: ScrollBehavior,
        ) => {
          if (selector) {
            const el = document.querySelector(selector);
            if (!el) return { ok: false, error: `Element not found: ${selector}` };
            el.scrollIntoView({ block: 'center', inline: 'center', behavior });
          } else if (x !== null || y !== null) {
            window.scrollTo({ left: x ?? window.scrollX, top: y ?? window.scrollY, behavior });
          } else {
            window.scrollBy({ left: deltaX, top: deltaY, behavior });
          }
          return {
            ok: true,
            x: Math.round(window.scrollX),
            y: Math.round(window.scrollY),
            scrollHeight: document.documentElement.scrollHeight,
            viewportHeight: window.innerHeight,
          };
        },
        args: [
          params.selector ?? null,
          typeof params.x === 'number' ? params.x : null,
          typeof params.y === 'number' ? params.y : null,
          params.deltaX ?? 0,
          params.deltaY ?? 0,
          (params.behavior ?? 'instant') as ScrollBehavior,
        ],
      });

      const payload = result?.result as Record<string, unknown> | undefined;
      if (!payload?.ok) {
        return createErrorResponse(String(payload?.error || 'Scroll failed'));
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, tabId, ...payload }) }],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `Scroll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const scrollTool = new ScrollTool();
