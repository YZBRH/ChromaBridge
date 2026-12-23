import { afterEach, describe, expect, it, vi } from 'vitest';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

interface DebuggerMock {
  getTargets: ReturnType<typeof vi.fn>;
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  sendCommand: ReturnType<typeof vi.fn>;
}

function debuggerMock(): DebuggerMock {
  const dbg = chrome.debugger as unknown as DebuggerMock;
  dbg.getTargets = vi.fn().mockResolvedValue([]);
  dbg.attach = vi.fn().mockResolvedValue(undefined);
  dbg.detach = vi.fn().mockResolvedValue(undefined);
  dbg.sendCommand = vi.fn().mockResolvedValue({});
  return dbg;
}

afterEach(() => {
  // Remove global listeners registered during a test so manager instances
  // created with vi.resetModules() do not accumulate on the shared chrome mock.
  const detachAdd = chrome.debugger.onDetach.addListener as unknown as ReturnType<typeof vi.fn>;
  const detachRemove = chrome.debugger.onDetach.removeListener as unknown as ReturnType<
    typeof vi.fn
  >;
  for (const [listener] of detachAdd.mock.calls) detachRemove(listener);
  detachAdd.mockClear();
  const tabAdd = chrome.tabs.onRemoved.addListener as unknown as ReturnType<typeof vi.fn>;
  const tabRemove = chrome.tabs.onRemoved.removeListener as unknown as ReturnType<typeof vi.fn>;
  for (const [listener] of tabAdd.mock.calls) tabRemove(listener);
  tabAdd.mockClear();
});

describe('cdp session manager refcounting', () => {
  it('does not increment for a repeated attach from the same owner', async () => {
    const dbg = debuggerMock();
    await cdpSessionManager.attach(9101, 'owner-a');
    await cdpSessionManager.attach(9101, 'owner-a');
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    // One logical owner means one balanced detach fully releases the tab.
    await cdpSessionManager.detach(9101, 'owner-a');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });

  it('keeps the tab attached while another distinct owner still holds it', async () => {
    const dbg = debuggerMock();
    await cdpSessionManager.attach(9102, 'owner-a');
    await cdpSessionManager.attach(9102, 'owner-b');
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    await cdpSessionManager.detach(9102, 'owner-a');
    expect(dbg.detach).not.toHaveBeenCalled();
    await cdpSessionManager.detach(9102, 'owner-b');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });
});

describe('cdp session manager concurrency', () => {
  it('joins concurrent same-owner attaches and performs one attach', async () => {
    const dbg = debuggerMock();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    dbg.attach.mockImplementation(async () => {
      await gate;
    });

    const first = cdpSessionManager.attach(9301, 'owner-a');
    const second = cdpSessionManager.attach(9301, 'owner-a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dbg.attach).toHaveBeenCalledTimes(1);

    open();
    await Promise.all([first, second]);

    expect(dbg.attach).toHaveBeenCalledTimes(1);
    // Both calls share a single logical owner reference, so one detach frees it.
    await cdpSessionManager.detach(9301, 'owner-a');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent attaches from different owners', async () => {
    const dbg = debuggerMock();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    dbg.attach.mockImplementation(async () => {
      await gate;
    });

    const first = cdpSessionManager.attach(9302, 'owner-a');
    const second = cdpSessionManager.attach(9302, 'owner-b');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dbg.attach).toHaveBeenCalledTimes(1);

    open();
    await Promise.all([first, second]);

    // One physical attach, two logical owners.
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    await Promise.all([
      cdpSessionManager.detach(9302, 'owner-a'),
      cdpSessionManager.detach(9302, 'owner-b'),
    ]);
    // Detaches are serialized; only the last owner physically detaches.
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });
});

