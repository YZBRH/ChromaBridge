import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_KEEPALIVE_PING_INTERVAL_MS } from '@/common/rr-v3-keepalive-protocol';

interface MockPort {
  onMessage: { addListener: (listener: (message: unknown) => void) => void };
  onDisconnect: { addListener: (listener: () => void) => void };
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emitDisconnect: () => void;
}

function createPort(): MockPort {
  const messageListeners: Array<(message: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  return {
    onMessage: { addListener: (listener) => messageListeners.push(listener) },
    onDisconnect: { addListener: (listener) => disconnectListeners.push(listener) },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    emitDisconnect: () => disconnectListeners.forEach((listener) => listener()),
  };
}

describe('rr-keepalive reconnection', () => {
  let ports: MockPort[];
  let runtimeListener: ((message: unknown, sender: unknown, sendResponse: unknown) => void) | null;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let debugSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    ports = [];
    runtimeListener = null;
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    vi.stubGlobal('chrome', {
      runtime: {
        connect: vi.fn(() => {
          const port = createPort();
          ports.push(port);
          return port;
        }),
        onMessage: {
          addListener: vi.fn(
            (
              listener: (message: unknown, sender: unknown, sendResponse: unknown) => void,
            ): void => {
              runtimeListener = listener;
            },
          ),
        },
      },
    });
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
    logSpy.mockRestore();
    debugSpy.mockRestore();
  });

  it('ignores a late disconnect from a replaced port', async () => {
    const { initKeepalive, isKeepaliveActive } =
      await import('@/entrypoints/offscreen/rr-keepalive');
    initKeepalive();
    expect(ports).toHaveLength(1);
    const first = ports[0];

    runtimeListener?.({ type: 'rr_v3_keepalive.control', command: 'start' }, {}, vi.fn());
    expect(isKeepaliveActive()).toBe(true);
    expect(first.postMessage).toHaveBeenCalledTimes(1);

    // A failed ping drops the first port and schedules a reconnect.
    first.postMessage.mockImplementationOnce(() => {
      throw new Error('port closed');
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_KEEPALIVE_PING_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ports).toHaveLength(2);
    const second = ports[1];

    // The old port's disconnect event arrives after the new port is active.
    first.emitDisconnect();

    second.postMessage.mockClear();
    await vi.advanceTimersByTimeAsync(DEFAULT_KEEPALIVE_PING_INTERVAL_MS);
    expect(second.postMessage).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(2);
    expect(isKeepaliveActive()).toBe(true);
  });

  it('stops pinging and does not reconnect after a stop command', async () => {
    const { initKeepalive, isKeepaliveActive } =
      await import('@/entrypoints/offscreen/rr-keepalive');
    initKeepalive();
    const port = ports[0];

    runtimeListener?.({ type: 'rr_v3_keepalive.control', command: 'start' }, {}, vi.fn());
    runtimeListener?.({ type: 'rr_v3_keepalive.control', command: 'stop' }, {}, vi.fn());
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    port.emitDisconnect();

    port.postMessage.mockClear();
    await vi.advanceTimersByTimeAsync(DEFAULT_KEEPALIVE_PING_INTERVAL_MS * 3);
    expect(port.postMessage).not.toHaveBeenCalled();
    expect(ports).toHaveLength(1);
    expect(isKeepaliveActive()).toBe(false);
  });
});
