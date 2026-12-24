import { describe, expect, test } from '@jest/globals';
import { spawn, type ChildProcess } from 'node:child_process';
import type {
  BackgroundBrowserController,
  BackgroundBrowserOptions,
  BackgroundBrowserStartOptions,
  BackgroundBrowserStatus,
} from './background-browser';
import {
  BackgroundBrowserManager,
  MAX_BACKGROUND_INSTANCES,
  MAX_RETAINED_STATUSES,
  profileOwnershipKey,
  type BackgroundBrowserManagerOptions,
} from './background-browser-manager';

interface FakeController extends BackgroundBrowserController {
  readonly options: BackgroundBrowserOptions;
  readonly startCalls: Array<{ force?: boolean; options?: BackgroundBrowserStartOptions }>;
  readonly stopCalls: string[];
  failNextStart: boolean;
  triggerExit(reason?: string): void;
}

/**
 * Holds each ensureStarted call until released, recording the peak number of
 * launches that were in flight at once.
 */
class StartTracker {
  active = 0;
  max = 0;
  private gates: Array<() => void> = [];

  hold(): Promise<void> {
    this.active += 1;
    this.max = Math.max(this.max, this.active);
    return new Promise<void>((resolve) => {
      this.gates.push(() => {
        this.active -= 1;
        resolve();
      });
    });
  }

  releaseAll(): void {
    const gates = this.gates;
    this.gates = [];
    for (const release of gates) release();
  }

