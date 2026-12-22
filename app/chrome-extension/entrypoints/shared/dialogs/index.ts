/**
 * In-extension dialogs and notices.
 *
 * Browser-native alert/confirm/prompt dialogs live in Chrome UI chrome, ignore
 * the extension's theme/locale, and block the whole renderer. This lightweight
 * service keeps every modal/notice inside our own Vue host (`AppDialogHost`).
 *
 * Requests are promise-based and serialized through one active request at a
 * time; callers can safely await concurrent confirms/prompts. Text accepts a
 * plain string or a `LocalizedMessage` so the host can resolve it against the
 * current UI locale (including live locale switches while a dialog is open).
 */

import { shallowRef } from 'vue';
import { rawMessage, type LocalizedMessage } from '@/common/i18n/localized-message';

export type DialogText = string | LocalizedMessage;
export type DialogTone = 'default' | 'danger';
export type ToastKind = 'info' | 'ok' | 'warn' | 'error';

export interface ConfirmDialogOptions {
  /** Dialog title (also the accessible name). May include line breaks. */
  title: DialogText;
  /** Optional body copy displayed under the title. */
  message?: DialogText;
  confirmLabel?: DialogText;
  cancelLabel?: DialogText;
  tone?: DialogTone;
}

export interface PromptDialogOptions {
  /** Dialog title (also the accessible name). */
  title: DialogText;
  /** Optional body copy displayed above the field. */
  message?: DialogText;
  /** Optional visible label for the input. Defaults to the title as aria-label. */
  label?: DialogText;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: DialogText;
  cancelLabel?: DialogText;
  tone?: DialogTone;
  /**
   * Return an error message to keep the dialog open, or null/undefined/empty
   * string when the value is valid.
   */
  validate?: (value: string) => DialogText | null | undefined;
}

export interface NotifyOptions {
  /** Auto-dismiss delay in ms. Set 0 to keep the notice until dismissed. */
  duration?: number;
}

interface DialogBase {
  id: number;
  title: LocalizedMessage;
  message?: LocalizedMessage;
  confirmLabel?: LocalizedMessage;
  cancelLabel?: LocalizedMessage;
  tone: DialogTone;
  returnFocus: HTMLElement | null;
}

export interface ConfirmDialogRequest extends DialogBase {
  kind: 'confirm';
  resolve: (value: boolean) => void;
}

export interface PromptDialogRequest extends DialogBase {
  kind: 'prompt';
  label?: LocalizedMessage;
  placeholder?: string;
  defaultValue: string;
  validate?: (value: string) => DialogText | null | undefined;
  resolve: (value: string | null) => void;
}

export type DialogRequest = ConfirmDialogRequest | PromptDialogRequest;

export interface ToastItem {
  id: number;
  message: LocalizedMessage;
  kind: ToastKind;
}

let dialogSeq = 0;
let toastSeq = 0;

const dialogQueue: DialogRequest[] = [];
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** The single dialog currently displayed by `AppDialogHost`. */
export const activeDialog = shallowRef<DialogRequest | null>(null);

/** Notices currently displayed by `AppDialogHost` (oldest first). */
export const activeToasts = shallowRef<ToastItem[]>([]);

function toLocalized(value: DialogText): LocalizedMessage {
  return typeof value === 'string' ? rawMessage(value) : value;
}

function captureReturnFocus(): HTMLElement | null {
  // If a request is queued while another modal is open, keep the focus target
  // from the original page interaction rather than the modal's own button.
  const activeFocus = activeDialog.value?.returnFocus;
  if (activeFocus) return activeFocus;
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  return active instanceof HTMLElement ? active : null;
}

function restoreFocus(target: HTMLElement | null): void {
  if (!target || !target.isConnected) return;
  try {
    target.focus({ preventScroll: true });
  } catch {
    try {
      target.focus();
    } catch {
      // Ignore focus restoration failures (detached/disabled target).
    }
  }
}

function enqueueDialog(request: DialogRequest): void {
  if (activeDialog.value) {
    dialogQueue.push(request);
    return;
  }
  activeDialog.value = request;
}

