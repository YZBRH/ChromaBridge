import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface HoverParams {
  selector?: string;
  selectorType?: 'css' | 'xpath';
  coordinates?: { x: number; y: number };
  tabId?: number;
  windowId?: number;
  frameId?: number;
}

class HoverTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.HOVER;

  async execute(args: HoverParams): Promise<ToolResult> {
    const params = args || {};
    try {
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(params.windowId));
      if (!tab.id) return createErrorResponse('Target tab has no ID');
      const tabId = tab.id;

      let frameId: number | undefined;
      if (params.frameId !== undefined) {
        const n = Number(params.frameId);
        if (!Number.isInteger(n) || n < 0) {
          return createErrorResponse('Parameter [frameId] must be a non-negative integer');
        }
        frameId = n;
      }

      if (frameId !== undefined) {
        if (!params.selector && !params.coordinates) {
          return createErrorResponse('Provide selector or coordinates');
        }
        const selector = params.selector ?? null;
        const isXPath = params.selectorType === 'xpath';
        const coords = params.coordinates ?? null;
        // CDP mouse coordinates are relative to the top-level viewport, so a
        // frame-local target is hovered by dispatching DOM events inside the
        // target frame through chrome.scripting frameIds routing.
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          world: 'MAIN',
          func: (
            sel: string | null,
            xpath: boolean,
            point: { x: number; y: number } | null,
          ): {
            success: boolean;
            error?: string;
            x?: number;
            y?: number;
            target?: { tagName: string; id: string; className: string; text: string };
          } => {
            let el: Element | null = null;
            let x = 0;
            let y = 0;
            if (sel) {
              try {
                if (xpath) {
                  el = document.evaluate(sel, document, null, 9, null)
                    .singleNodeValue as Element | null;
                } else {
                  el = document.querySelector(sel);
                }
              } catch {
                el = null;
              }
              if (!el) return { success: false, error: `Element not found: ${sel}` };
              try {
                (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center' });
              } catch {}
              const rect = el.getBoundingClientRect();
              if (!(rect.width > 0) && !(rect.height > 0)) {
                return { success: false, error: 'Target element has no layout box in frame' };
              }
              x = rect.left + rect.width / 2;
              y = rect.top + rect.height / 2;
            } else if (point) {
              x = point.x;
              y = point.y;
              el = document.elementFromPoint(x, y);
              if (!el) return { success: false, error: 'No element at coordinates in frame' };
            } else {
              return { success: false, error: 'selector or coordinates required' };
            }
            for (const type of ['mousemove', 'mouseover', 'mouseenter']) {
              el.dispatchEvent(
                new MouseEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  clientX: x,
                  clientY: y,
                }),
              );
            }
            const target = el as HTMLElement;
            return {
              success: true,
              x,
              y,
              target: {
                tagName: target.tagName,
                id: target.id || '',
                className: String(target.className || ''),
                text: (target.textContent || '').trim().slice(0, 100),
              },
            };
          },
          args: [selector, isXPath, coords],
        });
        const payload = injection?.result as
          | {
              success: boolean;
              error?: string;
              x?: number;
              y?: number;
              target?: { tagName: string; id: string; className: string; text: string };
            }
          | undefined;
        if (!payload || !payload.success) {
          return createErrorResponse(payload?.error || 'Hover failed in target frame');
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                tabId,
                frameId,
                x: payload.x,
                y: payload.y,
                transport: 'dom-frame',
                target: payload.target,
              }),
            },
          ],
          isError: false,
        };
      }

      let point = params.coordinates;
      if (!point) {
        if (!params.selector) {
          return createErrorResponse('Provide selector or coordinates');
        }
        const selector = params.selector;
        const isXPath = params.selectorType === 'xpath';
        const [result] = await chrome.scripting.executeScript({
          target: { tabId },
          func: (sel: string, xpath: boolean) => {
            let el: Element | null = null;
            try {
              if (xpath) {
                const r = document.evaluate(
                  sel,
                  document,
                  null,
                  XPathResult.FIRST_ORDERED_NODE_TYPE,
                  null,
                );
                el = r.singleNodeValue as Element | null;
              } else {
                el = document.querySelector(sel);
              }
            } catch {
              el = null;
            }
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const rect = el.getBoundingClientRect();
            return {
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
            };
          },
          args: [selector, isXPath],
        });
        const rect = result?.result as { x: number; y: number } | null | undefined;
        if (!rect) return createErrorResponse(`Element not found: ${selector}`);
        point = rect;
      }

      await cdpSessionManager.withSession(tabId, 'hover', async () => {
        await cdpSessionManager.sendCommand(tabId, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: point!.x,
          y: point!.y,
        });
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, tabId, x: point.x, y: point.y }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `Hover failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const hoverTool = new HoverTool();
