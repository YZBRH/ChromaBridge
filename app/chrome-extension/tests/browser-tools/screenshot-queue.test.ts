import { describe, expect, it, vi } from 'vitest';

import { ScreenshotAbortError, SerialScreenshotQueue } from '../../utils/screenshot-queue';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('SerialScreenshotQueue', () => {
  it('runs operations for one key strictly in order', async () => {
    const queue = new SerialScreenshotQueue();
    const order: string[] = [];

    const first = queue.run('tab:1', async () => {
      order.push('first:start');
      await sleep(30);
      order.push('first:end');
      return 1;
    });
    const second = queue.run('tab:1', async () => {
      order.push('second:start');
      order.push('second:end');
      return 2;
    });

    expect(queue.pending('tab:1')).toBe(2);
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
    expect(queue.pending('tab:1')).toBe(0);
  });

  it('does not serialize different keys', async () => {
    const queue = new SerialScreenshotQueue();
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const order: string[] = [];

    const slow = queue.run('tab:1', async () => {
      await gate;
      order.push('slow');
    });
    const fast = queue.run('tab:2', async () => {
      order.push('fast');
    });

    await fast;
    expect(order).toEqual(['fast']);
    releaseFirst();
    await slow;
    expect(order).toEqual(['fast', 'slow']);
  });

  it('rejects queued work when its signal is aborted before it starts', async () => {
    const queue = new SerialScreenshotQueue();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));

    const running = queue
      .run('tab:1', async () => {
        await gate;
      })
      .catch((error) => error);
    await sleep(5);
    const controller = new AbortController();
    const queued = queue
      .run('tab:1', async () => 'should-not-run', {
        signal: controller.signal,
      })
      .catch((error) => error);
    const runSpy = vi.fn();
    controller.abort();

    expect(await queued).toBeInstanceOf(ScreenshotAbortError);
    expect(runSpy).not.toHaveBeenCalled();
    release();
    await running;
  });

  it('cancel() aborts every queued operation for a key but not the running one', async () => {
    const queue = new SerialScreenshotQueue();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ran: string[] = [];

    const running = queue
      .run('tab:1', async () => {
        await gate;
        ran.push('running');
      })
      .catch((error) => error);
    await sleep(5);
    const queued = queue
      .run('tab:1', async () => {
        ran.push('queued');
      })
      .catch((error) => error);

    queue.cancel('tab:1', 'test cancel');
    expect(await queued).toBeInstanceOf(ScreenshotAbortError);
    release();
    await running;
    expect(ran).toEqual(['running']);
  });

  it('times out an operation that never settles', async () => {
    const queue = new SerialScreenshotQueue();
    await expect(
      queue.run('tab:1', () => new Promise<never>(() => undefined), { timeoutMs: 25 }),
    ).rejects.toThrow(/timed out after 25ms/);
    expect(queue.pending('tab:1')).toBe(0);
  });

  it('keeps the chain usable after a failed operation', async () => {
    const queue = new SerialScreenshotQueue();
    await expect(queue.run('tab:1', async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    await expect(queue.run('tab:1', async () => 'next')).resolves.toBe('next');
  });
});
