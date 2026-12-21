/**
 * Focus policy.
 *
 * The extension is always silent by default: operations target their tab in
 * the background and never call tabs.update({active:true}) or
 * windows.update({focused:true}). Whether a particular call may take over the
 * user's focus is decided by the calling agent via `takeover: true`; there is
 * no global user setting.
 */

const LOG_PREFIX = '[FocusPolicy]';

import { isBackgroundInstance } from '@/common/browser-instance';

/**
 * Resolve whether this operation is allowed to take over the browser focus.
 * Only an explicit per-call `takeover: true` enables it.
 */
export async function shouldTakeover(perCall?: boolean): Promise<boolean> {
  return perCall === true;
}

/**
 * Whether the target tab may be made active inside its own window.
 *
 * The headless background browser is dedicated to tool calls: activating a tab
 * there is invisible to the user and keeps the "active tab" semantics working
 * for tools that omit tabId. The user's browser stays strictly silent.
 */
export async function shouldActivateTab(perCall?: boolean): Promise<boolean> {
  if (perCall === true) return true;
  if (perCall === false) return false;
  return isBackgroundInstance();
}

export interface FocusApplication {
  activate?: boolean;
  focusWindow?: boolean;
  /** Per-call opt-in; omitted or false keeps the operation silent. */
  takeover?: boolean;
  reason?: string;
}

/**
 * Apply focus to a tab/window only when the policy allows it.
 * Returns true when the browser focus was actually changed.
 */
export async function applyFocus(
  tab: { id?: number; windowId?: number },
  options: FocusApplication = {},
): Promise<boolean> {
  const allowed = await shouldTakeover(options.takeover);
  const activateAllowed = allowed || (options.activate === true && (await isBackgroundInstance()));
  if (!allowed && !activateAllowed) {
    console.debug(
      `${LOG_PREFIX} silent mode: skipping focus for tab ${tab.id}` +
        (options.reason ? ` (${options.reason})` : ''),
    );
    return false;
  }

  if (options.focusWindow && allowed && typeof tab.windowId === 'number') {
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to focus window ${tab.windowId}`, error);
    }
  }
  if (options.activate && activateAllowed && typeof tab.id === 'number') {
    try {
      await chrome.tabs.update(tab.id, { active: true });
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to activate tab ${tab.id}`, error);
    }
  }
  return allowed || activateAllowed;
}

/**
 * Run an operation that genuinely needs the foreground, then restore the
 * user's previous tab and window. Used only for hard requirements such as
 * native file pickers; ordinary tool calls must stay silent.
 */
export async function withFocusRestore<T>(operation: () => Promise<T>): Promise<T> {
  let previousWindowId: number | undefined;
  let previousTabId: number | undefined;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    previousTabId = activeTab?.id;
    previousWindowId = activeTab?.windowId;
  } catch {
    // Ignore: best effort.
  }

  try {
    return await operation();
  } finally {
    try {
      if (typeof previousWindowId === 'number') {
        await chrome.windows.update(previousWindowId, { focused: true });
      }
      if (typeof previousTabId === 'number') {
        await chrome.tabs.update(previousTabId, { active: true });
      }
    } catch {
      // Ignore restore failures.
    }
  }
}

/** Whether a tab is currently the active tab of its window (no focus change). */
export async function isTabActive(tabId: number): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.active === true;
  } catch {
    return false;
  }
}
