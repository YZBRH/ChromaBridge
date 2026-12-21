/**
 * User scripts engine.
 *
 * Two execution backends:
 * - `chrome.userScripts` when the browser exposes and allows it (best: no
 *   debugger banner, native MAIN-world execution).
 * - CDP `Runtime.evaluate` over `chrome.debugger` as a fallback (works on
 *   Chromium builds without the userScripts API, but shows the debug banner).
 *
 * Automatic scripts are sorted by `order`; ties run in list order, so the
 * lower `order` fires first. Manual runs bypass URL conditions.
 */
import {
  buildUserScriptFromMarker,
  DEFAULT_USER_SCRIPTS,
  includeRuleToRegExp,
  normalizeUserScripts,
  parseUserScriptFile,
  serializeUserScriptFile,
  sortUserScripts,
  userScriptFromParsedFile,
  userScriptHasGmGrant,
  userScriptHasUsableInclude,
  userScriptMatchRuleData,
  userScriptMatchWarnings,
  userScriptMatchesUrl,
  userScriptRegistrationPatterns,
  userScriptUsesGm,
  userScriptFileName,
  wrapUserScriptCode,
  type MarkerScriptSource,
  type UserScript,
  type UserScriptRunAt,
} from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';

const LOG_PREFIX = '[UserScripts]';
/** Log-safe URL: drop credentials, query and fragment (may carry tokens). */
function sanitizeUrlForLog(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '(invalid URL)';
  }
}
const STORAGE_KEY = STORAGE_KEYS.USER_SCRIPTS;
const SILENT_KEY = STORAGE_KEYS.USER_SCRIPTS_SILENT;
const BUILTIN_DEFAULTS_KEY = STORAGE_KEYS.USER_SCRIPTS_BUILTIN_DEFAULTS;
const BRIDGE_TOKEN_KEY = STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN;
/** Bump when built-in default enablement changes; v2 = all built-ins off. */
const BUILTIN_DEFAULTS_VERSION = '2';
const REGISTRATION_PREFIX = 'cmp-us-';
const RELAY_SCRIPT_ID = 'cmp-us-relay';
const RELAY_FILE = 'content-scripts/userscript-bridge.js';
const GM_STORE_PREFIX = 'us-gm-store:';
const GM_MENU_PREFIX = 'us-gm-menus:';
const GM_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const GM_MAX_BINARY_RESPONSE_BYTES = 20 * 1024 * 1024;
const DEP_CACHE_PREFIX = 'us-dep-cache:';
const DEP_MAX_BYTES = 10 * 1024 * 1024;
const DEP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Session-scoped snapshot of GM_webRequest registrations (survives SW restart). */
const GM_WEBREQ_SESSION_KEY = 'us-gm-webrequest-registrations';
/** One-time marker: legacy per-tab GM state has been indexed. */
const GM_TAB_INDEX_VERSION_KEY = 'us-gm-tab-index-version';
const GM_TAB_INDEX_PREFIX = 'us-gm-tab-index:';
const GM_TAB_SCRIPT_INDEX_PREFIX = 'us-gm-tab-script:';

type Backend = 'userScripts' | 'debugger';

interface ScriptStatus {
  backend: Backend;
  note: string;
  count: number;
  /** When true, scripts run without the top-right completion toast. */
  silent: boolean;
}

interface GmDownloadJob {
  downloadId: number;
  scriptId: string;
  requestId: string;
  clientId: string;
  instanceId: string;
  tabId: number;
  frameId: number;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  lastProgressAt: number;
  settled: boolean;
}

let backend: Backend = 'debugger';
let backendNote = '原生用户脚本接口不可用，已使用调试器兼容模式运行。';
let scripts: UserScript[] = [];
let initialized = false;
/** Shared init promise so API calls cannot race the initial storage load. */
let initPromise: Promise<void> | null = null;
let silentMode = false;
const gmDownloadJobs = new Map<number, GmDownloadJob>();
let gmDownloadsListenerReady = false;

interface GmXhrJob {
  controller: AbortController;
  scriptId: string;
  clientId: string;
  instanceId: string;
  requestId: string;
  tabId: number;
  frameId: number;
}
const gmXhrJobs = new Map<string, GmXhrJob>();

interface GmNotificationJob {
  notificationId: string;
  scriptId: string;
  clientId: string;
  instanceId: string;
  requestId: string;
  tabId: number;
  frameId: number;
  timer: ReturnType<typeof setTimeout> | null;
}
const gmNotifications = new Map<string, GmNotificationJob>();

interface GmOpenedTab {
  tabId: number | null;
  scriptId: string;
  clientId: string;
  instanceId: string;
  requestId: string;
  originTabId: number;
  frameId: number;
  canceled: boolean;
}
const gmOpenedTabs = new Map<string, GmOpenedTab>();

interface GmWebRequestRegistration {
  id: string;
  scriptId: string;
  clientId: string;
  instanceId: string;
  requestId: string;
  originTabId: number;
  frameId: number;
  entries: Array<{ matcher: RegExp; action: string }>;
  ruleIds: number[];
}
const gmWebRequests = new Map<string, GmWebRequestRegistration>();
let gmWebRequestRuleId = 1;
const gmXhrKey = (scriptId: string, clientId: string, instanceId: string, requestId: string) =>
  `${scriptId}:${clientId}:${instanceId}:${requestId}`;
const gmOpenedTabKey = (
  scriptId: string,
  clientId: string,
  instanceId: string,
  requestId: string,
) => `${scriptId}:${clientId}:${instanceId}:${requestId}`;
const gmWebRequestKey = (
  scriptId: string,
  clientId: string,
  instanceId: string,
  requestId: string,
) => `${scriptId}:${clientId}:${instanceId}:${requestId}`;

/**
 * Per-op canonical @grant requirements. An op listed here is rejected unless
 * the script declared one of the grants (GM.download canonicalises to
 * GM_download). `ping` stays unauthenticated so the shim can detect the relay.
 */
const GM_OP_GRANTS: Record<string, string[]> = {
  'storage.list': [
    'GM_getValue',
    'GM_listValues',
    'GM_getValues',
    'GM_setValue',
    'GM_setValues',
    'GM_deleteValue',
    'GM_deleteValues',
  ],
  'storage.set': ['GM_setValue', 'GM_setValues'],
  'storage.delete': ['GM_deleteValue', 'GM_deleteValues'],
  'storage.setMany': ['GM_setValues'],
  'storage.deleteMany': ['GM_deleteValues'],
  xhr: ['GM_xmlhttpRequest'],
  'xhr.abort': ['GM_xmlhttpRequest'],
  'download.start': ['GM_download'],
  'download.abort': ['GM_download'],
  openInTab: ['GM_openInTab'],
  'openInTab.close': ['GM_openInTab'],
  'cookie.list': ['GM_cookie'],
  'cookie.set': ['GM_cookie'],
  'cookie.delete': ['GM_cookie'],
  'notification.create': ['GM_notification'],
  'notification.clear': ['GM_notification'],
  'webRequest.register': ['GM_webRequest'],
  'webRequest.unregister': ['GM_webRequest'],
  'tab.get': ['GM_getTab'],
  'tab.save': ['GM_saveTab'],
  'tab.all': ['GM_getTabs'],
  'menu.register': ['GM_registerMenuCommand'],
  'menu.unregister': ['GM_unregisterMenuCommand'],
};

/** Short-lived authorization for a manual Run of a script on one tab/frame. */
interface ManualRunAuth {
  scriptId: string;
  tabId: number;
  frameId: number;
  expiresAt: number;
  /** Manual runs of an allFrames script are authorized for every frame. */
  allFrames?: boolean;
  /** Tab URL at grant time, kept for diagnostics/cleanup. */
  url?: string;
}
const MANUAL_RUN_AUTH_TTL_MS = 5 * 60 * 1000;
/** Session-scoped grants survive a service-worker restart; tabs closing clears. */
const MANUAL_RUN_AUTH_SESSION_KEY = 'us-manual-run-auth';
const manualRunAuths = new Map<string, ManualRunAuth>();
const manualAuthKey = (scriptId: string, tabId: number, frameId: number) =>
  `${scriptId}:${tabId}:${frameId}`;
const manualAllFramesKey = (scriptId: string, tabId: number) => manualAuthKey(scriptId, tabId, -1);

function pruneExpiredManualRunAuths(now = Date.now()): boolean {
  let changed = false;
  for (const [key, auth] of manualRunAuths) {
    if (auth.expiresAt <= now) {
      manualRunAuths.delete(key);
      changed = true;
    }
  }
  return changed;
}

async function persistManualRunAuths(): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  pruneExpiredManualRunAuths();
  try {
    await session.set({ [MANUAL_RUN_AUTH_SESSION_KEY]: [...manualRunAuths.values()] });
  } catch (error: any) {
    console.debug(`${LOG_PREFIX} manual-run auth persist failed:`, error?.message || error);
  }
}

let manualRunAuthsHydrated = false;

async function restoreManualRunAuths(): Promise<void> {
  const session = sessionArea();
  manualRunAuthsHydrated = true;
  if (!session) return;
  try {
    const stored = await session.get(MANUAL_RUN_AUTH_SESSION_KEY);
    const raw = stored?.[MANUAL_RUN_AUTH_SESSION_KEY];
    if (!Array.isArray(raw)) return;
    const now = Date.now();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const auth = item as Partial<ManualRunAuth>;
      if (
        typeof auth.scriptId !== 'string' ||
        typeof auth.tabId !== 'number' ||
        typeof auth.frameId !== 'number' ||
        typeof auth.expiresAt !== 'number' ||
        auth.expiresAt <= now
      ) {
        continue;
      }
      const key =
        auth.allFrames === true
          ? manualAllFramesKey(auth.scriptId, auth.tabId)
          : manualAuthKey(auth.scriptId, auth.tabId, auth.frameId);
      manualRunAuths.set(key, {
        scriptId: auth.scriptId,
        tabId: auth.tabId,
        frameId: auth.frameId,
        expiresAt: auth.expiresAt,
        allFrames: auth.allFrames === true,
        url: typeof auth.url === 'string' ? auth.url : undefined,
      });
    }
  } catch {
    // A stale/missing session record simply means no grants were restored.
  }
}

async function ensureManualRunAuthsHydrated(): Promise<void> {
  if (manualRunAuthsHydrated) return;
  await restoreManualRunAuths();
}

/**
 * Grant a manual run. `allFrames` records one wildcard grant for the tab so
 * every injected frame can use the GM bridge; otherwise the frame is exact.
 */
async function grantManualRunAuth(
  scriptId: string,
  tabId: number,
  frameId: number,
  options: { allFrames?: boolean; url?: string } = {},
): Promise<void> {
  pruneExpiredManualRunAuths();
  const key =
    options.allFrames === true
      ? manualAllFramesKey(scriptId, tabId)
      : manualAuthKey(scriptId, tabId, frameId);
  manualRunAuths.set(key, {
    scriptId,
    tabId,
    frameId,
    expiresAt: Date.now() + MANUAL_RUN_AUTH_TTL_MS,
    allFrames: options.allFrames === true,
    url: options.url,
  });
  await persistManualRunAuths();
}

function hasManualRunAuth(scriptId: string, tabId: number, frameId: number): boolean {
  const now = Date.now();
  const exact = manualRunAuths.get(manualAuthKey(scriptId, tabId, frameId));
  if (exact) {
    if (exact.expiresAt > now) return true;
    manualRunAuths.delete(manualAuthKey(scriptId, tabId, frameId));
  }
  const all = manualRunAuths.get(manualAllFramesKey(scriptId, tabId));
  if (all) {
    if (all.expiresAt > now) return true;
    manualRunAuths.delete(manualAllFramesKey(scriptId, tabId));
  }
  return false;
}

/** Authoritative check for the GM bridge: hydrate persisted grants first. */
async function hasManualRunAuthAsync(
  scriptId: string,
  tabId: number,
  frameId: number,
): Promise<boolean> {
  await ensureManualRunAuthsHydrated();
  return hasManualRunAuth(scriptId, tabId, frameId);
}

async function clearManualRunAuthsForTab(tabId: number): Promise<void> {
  let changed = false;
  for (const [key, auth] of manualRunAuths) {
    if (auth.tabId === tabId) {
      manualRunAuths.delete(key);
      changed = true;
    }
  }
  if (changed) await persistManualRunAuths();
}

async function clearManualRunAuthsForScript(scriptId: string): Promise<void> {
  let changed = false;
  for (const [key, auth] of manualRunAuths) {
    if (auth.scriptId === scriptId) {
      manualRunAuths.delete(key);
      changed = true;
    }
  }
  if (changed) await persistManualRunAuths();
}

/** Latest shim execution seen for a script in a tab/frame (menu routing). */
interface GmInstanceRecord {
  instanceId: string;
  updatedAt: number;
}
const gmInstances = new Map<string, GmInstanceRecord>();
const gmInstanceKey = (scriptId: string, tabId: number, frameId: number) =>
  `${scriptId}:${tabId}:${frameId}`;

function recordGmInstance(
  scriptId: string,
  tabId: number,
  frameId: number,
  instanceId: string,
): void {
  if (!instanceId) return;
  gmInstances.set(gmInstanceKey(scriptId, tabId, frameId), {
    instanceId,
    updatedAt: Date.now(),
  });
}

function getGmInstance(scriptId: string, tabId: number, frameId: number): string {
  const record = gmInstances.get(gmInstanceKey(scriptId, tabId, frameId));
  if (!record) return '';
  // Drop stale records (page navigated long ago).
  if (Date.now() - record.updatedAt > 30 * 60 * 1000) {
    gmInstances.delete(gmInstanceKey(scriptId, tabId, frameId));
    return '';
  }
  return record.instanceId;
}

async function sendGmXhrEvent(
  job: GmXhrJob,
  event: 'progress' | 'uploadprogress' | 'uploadload' | 'uploaderror',
  data: Record<string, unknown>,
): Promise<void> {
  await chrome.tabs
    .sendMessage(
      job.tabId,
      {
        type: 'us_gm_xhr_event',
        scriptId: job.scriptId,
        clientId: job.clientId,
        instanceId: job.instanceId,
        requestId: job.requestId,
        event,
        data,
      },
      { frameId: job.frameId },
    )
    .catch(() => undefined);
}
/** Serialise read-modify-write access to one script's GM store. */
const gmStoreLocks = new Map<string, Promise<void>>();
/** Shared secret written into the GM shim; the relay forwards matching messages. */
let bridgeToken = '';
let extensionVersionCache = '';
function getExtensionVersion(): string {
  if (!extensionVersionCache) {
    try {
      extensionVersionCache = chrome.runtime.getManifest().version;
    } catch {
      extensionVersionCache = '0.0.0';
    }
  }
  return extensionVersionCache;
}

