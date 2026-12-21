import { describe, expect, it, vi } from 'vitest';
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
