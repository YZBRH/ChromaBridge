import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showConfirmDialog } from '@/entrypoints/web-editor-v2/ui/confirm-dialog';

let container: HTMLElement | null = null;

beforeEach(() => {
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('web editor confirm dialog', () => {
  it('renders inside the mount container and resolves true on confirm', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();

    const result = showConfirmDialog({
      container: container!,
      titleKey: 'common.confirmAction',
      messageKey: 'overlayScripts.webEditor.props.earlyInjectionConfirm',
      danger: true,
    });

    const dialog = container!.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.textContent).toContain('请确认');
    expect(dialog?.textContent).toContain('属性编辑需要提前注入');

    const cancel = dialog!.querySelector<HTMLButtonElement>('[data-we-confirm-action="cancel"]')!;
    const confirm = dialog!.querySelector<HTMLButtonElement>('[data-we-confirm-action="confirm"]')!;
    expect(document.activeElement).toBe(cancel);

    confirm.click();
    await expect(result).resolves.toBe(true);
    expect(container!.querySelector('.we-confirm-overlay')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('cancels on Escape and backdrop click', async () => {
    const first = showConfirmDialog({ container: container!, titleKey: 'common.confirmAction' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(first).resolves.toBe(false);
    expect(container!.querySelector('.we-confirm-overlay')).toBeNull();

    const second = showConfirmDialog({ container: container!, titleKey: 'common.confirmAction' });
    const overlay = container!.querySelector<HTMLElement>('.we-confirm-overlay')!;
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await expect(second).resolves.toBe(false);
  });
});