async function loadBridgeToken(): Promise<string> {
  try {
    const stored = await chrome.storage.local.get(BRIDGE_TOKEN_KEY);
    const existing = stored[BRIDGE_TOKEN_KEY];
    if (typeof existing === 'string' && existing.trim()) return existing.trim();
  } catch {
    // fall through
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await chrome.storage.local.set({ [BRIDGE_TOKEN_KEY]: token });
  } catch {
    // best effort
  }
  return token;
}

interface DependencyData {
  url: string;
  kind: 'require' | 'resource';
  mime: string;
  /** Only resources need base64; @require keeps text alone to halve storage. */
  base64?: string;
  text?: string;
  size: number;
  fetchedAt: number;
}

async function dependencyCacheKey(kind: string, url: string): Promise<string> {
  const data = new TextEncoder().encode(`${kind}|${url}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return DEP_CACHE_PREFIX + hex;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function fetchDependency(url: string, kind: 'require' | 'resource'): Promise<DependencyData> {
  const key = await dependencyCacheKey(kind, url);
  let cached: DependencyData | undefined;
  try {
    const stored = await chrome.storage.local.get(key);
    cached = stored[key] as DependencyData | undefined;
  } catch {
    cached = undefined;
  }
  if (cached && Date.now() - cached.fetchedAt < DEP_TTL_MS) return cached;
  try {
    const response = await fetch(url, {
      credentials: 'include',
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > DEP_MAX_BYTES) {
      throw new Error(`依赖超过 ${Math.round(DEP_MAX_BYTES / 1024 / 1024)}MB 上限`);
    }
    const bytes = new Uint8Array(buffer);
    const mime =
      response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
    const entry: DependencyData = {
      url,
      kind,
      mime,
      // Keep only the representation the caller needs: @require executes text,
      // @resource exposes a data URL. Storing both doubled quota usage.
      base64: kind === 'resource' ? bytesToBase64(bytes) : undefined,
      text: kind === 'require' ? new TextDecoder().decode(bytes) : undefined,
      size: bytes.byteLength,
      fetchedAt: Date.now(),
    };
    try {
      await chrome.storage.local.set({ [key]: entry });
    } catch {
      // Quota exceeded: keep the in-memory result for this run.
    }
    return entry;
  } catch (error) {
    if (cached) {
      console.warn(
        `${LOG_PREFIX} dependency refresh failed, using cache:`,
        sanitizeUrlForLog(url),
        error,
      );
      return cached;
    }
    throw error;
  }
}

async function resolveScriptDependencies(script: UserScript): Promise<{
  requiresCode: string[];
  resources: Record<string, { url: string; mime: string; base64: string }>;
}> {
  const requiresCode: string[] = [];
  for (const url of script.requires ?? []) {
    try {
      const dep = await fetchDependency(url, 'require');
      if (dep.text) requiresCode.push(dep.text);
    } catch (error: any) {
      console.warn(
        `${LOG_PREFIX} @require failed:`,
        sanitizeUrlForLog(url),
        error?.message || error,
      );
    }
  }
  const resources: Record<string, { url: string; mime: string; base64: string }> = {};
  for (const resource of script.resources ?? []) {
    try {
      const dep = await fetchDependency(resource.url, 'resource');
      resources[resource.name] = { url: resource.url, mime: dep.mime, base64: dep.base64 ?? '' };
    } catch (error: any) {
      console.warn(`${LOG_PREFIX} @resource failed:`, resource.name, error?.message || error);
    }
  }
  return { requiresCode, resources };
}

const lastRuns = new Map<string, number>();
let lastContentTabId: number | null = null;

function isContentUrl(url: string | undefined): boolean {
  return !!url && /^(https?|file):/i.test(url);
}

async function rememberContentTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.id !== undefined && isContentUrl(tab.url)) lastContentTabId = tab.id;
}

function userScriptsApi(): any {
  return (chrome as any).userScripts;
}

async function resolveTabId(explicit?: unknown): Promise<number | null> {
  // An explicit target is authoritative: never silently fall back to another
  // tab (that would run a script on a page the caller did not choose).
  if (explicit !== undefined && explicit !== null) {
    const id = Number(explicit);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('tabId 必须是正整数');
    }
    return id;
  }
  // The manager page itself is the active tab when Run is clicked; prefer the
  // last real page the user was looking at.
  if (lastContentTabId !== null) {
    const tab = await chrome.tabs.get(lastContentTabId).catch(() => null);
    if (tab?.id !== undefined && isContentUrl(tab.url)) return tab.id;
    lastContentTabId = null;
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  const tab = tabs[0];
  return tab?.id !== undefined && isContentUrl(tab.url) ? tab.id : null;
}

async function loadScripts(): Promise<UserScript[]> {
  const stored = await chrome.storage.local.get([STORAGE_KEY, BUILTIN_DEFAULTS_KEY]);
  if (stored[STORAGE_KEY] === undefined) {
    await chrome.storage.local.set({
      [STORAGE_KEY]: DEFAULT_USER_SCRIPTS,
      [BUILTIN_DEFAULTS_KEY]: BUILTIN_DEFAULTS_VERSION,
    });
    return normalizeUserScripts(DEFAULT_USER_SCRIPTS);
  }
  const list = normalizeUserScripts(stored[STORAGE_KEY]);
  let changed = false;
  // One-time: built-in scripts now default to disabled. Existing users who
  // upgraded from the enabled-by-default build get them switched off once;
  // afterwards their manual toggles are respected.
  if (String(stored[BUILTIN_DEFAULTS_KEY] ?? '') !== BUILTIN_DEFAULTS_VERSION) {
    for (const script of list) {
      if (script.builtin) script.enabled = false;
    }
    await chrome.storage.local.set({ [BUILTIN_DEFAULTS_KEY]: BUILTIN_DEFAULTS_VERSION });
    changed = true;
  }
  // Built-in scripts keep the user's enablement/order but receive the latest
  // code and metadata (the built-ins are authored as .user.js files).
  const sameList = (a?: string[], b?: string[]) =>
    JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  for (const def of DEFAULT_USER_SCRIPTS) {
    const index = list.findIndex((s) => s.id === def.id);
    if (index < 0) {
      // New built-in presets (e.g. copy unlock) are added for existing users.
      list.push({ ...def, updatedAt: Date.now() });
      changed = true;
      continue;
    }
    const current = list[index];
    const upToDate =
      current.code === def.code &&
      current.matchValue === def.matchValue &&
      current.matchType === def.matchType &&
      current.runAt === def.runAt &&
      current.namespace === def.namespace &&
      current.version === def.version &&
      current.description === def.description &&
      current.author === def.author &&
      current.homepage === def.homepage &&
      current.allFrames === def.allFrames &&
      sameList(current.includes, def.includes) &&
      sameList(current.excludes, def.excludes) &&
      sameList(current.grants, def.grants) &&
      sameList(current.connects, def.connects);
    if (!upToDate) {
      list[index] = {
        ...current,
        ...def,
        id: current.id,
        enabled: current.enabled,
        order: current.order,
        // Built-in metadata is extension-owned; only enablement/order persist.
        name: def.name,
        updatedAt: current.updatedAt,
      };
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ [STORAGE_KEY]: list });
  return list;
}

function isQuotaError(error: unknown): boolean {
  const message = String((error as any)?.message ?? error ?? '');
  return (
    (error as any)?.name === 'QuotaExceededError' ||
    /quota|QUOTA_BYTES|storage is full|超过.*配额/i.test(message)
  );
}

function storageWriteError(error: unknown): Error {
  if (isQuotaError(error)) {
    return new Error(
      '存储空间不足，无法保存用户脚本。请删除不再需要的脚本，或在用户脚本页清除依赖缓存后重试。',
    );
  }
  return new Error(`保存用户脚本失败：${String((error as any)?.message ?? error)}`);
}

/** Drop the @require/@resource cache so a quota-stuck write can succeed. */
async function clearDependencyCache(): Promise<void> {
  try {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith(DEP_CACHE_PREFIX));
    if (keys.length) await chrome.storage.local.remove(keys);
  } catch {
    // Best effort: the caller surfaces the original write failure.
  }
}

async function persistScripts(list: UserScript[]): Promise<void> {
  const next = sortUserScripts(list);
  // Storage first: assigning module state before the write means a quota
  // failure leaves the UI and storage disagreeing (and a later reload undoes
  // the visible change). Only publish in-memory after the write succeeds.
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
  } catch (error) {
    if (!isQuotaError(error)) throw storageWriteError(error);
    // Quota recovery: evict the dependency cache once, then retry.
    await clearDependencyCache();
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: next });
    } catch (retryError) {
      throw storageWriteError(retryError);
    }
  }
  scripts = next;
}

/**
 * Defensive load before a mutation. If the module cache is still empty but
 * storage holds scripts (for example the API raced initialization), load them
 * first so a delete/reorder cannot persist an empty list over real data.
 */
async function ensureScriptsLoaded(): Promise<UserScript[]> {
  if (scripts.length > 0) return scripts;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const raw = stored[STORAGE_KEY];
    if (Array.isArray(raw) && raw.length > 0) {
      scripts = sortUserScripts(normalizeUserScripts(raw));
    }
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} load-before-mutation failed:`, error?.message || error);
  }
  return scripts;
}

async function loadSilentMode(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get(SILENT_KEY);
    return stored[SILENT_KEY] === true;
  } catch {
    return false;
  }
}

/**
 * Remove every native `cmp-us-*` registration. Used before intentionally
 * downgrading to the debugger backend so a stale native registration cannot
 * keep running scripts a second time (or without an unregister path).
 */
async function unregisterNativeRegistrations(api = userScriptsApi()): Promise<void> {
  if (!api || typeof api.getScripts !== 'function' || typeof api.unregister !== 'function') return;
  try {
    const existing = await api.getScripts();
    const ids = (existing ?? [])
      .map((s: any) => String(s?.id ?? ''))
      .filter((id: string) => id.startsWith(REGISTRATION_PREFIX));
    if (ids.length) await api.unregister({ ids });
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} native unregister failed:`, error?.message || error);
  }
}

async function detectBackend(): Promise<void> {
  const api = userScriptsApi();
  if (!api || typeof api.getScripts !== 'function' || typeof api.register !== 'function') {
    backend = 'debugger';
    backendNote =
      '当前浏览器未开启原生用户脚本接口，脚本会以兼容模式运行（页面顶部可能出现调试提示）；子 frame 脚本需开启原生模式。';
    return;
  }
  try {
    await api.getScripts();
    // Chrome 120-134 exposes register/getScripts but not execute. Without it a
    // manual Run cannot work, so stay on the debugger backend and make sure no
    // native registrations linger from a previous version.
    if (typeof api.execute !== 'function') {
      backend = 'debugger';
      backendNote =
        '当前浏览器不支持 chrome.userScripts.execute，已使用调试器兼容模式运行（页面顶部可能出现调试提示）。';
      await unregisterNativeRegistrations(api);
      return;
    }
    backend = 'userScripts';
    backendNote = '';
  } catch (error: any) {
    backend = 'debugger';
    backendNote =
      '原生用户脚本接口未启用（可能未在扩展详情页勾选“允许用户脚本”），已切换到兼容模式；子 frame 脚本需原生模式。';
    console.warn(`${LOG_PREFIX} userScripts unavailable:`, error?.message || error);
  }
}

async function syncUserScriptRegistrations(): Promise<void> {
  await syncGmRelay();
  const api = userScriptsApi();
  if (backend !== 'userScripts' || !api) return;
  try {
    const existing = await api.getScripts();
    const ourIds = (existing ?? [])
      .map((s: any) => String(s?.id ?? ''))
      .filter((id: string) => id.startsWith(REGISTRATION_PREFIX));
    if (ourIds.length) await api.unregister({ ids: ourIds });

    const registrations = await Promise.all(
      scripts
        .filter((s) => s.enabled && s.matchType !== 'manual' && userScriptHasUsableInclude(s))
        .map(async (s) => {
          const deps = await resolveScriptDependencies(s);
          return {
            id: `${REGISTRATION_PREFIX}${s.id}`,
            matches: userScriptRegistrationPatterns(s),
            js: [
              {
                code: wrapUserScriptCode(s, {
                  silent: silentMode,
                  bridgeToken,
                  extensionVersion: getExtensionVersion(),
                  requiresCode: deps.requiresCode,
                  resources: deps.resources,
                }),
              },
            ],
            runAt: s.runAt as UserScriptRunAt,
            world: 'MAIN',
            allFrames: s.allFrames === true,
          };
        }),
    );
    if (registrations.length) await api.register(registrations);
    backendNote = '';
  } catch (error: any) {
    backend = 'debugger';
    backendNote = '注册自动用户脚本失败，已回退到调试器注入。';
    console.warn(`${LOG_PREFIX} register failed:`, error?.message || error);
    // A partial native registration plus debugger injection would run the same
    // script twice and leave unkillable content scripts behind.
    await unregisterNativeRegistrations(api);
  }
}

/**
 * Remove the legacy visible built-in AntiDebug entry (pre-1.1.0) from both the
 * in-memory list and storage. Returns whether it was enabled so the toolkit can
 * migrate the switch.
 */
export async function takeLegacyAntidebugScript(): Promise<boolean> {
  const base = scripts.length ? scripts : await loadScripts();
  const entry = base.find((s) => s.id === 'builtin-antidebug-breaker');
  if (!entry) return false;
  await persistScripts(base.filter((s) => s.id !== 'builtin-antidebug-breaker'));
  return entry.enabled === true;
}

/**
 * Register the GM bridge relay only when a grant-using script is enabled, so
 * pages without GM scripts pay nothing. The relay runs in the extension world
 * and forwards per-execution MessagePort traffic to this service worker.
 */
async function syncGmRelay(): Promise<void> {
  let registered: chrome.scripting.RegisteredContentScript[] = [];
  try {
    registered = await chrome.scripting.getRegisteredContentScripts({ ids: [RELAY_SCRIPT_ID] });
  } catch {
    registered = [];
  }

  const gmScripts = scripts.filter(
    (s) =>
      s.enabled && s.matchType !== 'manual' && userScriptUsesGm(s) && userScriptHasUsableInclude(s),
  );
  const needed = gmScripts.length > 0;
  if (!needed) {
    if (registered.length) {
      try {
        await chrome.scripting.unregisterContentScripts({ ids: [RELAY_SCRIPT_ID] });
      } catch (error: any) {
        console.debug(`${LOG_PREFIX} relay unregister failed:`, error?.message || error);
      }
    }
    return;
  }

  const matches = [...new Set(gmScripts.flatMap((s) => userScriptRegistrationPatterns(s)))].slice(
    0,
    100,
  );
  if (!matches.length) return;
  const desired = {
    id: RELAY_SCRIPT_ID,
    matches,
    js: [RELAY_FILE],
    runAt: 'document_start' as const,
    allFrames: true,
    persistAcrossSessions: true,
  };
  const current = registered[0] as chrome.scripting.RegisteredContentScript | undefined;
  if (
    current &&
    Array.isArray(current.matches) &&
    current.matches.length === matches.length &&
    current.matches.every((m) => matches.includes(m))
  ) {
    return;
  }
  try {
    if (registered.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [RELAY_SCRIPT_ID] });
    }
    await chrome.scripting.registerContentScripts([desired]);
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} relay registration failed:`, error?.message || error);
  }
}

