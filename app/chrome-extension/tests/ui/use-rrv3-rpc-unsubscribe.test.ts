import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import { useRRV3Rpc, type UseRRV3Rpc } from '@/entrypoints/shared/composables/useRRV3Rpc';

const Harness = defineComponent({
  setup() {
    const rpc: UseRRV3Rpc = useRRV3Rpc({ autoConnect: false });
    return { rpc };
  },
  template: '<div />',
});

describe('useRRV3Rpc.unsubscribe', () => {
  it('does not reconnect just to unsubscribe when no port is open', async () => {
    const connect = chrome.runtime.connect as unknown as ReturnType<typeof vi.fn>;
    const wrapper = mount(Harness);
    const rpc = (wrapper.vm as unknown as { rpc: UseRRV3Rpc }).rpc;

    await expect(rpc.unsubscribe(null)).resolves.toBe(true);
    expect(connect).not.toHaveBeenCalled();
    expect(rpc.subscribedRunIds.value).toEqual([]);

    wrapper.unmount();
  });

  it('opens a new port after a disconnect', async () => {
    const connect = chrome.runtime.connect as unknown as ReturnType<typeof vi.fn>;
    const port = () => ({
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
      disconnect: vi.fn(),
    });
    const first = port();
    const second = port();
    connect.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const wrapper = mount(Harness);
    const { rpc } = wrapper.vm;
    await expect(rpc.connect()).resolves.toBe(true);
    first.onDisconnect.addListener.mock.calls[0][0]();
    expect(rpc.isReady.value).toBe(false);
    await expect(rpc.connect()).resolves.toBe(true);
    expect(second.onMessage.addListener).toHaveBeenCalledOnce();
    expect(rpc.isReady.value).toBe(true);
    wrapper.unmount();
  });
});