describe('cdp session manager detach handling', () => {
  it('registers one onDetach listener and clears session state when it fires', async () => {
    vi.resetModules();
    const { cdpSessionManager: manager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();

    const addListener = chrome.debugger.onDetach.addListener as unknown as ReturnType<typeof vi.fn>;
    expect(addListener).toHaveBeenCalledTimes(1);
    const listener = addListener.mock.calls[0][0] as (source: chrome.debugger.Debuggee) => void;

    await manager.attach(9201, 'owner-a');
    listener({ tabId: 9201 });

    // State was already cleared by the detach event, so releasing the owner
    // must not call chrome.debugger.detach again.
    await manager.detach(9201, 'owner-a');
    expect(dbg.detach).not.toHaveBeenCalled();
  });

  it('re-attaches once and retries when a command reports the tab is not attached', async () => {
    vi.resetModules();
    const { cdpSessionManager: manager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();

    await manager.attach(9202, 'owner-a');
    dbg.sendCommand
      .mockRejectedValueOnce(new Error('Debugger is not attached to the tab with id: 9202'))
      .mockResolvedValueOnce({ ok: true });

    const result = await manager.sendCommand(9202, 'Runtime.evaluate', {});

    expect(result).toEqual({ ok: true });
    expect(dbg.attach).toHaveBeenCalledTimes(2);
    expect(dbg.sendCommand).toHaveBeenCalledTimes(2);
    // The recovered session is kept attached; the owner can detach normally.
    expect(dbg.detach).not.toHaveBeenCalled();
  });

  it('does not retry a command that failed for another reason', async () => {
    vi.resetModules();
    const { cdpSessionManager: manager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();

    await manager.attach(9203, 'owner-a');
    dbg.sendCommand.mockRejectedValueOnce(new Error('boom'));

    await expect(manager.sendCommand(9203, 'Runtime.evaluate', {})).rejects.toThrow('boom');
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    expect(dbg.sendCommand).toHaveBeenCalledTimes(1);
  });
});

describe('cdp session manager command deadlines', () => {
  it('rejects a never-settling command, clears state and detaches the tab', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const manager = new CDPSessionManager({ commandTimeoutMs: 20 });

    await manager.attach(9401, 'owner-a');
    dbg.sendCommand.mockImplementation(() => new Promise(() => undefined));

    const started = Date.now();
    await expect(manager.sendCommand(9401, 'Network.enable', {})).rejects.toMatchObject({
      name: 'CDPCommandTimeoutError',
    });
    // The deadline — not an unbounded wait — ended the call.
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(dbg.detach).toHaveBeenCalledTimes(1);

    // Session state was cleared, so releasing the owner is a no-op.
    await manager.detach(9401, 'owner-a');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });

  it('uses the configured deadline for the fallback (temporary session) path', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const manager = new CDPSessionManager({ commandTimeoutMs: 20 });

    // No pre-existing session: sendCommand attaches temporarily.
    dbg.sendCommand.mockImplementation(() => new Promise(() => undefined));

    await expect(manager.sendCommand(9402, 'Page.captureScreenshot', {})).rejects.toMatchObject({
      name: 'CDPCommandTimeoutError',
    });
    expect(dbg.attach).toHaveBeenCalledTimes(1);
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });

  it('retries once after re-attach when Chrome reports "Detached while handling command"', async () => {
    vi.resetModules();
    const { cdpSessionManager: manager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();

    await manager.attach(9204, 'owner-a');
    dbg.sendCommand
      .mockRejectedValueOnce(new Error('Detached while handling command'))
      .mockResolvedValueOnce({ ok: true });

    const result = await manager.sendCommand(9204, 'Runtime.evaluate', {});

    expect(result).toEqual({ ok: true });
    expect(dbg.attach).toHaveBeenCalledTimes(2);
    expect(dbg.sendCommand).toHaveBeenCalledTimes(2);
    expect(dbg.detach).not.toHaveBeenCalled();
  });

  it('does not retry a third time when the retried command also detaches', async () => {
    vi.resetModules();
    const { cdpSessionManager: manager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();

    await manager.attach(9205, 'owner-a');
    dbg.sendCommand
      .mockRejectedValueOnce(new Error('Detached while handling command'))
      .mockRejectedValueOnce(new Error('Detached while handling command'));

    await expect(manager.sendCommand(9205, 'Runtime.evaluate', {})).rejects.toThrow(
      /Detached while handling command/,
    );
    expect(dbg.sendCommand).toHaveBeenCalledTimes(2);
    expect(dbg.attach).toHaveBeenCalledTimes(2);
  });
});

describe('cdp session manager pause protection and per-call timeouts', () => {
  it('honours a per-call timeout override over the manager default', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const manager = new CDPSessionManager({ commandTimeoutMs: 500 });
    await manager.attach(9501, 'owner-a');
    dbg.sendCommand.mockImplementation(() => new Promise(() => undefined));

    const started = Date.now();
    await expect(
      manager.sendCommand(9501, 'Runtime.evaluate', {}, { timeoutMs: 15 }),
    ).rejects.toMatchObject({ name: 'CDPCommandTimeoutError', timeoutMs: 15 });
    expect(Date.now() - started).toBeLessThan(300);
    // Not paused: a generic timeout still detaches to avoid a wedged command.
    expect(dbg.detach).toHaveBeenCalledTimes(1);
  });

  it('keeps a paused session attached across generic command timeouts and exposes pause state', async () => {
    vi.resetModules();
    const { CDPSessionManager, CDPPagePausedError } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const release = vi.fn();
    const acquire = vi.fn(() => release);
    const manager = new CDPSessionManager({
      commandTimeoutMs: 20,
      pauseTtlMs: 5000,
      acquireKeepalive: acquire,
    });
    await manager.attach(9502, 'owner-a');
    manager.markPaused(9502, { reason: 'breakpoint', snapshot: { reason: 'breakpoint' } });

    expect(manager.isPaused(9502)).toBe(true);
    expect(manager.getPausedTabIds()).toEqual([9502]);
    expect(manager.getPauseInfo(9502)).toMatchObject({
      tabId: 9502,
      reason: 'breakpoint',
      snapshot: { reason: 'breakpoint' },
    });
    expect(acquire).toHaveBeenCalledWith('debugger-pause:9502');
    expect(() => manager.assertNotPaused(9502, 'chrome_javascript')).toThrow(CDPPagePausedError);
    expect(() => manager.assertNotPaused(9502, 'chrome_javascript')).toThrow(
      /页面已暂停，请先 resume/,
    );

    dbg.sendCommand.mockImplementationOnce(() => new Promise(() => undefined));
    await expect(
      manager.sendCommand(9502, 'Runtime.evaluate', {}, { timeoutMs: 15 }),
    ).rejects.toMatchObject({ name: 'CDPCommandTimeoutError' });
    // Paused: no detach, no state drop.
    expect(dbg.detach).not.toHaveBeenCalled();
    expect(manager.hasOwner(9502, 'owner-a')).toBe(true);

    dbg.sendCommand.mockResolvedValueOnce({ ok: true });
    await expect(manager.sendCommand(9502, 'Debugger.evaluateOnCallFrame', {})).resolves.toEqual({
      ok: true,
    });
    expect(dbg.attach).toHaveBeenCalledTimes(1);

    manager.markResumed(9502);
    expect(manager.isPaused(9502)).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('auto-resumes on pause TTL without detaching the session', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const release = vi.fn();
    const manager = new CDPSessionManager({
      commandTimeoutMs: 2000,
      pauseTtlMs: 15,
      acquireKeepalive: () => release,
    });
    await manager.attach(9503, 'owner-a');
    manager.markPaused(9503, { reason: 'other' });
    dbg.sendCommand.mockResolvedValue({});

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(dbg.sendCommand).toHaveBeenCalledWith({ tabId: 9503 }, 'Debugger.resume', undefined);
    expect(manager.isPaused(9503)).toBe(false);
    expect(release).toHaveBeenCalled();
    expect(dbg.detach).not.toHaveBeenCalled();
    expect(manager.hasOwner(9503, 'owner-a')).toBe(true);
  });

  it('clears pause state and notifies listeners on external detach and tab close', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const acquire = vi.fn(() => vi.fn());
    const manager = new CDPSessionManager({ acquireKeepalive: acquire });
    const cleared: Array<[number, string]> = [];
    manager.onSessionCleared((tabId, reason) => cleared.push([tabId, reason]));

    const detachAdd = chrome.debugger.onDetach.addListener as unknown as ReturnType<typeof vi.fn>;
    const detachListener = detachAdd.mock.calls.at(-1)?.[0] as (source: { tabId: number }) => void;
    await manager.attach(9504, 'owner-a');
    manager.markPaused(9504);
    detachListener({ tabId: 9504 });
    expect(manager.isPaused(9504)).toBe(false);
    expect(cleared).toContainEqual([9504, 'detach']);

    const tabAdd = chrome.tabs.onRemoved.addListener as unknown as ReturnType<typeof vi.fn>;
    const tabListener = tabAdd.mock.calls.at(-1)?.[0] as (tabId: number) => void;
    dbg.detach.mockClear();
    await manager.attach(9505, 'owner-a');
    manager.markPaused(9505);
    tabListener(9505);
    expect(manager.isPaused(9505)).toBe(false);
    expect(manager.hasOwner(9505, 'owner-a')).toBe(false);
    expect(cleared).toContainEqual([9505, 'tab_closed']);
    expect(dbg.detach).not.toHaveBeenCalled();
  });
});

describe('cdp session manager ownership safety', () => {
  it('ignores non-owner and repeated detaches without releasing other owners', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const manager = new CDPSessionManager();

    await manager.attach(9601, 'owner-a');
    await manager.attach(9601, 'owner-b');
    await manager.detach(9601, 'owner-x');
    await manager.detach(9601, 'owner-x');
    expect(dbg.detach).not.toHaveBeenCalled();
    expect(manager.hasOwner(9601, 'owner-a')).toBe(true);
    expect(manager.hasOwner(9601, 'owner-b')).toBe(true);

    await manager.detach(9601, 'owner-a');
    await manager.detach(9601, 'owner-a');
    expect(dbg.detach).not.toHaveBeenCalled();
    expect(manager.hasOwner(9601, 'owner-b')).toBe(true);

    await manager.detach(9601, 'owner-b');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
    await manager.detach(9601, 'owner-b');
    expect(dbg.detach).toHaveBeenCalledTimes(1);
    manager.dispose();
  });
});

describe('cdp session manager pause TTL races and cleanup', () => {
  it('refreshes pause identity and does not clear a newer pause after TTL resume resolves', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    const dbg = debuggerMock();
    const release = vi.fn();
    const manager = new CDPSessionManager({
      pauseTtlMs: 20,
      acquireKeepalive: () => release,
    });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000);
    await manager.attach(9602, 'owner-a');
    manager.markPaused(9602, { reason: 'first', snapshot: { v: 1 } });
    expect(manager.getPauseInfo(9602)).toMatchObject({ pausedAt: 1000, ttlMs: 20 });

    let resolveResume!: (value: unknown) => void;
    dbg.sendCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(dbg.sendCommand).toHaveBeenCalledWith({ tabId: 9602 }, 'Debugger.resume', undefined);

    const ended = vi.fn();
    manager.onPauseEnded(ended);
    manager.setPauseTtlMs(5000);
    nowSpy.mockReturnValue(2000);
    manager.markPaused(9602, { reason: 'second', snapshot: { v: 2 } });
    expect(manager.getPauseInfo(9602)).toMatchObject({
      pausedAt: 2000,
      ttlMs: 5000,
      reason: 'second',
      snapshot: { v: 2 },
    });

    resolveResume({});
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(manager.isPaused(9602)).toBe(true);
    expect(manager.getPauseInfo(9602)?.snapshot).toEqual({ v: 2 });
    expect(ended).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    manager.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    nowSpy.mockRestore();
  });

  it('resetForTests clears pause state, timers, keepalive and global listeners', async () => {
    vi.resetModules();
    const { CDPSessionManager } = await import('@/utils/cdp-session-manager');
    debuggerMock();
    const detachAdd = chrome.debugger.onDetach.addListener as unknown as ReturnType<typeof vi.fn>;
    const detachRemove = chrome.debugger.onDetach.removeListener as unknown as ReturnType<
      typeof vi.fn
    >;
    const tabAdd = chrome.tabs.onRemoved.addListener as unknown as ReturnType<typeof vi.fn>;
    const tabRemove = chrome.tabs.onRemoved.removeListener as unknown as ReturnType<typeof vi.fn>;
    // The module-level singleton registers its own listeners on import; the
    // fresh instance used here adds exactly one more of each.
    const detachBaseline = detachAdd.mock.calls.length;
    const tabBaseline = tabAdd.mock.calls.length;
    const release = vi.fn();
    const manager = new CDPSessionManager({
      pauseTtlMs: 5000,
      acquireKeepalive: () => release,
    });

    await manager.attach(9603, 'owner-a');
    manager.markPaused(9603, { reason: 'breakpoint' });
    expect(detachAdd).toHaveBeenCalledTimes(detachBaseline + 1);
    expect(tabAdd).toHaveBeenCalledTimes(tabBaseline + 1);

    manager.resetForTests();
    expect(manager.isPaused(9603)).toBe(false);
    expect(manager.hasOwner(9603, 'owner-a')).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(detachRemove).toHaveBeenCalledTimes(1);
    expect(tabRemove).toHaveBeenCalledTimes(1);

    await manager.attach(9604, 'owner-a');
    expect(detachAdd).toHaveBeenCalledTimes(detachBaseline + 2);
    expect(tabAdd).toHaveBeenCalledTimes(tabBaseline + 2);
    manager.dispose();
  });
});