/** Ensure the relay exists in a tab before a manual GM script run. */
async function ensureRelayInTab(tabId: number, allFrames = false): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames },
      files: [RELAY_FILE],
      injectImmediately: true,
    });
  } catch (error: any) {
    console.debug(`${LOG_PREFIX} relay injection failed:`, error?.message || error);
  }
}

// ==================== Debugger fallback ====================

const tabQueues = new Map<number, Promise<unknown>>();

function enqueueTab<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  const tracked = next.catch(() => undefined);
  tabQueues.set(tabId, tracked);
  void tracked.finally(() => {
    if (tabQueues.get(tabId) === tracked) tabQueues.delete(tabId);
  });
  return next;
}

async function withDebugger(tabId: number, fn: () => Promise<void>): Promise<void> {
  let attached = false;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    attached = true;
  } catch (error: any) {
    const message = String(error?.message || error);
    if (!/already attached/i.test(message)) throw error;
  }
  try {
    await fn();
  } finally {
    if (attached) {
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        // Tab may have navigated or closed.
      }
    }
  }
}

async function evaluateInTab(tabId: number, expression: string, contextId?: number): Promise<void> {
  const params: Record<string, unknown> = {
    expression,
    userGesture: true,
    awaitPromise: false,
  };
  if (typeof contextId === 'number') params.contextId = contextId;
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
      ...params,
      allowUnsafeEvalBlockedByCSP: true,
    });
  } catch (error: any) {
    const message = String(error?.message || error);
    if (/allowUnsafeEvalBlockedByCSP|Invalid parameters|not found/i.test(message)) {
      await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', params);
      return;
    }
    throw error;
  }
}

/**
 * Evaluate in every frame when the script allows it. The debugger does not have
 * a native allFrames switch, so collect each frame's default execution context
 * from Runtime.executionContextCreated and evaluate there.
 *
 * Known limitation: automatic debugger runs are triggered from top-frame
 * navigations only. A later subframe navigation is not separately re-run
 * (Chrome's numeric webNavigation frame ids cannot be mapped to CDP frame ids);
 * the native userScripts backend handles that case. When every discovered
 * context fails we fall back to the top frame instead of silently skipping.
 */
async function evaluateInFrames(
  tabId: number,
  expression: string,
  allFrames: boolean,
): Promise<void> {
  if (!allFrames) {
    await evaluateInTab(tabId, expression);
    return;
  }
  const contextIds = new Set<number>();
  let lastContextAt = Date.now();
  const listener = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
    if (source.tabId !== tabId || method !== 'Runtime.executionContextCreated') return;
    const context = (
      params as
        | { context?: { id?: number; auxData?: { isDefault?: boolean; frameId?: string } } }
        | undefined
    )?.context;
    if (
      context &&
      typeof context.id === 'number' &&
      context.auxData?.isDefault === true &&
      typeof context.auxData.frameId === 'string'
    ) {
      contextIds.add(context.id);
      lastContextAt = Date.now();
    }
  };
  chrome.debugger.onEvent.addListener(listener);
  try {
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable').catch(() => undefined);
    // Wait for the context set to stabilise instead of a fixed 30 ms sleep:
    // finish once no new context arrived for 75 ms, bounded by 600 ms. Slow
    // frames that report late are no longer silently omitted.
    const startedAt = Date.now();
    while (Date.now() - startedAt < 600) {
      const idleFor = Date.now() - lastContextAt;
      if (contextIds.size > 0 && idleFor >= 75) break;
      // Give up waiting for discovery after 300 ms; fall back to the top frame.
      if (contextIds.size === 0 && Date.now() - startedAt >= 300) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!contextIds.size) {
      console.debug(
        `${LOG_PREFIX} no frame execution contexts discovered; evaluating in top frame`,
      );
      await evaluateInTab(tabId, expression);
      return;
    }
    let succeeded = 0;
    const failures: string[] = [];
    for (const contextId of contextIds) {
      try {
        await evaluateInTab(tabId, expression, contextId);
        succeeded += 1;
      } catch (error: any) {
        // Frame may have navigated between context creation and evaluation.
        failures.push(`ctx ${contextId}: ${error?.message || error}`);
      }
    }
    if (!succeeded) {
      console.warn(
        `${LOG_PREFIX} all ${contextIds.size} frame evaluations failed; falling back to top frame`,
        failures.join('; '),
      );
      await evaluateInTab(tabId, expression);
    } else if (failures.length) {
      console.debug(
        `${LOG_PREFIX} ${failures.length}/${contextIds.size} frame evaluations failed:`,
        failures.join('; '),
      );
    }
  } finally {
    chrome.debugger.onEvent.removeListener(listener);
  }
}

async function runWithDebugger(tabId: number, list: UserScript[], manual = false): Promise<void> {
  if (!list.length) return;
  await enqueueTab(tabId, () =>
    withDebugger(tabId, async () => {
      for (const script of list) {
        const deps = await resolveScriptDependencies(script);
        await evaluateInFrames(
          tabId,
          wrapUserScriptCode(script, {
            silent: silentMode,
            enforceUrl: !manual,
            bridgeToken,
            extensionVersion: getExtensionVersion(),
            requiresCode: deps.requiresCode,
            resources: deps.resources,
          }),
          script.allFrames === true,
        );
      }
    }),
  );
}
async function runWithApi(tabId: number, list: UserScript[], manual = false): Promise<void> {
  const api = userScriptsApi();
  if (!api || typeof api.execute !== 'function') {
    throw new Error('chrome.userScripts.execute is unavailable');
  }
  for (const script of list) {
    const deps = await resolveScriptDependencies(script);
    await api.execute({
      target: { tabId, allFrames: script.allFrames === true },
      js: [
        {
          code: wrapUserScriptCode(script, {
            silent: silentMode,
            enforceUrl: !manual,
            bridgeToken,
            extensionVersion: getExtensionVersion(),
            requiresCode: deps.requiresCode,
            resources: deps.resources,
          }),
        },
      ],
      world: 'MAIN',
    });
  }
}

async function executeScripts(tabId: number, list: UserScript[], manual = true): Promise<void> {
  if (!list.length) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const url = tab?.url ?? '';
  if (!/^(https?|file):/i.test(url)) {
    throw new Error('只能在此类页面运行用户脚本（http/https/file），当前标签页不支持。');
  }
  if (manual) {
    // A manual run may target a page the script does not match. Authorize the
    // GM bridge for this tab/frame for a short window; automatic runs keep
    // using the normal URL match check. All-frames scripts get one wildcard
    // grant so every injected frame is covered (the grant is persisted in
    // session storage so a service-worker restart does not drop it).
    for (const script of list) {
      await grantManualRunAuth(script.id, tabId, 0, {
        allFrames: script.allFrames === true,
        url,
      });
    }
  }
  if (manual && list.some((s) => userScriptUsesGm(s))) {
    await ensureRelayInTab(
      tabId,
      list.some((s) => s.allFrames === true),
    );
  }
  if (backend === 'userScripts') {
    try {
      await runWithApi(tabId, list, manual);
      return;
    } catch (error: any) {
      console.warn(
        `${LOG_PREFIX} userScripts.execute failed, falling back:`,
        error?.message || error,
      );
      backend = 'debugger';
      backendNote = 'chrome.userScripts 执行失败，已回退到调试器注入。';
      // Remove native automatic registrations before the debugger takes over,
      // otherwise matching pages would run the script twice.
      await unregisterNativeRegistrations();
    }
  }
  await runWithDebugger(tabId, list, manual);
}

// ==================== Automatic triggers ====================

function autoRun(phase: UserScriptRunAt, tabId: number, url: string, navigationId: string): void {
  if (backend !== 'debugger') return;
  const list = scripts.filter(
    (s) =>
      s.enabled && s.matchType !== 'manual' && s.runAt === phase && userScriptMatchesUrl(s, url),
  );
  if (!list.length) return;

  const key = `${tabId}:${phase}:${navigationId}`;
  const now = Date.now();
  if (now - (lastRuns.get(key) ?? 0) < 1000) return;
  lastRuns.set(key, now);
  if (lastRuns.size > 500) {
    for (const [k, at] of lastRuns) {
      if (now - at > 60_000) lastRuns.delete(k);
    }
  }

  void runWithDebugger(tabId, list).catch((error) =>
    console.debug(`${LOG_PREFIX} auto run failed:`, error?.message || error),
  );
}

function registerNavigationListeners(): void {
  const run = (
    phase: UserScriptRunAt,
    details: {
      frameId: number;
      tabId: number;
      url: string;
      documentId?: string;
      timeStamp: number;
    },
  ) => {
    if (details.frameId !== 0 || details.tabId < 0) return;
    void (async () => {
      try {
        // Listeners are registered synchronously; a navigation that arrives
        // before the storage load completes waits for the shared init promise.
        await initUserScripts();
        if (!initialized) return;
        autoRun(phase, details.tabId, details.url, details.documentId || String(details.timeStamp));
      } catch {
        // Initialization failed; initUserScripts resets so the next event retries.
      }
    })();
  };
  chrome.webNavigation.onCommitted.addListener((details) => run('document_start', details));
  chrome.webNavigation.onDOMContentLoaded.addListener((details) => run('document_end', details));
  chrome.webNavigation.onCompleted.addListener((details) => run('document_idle', details));
}

// ==================== Message handlers ====================

function getStatus(): ScriptStatus {
  return { backend, note: backendNote, count: scripts.length, silent: silentMode };
}

function pickMetaString(value: unknown, fallback?: string): string | undefined {
  if (typeof value === 'string') return value;
  return fallback;
}

function pickMetaStringArray(value: unknown, fallback?: string[]): string[] | undefined {
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return fallback;
}

