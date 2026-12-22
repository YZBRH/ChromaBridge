import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeDialog,
  activeToasts,
  confirmDialog,
  dismissToast,
  notify,
  promptDialog,
  resetDialogsForTests,
  submitActiveDialog,
} from '@/entrypoints/shared/dialogs';
import { msg } from '@/common/i18n/localized-message';

beforeEach(() => {
  resetDialogsForTests();
  document.body.innerHTML = '';
});

afterEach(() => {
  resetDialogsForTests();
  vi.useRealTimers();
});

describe('shared dialog service', () => {
  it('resolves confirm requests for confirm and cancel', async () => {
    const confirmed = confirmDialog({ title: 'Delete workflow?', tone: 'danger' });
    expect(activeDialog.value?.kind).toBe('confirm');
    expect(activeDialog.value?.tone).toBe('danger');
    expect(activeDialog.value?.title).toEqual({ raw: 'Delete workflow?' });
    expect(submitActiveDialog(true)).toBe(true);
    await expect(confirmed).resolves.toBe(true);

    const cancelled = confirmDialog({ title: 'Delete marker?' });
    expect(submitActiveDialog(false)).toBe(true);
    await expect(cancelled).resolves.toBe(false);
    expect(activeDialog.value).toBeNull();
  });

  it('resolves prompt requests with text or null and preserves defaults', async () => {
    const promised = promptDialog({
      title: msg('popup.property.subflowIdPrompt'),
      defaultValue: 'step-1',
      placeholder: 'subflow-id',
    });
    expect(activeDialog.value).toMatchObject({
      kind: 'prompt',
      defaultValue: 'step-1',
      placeholder: 'subflow-id',
    });
    expect(activeDialog.value?.title).toEqual({ key: 'popup.property.subflowIdPrompt' });
    expect(submitActiveDialog('step-2')).toBe(true);
    await expect(promised).resolves.toBe('step-2');

    const cancelled = promptDialog({ title: 'Rename request', defaultValue: 'old' });
    expect(submitActiveDialog(null)).toBe(true);
    await expect(cancelled).resolves.toBeNull();
    expect(activeDialog.value).toBeNull();
  });

  it('queues concurrent requests and shows them one at a time', async () => {
    const first = confirmDialog({ title: 'First' });
    const second = promptDialog({ title: 'Second', defaultValue: 'two' });
    const third = confirmDialog({ title: 'Third' });

    expect(activeDialog.value?.kind).toBe('confirm');
    expect(activeDialog.value?.title).toEqual({ raw: 'First' });

    expect(submitActiveDialog(true)).toBe(true);
    await expect(first).resolves.toBe(true);
    expect(activeDialog.value?.kind).toBe('prompt');
    expect(activeDialog.value?.title).toEqual({ raw: 'Second' });

    expect(submitActiveDialog('value')).toBe(true);
    await expect(second).resolves.toBe('value');
    expect(activeDialog.value?.kind).toBe('confirm');
    expect(activeDialog.value?.title).toEqual({ raw: 'Third' });

    expect(submitActiveDialog(false)).toBe(true);
    await expect(third).resolves.toBe(false);
    expect(activeDialog.value).toBeNull();
  });

  it('restores focus to the invoking element after the last dialog closes', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const result = confirmDialog({ title: 'Delete?', tone: 'danger' });
    // Simulate the host moving focus inside the modal.
    const modalButton = document.createElement('button');
    document.body.appendChild(modalButton);
    modalButton.focus();
    expect(document.activeElement).toBe(modalButton);

    expect(submitActiveDialog(false)).toBe(true);
    await expect(result).resolves.toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('supports localized message params for live host resolution', async () => {
    const result = confirmDialog({
      title: msg('sidepanel.markers.confirmDelete', { name: 'hero' }),
      tone: 'danger',
    });
    expect(activeDialog.value?.title).toEqual({
      key: 'sidepanel.markers.confirmDelete',
      params: { name: 'hero' },
    });
    submitActiveDialog(false);
    await expect(result).resolves.toBe(false);
  });

  it('shows notices with auto-dismiss and manual dismiss', () => {
    vi.useFakeTimers();
    const id = notify('Saved', 'ok', { duration: 50 });
    expect(activeToasts.value).toHaveLength(1);
    expect(activeToasts.value[0]).toMatchObject({ id, kind: 'ok' });
    vi.advanceTimersByTime(49);
    expect(activeToasts.value).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(activeToasts.value).toHaveLength(0);

    const pinned = notify(msg('common.confirm'), 'warn', { duration: 0 });
    expect(activeToasts.value).toHaveLength(1);
    dismissToast(pinned);
    expect(activeToasts.value).toHaveLength(0);
  });
});
