import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';

import { useFloatingDrag } from '@/entrypoints/sidepanel/composables/useFloatingDrag';
import { clampFloatingPosition } from '@/entrypoints/web-editor-v2/ui/floating-drag';

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

const Harness = defineComponent({
  setup() {
    const handle = ref<HTMLElement | null>(null);
    const target = ref<HTMLElement | null>(null);
    const drag = useFloatingDrag(handle, target, { clampMargin: 12 });
    return { handle, target, drag };
  },
  template: '<div><div ref="handle"></div><div ref="target"></div></div>',
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('clampFloatingPosition', () => {
  it('keeps the element inside the viewport margins', () => {
    expect(
      clampFloatingPosition({ left: -50, top: 999 }, { width: 40, height: 40 }, 12, {
        width: 300,
        height: 200,
      }),
    ).toEqual({ left: 12, top: 148 });
  });

  it('uses the margin even when the viewport is smaller than the element', () => {
    expect(
      clampFloatingPosition({ left: 5, top: 5 }, { width: 40, height: 40 }, 12, {
        width: 30,
        height: 30,
      }),
    ).toEqual({ left: 12, top: 12 });
  });
});

describe('useFloatingDrag', () => {
  it('clamps a saved position inside a small viewport without negative offsets', async () => {
    setViewport(30, 30);
    chrome.storage.local.get = vi
      .fn()
      .mockResolvedValue({ sidepanel_navigator_position: { left: 5, top: 5 } });

    const wrapper = mount(Harness);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const vm = wrapper.vm as unknown as {
      drag: {
        position: { value: { left: number; top: number } };
        positionStyle: { value: Record<string, string> };
      };
    };
    expect(vm.drag.position.value).toEqual({ left: 12, top: 12 });
    expect(vm.drag.positionStyle.value).toEqual({ left: '12px', top: '12px' });

    wrapper.unmount();
  });

  it('disconnects its dragging-state MutationObserver on unmount', async () => {
    setViewport(800, 600);
    chrome.storage.local.get = vi.fn().mockResolvedValue({});
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');

    const wrapper = mount(Harness);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(disconnect).not.toHaveBeenCalled();

    wrapper.unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it('does not register resize after unmount during storage read', async () => {
    let finish!: () => void;
    chrome.storage.local.get = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({});
      }),
    );
    const wrapper = mount(Harness);
    wrapper.unmount();
    const add = vi.spyOn(window, 'addEventListener');
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(add).not.toHaveBeenCalledWith('resize', expect.any(Function));
  });
});
