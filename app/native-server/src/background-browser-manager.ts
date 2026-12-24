/**
 * Background browser manager.
 *
 * Owns N independent BackgroundBrowser controllers so callers can open several
 * isolated browsers at once. Each instance has a stable id, its own profile
 * directory, and its own process. Instances are temporary by default: their
 * profile directory is deleted when they stop, crash, idle out, or the bridge
 * shuts down. Retained (named or `retainProfile: true`) profiles survive.
 */
import { randomUUID } from 'node:crypto';
import { resolve as resolvePath } from 'node:path';
import {
  BackgroundBrowser,
  normalizeProfileName,
  type BackgroundBrowserController,
  type BackgroundBrowserOptions,
  type BackgroundBrowserStartOptions,
  type BackgroundBrowserStatus,
  type ManagedBackgroundBrowserStatus,
} from './background-browser';

const LOG_PREFIX = '[BackgroundBrowserManager]';

/** Hard cap on concurrently managed instances. */
export const MAX_BACKGROUND_INSTANCES = 8;

/**
 * Bound on retained (stopped, on-disk) status snapshots. Retained profiles are
 * intentionally kept on disk, but their metadata entries must not grow without
 * limit across repeated start/stop cycles.
 */
export const MAX_RETAINED_STATUSES = 16;

/**
 * Key used to compare profile ownership. On Windows and macOS the filesystem
 * is case-insensitive, and Windows strips trailing dots/spaces, so "Work",
 * "work" and "Work." must all collide there; on Linux names stay distinct.
 * Exported so tests can exercise the platform-aware behavior.
 */
export function profileOwnershipKey(name: string): string {
  const platform = process.platform;
  let key = name.trim();
  if (platform === 'win32' || platform === 'darwin') {
    // Trailing dots/spaces are ignored by these filesystems.
    key = key.replace(/[. ]+$/, '');
    return key.toLowerCase();
  }
  return key;
}

/** Process liveness probe used by the shared dispose deadline. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Non-blocking sleep so child exit events can be reaped during disposal. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** Default worker-pool size when starting several instances at once. */
const DEFAULT_START_CONCURRENCY = 2;
/** Upper bound for the startup worker pool (launching more thrashes the OS). */
const MAX_START_CONCURRENCY = 4;

/**
 * Resolve the startup concurrency: explicit option first, then
 * CHROME_MCP_START_CONCURRENCY, clamped to 1..4.
 */
function resolveStartConcurrency(explicit?: number): number {
  const raw =
    explicit !== undefined && Number.isFinite(explicit)
      ? Math.floor(explicit)
      : Number.parseInt(process.env.CHROME_MCP_START_CONCURRENCY ?? '', 10);
  if (!Number.isFinite(raw)) return DEFAULT_START_CONCURRENCY;
  return Math.min(MAX_START_CONCURRENCY, Math.max(1, raw));
}

export interface BackgroundBrowserManagerOptions extends Omit<
  BackgroundBrowserOptions,
  'instanceId' | 'retainProfile' | 'profileDir'
> {
  /**
   * Factory used to create each controller. Defaults to `new BackgroundBrowser`.
   * Injectable so tests (and embedders) can supply fakes.
   */
  createController?: (options: BackgroundBrowserOptions) => BackgroundBrowserController;
  /**
   * How many instances of a single startMany batch may launch at once
   * (default 2, clamped 1..4). Overridden by CHROME_MCP_START_CONCURRENCY when
   * omitted.
   */
  startConcurrency?: number;
}

interface ManagedInstance {
  id: string;
  controller: BackgroundBrowserController;
  /** Intended retention (named profiles are always retained). */
  retainProfile: boolean;
  /** Named profile actually assigned to this instance, if any. */
  profileName: string | null;
  /** True from registration until this batch's ensureStarted settles. */
  pendingStart: boolean;
  /** True from stop() entry until the controller finishes its bounded stop. */
  stopping: boolean;
  /** Shared stop() promise for idempotent concurrent stops. */
  stopPromise: Promise<void> | null;
  createdAt: number;
  lastUsedAt: number;
}