  get waiting(): number {
    return this.gates.length;
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Release queued launches until `pending` settles (bounded). */
async function drainStarts(tracker: StartTracker, pending: Promise<unknown>): Promise<void> {
  let settled = false;
  pending.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  while (!settled) {
    if (tracker.waiting > 0) tracker.releaseAll();
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function createFake(options: BackgroundBrowserOptions, tracker?: StartTracker): FakeController {
  let running = false;
  let starting = false;
  let startedAt: number | null = null;
  let lastError: string | null = null;

  const handle: FakeController = {
    options,
    startCalls: [],
    stopCalls: [],
    failNextStart: false,
    get enabled() {
      return options.enabled;
    },
    async ensureStarted(force, startOptions) {
      handle.startCalls.push({ force, options: startOptions });
      if (handle.failNextStart) {
        lastError = 'fake failure';
        return false;
      }
      if (running || starting) return true;
      starting = true;
      if (tracker) await tracker.hold();
      else await new Promise((resolve) => setImmediate(resolve));
      starting = false;
      running = true;
      startedAt = Date.now();
      return true;
    },
    markUsed() {
      // no-op
    },
    status(): BackgroundBrowserStatus {
      return {
        enabled: options.enabled,
        running,
        starting,
        mode: 'private',
        profileName: null,
        pid: running ? 1000 : null,
        devtoolsPort: null,
        browserPath: null,
        extensionPath: null,
        profileDir: `/tmp/chrome-mcp-plus/instances/${options.instanceId}`,
        headless: true,
        startedAt,
        lastUsedAt: null,
        lastError,
        instanceId: options.instanceId,
        alias: options.alias ?? '',
        profileRetained: options.retainProfile === true,
      };
    },
    async stop(reason = 'manual') {
      handle.stopCalls.push(reason);
      const wasActive = running || starting;
      running = false;
      starting = false;
      if (wasActive) options.onExit?.(options.instanceId as string, reason);
    },
    dispose() {
      const wasActive = running || starting;
      running = false;
      starting = false;
      if (wasActive) options.onExit?.(options.instanceId as string, 'shutdown');
    },
    triggerExit(reason = 'crash') {
      if (!running) return;
      running = false;
      starting = false;
      options.onExit?.(options.instanceId as string, reason);
    },
  };
  return handle;
}

interface Harness {
  manager: BackgroundBrowserManager;
  created: FakeController[];
}

function makeHarness(
  overrides: Partial<BackgroundBrowserManagerOptions> = {},
  onCreate?: (fake: FakeController, index: number) => void,
  makeFake: (options: BackgroundBrowserOptions) => FakeController = createFake,
): Harness {
  const created: FakeController[] = [];
  const manager = new BackgroundBrowserManager({
    enabled: true,
    bridgePort: 12307,
    token: 'test-token',
    hasBackgroundInstance: () => false,
    createController: (options) => {
      const fake = makeFake(options);
      onCreate?.(fake, created.length);
      created.push(fake);
      return fake;
    },
    // Keep test output quiet unless a test overrides it.
    log: () => {},
    ...overrides,
  });
  return { manager, created };
}

describe('BackgroundBrowserManager startMany', () => {
  test('starts N isolated instances with unique ids', async () => {
    const { manager, created } = makeHarness();
    const statuses = await manager.startMany(3);

    expect(statuses).toHaveLength(3);
    expect(created).toHaveLength(3);
    const ids = statuses.map((status) => status.instanceId);
    expect(new Set(ids).size).toBe(3);
    for (const status of statuses) expect(status.running).toBe(true);
    // Each controller was asked to start exactly once with force=true.
    for (const fake of created) {
      expect(fake.startCalls).toHaveLength(1);
      expect(fake.startCalls[0].force).toBe(true);
    }
  });

  test('rejects invalid counts and over-cap batches', async () => {
    const { manager } = makeHarness();
    await expect(manager.startMany(0)).rejects.toThrow(/between 1 and 8/);
    await expect(manager.startMany(MAX_BACKGROUND_INSTANCES + 1)).rejects.toThrow(
      /between 1 and 8/,
    );
    await expect(manager.startMany(1.5)).rejects.toThrow(/integer/);

    await manager.startMany(MAX_BACKGROUND_INSTANCES);
    await expect(manager.startMany(1)).rejects.toThrow(/max 8/);
  });

  test('count > 1 with a named profile suffixes each instance', async () => {
    const { manager, created } = makeHarness();
    await manager.startMany(2, { profile: 'work' });
    expect(created[0].startCalls[0].options?.profile).toBe('work-1');
    expect(created[1].startCalls[0].options?.profile).toBe('work-2');
  });

  test('a failed start rolls the whole batch back', async () => {
    const { manager, created } = makeHarness({}, (fake, index) => {
      if (index === 1) fake.failNextStart = true;
    });
    await expect(manager.startMany(2)).rejects.toThrow(/Instance 2\/2 failed/);

    expect(manager.statuses()).toEqual([]);
    expect(manager.hasRunning()).toBe(false);
    expect(created).toHaveLength(2);
    for (const fake of created) expect(fake.stopCalls).toContain('start_failed');
  });
});

describe('BackgroundBrowserManager parallel startup', () => {
  test('default concurrency is 2 and statuses keep request order', async () => {
    const tracker = new StartTracker();
    const { manager, created } = makeHarness({}, undefined, (options) =>
      createFake(options, tracker),
    );
    const pending = manager.startMany(3);
    await waitUntil(() => tracker.waiting === 2);
    expect(tracker.max).toBe(2);
    tracker.releaseAll();
    await waitUntil(() => tracker.waiting === 1);
    tracker.releaseAll();
    const statuses = await pending;

    expect(tracker.max).toBe(2);
    expect(statuses).toHaveLength(3);
    expect(statuses.map((status) => status.instanceId)).toEqual(
      created.map((fake) => fake.options.instanceId),
    );
    for (const status of statuses) expect(status.running).toBe(true);
  });

  test('startConcurrency is clamped to 1..4', async () => {
    const high = new StartTracker();
    const highHarness = makeHarness({ startConcurrency: 9 }, undefined, (options) =>
      createFake(options, high),
    );
    const highPending = highHarness.manager.startMany(5);
    await waitUntil(() => high.waiting === 4);
    expect(high.max).toBe(4);
    await drainStarts(high, highPending);
    await expect(highPending).resolves.toHaveLength(5);

    const low = new StartTracker();
    const lowHarness = makeHarness({ startConcurrency: 0 }, undefined, (options) =>
      createFake(options, low),
    );
    const lowPending = lowHarness.manager.startMany(2);
    await waitUntil(() => low.waiting === 1);
    expect(low.max).toBe(1);
    await drainStarts(low, lowPending);
    await expect(lowPending).resolves.toHaveLength(2);
  });

  test('CHROME_MCP_START_CONCURRENCY sets the pool size when no option is given', async () => {
    const previous = process.env.CHROME_MCP_START_CONCURRENCY;
    process.env.CHROME_MCP_START_CONCURRENCY = '1';
    try {
      const tracker = new StartTracker();
      const { manager } = makeHarness({}, undefined, (options) => createFake(options, tracker));
      const pending = manager.startMany(2);
      await waitUntil(() => tracker.waiting === 1);
      expect(tracker.max).toBe(1);
      await drainStarts(tracker, pending);
      await expect(pending).resolves.toHaveLength(2);
    } finally {
      if (previous === undefined) delete process.env.CHROME_MCP_START_CONCURRENCY;
      else process.env.CHROME_MCP_START_CONCURRENCY = previous;
    }
  });

  test('one failure rolls back every controller created in the batch', async () => {
    const tracker = new StartTracker();
    const { manager, created } = makeHarness(
      { startConcurrency: 2 },
      (fake, index) => {
        if (index === 1) fake.failNextStart = true;
      },
      (options) => createFake(options, tracker),
    );
    const pending = manager.startMany(3);
    pending.catch(() => undefined);
    await waitUntil(() => tracker.waiting === 1 && created[1].startCalls.length === 1);

    tracker.releaseAll();
    await expect(pending).rejects.toThrow(/Instance 2\/3 failed/);

    expect(created).toHaveLength(3);
    for (const fake of created) expect(fake.stopCalls).toContain('start_failed');
    // The third controller was registered but never launched; rollback still
    // stopped/disposed it, and no instance remains visible.
    expect(created[2].startCalls).toHaveLength(0);
    expect(manager.statuses()).toEqual([]);
  });
});

describe('BackgroundBrowserManager named profile protection', () => {
  test('rejects a name already used by a running instance', async () => {
    const { manager, created } = makeHarness();
    const [first] = await manager.startMany(1, { profile: 'work' });

    await expect(manager.startMany(1, { profile: 'work' })).rejects.toThrow(
      `Profile "work" is already in use by running instance ${first.instanceId}`,
    );
    // The rejection happens before any controller is created or launched.
    expect(created).toHaveLength(1);
  });

  test('rejects a -N suffixed name already in use', async () => {
    const { manager } = makeHarness();
    await manager.startMany(2, { profile: 'work' }); // work-1, work-2

    await expect(manager.startMany(1, { profile: 'work-1' })).rejects.toThrow(
      /Profile "work-1" is already in use by running instance/,
    );
  });

  test('rejects a concurrent duplicate start while the first is still starting', async () => {
    const tracker = new StartTracker();
    const { manager } = makeHarness({}, undefined, (options) => createFake(options, tracker));

    const first = manager.startMany(1, { profile: 'same' });
    await waitUntil(() => tracker.waiting === 1);
    await expect(manager.startMany(1, { profile: 'same' })).rejects.toThrow(
      /Profile "same" is already in use by running instance/,
    );

    tracker.releaseAll();
    await expect(first).resolves.toHaveLength(1);
  });
});

describe('BackgroundBrowserManager retention bounds', () => {
  test('20 retained start/stop cycles keep statuses within the cap', async () => {
    const { manager } = makeHarness();
    for (let cycle = 0; cycle < 20; cycle += 1) {
      await manager.startMany(1, { retainProfile: true });
      await manager.stopAll();
    }
    const statuses = manager.statuses();
    expect(statuses.length).toBeLessThanOrEqual(MAX_RETAINED_STATUSES);
    expect(statuses.every((status) => status.running === false)).toBe(true);
  });

  test('restarting the same named profile leaves one retained entry', async () => {
    const { manager } = makeHarness();
    await manager.startMany(1, { profile: 'work' });
    await manager.stopAll();
    await manager.startMany(1, { profile: 'work' });
    await manager.stopAll();

    const retained = manager.statuses();
    expect(retained).toHaveLength(1);
    expect(retained[0].profileName).toBe('work');
  });
});

describe('BackgroundBrowserManager two-phase dispose', () => {
  test('concurrent disposal shares cleanup and keeps starts blocked until it finishes', async () => {
    const { manager, created } = makeHarness();
    await manager.startMany(1);
    const gate = new StartTracker();
    let begins = 0;
    created[0].beginDispose = () => {
      begins++;
    };
    created[0].finishDispose = () => gate.hold();
    const first = manager.disposeAll();
    const second = manager.disposeAll();
    try {
      expect(begins).toBe(1);
      expect(gate.waiting).toBe(1);
      await expect(manager.startMany(1)).rejects.toThrow('disposing');
    } finally {
      gate.releaseAll();
      await Promise.all([first, second]);
    }
    await manager.startMany(1);
    expect(manager.hasRunning()).toBe(true);
    await manager.disposeAll();
  });

  function makeDisposeHarness(events: string[]): {
    manager: BackgroundBrowserManager;
    pids: number[];
  } {
    const pids: number[] = [];
    let nextPid = 900_000;
    const manager = new BackgroundBrowserManager({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      log: () => {},
      createController: (options) => {
        const pid = nextPid++;
        pids.push(pid);
        let running = false;
        return {
          enabled: true,
          async ensureStarted() {
            running = true;
            return true;
          },
          markUsed() {
            // no-op
          },
          status() {
            return {
              enabled: true,
              running,
              starting: false,
              mode: 'private' as const,
              profileName: null,
              pid: running ? pid : null,
              devtoolsPort: null,
              browserPath: null,
              extensionPath: null,
              profileDir: null,
              headless: true,
              startedAt: running ? Date.now() : null,
              lastUsedAt: null,
              lastError: null,
              instanceId: options.instanceId,
              alias: '',
              profileRetained: false,
            };
          },
          async stop() {
            running = false;
          },
          dispose() {
            running = false;
            events.push(`dispose:${pid}`);
          },
          beginDispose() {
            running = false;
            events.push(`begin:${pid}`);
            return { pid };
          },
          finishDispose() {
            events.push(`finish:${pid}`);
          },
        };
      },
    });
    return { manager, pids };
  }

  test('kills 4-8 instances with one shared deadline, well under 2s', async () => {
    const events: string[] = [];
    const { manager, pids } = makeDisposeHarness(events);
    await manager.startMany(6);
    const started = Date.now();
    await manager.disposeAll();
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(1500);
    expect(manager.statuses()).toEqual([]);
    for (const pid of pids) {
      expect(events).toContain(`begin:${pid}`);
      expect(events).toContain(`finish:${pid}`);
    }
    // Every begin happens before any finish (kill first, wait once).
    const firstFinish = events.findIndex((event) => event.startsWith('finish:'));
    const lastBegin = events.map((event) => event.startsWith('begin:')).lastIndexOf(true);
    expect(lastBegin).toBeLessThan(firstFinish);
  });
});

describe('BackgroundBrowserManager profile ownership keys', () => {
  test('case-insensitive on darwin/win32, case-sensitive elsewhere', async () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      expect(profileOwnershipKey('Work')).toBe(profileOwnershipKey('work'));
      expect(profileOwnershipKey('Work.')).toBe(profileOwnershipKey('work'));
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    }
    expect(profileOwnershipKey('Work')).not.toBe(profileOwnershipKey('work'));
  });

  test('darwin/win32 reject a case-variant of a running profile', async () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      const { manager } = makeHarness();
      await manager.startMany(1, { profile: 'Work' });
      await expect(manager.startMany(1, { profile: 'work' })).rejects.toThrow(/already in use/);
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    }
  });
});