function sanitizeInput(input: any, existing?: UserScript): UserScript {
  if (!input || typeof input !== 'object') throw new Error('无效的用户脚本');
  const name = String(input.name ?? '').trim();
  const code = String(input.code ?? '');
  const matchType =
    input.matchType === 'pattern' ||
    input.matchType === 'contains' ||
    input.matchType === 'regex' ||
    input.matchType === 'manual'
      ? input.matchType
      : 'manual';
  const matchValue = String(input.matchValue ?? '').trim();
  const hasRules = (value: unknown): boolean => Array.isArray(value) && value.length > 0;
  const importedRules =
    hasRules(input.includes) ||
    hasRules(input.excludes) ||
    (Array.isArray(existing?.includes) && existing.includes.length > 0) ||
    (Array.isArray(existing?.excludes) && existing.excludes.length > 0);
  if (!name) throw new Error('请填写脚本名称');
  if (!code.trim()) throw new Error('脚本代码不能为空');
  if (matchType !== 'manual' && !matchValue && !importedRules) {
    throw new Error('请填写触发条件');
  }

  return {
    id: existing?.id || `us-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    enabled: input.enabled !== false,
    order: Number.isFinite(Number(input.order)) ? Number(input.order) : 100,
    runAt:
      input.runAt === 'document_start' ||
      input.runAt === 'document_end' ||
      input.runAt === 'document_idle'
        ? input.runAt
        : 'document_idle',
    matchType,
    matchValue: matchType === 'manual' ? '' : matchValue,
    code,
    builtin: existing?.builtin === true,
    updatedAt: Date.now(),
    // Userscript metadata (including GM @grant/@connect) survives edits and is
    // preserved when a full script object is supplied through the MCP tool.
    namespace: pickMetaString(input.namespace, existing?.namespace),
    version: pickMetaString(input.version, existing?.version),
    description: pickMetaString(input.description, existing?.description),
    author: pickMetaString(input.author, existing?.author),
    homepage: pickMetaString(input.homepage, existing?.homepage),
    includes: pickMetaStringArray(input.includes, existing?.includes),
    excludes: pickMetaStringArray(input.excludes, existing?.excludes),
    excludeMatches: pickMetaStringArray(input.excludeMatches, existing?.excludeMatches),
    icon: pickMetaString(input.icon, existing?.icon),
    grants: pickMetaStringArray(input.grants, existing?.grants),
    requires: pickMetaStringArray(input.requires, existing?.requires),
    resources: Array.isArray(input.resources)
      ? (input.resources as UserScript['resources'])
      : existing?.resources,
    connects: pickMetaStringArray(input.connects, existing?.connects),
    allFrames: typeof input.allFrames === 'boolean' ? input.allFrames : existing?.allFrames,
    source: existing?.source ?? 'user',
  };
}

function withGmStoreLock<T>(scriptId: string, task: () => Promise<T>): Promise<T> {
  const previous = gmStoreLocks.get(scriptId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  gmStoreLocks.set(scriptId, tail);
  void tail.then(() => {
    if (gmStoreLocks.get(scriptId) === tail) gmStoreLocks.delete(scriptId);
  });
  return run;
}

async function readGmStore(scriptId: string): Promise<Record<string, unknown>> {
  try {
    const stored = await chrome.storage.local.get(GM_STORE_PREFIX + scriptId);
    const value = stored[GM_STORE_PREFIX + scriptId];
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function writeGmStore(scriptId: string, store: Record<string, unknown>): Promise<void> {
  await chrome.storage.local.set({ [GM_STORE_PREFIX + scriptId]: store });
}

interface GmMenuEntry {
  id: string;
  name: string;
  accessKey?: string;
  /** Shim execution that registered the command (for targeted dispatch). */
  instanceId?: string;
}
type GmMenuMap = Record<string, GmMenuEntry[]>;

async function readAllGmMenus(): Promise<GmMenuMap> {
  try {
    const keys = scripts.map((s) => GM_MENU_PREFIX + s.id);
    if (!keys.length) return {};
    const stored = await chrome.storage.local.get(keys);
    const out: GmMenuMap = {};
    for (const script of scripts) {
      const value = stored[GM_MENU_PREFIX + script.id];
      if (Array.isArray(value) && value.length) out[script.id] = value as GmMenuEntry[];
    }
    return out;
  } catch {
    return {};
  }
}

async function updateGmMenus(
  scriptId: string,
  update: (menus: GmMenuEntry[]) => GmMenuEntry[],
): Promise<void> {
  const stored = await chrome.storage.local.get(GM_MENU_PREFIX + scriptId);
  const current = Array.isArray(stored[GM_MENU_PREFIX + scriptId])
    ? (stored[GM_MENU_PREFIX + scriptId] as GmMenuEntry[])
    : [];
  const next = update(current);
  if (next.length) await chrome.storage.local.set({ [GM_MENU_PREFIX + scriptId]: next });
  else await chrome.storage.local.remove(GM_MENU_PREFIX + scriptId);
}

function hostMatchesConnect(connect: string, hostname: string): boolean {
  const raw = String(connect ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return false;
  if (raw === '*' || raw === 'all') return true;
  if (raw === 'self') return false;
  const withoutScheme = raw.replace(/^[a-z]+:\/\//, '');
  const host = withoutScheme.split('/')[0].split(':')[0];
  const normalized = hostname.toLowerCase();
  if (host.startsWith('*.')) {
    const base = host.slice(2);
    return normalized === base || normalized.endsWith(`.${base}`);
  }
  return normalized === host;
}

function ensureConnectAllowed(script: UserScript, target: URL, pageUrl: string): void {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`GM_xmlhttpRequest 只支持 http/https：${target.href}`);
  }
  const connects = script.connects ?? [];
  if (connects.some((c) => hostMatchesConnect(c, target.hostname))) return;
  try {
    if (pageUrl && new URL(pageUrl).origin === target.origin) return;
  } catch {
    // Invalid page URL: fall through to denial.
  }
  throw new Error(
    `GM_xmlhttpRequest 被 @connect 拒绝：${target.hostname}。在脚本元数据中添加 @connect ${target.hostname} 后重新导入。`,
  );
}

/** Page/frame hostname, preferring sender.url (iframe-correct) over tab.url. */
function senderHostname(sender: chrome.runtime.MessageSender): string {
  const raw = sender.url || sender.tab?.url || '';
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * GM_cookie may only touch the sender's own host (or a parent domain it
 * belongs to) or an explicitly allowed @connect host. Other origins, and
 * `cookie.list` without any scope, are rejected.
 */
function ensureCookieAllowed(
  script: UserScript,
  sender: chrome.runtime.MessageSender,
  args: Record<string, unknown>,
): void {
  const rawUrl = typeof args.url === 'string' && args.url ? args.url : '';
  const rawDomain = typeof args.domain === 'string' && args.domain ? args.domain : '';
  if (!rawUrl && !rawDomain) {
    throw new Error('GM_cookie 需要 url 或 domain（不允许无范围读取全部 Cookie）');
  }
  let targetHost = '';
  if (rawUrl) {
    try {
      targetHost = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      throw new Error('GM_cookie 的 url 无效');
    }
  } else {
    targetHost = rawDomain.replace(/^\./, '').toLowerCase();
  }
  if (!targetHost) throw new Error('GM_cookie 需要 url 或 domain');
  const pageHost = senderHostname(sender);
  if (pageHost) {
    if (targetHost === pageHost) return;
    // `domain=.example.com` covers sub.example.com.
    if (rawDomain && pageHost.endsWith(`.${targetHost}`)) return;
  }
  if ((script.connects ?? []).some((connect) => hostMatchesConnect(connect, targetHost))) return;
  throw new Error(
    `GM_cookie 被同源/@connect 限制拒绝：${targetHost}。在脚本元数据中添加 @connect ${targetHost} 后重新导入。`,
  );
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function gmFetch(
  script: UserScript,
  args: any,
  sender: chrome.runtime.MessageSender,
  clientId: string,
  instanceId: string,
): Promise<Record<string, unknown>> {
  const rawUrl = String(args?.url ?? '');
  const target = new URL(rawUrl);
  ensureConnectAllowed(script, target, sender.url || sender.tab?.url || '');
  const method = String(args?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  const rawHeaders = args?.headers;
  if (rawHeaders && typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (typeof value === 'string') headers[key] = value;
    }
  }
  if (args?.user || args?.password) {
    headers.Authorization = `Basic ${btoa(`${args?.user ?? ''}:${args?.password ?? ''}`)}`;
  }
  let body: BodyInit | undefined;
  let bodyBytes: Uint8Array | null = null;
  if (method !== 'GET' && method !== 'HEAD') {
    if (args?.dataType === 'base64' && typeof args?.data === 'string') {
      const bytes = base64ToBytes(args.data);
      body = bytes.buffer as ArrayBuffer;
      bodyBytes = bytes;
    } else if (typeof args?.data === 'string') {
      body = args.data;
      bodyBytes = new TextEncoder().encode(args.data);
    }
  }
  const wantsBinary =
    args?.responseType === 'arraybuffer' || args?.responseType === 'blob' || args?.binary === true;
  const limit = wantsBinary ? GM_MAX_BINARY_RESPONSE_BYTES : GM_MAX_RESPONSE_BYTES;
  const requestId = String(args?.requestId ?? '');
  const tabId = sender.tab?.id;
  const controller = new AbortController();
  const job: GmXhrJob | null =
    typeof tabId === 'number'
      ? {
          controller,
          scriptId: script.id,
          clientId,
          instanceId,
          requestId,
          tabId,
          frameId: sender.frameId ?? 0,
        }
      : null;
  if (job && requestId) {
    gmXhrJobs.set(gmXhrKey(script.id, clientId, instanceId, requestId), job);
  }
  let duplex: 'half' | undefined;
  let uploadBytes: Uint8Array | null = null;
  let uploadTotal = 0;
  if (job && args?.uploadProgress === true && bodyBytes && bodyBytes.byteLength > 0) {
    uploadBytes = bodyBytes;
    uploadTotal = bodyBytes.byteLength;
    const streamBytes = uploadBytes;
    const total = uploadTotal;
    const step = Math.max(64 * 1024, Math.ceil(total / 20));
    let sent = 0;
    let finished = false;
    const finishUpload = () => {
      if (finished) return;
      finished = true;
      void sendGmXhrEvent(job, 'uploadload', {
        loaded: total,
        total,
        lengthComputable: true,
      });
    };
    body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (finished) return;
        const slice = streamBytes.subarray(sent, Math.min(total, sent + step));
        if (!slice.byteLength) {
          finishUpload();
          controller.close();
          return;
        }
        sent += slice.byteLength;
        controller.enqueue(slice);
        void sendGmXhrEvent(job, 'uploadprogress', {
          loaded: sent,
          total,
          lengthComputable: true,
        });
        if (sent >= total) {
          finishUpload();
          controller.close();
        }
      },
      cancel() {
        finished = true;
      },
    });
    duplex = 'half';
  }
  const timeoutMs =
    Number.isFinite(Number(args?.timeout)) && Number(args.timeout) > 0
      ? Number(args.timeout)
      : 60_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const requestInit: RequestInit & { duplex?: 'half' } = {
      method,
      headers,
      body,
      redirect:
        args?.redirect === 'manual' || args?.redirect === 'error' ? args.redirect : 'follow',
      credentials: args?.anonymous === true ? 'omit' : 'include',
      cache: args?.nocache === true ? 'no-store' : 'default',
      signal: controller.signal,
    };
    if (duplex) requestInit.duplex = duplex;
    let response: Response;
    try {
      response = await fetch(target.href, requestInit);
    } catch (error) {
      if (!duplex || !uploadBytes) throw error;
      // Some Chrome versions refuse streamed request bodies; retry as a plain
      // body and report the upload as complete so callers still settle.
      duplex = undefined;
      const retryBytes = uploadBytes;
      const retryInit: RequestInit = {
        ...requestInit,
        body: retryBytes.slice().buffer as ArrayBuffer,
      };
      response = await fetch(target.href, retryInit);
      if (job) {
        const payload = { loaded: uploadTotal, total: uploadTotal, lengthComputable: true };
        void sendGmXhrEvent(job, 'uploadprogress', payload);
        void sendGmXhrEvent(job, 'uploadload', payload);
      }
    }
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastProgress = 0;
    const wantsProgress = args?.progress === true;
    const total = Number(response.headers.get('content-length')) || 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        received += value.byteLength;
        if (received > limit) {
          controller.abort();
          throw new Error(`GM_xmlhttpRequest 响应超过 ${Math.round(limit / 1024 / 1024)}MB 上限`);
        }
        if (wantsProgress && job) {
          const now = Date.now();
          if (now - lastProgress >= 200) {
            lastProgress = now;
            void sendGmXhrEvent(job, 'progress', {
              loaded: received,
              total: total || undefined,
              lengthComputable: total > 0,
            });
          }
        }
      }
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const responseHeaders = [...response.headers.entries()]
      .map(([key, value]) => `${key}: ${value}`)
      .join('\r\n');
    const result: Record<string, unknown> = {
      status: response.status,
      statusText: response.statusText,
      finalUrl: response.url,
      responseHeaders,
      responseText: new TextDecoder().decode(bytes),
      mime: response.headers.get('content-type')?.split(';')[0]?.trim() || '',
      size: bytes.byteLength,
    };
    if (wantsBinary) result.responseBase64 = bytesToBase64(bytes);
    if (typeof args?.overrideMimeType === 'string' && args.overrideMimeType.trim()) {
      result.mime = args.overrideMimeType.trim();
    }
    return result;
  } catch (error) {
    if (args?.uploadProgress === true && job && !timedOut) {
      void sendGmXhrEvent(job, 'uploaderror', {
        error: String((error as Error)?.message || error),
      });
    }
    if (timedOut) return { timeout: true };
    throw error;
  } finally {
    clearTimeout(timer);
    if (job && requestId) {
      gmXhrJobs.delete(gmXhrKey(script.id, clientId, instanceId, requestId));
    }
  }
}

/**
 * Notify frames where the script can actually run that a GM value changed.
 * Tabs are filtered by the script's match rules (or a manual-run auth); the
 * relay additionally drops frames whose URL does not match.
 */
async function broadcastGmValueChange(
  script: UserScript,
  key: string,
  oldValue: unknown,
  newValue: unknown,
  clientId: string,
  originInstanceId: string,
): Promise<void> {
  const base = {
    type: 'us_gm_value_changed',
    scriptId: script.id,
    key,
    oldValue,
    newValue,
    deleted: newValue === undefined,
    clientId,
    originInstanceId,
  };
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const matchRules = userScriptMatchRuleData(script);
  const targets: Array<{ tabId: number; manual: boolean }> = [];
  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue;
    const tabId = tab.id;
    if (userScriptMatchesUrl(script, tab.url ?? '')) {
      targets.push({ tabId, manual: false });
      continue;
    }
    if (hasManualRunAuth(script.id, tabId, 0)) {
      targets.push({ tabId, manual: true });
      continue;
    }
    // A script that runs in all frames may match only an iframe. Check frame
    // URLs when available; the relay still drops frames that do not match.
    if (
      script.allFrames === true &&
      /^https?:/i.test(tab.url ?? '') &&
      typeof (chrome.webNavigation as any)?.getAllFrames === 'function'
    ) {
      const frames = await (chrome.webNavigation as any).getAllFrames({ tabId }).catch(() => null);
      const frameMatches = (frames ?? []).some(
        (frame: any) =>
          typeof frame?.url === 'string' &&
          frame.url !== 'about:blank' &&
          userScriptMatchesUrl(script, frame.url),
      );
      if (frameMatches) targets.push({ tabId, manual: false });
    }
  }
  await Promise.all(
    targets.map(({ tabId, manual }) => {
      const message = manual
        ? { ...base, skipMatch: true }
        : { ...base, skipMatch: false, matchRules };
      // Automatic scripts opted out of all-frames run only in the top frame;
      // manual runs also target the top frame.
      const options =
        manual || script.allFrames !== true ? { frameId: 0 } : ({} as Record<string, never>);
      return chrome.tabs.sendMessage(tabId, message, options).catch(() => undefined);
    }),
  );
}

/** chrome.downloads requires a relative, filesystem-safe path under Downloads. */
function sanitizeDownloadName(name: unknown, url: string): string {
  let raw = typeof name === 'string' ? name.trim() : '';
  if (!raw) {
    try {
      const parsed = new URL(url);
      raw = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    } catch {
      raw = '';
    }
  }
  raw = raw.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  const parts = raw
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .map(
      (part) =>
        part
          .replace(/[<>:"|?*\p{Cc}]/gu, '_')
          .replace(/[. ]+$/, '')
          .slice(0, 180) || '_',
    );
  return parts.join('/') || 'download';
}

async function sendGmDownloadEvent(
  job: GmDownloadJob,
  event: 'load' | 'error' | 'timeout' | 'progress',
  data: unknown,
): Promise<void> {
  await chrome.tabs
    .sendMessage(
      job.tabId,
      {
        type: 'us_gm_download_event',
        scriptId: job.scriptId,
        instanceId: job.instanceId,
        requestId: job.requestId,
        event,
        data,
      },
      { frameId: job.frameId },
    )
    .catch(() => undefined);
}

function clearGmDownloadJob(job: GmDownloadJob): void {
  if (job.timeoutTimer) {
    clearTimeout(job.timeoutTimer);
    job.timeoutTimer = null;
  }
  gmDownloadJobs.delete(job.downloadId);
}

function ensureGmDownloadListener(): void {
  if (gmDownloadsListenerReady) return;
  gmDownloadsListenerReady = true;
  chrome.downloads.onChanged.addListener((delta) => {
    const job = gmDownloadJobs.get(delta.id);
    if (!job || job.settled) return;
    const state = delta.state?.current;
    if (state === 'interrupted') {
      job.settled = true;
      clearGmDownloadJob(job);
      void sendGmDownloadEvent(job, 'error', {
        error: delta.error?.current || 'interrupted',
        details: delta,
      });
      return;
    }
    if (state === 'complete') {
      job.settled = true;
      clearGmDownloadJob(job);
      void chrome.downloads
        .search({ id: delta.id })
        .then(([item]) =>
          sendGmDownloadEvent(job, 'load', {
            id: delta.id,
            filename: item?.filename,
            fileSize: item?.fileSize,
            mime: item?.mime,
            finalUrl: item?.finalUrl,
            url: item?.url,
          }),
        )
        .catch(() =>
          sendGmDownloadEvent(job, 'load', {
            id: delta.id,
            filename: undefined,
            fileSize: undefined,
          }),
        );
      return;
    }
    // Chrome emits byte deltas at runtime, but the published TS types omit them.
    const progressDelta = delta as chrome.downloads.DownloadDelta & {
      bytesReceived?: { current: number };
      totalBytes?: { current: number };
    };
    if (progressDelta.bytesReceived || progressDelta.totalBytes) {
      const now = Date.now();
      if (now - job.lastProgressAt < 500) return;
      job.lastProgressAt = now;
      const total = progressDelta.totalBytes?.current;
      void sendGmDownloadEvent(job, 'progress', {
        loaded: progressDelta.bytesReceived?.current ?? 0,
        total,
        lengthComputable: typeof total === 'number' && total > 0,
      });
    }
  });
}

async function startGmDownload(
  script: UserScript,
  args: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  clientId: string,
  instanceId: string,
): Promise<{ id: number }> {
  if (!userScriptHasGmGrant(script, 'GM_download')) {
    throw new Error('脚本未声明 @grant GM_download');
  }
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') throw new Error('GM_download 必须从页面发起');
  const url = String(args.url ?? '');
  if (!/^(https?:|data:)/i.test(url)) {
    throw new Error('GM_download 仅支持 http/https/data URL');
  }
  const filename = sanitizeDownloadName(args.name, url);
  const options: chrome.downloads.DownloadOptions = {
    url,
    filename,
    saveAs: args.saveAs === true,
    conflictAction:
      args.conflictAction === 'overwrite' || args.conflictAction === 'prompt'
        ? args.conflictAction
        : 'uniquify',
  };
  if (args.headers && typeof args.headers === 'object') {
    const headers = Object.entries(args.headers as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'string')
      .map(([name, value]) => ({ name, value: String(value) }));
    if (headers.length) options.headers = headers;
  }
  let downloadId: number;
  try {
    downloadId = await chrome.downloads.download(options);
  } catch (error) {
    // Chrome rejects some custom headers; retry without them once.
    if (!options.headers) throw error;
    delete options.headers;
    downloadId = await chrome.downloads.download(options);
  }
  ensureGmDownloadListener();
  const job: GmDownloadJob = {
    downloadId,
    scriptId: script.id,
    requestId: String(args.requestId ?? ''),
    clientId,
    instanceId,
    tabId,
    frameId: sender.frameId ?? 0,
    timeoutTimer: null,
    lastProgressAt: 0,
    settled: false,
  };
  const timeout = Number(args.timeout);
  if (Number.isFinite(timeout) && timeout > 0) {
    job.timeoutTimer = setTimeout(() => {
      if (job.settled) return;
      job.settled = true;
      clearGmDownloadJob(job);
      void chrome.downloads.cancel(downloadId).catch(() => undefined);
      void sendGmDownloadEvent(job, 'timeout', { error: 'timeout' });
    }, timeout);
  }
  gmDownloadJobs.set(downloadId, job);
  return { id: downloadId };
}

const GM_TAB_STORE_PREFIX = 'us-gm-tab:';

function gmTabStoreKey(scriptId: string, tabId: number): string {
  return `${GM_TAB_STORE_PREFIX}${scriptId}:${tabId}`;
}

/**
 * Indexes let tab close and GM_getTabs avoid `storage.local.get(null)`:
 * - `us-gm-tab-index:<tabId>`   -> script ids stored for that tab
 * - `us-gm-tab-script:<scriptId>` -> tab ids stored for that script
 */
let gmTabIndexTail: Promise<void> = Promise.resolve();
function withGmTabIndexLock<T>(task: () => Promise<T>): Promise<T> {
  const run = gmTabIndexTail.then(task, task);
  gmTabIndexTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function updateGmTabIndexes(
  scriptId: string,
  tabId: number,
  present: boolean,
): Promise<void> {
  await withGmTabIndexLock(async () => {
    const tabIndexKey = `${GM_TAB_INDEX_PREFIX}${tabId}`;
    const scriptIndexKey = `${GM_TAB_SCRIPT_INDEX_PREFIX}${scriptId}`;
    const stored = await chrome.storage.local.get([tabIndexKey, scriptIndexKey]);
    const scriptIds = new Set<string>(
      Array.isArray(stored[tabIndexKey]) ? (stored[tabIndexKey] as string[]) : [],
    );
    const tabIds = new Set<number>(
      Array.isArray(stored[scriptIndexKey])
        ? (stored[scriptIndexKey] as number[]).filter((id) => Number.isInteger(id))
        : [],
    );
    if (present) {
      scriptIds.add(scriptId);
      tabIds.add(tabId);
    } else {
      scriptIds.delete(scriptId);
      tabIds.delete(tabId);
    }
    const updates: Record<string, unknown> = {};
    const removals: string[] = [];
    if (scriptIds.size) updates[tabIndexKey] = [...scriptIds];
    else removals.push(tabIndexKey);
    if (tabIds.size) updates[scriptIndexKey] = [...tabIds];
    else removals.push(scriptIndexKey);
    if (Object.keys(updates).length) await chrome.storage.local.set(updates);
    if (removals.length) await chrome.storage.local.remove(removals);
  });
}

/** One-time migration: index legacy `us-gm-tab:<script>:<tab>` entries. */
async function migrateLegacyGmTabIndexes(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(GM_TAB_INDEX_VERSION_KEY);
    if (stored[GM_TAB_INDEX_VERSION_KEY] === 1) return;
    const all = await chrome.storage.local.get(null);
    const tabIndexes = new Map<number, Set<string>>();
    const scriptIndexes = new Map<string, Set<number>>();
    for (const key of Object.keys(all)) {
      if (!key.startsWith(GM_TAB_STORE_PREFIX)) continue;
      const rest = key.slice(GM_TAB_STORE_PREFIX.length);
      const separator = rest.lastIndexOf(':');
      if (separator <= 0) continue;
      const scriptId = rest.slice(0, separator);
      const tabId = Number(rest.slice(separator + 1));
      if (!scriptId || !Number.isInteger(tabId)) continue;
      if (!tabIndexes.has(tabId)) tabIndexes.set(tabId, new Set());
      tabIndexes.get(tabId)!.add(scriptId);
      if (!scriptIndexes.has(scriptId)) scriptIndexes.set(scriptId, new Set());
      scriptIndexes.get(scriptId)!.add(tabId);
    }
    const updates: Record<string, unknown> = { [GM_TAB_INDEX_VERSION_KEY]: 1 };
    for (const [tabId, ids] of tabIndexes) {
      updates[`${GM_TAB_INDEX_PREFIX}${tabId}`] = [...ids];
    }
    for (const [scriptId, ids] of scriptIndexes) {
      updates[`${GM_TAB_SCRIPT_INDEX_PREFIX}${scriptId}`] = [...ids];
    }
    await chrome.storage.local.set(updates);
  } catch (error: any) {
    console.debug(`${LOG_PREFIX} GM tab index migration skipped:`, error?.message || error);
  }
}

async function sendGmNotificationEvent(
  job: GmNotificationJob,
  event: 'click' | 'closed' | 'timeout' | 'button',
  byUser = false,
  buttonIndex?: number,
): Promise<void> {
  await chrome.tabs
    .sendMessage(
      job.tabId,
      {
        type: 'us_gm_notification_event',
        scriptId: job.scriptId,
        instanceId: job.instanceId,
        requestId: job.requestId,
        event,
        byUser,
        buttonIndex,
      },
      { frameId: job.frameId },
    )
    .catch(() => undefined);
}

async function createGmNotification(
  script: UserScript,
  args: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  clientId: string,
  instanceId: string,
): Promise<{ id: string }> {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') throw new Error('GM_notification 必须从页面发起');
  const requestId = String(args.requestId ?? '');
  // Include the per-execution instance so two shims of the same script cannot
  // collide on one notification id.
  const notificationId =
    `cmp-us-${script.id}-${clientId.slice(0, 8)}-${instanceId.slice(0, 12)}-${requestId}`.slice(
      0,
      160,
    );
  const title = String(args.title ?? script.name ?? 'ChromaBridge').slice(0, 120);
  const text = String(args.text ?? '').slice(0, 500);
  const progress = Number(args.progress);
  const iconUrl =
    typeof args.iconUrl === 'string' && /^(https?:|data:)/i.test(args.iconUrl)
      ? args.iconUrl
      : chrome.runtime.getURL('icon/128.png');
  const options: chrome.notifications.NotificationOptions<true> = {
    type: Number.isFinite(progress) ? 'progress' : 'basic',
    iconUrl,
    title,
    message: text,
    silent: args.silent === true,
  };
  if (Number.isFinite(progress)) {
    options.progress = Math.max(0, Math.min(100, Math.round(progress)));
  }
  if (Array.isArray(args.buttons)) {
    const buttons = (args.buttons as unknown[])
      .slice(0, 2)
      .map((button) => {
        if (typeof button === 'string') return { title: button.slice(0, 60) };
        const entry =
          button && typeof button === 'object' ? (button as Record<string, unknown>) : {};
        const title = String(entry.title ?? '').slice(0, 60);
        const icon =
          typeof entry.iconUrl === 'string' && /^(https?:|data:)/i.test(entry.iconUrl)
            ? entry.iconUrl
            : undefined;
        return title ? { title, ...(icon ? { iconUrl: icon } : {}) } : null;
      })
      .filter((button): button is { title: string; iconUrl?: string } => button !== null);
    if (buttons.length) options.buttons = buttons;
  }
  await chrome.notifications.create(notificationId, options);
  const job: GmNotificationJob = {
    notificationId,
    scriptId: script.id,
    clientId,
    instanceId,
    requestId,
    tabId,
    frameId: sender.frameId ?? 0,
    timer: null,
  };
  const timeout = Number(args.timeout);
  if (Number.isFinite(timeout) && timeout > 0) {
    job.timer = setTimeout(() => {
      void chrome.notifications.clear(notificationId);
      gmNotifications.delete(notificationId);
      void sendGmNotificationEvent(job, 'timeout');
    }, timeout);
  }
  gmNotifications.set(notificationId, job);
  return { id: notificationId };
}

async function openGmTab(
  script: UserScript,
  args: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  clientId: string,
  instanceId: string,
): Promise<{ id: number | null }> {
  const url = String(args.url ?? '');
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GM_openInTab 只支持 http/https');
  }
  const originTabId = sender.tab?.id;
  if (typeof originTabId !== 'number') throw new Error('GM_openInTab 必须从页面发起');
  const requestId = String(args.requestId ?? '');
  const key = gmOpenedTabKey(script.id, clientId, instanceId, requestId);
  const job: GmOpenedTab = {
    tabId: null,
    scriptId: script.id,
    clientId,
    instanceId,
    requestId,
    originTabId,
    frameId: sender.frameId ?? 0,
    canceled: false,
  };
  gmOpenedTabs.set(key, job);
  const index =
    args.insert === true && typeof sender.tab?.index === 'number'
      ? sender.tab.index + 1
      : undefined;
  try {
    let tab: chrome.tabs.Tab | undefined;
    if (args.incognito === true) {
      try {
        const win = await chrome.windows.create({
          url,
          incognito: true,
          focused: args.active === true,
        });
        tab = win.tabs?.[0];
        if (!tab && win.id !== undefined) {
          const [first] = await chrome.tabs.query({ windowId: win.id });
          tab = first;
        }
      } catch {
        // Incognito may be disabled for this extension; fall back to a normal tab.
        tab = undefined;
      }
    }
    if (!tab) {
      tab = await chrome.tabs.create({ url, active: args.active === true, index });
    }
    job.tabId = tab.id ?? null;
    if (job.canceled && tab.id !== undefined) {
      await chrome.tabs.remove(tab.id).catch(() => undefined);
      gmOpenedTabs.delete(key);
    }
    return { id: tab.id ?? null };
  } catch (error) {
    gmOpenedTabs.delete(key);
    throw error;
  }
}

interface PersistedGmWebRequest {
  id: string;
  scriptId: string;
  clientId: string;
  instanceId: string;
  requestId: string;
  originTabId: number;
  frameId: number;
  entries: Array<{ source: string; flags: string; action: string }>;
  ruleIds: number[];
}

function sessionArea(): chrome.storage.StorageArea | null {
  return (chrome.storage as unknown as { session?: chrome.storage.StorageArea }).session ?? null;
}

function serializeGmWebRequest(reg: GmWebRequestRegistration): PersistedGmWebRequest {
  return {
    id: reg.id,
    scriptId: reg.scriptId,
    clientId: reg.clientId,
    instanceId: reg.instanceId,
    requestId: reg.requestId,
    originTabId: reg.originTabId,
    frameId: reg.frameId,
    entries: reg.entries.map(({ matcher, action }) => ({
      source: matcher.source,
      flags: matcher.flags,
      action,
    })),
    ruleIds: [...reg.ruleIds],
  };
}

async function persistGmWebRequests(): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  try {
    await session.set({
      [GM_WEBREQ_SESSION_KEY]: [...gmWebRequests.values()].map(serializeGmWebRequest),
    });
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} GM_webRequest session persist failed:`, error?.message || error);
  }
}