export class BackgroundBrowserManager {
  private readonly base: Omit<
    BackgroundBrowserManagerOptions,
    'createController' | 'startConcurrency'
  >;
  private readonly createController: (
    options: BackgroundBrowserOptions,
  ) => BackgroundBrowserController;
  private readonly log: (message: string) => void;
  private readonly startConcurrency: number;
  private readonly instances = new Map<string, ManagedInstance>();
  private disposing: Promise<void> | null = null;

  constructor(base: BackgroundBrowserManagerOptions) {
    const { createController, startConcurrency, ...rest } = base;
    this.base = rest;
    this.log = rest.log ?? ((message) => console.log(message));
    this.createController = createController ?? ((options) => new BackgroundBrowser(options));
    this.startConcurrency = resolveStartConcurrency(startConcurrency);
  }

  get enabled(): boolean {
    return this.base.enabled;
  }

  /** True when at least one instance is starting, running, or still stopping. */
  hasRunning(): boolean {
    for (const instance of this.instances.values()) {
      const status = instance.controller.status();
      if (instance.stopping || status.running || status.starting || status.stopping) return true;
    }
    return false;
  }

  /**
   * Start `count` fresh isolated instances with a bounded worker pool
   * (`startConcurrency`, default 2). Returns one status per instance in request
   * (index) order. On any failure the whole batch is rolled back (stopped,
   * disposed, temporary profiles removed) and the error is rethrown.
   */
  async startMany(
    count: number,
    startOptions: BackgroundBrowserStartOptions = {},
  ): Promise<BackgroundBrowserStatus[]> {
    if (!Number.isInteger(count) || count < 1 || count > MAX_BACKGROUND_INSTANCES) {
      throw new Error(
        `Instance count must be an integer between 1 and ${MAX_BACKGROUND_INSTANCES}.`,
      );
    }
    if (!this.base.enabled) {
      throw new Error('Background browser is disabled.');
    }
    if (this.disposing) {
      throw new Error('Background browser manager is disposing.');
    }
    if (count > 1 && startOptions.profile !== undefined && startOptions.profile !== null) {
      const baseName = normalizeProfileName(startOptions.profile);
      if (baseName && `${baseName}-${count}`.length > 32) {
        throw new Error(
          `Profile name "${baseName}" is too long for ${count} instances; ` +
            'use a shorter name (max 32 chars including the -N suffix).',
        );
      }
    }
    const running = this.runningCount();
    if (running + count > MAX_BACKGROUND_INSTANCES) {
      throw new Error(
        `Cannot start ${count} more instance(s): ${running} already active ` +
          `(max ${MAX_BACKGROUND_INSTANCES}).`,
      );
    }
    this.assertProfilesAvailable(startOptions, count);

    const created: ManagedInstance[] = [];
    const statuses: Array<BackgroundBrowserStatus | undefined> = new Array(count);
    // All instances in one batch share the same use timestamp, so the default
    // tie-breaker stays deterministic (request order) regardless of which
    // background browser finishes launching first.
    const batchUsedAt = Date.now();
    interface StartFailure {
      index: number;
      error: unknown;
    }
    let failure: StartFailure | null = null;

    // Register every controller before any async launch so profile names are
    // reserved atomically and a concurrent startMany sees them as active.
    for (let index = 0; index < count; index += 1) {
      const instance = this.createInstance(startOptions, index, count);
      instance.pendingStart = true;
      this.instances.set(instance.id, instance);
      created.push(instance);
    }

    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (failure) return;
        const index = nextIndex++;
        if (index >= count) return;
        const instance = created[index];
        const perInstanceOptions: BackgroundBrowserStartOptions = { ...startOptions };
        if (instance.profileName) perInstanceOptions.profile = instance.profileName;
        else delete perInstanceOptions.profile;
        try {
          const ok = await instance.controller.ensureStarted(true, perInstanceOptions);
          if (!ok) {
            const status = instance.controller.status();
            throw new Error(
              `Instance ${index + 1}/${count} failed to start: ${
                status.lastError ?? 'unknown error'
              }`,
            );
          }
          instance.lastUsedAt = batchUsedAt;
          statuses[index] = this.toStatus(instance);
        } catch (error) {
          // Keep the lowest-index failure as the reported one for determinism.
          const existing = failure as StartFailure | null;
          if (!existing || index < existing.index) {
            failure = { index, error };
          }
          return;
        } finally {
          instance.pendingStart = false;
        }
      }
    };

    try {
      const workers = Math.min(this.startConcurrency, count);
      await Promise.all(Array.from({ length: workers }, () => worker()));
      const captured = failure as StartFailure | null;
      if (captured) throw captured.error;
      return statuses as BackgroundBrowserStatus[];
    } catch (error) {
      await this.rollback(created);
      throw error;
    }
  }

  /**
   * Ensure exactly one instance is running and return it. Reuses the default
   * (most recently used) running instance when one exists.
   */
  async ensureOne(
    startOptions: BackgroundBrowserStartOptions = {},
  ): Promise<BackgroundBrowserStatus> {
    if (!this.base.enabled) {
      throw new Error('Background browser is disabled.');
    }
    if (this.disposing) {
      throw new Error('Background browser manager is disposing.');
    }
    const existing = this.defaultInstance();
    if (existing) {
      const ok = await existing.controller.ensureStarted(false, startOptions);
      if (ok) {
        existing.lastUsedAt = Date.now();
        existing.controller.markUsed();
        return this.toStatus(existing);
      }
      // Failed instance: drop it (temporary) before trying a fresh start.
      this.finalize(existing);
    }
    const [status] = await this.startMany(1, startOptions);
    return status;
  }

  /**
   * Stop one instance (default: the default running instance). An explicit
   * unknown id throws instead of silently succeeding; `stop()` with no id and
   * no default stays a no-op for legacy callers.
   */
  async stop(id?: string, reason = 'manual'): Promise<void> {
    const instance = id ? this.instances.get(id) : this.defaultInstance();
    if (!instance) {
      if (id) throw new Error(`Background instance "${id}" not found`);
      return;
    }
    await this.stopInstance(instance, reason);
  }

  /** Stop one instance idempotently while reserving its profile and capacity. */
  private stopInstance(instance: ManagedInstance, reason: string): Promise<void> {
    if (instance.stopPromise) return instance.stopPromise;
    instance.stopping = true;
    const promise = (async () => {
      try {
        await instance.controller.stop(reason);
        instance.stopping = false;
        this.finalize(instance);
      } catch (error) {
        instance.stopping = false;
        throw error;
      } finally {
        instance.stopPromise = null;
      }
    })();
    instance.stopPromise = promise;
    return promise;
  }

  /** Stop every instance; retained profiles are kept on disk. */
  async stopAll(reason = 'manual'): Promise<void> {
    const all = [...this.instances.values()];
    // Mark every instance stopping synchronously so a concurrent routed call or
    // same-profile start is rejected before any controller.stop await settles.
    for (const instance of all) instance.stopping = true;
    await Promise.all(
      all.map(async (instance) => {
        try {
          if (instance.stopPromise) {
            await instance.stopPromise;
            return;
          }
          instance.stopping = true;
          await this.stopInstance(instance, reason);
        } catch (error: any) {
          this.log(`${LOG_PREFIX} stopAll failed for ${instance.id}: ${error?.message || error}`);
        }
      }),
    );
    for (const instance of all) this.finalize(instance);
  }

  /** True while the given instance (or any instance when omitted) is stopping. */
  isStopping(id?: string): boolean {
    if (id) {
      const instance = this.findInstance(id);
      if (!instance) return false;
      return (
        instance.stopping ||
        instance.stopPromise !== null ||
        instance.controller.status().stopping === true
      );
    }
    for (const instance of this.instances.values()) {
      if (
        instance.stopping ||
        instance.stopPromise !== null ||
        instance.controller.status().stopping === true
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Stop and kill every instance, removing temporary profiles. Retained
   * profiles remain on disk.
   *
   * Controllers that implement the optional two-phase disposal are killed all
   * at once, then awaited with one shared deadline, so N instances cost one
   * wait instead of N sequential ones. The wait is asynchronous so child exit
   * events can be reaped instead of being starved by a busy loop.
   */
  disposeAll(): Promise<void> {
    if (this.disposing) return this.disposing;
    // Publish the shared promise before any synchronous controller callbacks.
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    this.disposing = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    }).finally(() => {
      this.disposing = null;
    });
    void this.disposeInstances().then(resolve, reject);
    return this.disposing;
  }

  private async disposeInstances(): Promise<void> {
    const instances = [...this.instances.values()];
    for (const instance of instances) instance.stopping = true;
    const twoPhase: Array<{
      controller: BackgroundBrowserController;
      pid?: number;
    }> = [];
    const legacy: BackgroundBrowserController[] = [];

    // Phase 1: kill everything up front.
    for (const instance of instances) {
      const controller = instance.controller;
      if (typeof controller.beginDispose === 'function') {
        try {
          const result = controller.beginDispose();
          const pid = result && typeof result.pid === 'number' ? result.pid : undefined;
          twoPhase.push({ controller, pid });
        } catch (error: any) {
          this.log(`${LOG_PREFIX} beginDispose failed: ${error?.message || error}`);
        }
      } else {
        legacy.push(controller);
      }
    }
    for (const controller of legacy) {
      try {
        controller.dispose();
      } catch (error: any) {
        this.log(`${LOG_PREFIX} dispose failed: ${error?.message || error}`);
      }
    }

    // Phase 2: one shared ~1s deadline for every known pid. setTimeout yields
    // to the event loop so SIGKILLed children are reaped and disappear early.
    const pids = twoPhase
      .map((entry) => entry.pid)
      .filter((pid): pid is number => typeof pid === 'number' && pid > 0);
    if (pids.length > 0) {
      const deadline = Date.now() + 1_000;
      while (Date.now() < deadline && pids.some((pid) => processAlive(pid))) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await delay(Math.min(20, remaining));
      }
    }
    await Promise.all(
      twoPhase.map(async (entry) => {
        try {
          await entry.controller.finishDispose?.();
        } catch (error: any) {
          this.log(`${LOG_PREFIX} finishDispose failed: ${error?.message || error}`);
        }
      }),
    );
    for (const instance of instances) {
      instance.stopping = false;
      instance.stopPromise = null;
    }
    this.instances.clear();
  }

  /**
   * Status of every live instance plus retained stopped instances. Temporary
   * stopped instances are omitted (their profile is gone).
   */
  statuses(): BackgroundBrowserStatus[] {
    const out: BackgroundBrowserStatus[] = [];
    for (const instance of this.instances.values()) {
      const status = this.toStatus(instance);
      if (
        !status.running &&
        !status.starting &&
        !status.stopping &&
        status.profileRetained !== true
      ) {
        continue;
      }
      out.push(status);
    }
    return out;
  }

  /** Status by id, or the default/first instance when id is omitted. */
  status(id?: string): BackgroundBrowserStatus | null {
    const instance = id ? this.instances.get(id) : (this.defaultInstance() ?? this.firstInstance());
    return instance ? this.toStatus(instance) : null;
  }

  /** Record use on one instance (default: the default running instance). */
  markUsed(id?: string): void {
    const instance = id ? this.instances.get(id) : this.defaultInstance();
    if (!instance) return;
    instance.lastUsedAt = Date.now();
    instance.controller.markUsed();
  }

  /** Resolve the managed record by instance id (including stopping instances). */
  private findInstance(id: string): ManagedInstance | null {
    const direct = this.instances.get(id);
    if (direct) return direct;
    for (const instance of this.instances.values()) {
      if (instance.controller.status().instanceId === id) return instance;
    }
    return null;
  }

  /** Resolve a controller by its stable instance id. */
  findByInstanceId(id: string): BackgroundBrowserController | null {
    return this.findInstance(id)?.controller ?? null;
  }

  // --- internals -----------------------------------------------------------

  /**
   * Reject a batch whose (possibly -N suffixed) profile names collide with a
   * live/pending instance or repeat inside the batch, before any launch.
   */
  private assertProfilesAvailable(
    startOptions: BackgroundBrowserStartOptions,
    count: number,
  ): void {
    const names = this.requestedProfileNames(startOptions, count);
    if (names.length === 0) return;
    const owners = this.activeProfileOwners();
    const seen = new Set<string>();
    for (const name of names) {
      const key = profileOwnershipKey(name);
      const owner = owners.get(key);
      if (owner) {
        throw new Error(`Profile "${name}" is already in use by running instance ${owner}.`);
      }
      if (seen.has(key)) {
        throw new Error(`Profile "${name}" is requested more than once in the same start batch.`);
      }
      seen.add(key);
    }
  }

  /** Profile names this batch would assign, matching createInstance suffixes. */
  private requestedProfileNames(
    startOptions: BackgroundBrowserStartOptions,
    count: number,
  ): string[] {
    const base = normalizeProfileName(startOptions.profile);
    if (!base) return [];
    const names: string[] = [];
    for (let index = 0; index < count; index += 1) {
      names.push(normalizeProfileName(count > 1 ? `${base}-${index + 1}` : base) as string);
    }
    return names;
  }

  /** Named profiles owned by running, starting, or batch-pending instances. */
  private activeProfileOwners(): Map<string, string> {
    const owners = new Map<string, string>();
    for (const instance of this.instances.values()) {
      if (!instance.profileName) continue;
      if (!this.isActiveOrPending(instance)) continue;
      owners.set(profileOwnershipKey(instance.profileName), instance.id);
    }
    return owners;
  }

  private isActiveOrPending(instance: ManagedInstance): boolean {
    if (instance.pendingStart) return true;
    if (instance.stopping || instance.stopPromise) return true;
    const status = instance.controller.status();
    return status.running || status.starting || status.stopping === true;
  }

  private createInstance(
    startOptions: BackgroundBrowserStartOptions,
    index: number,
    total: number,
  ): ManagedInstance {
    const id = randomUUID();
    const namedBase = normalizeProfileName(startOptions.profile);
    let profileName: string | null = null;
    if (namedBase) {
      profileName = total > 1 ? normalizeProfileName(`${namedBase}-${index + 1}`) : namedBase;
    }
    // Only an explicit named profile or retainProfile:true survives destruction.
    // mode:"regular" only controls visibility/headless; it no longer implies a
    // persistent profile, so temp instances are always removed unless retained.
    const retainProfile = startOptions.retainProfile === true || !!profileName;
    const alias =
      total > 1
        ? profileName
          ? `常规浏览器: ${profileName}`.slice(0, 40)
          : `后台浏览器 #${index + 1}`
        : undefined;

    const controller = this.createController({
      ...this.base,
      // Legacy explicit profile paths only make sense for a single managed
      // instance; a batch of N cannot share one directory (ignore + warn at
      // the CLI layer for count > 1).
      legacyProfileDir: total === 1 ? this.base.legacyProfileDir : undefined,
      legacyRegularProfileDir: total === 1 ? this.base.legacyRegularProfileDir : undefined,
      instanceId: id,
      retainProfile,
      alias,
      onExit: (instanceId, reason) => this.handleExit(instanceId, reason),
    });
    return {
      id,
      controller,
      retainProfile,
      profileName,
      pendingStart: false,
      stopping: false,
      stopPromise: null,
      createdAt: Date.now(),
      lastUsedAt: 0,
    };
  }

  private toStatus(instance: ManagedInstance): ManagedBackgroundBrowserStatus {
    const status = instance.controller.status();
    return {
      ...status,
      stopping: status.stopping === true || instance.stopping,
      instanceId: status.instanceId ?? instance.id,
      alias: status.alias ?? '',
      profileName: status.profileName ?? instance.profileName,
      profileRetained: status.profileRetained ?? (instance.retainProfile || !!instance.profileName),
    };
  }

  /** Default instance: the most recently used starting/running non-stopping one. */
  private defaultInstance(): ManagedInstance | null {
    let best: ManagedInstance | null = null;
    for (const instance of this.instances.values()) {
      if (instance.stopping || instance.stopPromise) continue;
      const status = instance.controller.status();
      if (status.stopping === true) continue;
      if (!status.running && !status.starting) continue;
      if (!best || instance.lastUsedAt > best.lastUsedAt) best = instance;
    }
    return best;
  }

  private firstInstance(): ManagedInstance | null {
    for (const instance of this.instances.values()) return instance;
    return null;
  }

  private runningCount(): number {
    let count = 0;
    for (const instance of this.instances.values()) {
      if (this.isActiveOrPending(instance)) count += 1;
    }
    return count;
  }

  /**
   * Drop a stopped temporary instance; keep retained snapshots.
   *
   * Retained profile directories stay on disk by design, but their metadata
   * entries are bounded: a re-stopped profile replaces its older stopped
   * entry, and at most MAX_RETAINED_STATUSES stopped retained entries are
   * kept (oldest by lastUsedAt pruned first).
   */
  private finalize(instance: ManagedInstance): void {
    // finalize can run twice (onExit during stop and the explicit call from
    // stop/stopAll); a detached instance must not delete its replacement.
    if (!this.instances.has(instance.id)) return;
    // Keep profile ownership and capacity reserved until stop completes.
    if (instance.stopping) return;
    const status = instance.controller.status();
    if (status.running || status.starting || status.stopping === true) return;
    if (status.profileRetained !== true) {
      this.instances.delete(instance.id);
      return;
    }
    this.dedupeRetained(instance, status);
    this.pruneRetained();
  }

  /** Collapse stopped retained entries that describe the same profile. */
  private dedupeRetained(instance: ManagedInstance, status: BackgroundBrowserStatus): void {
    const keys = this.retainedProfileKeys(instance, status);
    if (keys.size === 0) return;
    for (const [id, other] of this.instances) {
      if (id === instance.id) continue;
      const otherStatus = other.controller.status();
      if (otherStatus.running || otherStatus.starting || otherStatus.stopping === true) continue;
      if (otherStatus.profileRetained !== true) continue;
      const otherKeys = this.retainedProfileKeys(other, otherStatus);
      let same = false;
      for (const key of otherKeys) {
        if (keys.has(key)) {
          same = true;
          break;
        }
      }
      if (!same) continue;
      // Keep the most recently used of the two; drop the older stopped entry.
      if (other.lastUsedAt > instance.lastUsedAt) {
        this.instances.delete(instance.id);
        return;
      }
      this.instances.delete(id);
    }
  }

  /** Identity keys for a retained profile: its directory and/or its name. */
  private retainedProfileKeys(
    instance: ManagedInstance,
    status: BackgroundBrowserStatus,
  ): Set<string> {
    const keys = new Set<string>();
    if (status.profileDir) {
      // Match how the filesystem compares paths on each platform.
      keys.add(`dir:${profileOwnershipKey(resolvePath(status.profileDir))}`);
    }
    const name = status.profileName ?? instance.profileName;
    if (name) keys.add(`name:${profileOwnershipKey(name)}`);
    return keys;
  }

  /** Bound the number of retained stopped status snapshots. */
  private pruneRetained(): void {
    const stopped: ManagedInstance[] = [];
    for (const instance of this.instances.values()) {
      const status = instance.controller.status();
      if (status.running || status.starting || status.stopping === true) continue;
      if (status.profileRetained !== true) continue;
      stopped.push(instance);
    }
    if (stopped.length <= MAX_RETAINED_STATUSES) return;
    stopped.sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.createdAt - b.createdAt);
    const excess = stopped.length - MAX_RETAINED_STATUSES;
    for (let index = 0; index < excess; index += 1) {
      this.instances.delete(stopped[index].id);
    }
  }

  private async rollback(instances: ManagedInstance[]): Promise<void> {
    for (const instance of instances) {
      try {
        await instance.controller.stop('start_failed');
      } catch {
        // ignore
      }
      try {
        instance.controller.dispose();
      } catch {
        // ignore
      }
      this.instances.delete(instance.id);
    }
  }

  /** onExit receiver: prune temporary instances once they are gone. */
  private handleExit(instanceId: string, reason: string): void {
    const instance = this.instances.get(instanceId);
    if (!instance) return;
    this.log(`${LOG_PREFIX} Instance ${instanceId} exited (${reason})`);
    this.finalize(instance);
  }
}