describe('BackgroundBrowserManager legacy profile plumbing', () => {
  test('legacy dirs only reach single-instance controllers', async () => {
    const { manager, created } = makeHarness({
      legacyProfileDir: '/legacy/private',
      legacyRegularProfileDir: '/legacy/regular',
    });
    await manager.startMany(1);
    expect(created[0].options.legacyProfileDir).toBe('/legacy/private');
    expect(created[0].options.legacyRegularProfileDir).toBe('/legacy/regular');

    await manager.startMany(2);
    expect(created[1].options.legacyProfileDir).toBeUndefined();
    expect(created[1].options.legacyRegularProfileDir).toBeUndefined();
    expect(created[2].options.legacyProfileDir).toBeUndefined();
  });
});

describe('BackgroundBrowserManager selection and lifecycle', () => {
  test('default is the first running instance; stop(id) targets one only', async () => {
    const { manager, created } = makeHarness();
    const statuses = await manager.startMany(2);
    const [first, second] = statuses;

    expect(manager.status()?.instanceId).toBe(first.instanceId);

    await manager.stop(first.instanceId);
    expect(created[0].stopCalls).toContain('manual');
    const remaining = manager.statuses();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].instanceId).toBe(second.instanceId);
    expect(manager.status()?.instanceId).toBe(second.instanceId);
  });

  test('default stays the first request-order instance when the second finishes first', async () => {
    let createdCount = 0;
    const { manager } = makeHarness({}, undefined, (options) => {
      const fake = createFake(options);
      const index = createdCount++;
      if (index === 0) {
        const original = fake.ensureStarted.bind(fake);
        fake.ensureStarted = async (force, startOptions) => {
          await new Promise((resolve) => setTimeout(resolve, 25));
          return original(force, startOptions);
        };
      }
      return fake;
    });
    const statuses = await manager.startMany(2);
    expect(manager.status()?.instanceId).toBe(statuses[0].instanceId);
  });

  test('stop(id) throws for an unknown id but bare stop() stays a no-op', async () => {
    const { manager } = makeHarness();
    await manager.startMany(1);

    await expect(manager.stop('missing')).rejects.toThrow(
      'Background instance "missing" not found',
    );
    await manager.stopAll();
    // Legacy callers call stop() with no id when nothing is running.
    await expect(manager.stop()).resolves.toBeUndefined();
  });

  test('stopAll stops every temporary instance and clears statuses', async () => {
    const { manager, created } = makeHarness();
    await manager.startMany(3);
    await manager.stopAll();
    expect(manager.statuses()).toEqual([]);
    expect(manager.hasRunning()).toBe(false);
    for (const fake of created) expect(fake.stopCalls).toContain('manual');
  });

  test('retained profiles survive stopAll, temporary ones disappear', async () => {
    const { manager } = makeHarness();
    await manager.startMany(1, { retainProfile: true });
    await manager.startMany(1);

    expect(manager.statuses()).toHaveLength(2);
    await manager.stopAll();

    const remaining = manager.statuses();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].profileRetained).toBe(true);
    expect(remaining[0].running).toBe(false);
  });

  test('regular mode is temporary unless retention is explicit', async () => {
    const { manager } = makeHarness();
    await manager.startMany(1, { mode: 'regular', headless: true });
    await manager.stopAll();
    expect(manager.statuses()).toEqual([]);
  });

  test('regular mode with retainProfile survives stopAll', async () => {
    const { manager } = makeHarness();
    await manager.startMany(1, { mode: 'regular', headless: true, retainProfile: true });
    await manager.stopAll();
    const remaining = manager.statuses();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].profileRetained).toBe(true);
  });

  test('a crash prunes the temporary instance via onExit', async () => {
    const { manager, created } = makeHarness();
    await manager.startMany(1);
    expect(manager.statuses()).toHaveLength(1);

    created[0].triggerExit('crash');
    expect(manager.statuses()).toEqual([]);
    expect(manager.hasRunning()).toBe(false);
  });

  test('ensureOne reuses an existing instance', async () => {
    const { manager, created } = makeHarness();
    const first = await manager.ensureOne();
    const second = await manager.ensureOne();

    expect(second.instanceId).toBe(first.instanceId);
    expect(created).toHaveLength(1);
    expect(created[0].startCalls).toHaveLength(2);
  });

  test('findByInstanceId resolves controllers and rejects unknown ids', async () => {
    const { manager } = makeHarness();
    const [status] = await manager.startMany(1);
    expect(manager.findByInstanceId(status.instanceId!)).not.toBeNull();
    expect(manager.findByInstanceId('missing')).toBeNull();
  });

  test('disposeAll disposes every instance and clears state', async () => {
    const { manager, created } = makeHarness();
    await manager.startMany(2);
    await manager.disposeAll();
    expect(manager.statuses()).toEqual([]);
    expect(manager.hasRunning()).toBe(false);
    expect(created).toHaveLength(2);
  });

  test('stop reserves profile ownership and capacity until controller stop completes', async () => {
    let release: (() => void) | null = null;
    let stopEntered = false;
    const { manager } = makeHarness({}, (fake) => {
      const originalStop = fake.stop.bind(fake);
      fake.stop = async (reason = 'manual') => {
        stopEntered = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        await originalStop(reason);
      };
    });
    const [started] = await manager.startMany(1, { profile: 'work' });
    const id = started.instanceId as string;

    const stopping = manager.stop(id);
    expect(stopEntered).toBe(true);
    expect(manager.isStopping(id)).toBe(true);
    expect(manager.status(id)?.stopping).toBe(true);
    expect(manager.hasRunning()).toBe(true);

    // Same-named start must not double-start while the old instance is stopping.
    await expect(manager.startMany(1, { profile: 'work' })).rejects.toThrow(/already in use/);
    // Capacity is still reserved by the stopping instance.
    await expect(manager.startMany(MAX_BACKGROUND_INSTANCES)).rejects.toThrow(/max 8/);

    release!();
    await stopping;
    expect(manager.isStopping(id)).toBe(false);
    await expect(manager.startMany(1, { profile: 'work' })).resolves.toHaveLength(1);
  });
});

