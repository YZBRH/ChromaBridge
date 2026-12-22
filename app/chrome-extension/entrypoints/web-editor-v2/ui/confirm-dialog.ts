/**
 * In-overlay confirmation dialog for the injected Web Editor.
 *
 * The editor renders inside a shadow root (not a Vue app), so this helper
 * builds a small self-contained DOM modal that inherits the shadow host's
 * design tokens. It replaces browser window.confirm: browser chrome dialogs would
 * appear outside the overlay, ignore its theme, and block the page renderer.
 */

import { Disposer } from '../utils/disposables';
import { editorT, onEditorLocaleChanged } from '../utils/i18n';

export interface ConfirmDialogOptions {
  /** Mount root; normally the shadow UI container so tokens/styles apply. */
  container: HTMLElement;
  /** Localized key for the dialog title. */
  titleKey?: string;
  /** Optional localized key for the body copy. */
  messageKey?: string;
  confirmLabelKey?: string;
  cancelLabelKey?: string;
  /** Styles the confirm action as destructive and focuses Cancel first. */
  danger?: boolean;
}

let dialogSeq = 0;

/** Show a modal confirmation and resolve true on confirm, false on cancel/Esc. */
export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  const {
    container,
    titleKey = 'common.confirmAction',
    messageKey,
    confirmLabelKey = 'common.confirm',
    cancelLabelKey = 'common.cancel',
    danger = false,
  } = options;

  return new Promise<boolean>((resolve) => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const disposer = new Disposer();
    const seq = ++dialogSeq;
    const titleId = `we-confirm-title-${seq}`;
    const descId = `we-confirm-desc-${seq}`;
    let settled = false;

    const overlay = document.createElement('div');
    overlay.className = 'we-confirm-overlay';

    const dialog = document.createElement('div');
    dialog.className = `we-confirm-dialog${danger ? ' we-confirm-dialog--danger' : ''}`;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', titleId);
    if (messageKey) dialog.setAttribute('aria-describedby', descId);
    dialog.tabIndex = -1;

    const title = document.createElement('h2');
    title.id = titleId;
    title.className = 'we-confirm-title';

    let message: HTMLParagraphElement | null = null;
    if (messageKey) {
      message = document.createElement('p');
      message.id = descId;
      message.className = 'we-confirm-message';
    }

    const actions = document.createElement('div');
    actions.className = 'we-confirm-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'we-btn we-btn--small';
    cancelBtn.dataset.weConfirmAction = 'cancel';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = `we-btn we-btn--small ${
      danger ? 'we-confirm-danger' : 'we-btn--primary'
    }`;
    confirmBtn.dataset.weConfirmAction = 'confirm';

    actions.append(cancelBtn, confirmBtn);
    dialog.append(title);
    if (message) dialog.append(message);
    dialog.append(actions);
    overlay.append(dialog);

    const syncText = (): void => {
      title.textContent = editorT(titleKey);
      if (message && messageKey) message.textContent = editorT(messageKey);
      cancelBtn.textContent = editorT(cancelLabelKey);
      confirmBtn.textContent = editorT(confirmLabelKey);
    };
    syncText();
    disposer.add(onEditorLocaleChanged(syncText));

    const focusable = (): HTMLElement[] =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );

    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      disposer.dispose();
      overlay.remove();
      if (previousFocus?.isConnected) {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch {
          try {
            previousFocus.focus();
          } catch {
            // Ignore detached/disabled focus target.
          }
        }
      }
      resolve(confirmed);
    };

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) finish(false);
    });
    cancelBtn.addEventListener('click', () => finish(false));
    confirmBtn.addEventListener('click', () => finish(true));

    disposer.listen(
      window,
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
          return;
        }
        if (event.key === 'Tab') {
          const items = focusable();
          if (!items.length) {
            event.preventDefault();
            dialog.focus();
            return;
          }
          const first = items[0]!;
          const last = items[items.length - 1]!;
          const active = document.activeElement as HTMLElement | null;
          const inside = Boolean(active && dialog.contains(active));
          if (event.shiftKey && (active === first || !inside)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && (active === last || !inside)) {
            event.preventDefault();
            first.focus();
          }
        }
      },
      true,
    );

    container.append(overlay);
    (danger ? cancelBtn : confirmBtn).focus();
  });
}