let gmWebRequestListenerInstalled = false;

function gmWebRequestListener(details: chrome.webRequest.WebRequestBodyDetails): void {
  for (const registration of gmWebRequests.values()) {
    // The DNR rule is scoped to the origin tab; the callback must be too, or
    // matching requests in other tabs are reported to the wrong script.
    if (details.tabId !== registration.originTabId) continue;
    const matched = registration.entries.filter((entry) => entry.matcher.test(details.url));
    if (!matched.length) continue;
    // DNR gives allow (skip) rules precedence, so report that action.
    const hit = matched.find((entry) => entry.action === 'skip') ?? matched[0];
    void chrome.tabs
      .sendMessage(
        registration.originTabId,
        {
          type: 'us_gm_webrequest_event',
          scriptId: registration.scriptId,
          instanceId: registration.instanceId,
          requestId: registration.requestId,
          event: 'webRequest',
          action: hit.action,
          data: {
            requestId: details.requestId,
            url: details.url,
            method: details.method,
            type: details.type,
            tabId: details.tabId,
            frameId: details.frameId,
            timeStamp: details.timeStamp,
            initiator: details.initiator,
          },
        },
        { frameId: registration.frameId },
      )
      .catch(() => undefined);
  }
}

/**
 * The global onBeforeRequest listener is expensive (every request in every
 * tab). Install it only while at least one GM_webRequest registration exists;
 * remove it as soon as the last one is gone.
 */