describe('BackgroundBrowserManager async disposal', () => {
  test('disposeAll reaps 8 real children asynchronously well under the previous deadline', async () => {
    const events: string[] = [];
    const children: ChildProcess[] = [];
    const manager = new BackgroundBrowserManager({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      log: () => {},
      createController: (options) => {
        let child: ChildProcess | null = null;
        let running = false;
        return {
          enabled: true,
          async ensureStarted() {
            child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
              stdio: 'ignore',
            });
            children.push(child);
            running = true;
            return true;
          },
          markUsed() {},
          status() {
            return {
              enabled: true,
              running,
              starting: false,
              mode: 'private' as const,
              profileName: null,
              pid: child?.pid ?? null,
              devtoolsPort: null,
              browserPath: null,
              extensionPath: null,
              profileDir: null,
              headless: true,
              startedAt: running ? Date.now() : null,
              lastUsedAt: null,
              lastError: null,
              instanceId: options.instanceId,
              alias: '',
              profileRetained: false,
            };
          },
          async stop() {
            running = false;
          },
          dispose() {
            running = false;
          },
          beginDispose() {
            running = false;
            try {
              child?.kill('SIGKILL');
            } catch {
              // ignore
            }
            events.push('begin');
            return { pid: child?.pid };
          },
          finishDispose() {
            events.push('finish');
          },
        };
      },
    });
    try {
      await manager.startMany(8);
      const started = Date.now();
      await manager.disposeAll();
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(800);
      expect(events.filter((event) => event === 'begin')).toHaveLength(8);
      expect(events.filter((event) => event === 'finish')).toHaveLength(8);
      expect(manager.statuses()).toEqual([]);
    } finally {
      for (const child of children) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
  });
});