/** Settle a specific active dialog. Returns false if it is no longer active. */
export function settleDialog(id: number, result: boolean | string | null): boolean {
  const active = activeDialog.value;
  if (!active || active.id !== id) return false;

  activeDialog.value = null;
  if (active.kind === 'confirm') {
    active.resolve(result === true);
  } else {
    active.resolve(typeof result === 'string' ? result : null);
  }

  const next = dialogQueue.shift();
  if (next) {
    activeDialog.value = next;
  } else {
    restoreFocus(active.returnFocus);
  }
  return true;
}

/**
 * Test/host convenience: settle whichever dialog is currently active.
 * For confirms pass a boolean (or null for cancel); for prompts pass a string
 * (or null for cancel).
 */
export function submitActiveDialog(result: boolean | string | null): boolean {
  const active = activeDialog.value;
  if (!active) return false;
  return settleDialog(active.id, result);
}

/** Ask the user to confirm an action. Resolves false on cancel/Escape. */
export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    enqueueDialog({
      id: ++dialogSeq,
      kind: 'confirm',
      title: toLocalized(options.title),
      message: options.message === undefined ? undefined : toLocalized(options.message),
      confirmLabel:
        options.confirmLabel === undefined ? undefined : toLocalized(options.confirmLabel),
      cancelLabel: options.cancelLabel === undefined ? undefined : toLocalized(options.cancelLabel),
      tone: options.tone ?? 'default',
      returnFocus: captureReturnFocus(),
      resolve,
    });
  });
}

/** Ask the user for one line of text. Resolves null on cancel/Escape. */
export function promptDialog(options: PromptDialogOptions): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    enqueueDialog({
      id: ++dialogSeq,
      kind: 'prompt',
      title: toLocalized(options.title),
      message: options.message === undefined ? undefined : toLocalized(options.message),
      label: options.label === undefined ? undefined : toLocalized(options.label),
      placeholder: options.placeholder,
      defaultValue: options.defaultValue ?? '',
      confirmLabel:
        options.confirmLabel === undefined ? undefined : toLocalized(options.confirmLabel),
      cancelLabel: options.cancelLabel === undefined ? undefined : toLocalized(options.cancelLabel),
      tone: options.tone ?? 'default',
      validate: options.validate,
      returnFocus: captureReturnFocus(),
      resolve,
    });
  });
}

/** Remove a notice (no-op if it was already dismissed). */
export function dismissToast(id: number): void {
  const timer = toastTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  if (!activeToasts.value.some((item) => item.id === id)) return;
  activeToasts.value = activeToasts.value.filter((item) => item.id !== id);
}

/**
 * Show a non-blocking in-extension notice. Use this instead of browser alert for
 * informational/error feedback that does not require a decision.
 */
export function notify(
  message: DialogText,
  kind: ToastKind = 'info',
  options: NotifyOptions = {},
): number {
  const item: ToastItem = { id: ++toastSeq, message: toLocalized(message), kind };
  const next = [...activeToasts.value, item];
  // Keep the stack compact if an error loop fires repeatedly.
  while (next.length > 5) {
    const oldest = next.shift();
    if (oldest) {
      const timer = toastTimers.get(oldest.id);
      if (timer !== undefined) {
        clearTimeout(timer);
        toastTimers.delete(oldest.id);
      }
    }
  }
  activeToasts.value = next;

  const duration = options.duration ?? (kind === 'warn' || kind === 'error' ? 7000 : 4000);
  if (duration > 0) {
    const timer = setTimeout(() => {
      toastTimers.delete(item.id);
      activeToasts.value = activeToasts.value.filter((entry) => entry.id !== item.id);
    }, duration);
    toastTimers.set(item.id, timer);
  }
  return item.id;
}

/** Alias for callers migrating from browser alert: non-blocking notice. */
export const alertDialog = notify;

/** Clear all transient state (used by tests/hot reloads). */
export function resetDialogsForTests(): void {
  for (const timer of toastTimers.values()) clearTimeout(timer);
  toastTimers.clear();
  for (const queued of dialogQueue.splice(0)) {
    if (queued.kind === 'confirm') queued.resolve(false);
    else queued.resolve(null);
  }
  const active = activeDialog.value;
  activeDialog.value = null;
  if (active) {
    if (active.kind === 'confirm') active.resolve(false);
    else active.resolve(null);
  }
  activeToasts.value = [];
}