function ensureGmWebRequestListener(): void {
  if (gmWebRequests.size === 0) {
    if (!gmWebRequestListenerInstalled) return;
    try {
      chrome.webRequest.onBeforeRequest.removeListener(gmWebRequestListener);
    } catch {
      // Listener may already be gone after a restart.
    }
    gmWebRequestListenerInstalled = false;
    return;
  }
  if (gmWebRequestListenerInstalled) return;
  try {
    chrome.webRequest.onBeforeRequest.addListener(gmWebRequestListener, {
      urls: ['<all_urls>'],
    });
    gmWebRequestListenerInstalled = true;
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} GM_webRequest listener install failed:`, error?.message || error);
  }
}

/**
 * Rehydrate registrations after a service-worker restart. Session DNR rules
 * survive a worker restart but the in-memory map and rule-id counter do not,
 * so reconstruct both from session storage and the live rule set.
 */
async function restoreGmWebRequests(): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  let saved: PersistedGmWebRequest[] = [];
  try {
    const stored = await session.get(GM_WEBREQ_SESSION_KEY);
    const raw = stored?.[GM_WEBREQ_SESSION_KEY];
    if (Array.isArray(raw)) saved = raw as PersistedGmWebRequest[];
  } catch {
    saved = [];
  }

  let sessionRules: chrome.declarativeNetRequest.Rule[] | null = null;
  try {
    sessionRules = await chrome.declarativeNetRequest.getSessionRules();
  } catch {
    sessionRules = null;
  }

  const restored = new Map<string, GmWebRequestRegistration>();
  const persistedRuleIds = new Set<number>();
  for (const item of saved) {
    if (!item || typeof item.id !== 'string' || !Array.isArray(item.entries)) continue;
    const entries: Array<{ matcher: RegExp; action: string }> = [];
    for (const entry of item.entries) {
      if (!entry || typeof entry.source !== 'string') continue;
      try {
        entries.push({
          // Strip /g: a stateful lastIndex makes repeated .test() calls skip
          // every other request.
          matcher: new RegExp(entry.source, (entry.flags || 'i').replace(/g/g, '')),
          action: String(entry.action || 'cancel'),
        });
      } catch {
        // Skip a rule whose regex no longer compiles.
      }
    }
    const ruleIds = Array.isArray(item.ruleIds)
      ? item.ruleIds.filter((id): id is number => Number.isInteger(id))
      : [];
    if (!entries.length || !ruleIds.length) continue;
    for (const id of ruleIds) persistedRuleIds.add(id);
    restored.set(item.id, {
      id: item.id,
      scriptId: String(item.scriptId ?? ''),
      clientId: String(item.clientId ?? ''),
      instanceId: String(item.instanceId ?? ''),
      requestId: String(item.requestId ?? ''),
      originTabId: Number(item.originTabId) || -1,
      frameId: Number(item.frameId) || 0,
      entries,
      ruleIds,
    });
  }

  // Registrations belong to scripts that may have been deleted or disabled
  // while the worker was asleep.
  const enabledScripts = new Set(scripts.filter((s) => s.enabled).map((s) => s.id));
  for (const [id, registration] of restored) {
    if (!enabledScripts.has(registration.scriptId)) restored.delete(id);
  }

  let rulesKnown = false;
  if (sessionRules) {
    rulesKnown = true;
    // Drop registrations whose rules vanished with the session.
    const present = new Set(sessionRules.map((rule) => rule.id));
    for (const [id, registration] of restored) {
      registration.ruleIds = registration.ruleIds.filter((ruleId) => present.has(ruleId));
      if (!registration.ruleIds.length) restored.delete(id);
    }
  }

  const activeRuleIds = new Set<number>();
  for (const registration of restored.values()) {
    for (const ruleId of registration.ruleIds) activeRuleIds.add(ruleId);
  }

  let nextId = gmWebRequestRuleId;
  for (const id of persistedRuleIds) nextId = Math.max(nextId, id);
  if (sessionRules) {
    for (const rule of sessionRules) nextId = Math.max(nextId, rule.id);
    // Session rules only belong to this module, so anything not referenced by
    // a live registration is an orphan from a previous worker.
    const orphanIds = sessionRules.map((rule) => rule.id).filter((id) => !activeRuleIds.has(id));
    if (orphanIds.length) {
      try {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: orphanIds });
      } catch (error: any) {
        console.warn(
          `${LOG_PREFIX} GM_webRequest orphan reconcile failed:`,
          error?.message || error,
        );
      }
    }
  }

  gmWebRequests.clear();
  for (const [id, registration] of restored) gmWebRequests.set(id, registration);
  gmWebRequestRuleId = nextId + 1;
  ensureGmWebRequestListener();
  if (restored.size !== saved.length || rulesKnown) await persistGmWebRequests();
}

async function registerGmWebRequest(
  script: UserScript,
  args: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  clientId: string,
  instanceId: string,
): Promise<{ id: string }> {
  const originTabId = sender.tab?.id;
  if (typeof originTabId !== 'number') throw new Error('GM_webRequest 必须从页面发起');
  const requestId = String(args.requestId ?? '');
  const rawRules = Array.isArray(args.rules) ? args.rules.slice(0, 32) : [];
  const entries: Array<{ matcher: RegExp; action: string }> = [];
  const rules: chrome.declarativeNetRequest.Rule[] = [];
  const ruleIds: number[] = [];
  for (const raw of rawRules) {
    if (!raw || typeof raw !== 'object') continue;
    const rule = raw as Record<string, unknown>;
    const selector = String(rule.selector ?? '');
    if (!selector) continue;
    const parsedMatcher = includeRuleToRegExp(selector);
    if (!parsedMatcher) continue;
    // Strip /g: a stateful lastIndex makes repeated .test() calls skip every
    // other request.
    const matcher = parsedMatcher.flags.includes('g')
      ? new RegExp(parsedMatcher.source, parsedMatcher.flags.replace(/g/g, ''))
      : parsedMatcher;
    const id = gmWebRequestRuleId++;
    const requested = String(rule.action ?? 'cancel');
    const action =
      requested === 'skip' || requested === 'redirect' || requested === 'modify'
        ? requested
        : 'cancel';
    const dnrAction = (
      action === 'redirect' && typeof rule.redirect === 'string'
        ? { type: 'redirect', redirect: { url: String(rule.redirect) } }
        : action === 'modify' && rule.headers && typeof rule.headers === 'object'
          ? {
              type: 'modifyHeaders',
              requestHeaders: Object.entries(rule.headers as Record<string, unknown>)
                .filter(([, value]) => value !== undefined && value !== null)
                .map(([header, value]) => ({
                  header,
                  operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
                  value: String(value),
                })),
            }
          : action === 'skip'
            ? { type: 'allow' }
            : { type: 'block' }
    ) as chrome.declarativeNetRequest.RuleAction;
    rules.push({
      id,
      priority: action === 'skip' ? 3 : 2,
      action: dnrAction,
      condition: {
        regexFilter: matcher.source,
        isUrlFilterCaseSensitive: false,
        // Scope the rule to the tab that registered it. Without tabIds a
        // GM_webRequest rule cancels/redirects matching traffic in every tab.
        tabIds: [originTabId],
        resourceTypes: [
          'main_frame',
          'sub_frame',
          'stylesheet',
          'script',
          'image',
          'font',
          'object',
          'xmlhttprequest',
          'ping',
          'csp_report',
          'media',
          'websocket',
          'other',
        ] as chrome.declarativeNetRequest.ResourceType[],
      },
    });
    entries.push({ matcher, action });
    ruleIds.push(id);
  }
  if (!rules.length) throw new Error('GM_webRequest 没有可用规则');

  const registrationId = gmWebRequestKey(script.id, clientId, instanceId, requestId);
  const existing = gmWebRequests.get(registrationId);
  if (existing) {
    // Await removal so the new rules cannot race the old ones (duplicate ids).
    await chrome.declarativeNetRequest
      .updateSessionRules({ removeRuleIds: existing.ruleIds })
      .catch(() => undefined);
    gmWebRequests.delete(registrationId);
  }
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: rules });
  } catch (error: any) {
    // Surface the failure to the caller; a fire-and-forget failure left the
    // script believing it was active. (Allocated ids are not rolled back:
    // gaps are harmless and rollback would race concurrent registrations.)
    await persistGmWebRequests();
    throw new Error(`GM_webRequest 规则注册失败：${error?.message || error}`);
  }
  gmWebRequests.set(registrationId, {
    id: registrationId,
    scriptId: script.id,
    clientId,
    instanceId,
    requestId,
    originTabId,
    frameId: sender.frameId ?? 0,
    entries,
    ruleIds,
  });
  ensureGmWebRequestListener();
  await persistGmWebRequests();
  return { id: registrationId };
}

async function unregisterGmWebRequest(
  scriptId: string,
  clientId: string,
  instanceId: string,
  requestId: string,
): Promise<boolean> {
  const registrationId = gmWebRequestKey(scriptId, clientId, instanceId, requestId);
  const registration = gmWebRequests.get(registrationId);
  if (!registration || registration.scriptId !== scriptId) return false;
  gmWebRequests.delete(registrationId);
  if (registration.ruleIds.length) {
    await chrome.declarativeNetRequest
      .updateSessionRules({ removeRuleIds: registration.ruleIds })
      .catch(() => undefined);
  }
  ensureGmWebRequestListener();
  await persistGmWebRequests();
  return true;
}

async function removeGmWebRequestsForScript(scriptId: string): Promise<void> {
  const ruleIds: number[] = [];
  for (const [key, registration] of gmWebRequests) {
    if (registration.scriptId !== scriptId) continue;
    ruleIds.push(...registration.ruleIds);
    gmWebRequests.delete(key);
  }
  if (!ruleIds.length) return;
  await chrome.declarativeNetRequest
    .updateSessionRules({ removeRuleIds: ruleIds })
    .catch(() => undefined);
  ensureGmWebRequestListener();
  await persistGmWebRequests();
}

async function handleGmRpc(message: any, sender: chrome.runtime.MessageSender): Promise<any> {
  if (!sender.tab) throw new Error('GM bridge calls must come from a page');
  // The relay echoes the shared token from its authenticated MessagePort. The
  // real authorization boundary is the URL check below, but rejecting unknown
  // tokens keeps forged/queued bridge traffic away from the service worker.
  const token = String(message?.token ?? '');
  if (!bridgeToken || token !== bridgeToken) throw new Error('GM bridge token 无效');
  const scriptId = String(message?.scriptId ?? '');
  const instanceId = String(message?.instanceId ?? '');
  const script = scripts.find((s) => s.id === scriptId);
  if (!script || !script.enabled) throw new Error('脚本不存在或已停用');
  const tabId = sender.tab?.id;
  const frameId = sender.frameId ?? 0;
  const senderUrl = sender.url || sender.tab?.url || '';
  const authorized =
    (typeof tabId === 'number' && (await hasManualRunAuthAsync(scriptId, tabId, frameId))) ||
    userScriptMatchesUrl(script, senderUrl);
  if (!authorized) throw new Error('脚本未在此页面授权运行（URL 不匹配且没有手动运行授权）');
  if (typeof tabId === 'number') recordGmInstance(scriptId, tabId, frameId, instanceId);
  const args = message?.args && typeof message.args === 'object' ? message.args : {};
  const op = String(message?.op ?? '');
  const requiredGrants = GM_OP_GRANTS[op];
  if (requiredGrants && !requiredGrants.some((grant) => userScriptHasGmGrant(script, grant))) {
    throw new Error(`${op} 需要 @grant ${requiredGrants[0]}`);
  }

  switch (op) {
    case 'ping':
      return true;
    case 'storage.list':
      return readGmStore(scriptId);
    case 'storage.set': {
      const key = String(args.key ?? '');
      if (!key) throw new Error('storage.set 缺少 key');
      return withGmStoreLock(scriptId, async () => {
        const store = await readGmStore(scriptId);
        const oldValue = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined;
        store[key] = args.value;
        await writeGmStore(scriptId, store);
        void broadcastGmValueChange(
          script,
          key,
          oldValue,
          args.value,
          String(message.clientId ?? ''),
          instanceId,
        ).catch(() => undefined);
        return true;
      });
    }
    case 'storage.delete': {
      const key = String(args.key ?? '');
      return withGmStoreLock(scriptId, async () => {
        const store = await readGmStore(scriptId);
        const oldValue = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined;
        delete store[key];
        await writeGmStore(scriptId, store);
        void broadcastGmValueChange(
          script,
          key,
          oldValue,
          undefined,
          String(message.clientId ?? ''),
          instanceId,
        ).catch(() => undefined);
        return true;
      });
    }
    case 'storage.setMany': {
      const values =
        args.values && typeof args.values === 'object'
          ? (args.values as Record<string, unknown>)
          : {};
      const keys = Object.keys(values);
      if (!keys.length) return true;
      return withGmStoreLock(scriptId, async () => {
        const store = await readGmStore(scriptId);
        const oldValues = new Map<string, unknown>();
        for (const key of keys) {
          oldValues.set(
            key,
            Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined,
          );
          store[key] = values[key];
        }
        await writeGmStore(scriptId, store);
        const clientId = String(message.clientId ?? '');
        for (const key of keys) {
          void broadcastGmValueChange(
            script,
            key,
            oldValues.get(key),
            values[key],
            clientId,
            instanceId,
          ).catch(() => undefined);
        }
        return true;
      });
    }
    case 'storage.deleteMany': {
      const keys = Array.isArray(args.keys) ? args.keys.map(String).filter(Boolean) : [];
      if (!keys.length) return true;
      return withGmStoreLock(scriptId, async () => {
        const store = await readGmStore(scriptId);
        const oldValues = new Map<string, unknown>();
        for (const key of keys) {
          oldValues.set(
            key,
            Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined,
          );
          delete store[key];
        }
        await writeGmStore(scriptId, store);
        const clientId = String(message.clientId ?? '');
        for (const key of keys) {
          void broadcastGmValueChange(
            script,
            key,
            oldValues.get(key),
            undefined,
            clientId,
            instanceId,
          ).catch(() => undefined);
        }
        return true;
      });
    }
    case 'download.start':
      return startGmDownload(script, args, sender, String(message.clientId ?? ''), instanceId);
    case 'download.abort': {
      const downloadId = Number(args.downloadId);
      const clientId = String(message.clientId ?? '');
      const job = gmDownloadJobs.get(downloadId);
      if (
        !job ||
        job.scriptId !== scriptId ||
        job.clientId !== clientId ||
        job.instanceId !== instanceId
      ) {
        return false;
      }
      job.settled = true;
      clearGmDownloadJob(job);
      await chrome.downloads.cancel(downloadId).catch(() => undefined);
      return true;
    }
    case 'xhr':
      return gmFetch(script, args, sender, String(message.clientId ?? ''), instanceId);
    case 'xhr.abort': {
      const key = gmXhrKey(
        scriptId,
        String(message.clientId ?? ''),
        instanceId,
        String(args.requestId ?? ''),
      );
      const job = gmXhrJobs.get(key);
      if (!job || job.scriptId !== scriptId || job.instanceId !== instanceId) return false;
      job.controller.abort();
      gmXhrJobs.delete(key);
      return true;
    }
    case 'openInTab':
      return openGmTab(script, args, sender, String(message.clientId ?? ''), instanceId);
    case 'openInTab.close': {
      const key = gmOpenedTabKey(
        scriptId,
        String(message.clientId ?? ''),
        instanceId,
        String(args.requestId ?? ''),
      );
      const job = gmOpenedTabs.get(key);
      if (!job || job.scriptId !== scriptId || job.instanceId !== instanceId) return false;
      job.canceled = true;
      if (job.tabId !== null) {
        await chrome.tabs.remove(job.tabId).catch(() => undefined);
      }
      gmOpenedTabs.delete(key);
      return true;
    }
    case 'cookie.list': {
      ensureCookieAllowed(script, sender, args);
      return chrome.cookies.getAll({
        url: args.url ? String(args.url) : undefined,
        name: args.name ? String(args.name) : undefined,
        domain: args.domain ? String(args.domain) : undefined,
        path: args.path ? String(args.path) : undefined,
        secure: typeof args.secure === 'boolean' ? args.secure : undefined,
        session: typeof args.session === 'boolean' ? args.session : undefined,
        storeId: args.storeId ? String(args.storeId) : undefined,
      });
    }
    case 'cookie.set': {
      ensureCookieAllowed(script, sender, args);
      if (!args.url) throw new Error('cookie.set 缺少 url');
      return chrome.cookies.set({
        url: String(args.url ?? ''),
        name: String(args.name ?? ''),
        value: String(args.value ?? ''),
        domain: args.domain ? String(args.domain) : undefined,
        path: args.path ? String(args.path) : undefined,
        secure: typeof args.secure === 'boolean' ? args.secure : undefined,
        httpOnly: typeof args.httpOnly === 'boolean' ? args.httpOnly : undefined,
        expirationDate: Number.isFinite(Number(args.expirationDate))
          ? Number(args.expirationDate)
          : undefined,
        sameSite: args.sameSite,
        storeId: args.storeId ? String(args.storeId) : undefined,
      });
    }
    case 'cookie.delete': {
      ensureCookieAllowed(script, sender, args);
      if (!args.url) throw new Error('cookie.delete 缺少 url');
      return chrome.cookies.remove({
        url: String(args.url ?? ''),
        name: String(args.name ?? ''),
        storeId: args.storeId ? String(args.storeId) : undefined,
      });
    }
    case 'tab.get': {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number') throw new Error('GM_getTab 必须从页面发起');
      const key = gmTabStoreKey(scriptId, tabId);
      const stored = await chrome.storage.local.get(key);
      return stored[key] ?? {};
    }
    case 'tab.save': {
      const tabId = sender.tab?.id;
      if (typeof tabId !== 'number') throw new Error('GM_saveTab 必须从页面发起');
      await chrome.storage.local.set({ [gmTabStoreKey(scriptId, tabId)]: args.value ?? {} });
      await updateGmTabIndexes(scriptId, tabId, true);
      return true;
    }
    case 'tab.all': {
      // Use the per-script index instead of scanning every storage key.
      const indexKey = `${GM_TAB_SCRIPT_INDEX_PREFIX}${scriptId}`;
      const indexed = await chrome.storage.local.get(indexKey);
      let tabIds: number[] = Array.isArray(indexed[indexKey])
        ? (indexed[indexKey] as number[])
        : [];
      if (!tabIds.length) {
        // Legacy/lost index: repair from storage once, then use the index.
        const all = await chrome.storage.local.get(null);
        const prefix = `${GM_TAB_STORE_PREFIX}${scriptId}:`;
        tabIds = Object.keys(all)
          .filter((key) => key.startsWith(prefix))
          .map((key) => Number(key.slice(prefix.length)))
          .filter((id) => Number.isInteger(id));
        for (const tabId of tabIds) await updateGmTabIndexes(scriptId, tabId, true);
      }
      if (!tabIds.length) return {};
      const keys = tabIds.map((tabId) => gmTabStoreKey(scriptId, tabId));
      const stored = await chrome.storage.local.get(keys);
      const out: Record<string, unknown> = {};
      for (const tabId of tabIds) {
        const key = gmTabStoreKey(scriptId, tabId);
        if (Object.prototype.hasOwnProperty.call(stored, key)) {
          out[String(tabId)] = stored[key];
        }
      }
      return out;
    }
    case 'notification.create':
      return createGmNotification(script, args, sender, String(message.clientId ?? ''), instanceId);
    case 'notification.clear': {
      const notificationId = String(args.id ?? '');
      const clientId = String(message.clientId ?? '');
      const job = gmNotifications.get(notificationId);
      if (
        !job ||
        job.scriptId !== scriptId ||
        job.clientId !== clientId ||
        job.instanceId !== instanceId
      ) {
        return false;
      }
      if (job.timer) clearTimeout(job.timer);
      gmNotifications.delete(notificationId);
      await chrome.notifications.clear(notificationId);
      return true;
    }
    case 'webRequest.register':
      return registerGmWebRequest(script, args, sender, String(message.clientId ?? ''), instanceId);
    case 'webRequest.unregister':
      return unregisterGmWebRequest(
        scriptId,
        String(message.clientId ?? ''),
        instanceId,
        String(args.requestId ?? ''),
      );
    case 'menu.register': {
      const entry: GmMenuEntry = {
        id: String(args.id ?? ''),
        name: String(args.name ?? '命令'),
        accessKey: args.accessKey ? String(args.accessKey) : undefined,
        instanceId: instanceId || undefined,
      };
      if (!entry.id) throw new Error('menu.register 缺少 id');
      await updateGmMenus(scriptId, (menus) => [...menus.filter((m) => m.id !== entry.id), entry]);
      return true;
    }
    case 'menu.unregister': {
      const id = String(args.id ?? '');
      await updateGmMenus(scriptId, (menus) => menus.filter((m) => m.id !== id));
      return true;
    }
    default:
      throw new Error(`不支持的 GM 操作：${op}`);
  }
}

const PLACEHOLDER_SCRIPT_NAME = '(未命名脚本)';

/** Stable, dependency-free fingerprint used to tell headerless scripts apart. */
function codeFingerprint(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16).padStart(8, '0')}:${code.length}`;
}

