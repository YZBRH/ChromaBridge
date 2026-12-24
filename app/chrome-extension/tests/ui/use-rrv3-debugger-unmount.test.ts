import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import {
  useRRV3Debugger,
  type UseRRV3Debugger,
} from '@/entrypoints/sidepanel/composables/useRRV3Debugger';
import type { UseRRV3Rpc } from '@/entrypoints/shared/composables/useRRV3Rpc';

const Harness = defineComponent({
  setup() {
    const listeners: Array<(event: unknown) => void> = [];
    const request = vi.fn().mockResolvedValue({
      ok: true,
      state: {
        runId: 'run-1',
        status: 'attached',
        execution: 'running',
        breakpoints: [],
      },
    });
    const rpc = {
      request,
      onEvent: vi.fn((listener: (event: unknown) => void) => {
        listeners.push(listener);
        return () => {};
      }),
    } as unknown as UseRRV3Rpc;
    const debuggerApi: UseRRV3Debugger = useRRV3Debugger({
      rpc,
      autoRefreshOnEvents: true,
    });
    return { debuggerApi, listeners };
  },
  template: '<div />',
});

describe('useRRV3Debugger', () => {
  it('does not issue an auto-refresh RPC after unmount', async () => {
    const wrapper = mount(Harness);
    const vm = wrapper.vm as unknown as {
      debuggerApi: UseRRV3Debugger;
      listeners: Array<(event: unknown) => void>;
    };

    await vm.debuggerApi.attach('run-1' as never);
    expect(vm.debuggerApi.isAttached.value).toBe(true);
    const callsAfterAttach = (vm.debuggerApi.rpc.request as unknown as ReturnType<typeof vi.fn>)
      .mock.calls.length;

    vm.listeners[0]({
      runId: 'run-1',
      type: 'run.paused',
      seq: 1,
      ts: Date.now(),
    });
    wrapper.unmount();
    await Promise.resolve();
    await Promise.resolve();

    expect(
      (vm.debuggerApi.rpc.request as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(callsAfterAttach);
  });

  it('ignores a refresh response arriving after unmount', async () => {
    const wrapper = mount(Harness);
    const { debuggerApi: api, listeners } = wrapper.vm;
    await api.attach('run-1' as never);
    const request = api.rpc.request as unknown as ReturnType<typeof vi.fn>;
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    request.mockClear().mockReturnValueOnce(pending);
    listeners[0]({ runId: 'run-1', type: 'run.paused' });
    await Promise.resolve();
    expect(request).toHaveBeenCalledOnce();
    wrapper.unmount();
    finish({ ok: true, state: { ...api.state.value, execution: 'paused' } });
    await pending;
    expect(api.state.value?.execution).toBe('running');
  });
});
