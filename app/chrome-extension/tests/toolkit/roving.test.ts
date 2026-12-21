import { describe, expect, it } from 'vitest';
import { handleRovingKeydown } from '@/common/toolkit/roving';

function group(): { container: HTMLElement; buttons: HTMLButtonElement[] } {
  const container = document.createElement('div');
  const buttons = ['规则', '预设', '拦截'].map((label) => {
    const button = document.createElement('button');
    button.textContent = label;
    container.appendChild(button);
    Object.defineProperty(button, 'offsetParent', { value: document.body, configurable: true });
    return button;
  });
  document.body.appendChild(container);
  container.addEventListener('keydown', handleRovingKeydown);
  return { container, buttons };
}

function press(container: HTMLElement, key: string): void {
  container.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

describe('roving segmented focus', () => {
  it('moves right/left with wrapping and jumps Home/End', () => {
    const { container, buttons } = group();
    buttons[0]!.focus();
    press(container, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[1]);
    press(container, 'ArrowLeft');
    expect(document.activeElement).toBe(buttons[0]);
    press(container, 'ArrowLeft');
    expect(document.activeElement).toBe(buttons[2]);
    press(container, 'Home');
    expect(document.activeElement).toBe(buttons[0]);
    press(container, 'End');
    expect(document.activeElement).toBe(buttons[2]);
  });

  it('starts at the first or last item when nothing is focused', () => {
    const { container, buttons } = group();
    (document.activeElement as HTMLElement)?.blur();
    press(container, 'ArrowLeft');
    expect(document.activeElement).toBe(buttons[2]);
    (document.activeElement as HTMLElement)?.blur();
    press(container, 'ArrowDown');
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('ignores unrelated keys', () => {
    const { container, buttons } = group();
    buttons[1]!.focus();
    press(container, 'a');
    expect(document.activeElement).toBe(buttons[1]);
  });
});
