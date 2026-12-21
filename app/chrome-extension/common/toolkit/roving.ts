/**
 * Roving focus for button groups that behave like tabs/segments.
 * Attach to the container; Arrow/Home/End move focus between enabled buttons.
 */
export function handleRovingKeydown(event: KeyboardEvent): void {
  const key = event.key;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
    return;
  }
  const container = event.currentTarget as HTMLElement | null;
  if (!container) return;
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button:not([disabled])'),
  ).filter((button) => button.offsetParent !== null);
  if (!buttons.length) return;
  event.preventDefault();
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  let next = 0;
  if (key === 'Home') next = 0;
  else if (key === 'End') next = buttons.length - 1;
  else if (current < 0) next = key === 'ArrowLeft' || key === 'ArrowUp' ? buttons.length - 1 : 0;
  else if (key === 'ArrowRight' || key === 'ArrowDown')
    next = (current + 1 + buttons.length) % buttons.length;
  else next = (current - 1 + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
