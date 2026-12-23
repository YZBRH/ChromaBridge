import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import LanguageToggle from '@/entrypoints/shared/components/LanguageToggle.vue';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';

describe('LanguageToggle', () => {
  afterEach(async () => {
    await useUiLocale().setUiLocale('zh-CN');
  });

  it('renders the active locale and toggles between Chinese and English', async () => {
    const { setUiLocale } = useUiLocale();
    await setUiLocale('zh-CN');
    const wrapper = mount(LanguageToggle);

    expect(wrapper.find('.language-toggle-label').text()).toBe('中文');
    const button = wrapper.find('button');
    expect(button.attributes('aria-label')).toContain('EN');

    await button.trigger('click');
    await flushPromises();

    expect(wrapper.find('.language-toggle-label').text()).toBe('EN');
    expect(wrapper.find('button').attributes('aria-label')).toContain('中文');
    wrapper.unmount();
  });
});
