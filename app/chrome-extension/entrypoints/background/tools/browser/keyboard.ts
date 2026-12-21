import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { TIMEOUTS, ERROR_MESSAGES } from '@/common/constants';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface KeyboardToolParams {
  keys: string; // Required: string representing keys or key combinations to simulate (e.g., "Enter", "Ctrl+C")
  selector?: string; // Optional: CSS selector or XPath for target element to send keyboard events to
  selectorType?: 'css' | 'xpath'; // Type of selector (default: 'css')
  delay?: number; // Optional: delay between keystrokes in milliseconds
  literal?: boolean; // Treat `keys` as literal text and insert it with Input.insertText
  tabId?: number; // target existing tab id
  windowId?: number; // when no tabId, pick active tab from this window
  frameId?: number; // target frame id for iframe support
}

const SPECIAL_KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  del: { key: 'Delete', code: 'Delete', vk: 46 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  insert: { key: 'Insert', code: 'Insert', vk: 45 },
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [
      `f${i + 1}`,
      { key: `F${i + 1}`, code: `F${i + 1}`, vk: 112 + i },
    ]),
  ),
};

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  command: 4,
  cmd: 4,
  shift: 8,
};

/** Tokens that are literal text rather than key names/combinations. */
function isTextToken(token: string): boolean {
  if (token.length < 2) return false;
  if (token.includes('+')) return false;
  return !SPECIAL_KEYS[token.toLowerCase()];
}

interface ParsedKey {
  key: string;
  code: string;
  vk: number;
  text?: string;
  modifiers: number;
}

function parseKeyToken(token: string): ParsedKey | null {
  const parts = token.split('+').map((p) => p.trim());
  let modifiers = 0;
  let main: string | undefined;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (MODIFIER_BITS[lower] !== undefined) {
      modifiers |= MODIFIER_BITS[lower];
    } else if (!main) {
      main = part;
    } else {
      return null;
    }
  }
  if (!main) return null;

  const special = SPECIAL_KEYS[main.toLowerCase()];
  if (special) {
    return { ...special, modifiers };
  }
  if (main.length !== 1) return null;

  const shift = (modifiers & 8) !== 0;
  const key = shift && /[a-z]/.test(main) ? main.toUpperCase() : main;
  const upper = main.toUpperCase();
  let code = '';
  let vk = 0;
  if (/[a-z]/i.test(main)) {
    code = `Key${upper}`;
    vk = upper.charCodeAt(0);
  } else if (/[0-9]/.test(main)) {
    code = `Digit${main}`;
    vk = main.charCodeAt(0);
  } else if (main === ' ') {
    code = 'Space';
    vk = 32;
  } else {
    vk = main.toUpperCase().charCodeAt(0);
  }
  // Ctrl/Meta/Alt combinations do not insert text.
  const text = modifiers & 7 ? undefined : key;
  return { key, code, vk, text, modifiers };
}

async function dispatchKey(tabId: number, parsed: ParsedKey): Promise<void> {
  const base = {
    modifiers: parsed.modifiers,
    key: parsed.key,
    code: parsed.code,
    windowsVirtualKeyCode: parsed.vk,
    nativeVirtualKeyCode: parsed.vk,
  };
  await cdpSessionManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: parsed.text ? 'keyDown' : 'rawKeyDown',
    ...base,
    ...(parsed.text ? { text: parsed.text, unmodifiedText: parsed.text } : {}),
  });
  await cdpSessionManager.sendCommand(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    ...base,
  });
}

async function focusIfNeeded(tabId: number, selector?: string, frameId?: number): Promise<void> {
  if (!selector) return;
  await chrome.scripting.executeScript({
    target: typeof frameId === 'number' ? { tabId, frameIds: [frameId] } : { tabId },
    func: (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (el) el.focus();
    },
    args: [selector],
  });
  await new Promise((r) => setTimeout(r, 30));
}

/**
 * Tool for simulating keyboard input on web pages
 */
class KeyboardTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.KEYBOARD;

  /**
   * Execute keyboard operation
   */
  async execute(args: KeyboardToolParams): Promise<ToolResult> {
    const { keys, selector, selectorType = 'css', delay = TIMEOUTS.KEYBOARD_DELAY } = args;

    console.log(`Starting keyboard operation with options:`, args);

    if (!keys) {
      return createErrorResponse(
        ERROR_MESSAGES.INVALID_PARAMETERS + ': Keys parameter must be provided',
      );
    }

    try {
      const explicit = await this.tryGetTab(args.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(args.windowId));
      if (!tab.id) {
        return createErrorResponse(ERROR_MESSAGES.TAB_NOT_FOUND + ': Active tab has no ID');
      }

      let finalSelector = selector;
      let refForFocus: string | undefined = undefined;

      // Ensure helper is loaded for XPath or potential focus operations
      await this.injectContentScript(tab.id, ['inject-scripts/accessibility-tree-helper.js']);

      // If selector is XPath, convert to ref then try to get CSS selector
      if (selector && selectorType === 'xpath') {
        try {
          // First convert XPath to ref
          const ensured = await this.sendMessageToTab(tab.id, {
            action: TOOL_MESSAGE_TYPES.ENSURE_REF_FOR_SELECTOR,
            selector,
            isXPath: true,
          });
          if (!ensured || !ensured.success || !ensured.ref) {
            return createErrorResponse(
              `Failed to resolve XPath selector: ${ensured?.error || 'unknown error'}`,
            );
          }
          refForFocus = ensured.ref;
          // Try to resolve ref to CSS selector
          const resolved = await this.sendMessageToTab(tab.id, {
            action: TOOL_MESSAGE_TYPES.RESOLVE_REF,
            ref: ensured.ref,
          });
          if (resolved && resolved.success && resolved.selector) {
            finalSelector = resolved.selector;
            refForFocus = undefined; // Prefer CSS selector if available
          }
          // If no CSS selector available, we'll use ref to focus below
        } catch (error) {
          return createErrorResponse(
            `Error resolving XPath: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // If we have a ref but no CSS selector, focus the element via helper
      if (refForFocus) {
        const focusResult = await this.sendMessageToTab(tab.id, {
          action: 'focusByRef',
          ref: refForFocus,
        });
        if (focusResult && !focusResult.success) {
          return createErrorResponse(
            `Failed to focus element by ref: ${focusResult.error || 'unknown error'}`,
          );
        }
        // Clear selector so keyboard events go to the focused element
        finalSelector = undefined;
      }

      // Drive every token through CDP: Input.insertText for literal text and
      // Input.dispatchKeyEvent for keys/combinations. Synthetic KeyboardEvents
      // cannot insert text or trigger default actions such as Ctrl+A.
      await focusIfNeeded(tab.id, finalSelector, args.frameId);

      // Literal mode: insert the entire string as text. This avoids the
      // comma-delimited token syntax losing or splitting literal text.
      if (args.literal === true) {
        await cdpSessionManager.sendCommand(tab.id, 'Input.insertText', { text: keys });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: `Inserted text (${keys.length} chars)`,
                method: 'insertText',
              }),
            },
          ],
          isError: false,
        };
      }

      const tokens = keys
        .split(',')
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
      if (tokens.length === 0) {
        return createErrorResponse('No key or text provided');
      }

      const results: Array<Record<string, unknown>> = [];
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (isTextToken(token)) {
          await cdpSessionManager.sendCommand(tab.id, 'Input.insertText', { text: token });
          results.push({ input: token, kind: 'text', success: true });
        } else {
          const parsed = parseKeyToken(token);
          if (!parsed) {
            results.push({
              input: token,
              kind: 'key',
              success: false,
              error: `Unknown key or combination: ${token}`,
            });
          } else {
            await dispatchKey(tab.id, parsed);
            results.push({ input: token, kind: 'key', success: true });
          }
        }
        if (delay > 0 && i < tokens.length - 1) {
          await new Promise((r) => setTimeout(r, delay));
        }
      }

      const failed = results.filter((r) => r.success === false);
      if (failed.length === results.length) {
        return createErrorResponse(
          `None of the keys could be parsed: ${failed.map((r) => r.input).join(', ')}`,
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: failed.length === 0,
              message: `Keyboard input sent: ${keys}`,
              results,
            }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      console.error('Error in keyboard operation:', error);
      return createErrorResponse(
        `Error simulating keyboard events: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const keyboardTool = new KeyboardTool();