function importDedupeKey(script: UserScript): string {
  // Headerless scripts share the placeholder name. Without the code
  // fingerprint every headerless paste/file would "update" the previous one.
  if (script.unnamedImport || !script.name || script.name === PLACEHOLDER_SCRIPT_NAME) {
    return `${script.name}\u0000${codeFingerprint(script.code ?? '')}`;
  }
  return `${script.name}\u0000${script.namespace ?? ''}`;
}

async function importUserScriptFiles(
  texts: string[],
  fileNames?: string[],
): Promise<{
  imported: Array<{ id: string; name: string; warnings: string[]; updated?: boolean }>;
  warnings: string[];
  updated: number;
}> {
  const list = await loadScripts();
  const baseOrder = Math.max(0, ...list.map((s) => s.order || 0));
  const imported: Array<{ id: string; name: string; warnings: string[]; updated?: boolean }> = [];
  const warnings: string[] = [];
  const next = [...list];
  let updated = 0;
  let addedCount = 0;
  texts.forEach((text, index) => {
    const parsed = parseUserScriptFile(text);
    const id = `us-import-${Date.now().toString(36)}-${index}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    const script = userScriptFromParsedFile(parsed, {
      id,
      enabled: false,
      order: baseOrder + (addedCount + 1) * 10,
    });
    // Remember that the file had no real @name so dedupe keys on the code
    // even after a friendly filename fallback renames it.
    script.unnamedImport = !parsed.meta.name || parsed.meta.name === PLACEHOLDER_SCRIPT_NAME;
    if (script.name === PLACEHOLDER_SCRIPT_NAME) {
      const fallback = String(fileNames?.[index] ?? '')
        .replace(/\.user\.js$/i, '')
        .trim();
      if (fallback && fallback !== '粘贴的内容') script.name = fallback;
    }
    // Re-importing the same script updates it in place: the id (and therefore
    // GM storage) stays stable and the user's enablement/order are preserved.
    const dedupeKey = importDedupeKey(script);
    const existingIndex = next.findIndex(
      (item) => item.source === 'imported' && importDedupeKey(item) === dedupeKey,
    );
    if (existingIndex >= 0) {
      const current = next[existingIndex];
      next[existingIndex] = {
        ...script,
        id: current.id,
        enabled: current.enabled,
        order: current.order,
        builtin: false,
        updatedAt: Date.now(),
      };
      updated += 1;
      // Menus belong to the previous code; the new code re-registers its own.
      void chrome.storage.local.remove(GM_MENU_PREFIX + current.id).catch(() => {});
      imported.push({
        id: current.id,
        name: script.name,
        warnings: parsed.warnings,
        updated: true,
      });
    } else {
      addedCount += 1;
      script.order = baseOrder + addedCount * 10;
      next.push(script);
      imported.push({ id, name: script.name, warnings: parsed.warnings });
    }
    warnings.push(...parsed.warnings.map((w) => `${script.name}: ${w}`));
    warnings.push(...userScriptMatchWarnings(script).map((w) => `${script.name}: ${w}`));
  });
  if (imported.length) {
    await persistScripts(next);
    await syncUserScriptRegistrations();
  }
  return { imported, warnings, updated };
}

async function dispatchGmCommand(message: any): Promise<any> {
  const scriptId = String(message?.scriptId ?? '');
  const commandId = String(message?.commandId ?? '');
  if (!commandId) return { success: false, error: 'no-handler' };
  const script = scripts.find((s) => s.id === scriptId);
  if (!script) throw new Error('脚本不存在');
  if (!script.enabled) throw new Error('脚本已停用');

  const isWeb = (tab: chrome.tabs.Tab) =>
    typeof tab.id === 'number' && /^https?:/i.test(tab.url ?? '');
  const canRun = (tab: chrome.tabs.Tab) => {
    if (!isWeb(tab) || typeof tab.id !== 'number') return false;
    return userScriptMatchesUrl(script, tab.url ?? '') || hasManualRunAuth(scriptId, tab.id, 0);
  };

  let tabId = Number(message?.tabId);
  let target: chrome.tabs.Tab | undefined;
  if (Number.isInteger(tabId) && tabId >= 0) {
    // An explicit target is authoritative; it must actually match the script.
    target = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!target || !canRun(target)) {
      return { success: false, error: 'no-handler' };
    }
  } else {
    // Never fall back to an unrelated active tab.
    const all = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
    target = all.filter(canRun).sort((a, b) => Number(b.active) - Number(a.active))[0];
    if (!target?.id) {
      const [active] = await chrome.tabs
        .query({ active: true, lastFocusedWindow: true })
        .catch(() => []);
      if (active && canRun(active)) target = active;
    }
    if (!target?.id) return { success: false, error: 'no-handler' };
    tabId = target.id;
  }

  await ensureRelayInTab(tabId);
  const instanceId = getGmInstance(scriptId, tabId, 0);
  try {
    const response = await chrome.tabs.sendMessage(
      tabId,
      {
        type: 'us_gm_command',
        scriptId,
        commandId,
        instanceId: instanceId || undefined,
      },
      { frameId: 0 },
    );
    if (response && response.ok === false) {
      return { success: false, error: response.error || 'no-handler' };
    }
    return { success: true, tabId };
  } catch {
    return { success: false, error: 'no-handler' };
  }
}

async function handleMessage(message: any): Promise<any> {
  const type = message?.type;
  if (type === 'us_list') {
    return {
      success: true,
      scripts: sortUserScripts(scripts),
      status: getStatus(),
      gmMenus: await readAllGmMenus(),
    };
  }
  if (type === 'us_import') {
    const files = Array.isArray(message.files) ? message.files.map(String) : [];
    const single = typeof message.text === 'string' ? [message.text] : [];
    const fileNames = Array.isArray(message.fileNames) ? message.fileNames.map(String) : undefined;
    const result = await importUserScriptFiles([...files, ...single], fileNames);
    return { success: true, ...result };
  }
  if (type === 'us_export') {
    const script = scripts.find((s) => s.id === String(message.id ?? ''));
    if (!script) throw new Error('脚本不存在');
    return {
      success: true,
      fileName: userScriptFileName(script),
      content: serializeUserScriptFile(script),
    };
  }
  if (type === 'us_gm_command') {
    return dispatchGmCommand(message);
  }
  if (type === 'us_status') {
    return { success: true, status: getStatus() };
  }
  if (type === 'us_save') {
    await ensureScriptsLoaded();
    const id = typeof message.id === 'string' ? message.id : '';
    const existing = id ? scripts.find((s) => s.id === id) : undefined;
    let saved = sanitizeInput(message.script, existing);
    if (existing?.builtin) {
      // Built-in scripts are read-only. The extension owns their code and
      // metadata (loadScripts refreshes them on every start), so only the
      // user's enablement and ordering choice is persisted.
      saved = { ...existing, enabled: saved.enabled, order: saved.order };
    }
    if (existing && existing.code !== saved.code) {
      // The previous code's menu commands no longer apply.
      void chrome.storage.local.remove(GM_MENU_PREFIX + existing.id).catch(() => {});
    }
    const next = existing
      ? scripts.map((s) => (s.id === existing.id ? saved : s))
      : [...scripts, saved];
    await persistScripts(next);
    await syncUserScriptRegistrations();
    if (!saved.enabled) {
      await removeGmWebRequestsForScript(saved.id).catch(() => undefined);
      await clearManualRunAuthsForScript(saved.id).catch(() => undefined);
    }
    const warnings = userScriptMatchWarnings(saved);
    if (warnings.length) console.warn(`${LOG_PREFIX} ${saved.name}:`, warnings.join(' '));
    return { success: true, script: saved, warnings };
  }
  if (type === 'us_delete') {
    await ensureScriptsLoaded();
    const id = String(message.id ?? '');
    const target = scripts.find((s) => s.id === id);
    if (!id || !target) {
      throw new Error('脚本不存在');
    }
    if (target.builtin) {
      // Deleting a built-in cannot stick: loadScripts re-adds it on the next
      // start. Reject with explicit copy instead of silently resurrecting it.
      throw new Error('内置脚本为只读，无法删除；可以将其停用以禁用。');
    }
    const next = scripts.filter((s) => s.id !== id);
    if (next.length === scripts.length) throw new Error('脚本不存在');
    await persistScripts(next);
    // Remove the script's GM store, menus and per-tab tabs state.
    const keysToRemove = [GM_STORE_PREFIX + id, GM_MENU_PREFIX + id];
    const scriptIndexKey = `${GM_TAB_SCRIPT_INDEX_PREFIX}${id}`;
    let tabIds: number[] = [];
    try {
      const indexed = await chrome.storage.local.get(scriptIndexKey);
      if (Array.isArray(indexed[scriptIndexKey])) tabIds = indexed[scriptIndexKey] as number[];
      if (!tabIds.length) {
        // Legacy data created before the tab index existed.
        const all = await chrome.storage.local.get(null);
        const tabPrefix = `${GM_TAB_STORE_PREFIX}${id}:`;
        tabIds = Object.keys(all)
          .filter((key) => key.startsWith(tabPrefix))
          .map((key) => Number(key.slice(tabPrefix.length)))
          .filter((tabId) => Number.isInteger(tabId));
      }
    } catch {
      // Best effort: the script is already gone from the list.
    }
    for (const tabId of tabIds) keysToRemove.push(gmTabStoreKey(id, tabId));
    keysToRemove.push(scriptIndexKey);
    await chrome.storage.local.remove(keysToRemove).catch(() => {});
    for (const tabId of tabIds) {
      await updateGmTabIndexes(id, tabId, false).catch(() => undefined);
    }
    await removeGmWebRequestsForScript(id).catch(() => undefined);
    await clearManualRunAuthsForScript(id).catch(() => undefined);
    await syncUserScriptRegistrations();
    return { success: true, deleted: id };
  }
  if (type === 'us_reorder') {
    await ensureScriptsLoaded();
    const ids = Array.isArray(message.ids) ? message.ids.map(String) : [];
    const byId = new Map(scripts.map((s) => [s.id, s]));
    const ordered = ids
      .map((id: string, index: number) => {
        const s = byId.get(id);
        return s ? { ...s, order: (index + 1) * 10 } : null;
      })
      .filter(Boolean) as UserScript[];
    for (const s of scripts) {
      if (!ids.includes(s.id)) ordered.push(s);
    }
    await persistScripts(ordered);
    await syncUserScriptRegistrations();
    return { success: true, scripts: sortUserScripts(scripts) };
  }
  if (type === 'us_run') {
    const id = String(message.id ?? '');
    const script = scripts.find((s) => s.id === id);
    if (!script) throw new Error('脚本不存在');
    // A disabled script must be explicitly enabled (or explicitly authorized)
    // before a manual Run; otherwise an accidental click executes code the
    // user believes is off.
    if (!script.enabled && message.allowDisabled !== true) {
      throw new Error('脚本已停用，请先启用后再运行');
    }
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null) throw new Error('没有可用的活动标签页');
    await executeScripts(tabId, [script]);
    return { success: true, tabId };
  }
  return null;
}

/** Programmatic entry point used by the MCP tools (same semantics as `us_*`). */
export async function callUserScriptsApi(message: Record<string, unknown>): Promise<any> {
  // Never touch the module cache before initialization: an early save/delete/
  // reorder would otherwise persist an empty or partial list over stored data.
  await initUserScripts();
  if (!initialized) {
    throw new Error('用户脚本模块尚未初始化');
  }
  return handleMessage(message);
}

/** Create/update the user script that implements an element marker action. */
export async function syncUserScriptFromMarker(marker: MarkerScriptSource): Promise<void> {
  const generated = buildUserScriptFromMarker(marker);
  if (!generated) {
    await removeMarkerUserScript(marker.id);
    return;
  }
  const list = await loadScripts();
  const existing = list.find((s) => s.id === generated.id);
  const merged: UserScript = existing
    ? {
        ...existing,
        name: generated.name,
        matchType: generated.matchType,
        matchValue: generated.matchValue,
        code: generated.code,
        updatedAt: Date.now(),
      }
    : { ...generated, updatedAt: Date.now() };
  await persistScripts([...list.filter((s) => s.id !== generated.id), merged]);
  await syncUserScriptRegistrations();
}

/** Remove the user script generated from a marker (if any). */
export async function removeMarkerUserScript(markerId: string): Promise<void> {
  const id = `marker-${markerId}`;
  const list = scripts.some((s) => s.id === id) ? scripts : await loadScripts();
  if (!list.some((s) => s.id === id)) return;
  await persistScripts(list.filter((s) => s.id !== id));
  await syncUserScriptRegistrations();
}

const USER_SCRIPT_INSTALL_RE = /\.user\.js$/i;
const installIntercepts = new Map<string, number>();

function isUserScriptInstallUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      USER_SCRIPT_INSTALL_RE.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** Open the install confirmation page for a .user.js URL. */
async function openUserScriptInstallPage(raw: string, tabId?: number): Promise<void> {
  const now = Date.now();
  const urlKey = `url:${raw}`;
  if (typeof tabId === 'number') {
    // Reuse the navigating tab. Key the loop guard per tab so two tabs opening
    // the same .user.js both get an install page instead of one raw JS view.
    const tabKey = `tab:${tabId}`;
    if (now - (installIntercepts.get(tabKey) ?? 0) < 3000) return;
    installIntercepts.set(tabKey, now);
    // A download for the same URL within the window must not open another tab.
    installIntercepts.set(urlKey, now);
  } else {
    // New install tabs are deduped by URL only: a .user.js attachment and the
    // navigation event for the same URL must produce one install page.
    if (now - (installIntercepts.get(urlKey) ?? 0) < 3000) return;
    installIntercepts.set(urlKey, now);
  }
  if (installIntercepts.size > 50) {
    for (const [entryKey, at] of installIntercepts) {
      if (now - at > 30_000) installIntercepts.delete(entryKey);
    }
  }
  const target = chrome.runtime.getURL(`install.html?url=${encodeURIComponent(raw)}`);
  try {
    if (typeof tabId === 'number') await chrome.tabs.update(tabId, { url: target });
    else await chrome.tabs.create({ url: target, active: true });
  } catch (error: any) {
    console.warn(`${LOG_PREFIX} install page failed:`, error?.message || error);
  }
}

function registerInstallListeners(): void {
  // Navigating straight to a .user.js URL shows the install page instead of raw JS.
  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId !== 0) return;
    if (!isUserScriptInstallUrl(details.url)) return;
    void openUserScriptInstallPage(details.url, details.tabId);
  });
  // Links served as attachments end up as downloads; route those too.
  chrome.downloads.onCreated.addListener((item) => {
    // Only intercept genuine navigation/attachment downloads. Programmatic
    // downloads started by an extension (ours or another one) are never
    // install flows, and cancelling them would break GM_download/exports.
    if (item.byExtensionId) return;
    if (!isUserScriptInstallUrl(item.url)) return;
    void (async () => {
      await chrome.downloads.cancel(item.id).catch(() => undefined);
      await chrome.downloads.erase({ id: item.id }).catch(() => undefined);
      await openUserScriptInstallPage(item.url);
    })();
  });
}

let listenersRegistered = false;

/**
 * Register every event listener exactly once, synchronously, before the first
 * await. Handlers await the shared init promise, so a message or navigation
 * that races initialization still sees a fully loaded engine.
 */
function ensureListenersRegistered(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  registerNavigationListeners();
  registerInstallListeners();

  chrome.storage.onChanged.addListener(
    (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local' || !changes[SILENT_KEY]) return;
      silentMode = changes[SILENT_KEY].newValue === true;
      if (initialized) void syncUserScriptRegistrations();
    },
  );

  chrome.notifications.onClicked.addListener((notificationId) => {
    const job = gmNotifications.get(notificationId);
    if (!job) return;
    if (job.timer) clearTimeout(job.timer);
    gmNotifications.delete(notificationId);
    void chrome.notifications.clear(notificationId);
    void sendGmNotificationEvent(job, 'click');
  });
  chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
    const job = gmNotifications.get(notificationId);
    if (!job) return;
    // Same teardown as onClicked: otherwise the timeout timer still fires and
    // the job leaks after the user acted on the notification.
    if (job.timer) clearTimeout(job.timer);
    gmNotifications.delete(notificationId);
    void chrome.notifications.clear(notificationId);
    void sendGmNotificationEvent(job, 'button', false, buttonIndex);
  });
  chrome.notifications.onClosed.addListener((notificationId, byUser) => {
    const job = gmNotifications.get(notificationId);
    if (!job) return;
    if (job.timer) clearTimeout(job.timer);
    gmNotifications.delete(notificationId);
    void sendGmNotificationEvent(job, 'closed', byUser);
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      // Per-tab GM storage belongs to the closed tab. Read the per-tab index
      // instead of scanning every storage key on each close.
      try {
        const tabIndexKey = `${GM_TAB_INDEX_PREFIX}${tabId}`;
        const indexed = await chrome.storage.local.get(tabIndexKey);
        const scriptIds = Array.isArray(indexed[tabIndexKey])
          ? (indexed[tabIndexKey] as string[])
          : [];
        if (scriptIds.length) {
          const keys = scriptIds.map((scriptId) => gmTabStoreKey(scriptId, tabId));
          await chrome.storage.local.remove([tabIndexKey, ...keys]).catch(() => undefined);
          for (const scriptId of scriptIds) {
            await updateGmTabIndexes(scriptId, tabId, false).catch(() => undefined);
          }
        }
      } catch {
        // Best effort; a stale key is harmless.
      }

      for (const [key, job] of gmOpenedTabs) {
        if (job.tabId === tabId) {
          void chrome.tabs
            .sendMessage(
              job.originTabId,
              {
                type: 'us_gm_tab_event',
                scriptId: job.scriptId,
                instanceId: job.instanceId,
                requestId: job.requestId,
                event: 'close',
              },
              { frameId: job.frameId },
            )
            .catch(() => undefined);
          gmOpenedTabs.delete(key);
        } else if (job.originTabId === tabId) {
          gmOpenedTabs.delete(key);
        }
      }

      let removedWebRequest = false;
      for (const [key, registration] of gmWebRequests) {
        if (registration.originTabId === tabId) {
          gmWebRequests.delete(key);
          removedWebRequest = true;
          if (registration.ruleIds.length) {
            await chrome.declarativeNetRequest
              .updateSessionRules({ removeRuleIds: registration.ruleIds })
              .catch(() => undefined);
          }
        }
      }
      if (removedWebRequest) {
        ensureGmWebRequestListener();
        await persistGmWebRequests();
      }

      for (const [id, job] of gmNotifications) {
        if (job.tabId === tabId) {
          if (job.timer) clearTimeout(job.timer);
          gmNotifications.delete(id);
          void chrome.notifications.clear(id);
        }
      }
      // Shim-instance records are keyed scriptId:tabId:frameId.
      for (const key of [...gmInstances.keys()]) {
        const parts = key.split(':');
        if (parts.length >= 2 && parts[parts.length - 2] === String(tabId)) {
          gmInstances.delete(key);
        }
      }
      // Manual-run grants belong to the closed tab.
      await clearManualRunAuthsForTab(tabId).catch(() => undefined);
    })();
  });

  // The GM_webRequest <all_urls> listener is installed lazily by
  // ensureGmWebRequestListener() only while a registration exists. Installing
  // it at startup wakes the worker for every request in every tab.

  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void rememberContentTab(tabId);
  });
  chrome.tabs.onUpdated.addListener((tabId, _info, tab) => {
    if (tabId === lastContentTabId && tab.url && !isContentUrl(tab.url)) {
      lastContentTabId = null;
    }
  });
  // Defer to a microtask: initUserScripts() assigns its shared promise only
  // after initializeUserScripts() returns control, so calling it synchronously
  // here would start a second initialization.
  void Promise.resolve().then(async () => {
    try {
      await initUserScripts();
      const [activeTab] = await chrome.tabs
        .query({ active: true, lastFocusedWindow: true })
        .catch(() => []);
      if (activeTab?.id !== undefined) await rememberContentTab(activeTab.id);
    } catch {
      // Initialization failed; a later API call or navigation retries it.
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string' || !message.type.startsWith('us_')) {
      return false;
    }
    // Content scripts may only use the GM bridge. Management mutations
    // (us_save/us_delete/us_import/...) must come from extension pages.
    const fromExtensionPage =
      typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
    if (!fromExtensionPage && message.type !== 'us_gm_rpc') {
      sendResponse({ success: false, error: '内容脚本只能调用 GM 桥接接口' });
      return false;
    }
    void (async () => {
      try {
        await initUserScripts();
        if (!initialized) throw new Error('用户脚本模块尚未初始化');
        if (message.type === 'us_gm_rpc') {
          const value = await handleGmRpc(message, sender);
          sendResponse({ ok: true, value });
          return;
        }
        const result = await handleMessage(message);
        if (result === null) {
          sendResponse({
            success: false,
            error: `Unknown user script message: ${message.type}`,
          });
        } else {
          sendResponse(result);
        }
      } catch (error: any) {
        if (message.type === 'us_gm_rpc') {
          sendResponse({ ok: false, error: error?.message || String(error) });
        } else {
          sendResponse({ success: false, error: error?.message || String(error) });
        }
      }
    })();
    return true;
  });
}

async function initializeUserScripts(): Promise<void> {
  try {
    // Register handlers before the first await so early messages/navigations
    // queue behind the shared init promise instead of being dropped.
    ensureListenersRegistered();
    silentMode = await loadSilentMode();
    bridgeToken = await loadBridgeToken();
    scripts = sortUserScripts(await loadScripts());
    await restoreManualRunAuths();
    await migrateLegacyGmTabIndexes();
    await restoreGmWebRequests();
    await detectBackend();
    await syncUserScriptRegistrations();
    console.log(`${LOG_PREFIX} initialized (${backend}, ${scripts.length} scripts)`);
    // Only mark ready after the stored list and registrations loaded
    // successfully; API callers must never observe a half-initialized cache.
    initialized = true;
  } catch (error) {
    initialized = false;
    console.error(`${LOG_PREFIX} init failed:`, error);
    throw error;
  }
}

/**
 * Initialize once and share the promise. Background bootstrap calls this
 * fire-and-forget; MCP API calls await the same promise before mutating.
 * A failed initialization resets the promise so a later call can retry.
 */
export function initUserScripts(): Promise<void> {
  if (!initPromise) {
    const pending = initializeUserScripts();
    initPromise = pending;
    // Fire-and-forget callers must not produce an unhandled rejection; API
    // callers still await the original promise and surface the error.
    void pending.catch(() => {
      initialized = false;
      if (initPromise === pending) initPromise = null;
    });
  }
  return initPromise;
}
