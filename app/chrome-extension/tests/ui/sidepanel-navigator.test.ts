import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SidepanelNavigator from '@/entrypoints/sidepanel/components/SidepanelNavigator.vue';

describe('SidepanelNavigator', () => {
  beforeEach(() => {
    vi.mocked(chrome.storage.local.get).mockImplementation((() => Promise.resolve({})) as never);
  });

  it('opens the menu and emits tab changes', async () => {
    const wrapper = mount(SidepanelNavigator, {
      props: { activeTab: 'workflows' },
      global: { stubs: { transition: false } },
    });

    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await wrapper.find('.navigator-trigger').trigger('click');
    expect(wrapper.find('[role="menu"]').exists()).toBe(true);
    expect(wrapper.find('.navigator-title').text()).toBeTruthy();

    const items = wrapper.findAll('.navigator-item');
    const userscripts = items.find((item) => item.text().includes('用户脚本'));
    expect(userscripts).toBeTruthy();
    await userscripts!.trigger('click');
    expect(wrapper.emitted('change')?.[0]).toEqual(['userscripts']);
    wrapper.unmount();
  });

  it('emits toolkit-view for toolkit menu items', async () => {
    const wrapper = mount(SidepanelNavigator, {
      props: { activeTab: 'toolkit', activeToolkitView: 'network' },
    });
    await wrapper.find('.navigator-trigger').trigger('click');

    const techItem = wrapper.find('.navigator-item.toolkit-tech');
    expect(techItem.exists()).toBe(true);
    await techItem.trigger('click');
    expect(wrapper.emitted('toolkit-view')?.[0]).toEqual(['tech']);
    wrapper.unmount();
  });
});
