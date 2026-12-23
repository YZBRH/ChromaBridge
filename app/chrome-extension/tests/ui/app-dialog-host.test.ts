import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import AppDialogHost from '@/entrypoints/shared/components/AppDialogHost.vue';
import {
  activeToasts,
  confirmDialog,
  notify,
  promptDialog,
  resetDialogsForTests,
} from '@/entrypoints/shared/dialogs';

describe('AppDialogHost', () => {
  beforeEach(() => {
    resetDialogsForTests();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    resetDialogsForTests();
  });

  it('renders a confirm dialog and resolves true from the confirm button', async () => {
    const wrapper = mount(AppDialogHost, { attachTo: document.body });
    const pending = confirmDialog({ title: 'Delete workflow?', tone: 'danger' });
    await nextTick();

    const dialog = wrapper.find('[role="dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(dialog.find('.ad-dialog-title').text()).toBe('Delete workflow?');
    expect(dialog.classes()).toContain('ad-dialog--danger');

    await dialog.find('.ad-btn--primary').trigger('click');
    await expect(pending).resolves.toBe(true);
    await nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('resolves false when the cancel button is clicked', async () => {
    const wrapper = mount(AppDialogHost, { attachTo: document.body });
    const pending = confirmDialog({ title: 'Discard changes?' });
    await nextTick();

    await wrapper.find('.ad-dialog-actions .ad-btn').trigger('click');
    await expect(pending).resolves.toBe(false);
    wrapper.unmount();
  });

  it('validates prompt input before resolving', async () => {
    const wrapper = mount(AppDialogHost, { attachTo: document.body });
    const pending = promptDialog({
      title: 'Rename step',
      defaultValue: 'old-name',
      validate: (value) => (value.trim() ? null : 'Name is required'),
    });
    await nextTick();

    const input = wrapper.find('input.ad-dialog-input');
    expect((input.element as HTMLInputElement).value).toBe('old-name');
    await input.setValue('   ');
    await wrapper.find('form').trigger('submit');
    await nextTick();

    expect(wrapper.find('.ad-dialog-error').text()).toBe('Name is required');
    expect(wrapper.find('[role="dialog"]').attributes('aria-describedby')).toContain('error');

    await input.setValue('new-name');
    await wrapper.find('form').trigger('submit');
    await expect(pending).resolves.toBe('new-name');
    wrapper.unmount();
  });

  it('shows and dismisses toast notices', async () => {
    const wrapper = mount(AppDialogHost, { attachTo: document.body });
    notify('Saved', 'ok', { duration: 0 });
    await nextTick();

    expect(activeToasts.value).toHaveLength(1);
    expect(wrapper.find('.ad-toast-text').text()).toBe('Saved');
    await wrapper.find('.ad-toast-dismiss').trigger('click');
    expect(activeToasts.value).toHaveLength(0);
    await nextTick();
    expect(wrapper.find('.ad-toast').exists()).toBe(false);
    wrapper.unmount();
  });
});
