/**
 * Sender authorization for the workbench's read-current-page path.
 *
 * The page-request cache holds real request headers and POST bodies, so a
 * message may only read the tab it is actually running in. Two cases are
 * allowed:
 *
 * - a tab-scoped sender (content script) whose `sender.tab.id` equals the
 *   requested tab id;
 * - a tab-less extension page (side panel, popup, options), which is trusted
 *   to choose any tab.
 *
 * An extension page that happens to be open in a tab (sidepanel.html opened
 * as a tab) is still tab-scoped: it may only read its own tab.
 */

import { isExtensionPageSender, type RuntimeSenderLike } from '../runtime-sender';

export interface WorkbenchAccessDecision {
  allowed: boolean;
  /** Authorized tab id, or null when the caller must resolve the active tab. */
  tabId: number | null;
  error?: string;
}

function asTabId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

export function authorizeWorkbenchTabAccess(
  sender: RuntimeSenderLike | undefined | null,
  requestedTabId: unknown,
  extensionId?: string,
): WorkbenchAccessDecision {
  const requested = asTabId(requestedTabId);
  const senderTabId = asTabId(sender?.tab?.id);

  if (senderTabId !== null) {
    // A page-scoped context can only ever read the tab it lives in, even if
    // its document happens to be an extension page. Asking for another tab
    // (or omitting the id and letting it fall back to an unrelated active
    // tab) is rejected.
    const target = requested ?? senderTabId;
    if (target !== senderTabId) {
      return { allowed: false, tabId: null, error: '拒绝跨标签页读取请求数据' };
    }
    // `sender.id` is stamped by Chrome; require our own extension id so a
    // foreign context can never pass.
    const expected = extensionId || sender?.id;
    if (!expected || sender?.id !== expected) {
      return { allowed: false, tabId: null, error: '未授权的调用来源' };
    }
    return { allowed: true, tabId: senderTabId };
  }

  // Tab-less: must be one of this extension's own pages.
  if (!isExtensionPageSender(sender, extensionId)) {
    return { allowed: false, tabId: null, error: '未授权的调用来源' };
  }
  return { allowed: true, tabId: requested };
}
