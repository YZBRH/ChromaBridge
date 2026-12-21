import { toolkitHostOf, type WebToolkitSettings } from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';
import { applyDnrRules, getDnrStatus, type DnrStatus } from './dnr';
import { applyProxy, proxyStatus, registerProxyAuth, testProxy, type ProxyStatus } from './proxy';
import { applyWebRtc, webrtcStatus, type WebRtcStatus } from './webrtc';
import { applyUaScripts, getUaStatus, type UaStatus } from './ua';
import { cancelWorkbenchRequest, sendWorkbenchRequest } from './workbench';
import {
  fetchFofaProxies,
  rotateActivePoolIfDue,
  syncProxyPoolAlarm,
  testProxyUrl,
  PROXY_POOL_ALARM,
} from './proxy-pool';
import {
  actOnIntercept,
  getInterceptDiagnostics,
  getInterceptSnapshot,
  listIntercepts,
  startIntercept,
  stopAllIntercepts,
  stopIntercept,
} from './intercept';
import {
  broadcastTechControl,
  clearTechSnapshot,
  getHeadersForTab,
  getTabDocument,
  getTechSnapshot,
  headerCaptureDiagnostics,
  installTechHeaderCapture,
  isTechHostDisabled,
  loadTechDb,
  mergeTechSnapshots,
  noteTabDocument,
  probeJsGlobals,
  pruneTechForTab,
  saveTechSnapshot,
  scanTab,
  scheduleScan,
  setHeaderCapture,
  techStatus,
  type TechSnapshotRecord,
} from './tech';
import {
  adoptExternalToolkitSettings,
  getToolkitSettings,
  loadToolkitSettings,
  persistToolkitSettings,
  withSettingsMutation,
} from './settings';
import { takeLegacyAntidebugScript } from '../userscripts';
import {
  getCachedPageRequest,
  getPageRequestCacheDiagnostics,
  installPageRequestCache,
  startPageRequestCapture,
  stopPageRequestCapture,
} from './page-request-cache';
import { authorizeWorkbenchTabAccess } from './workbench-access';
import { openWorkbenchPreview } from './workbench-preview';

const STORAGE_KEY = STORAGE_KEYS.WEB_TOOLKIT_SETTINGS;
const LEGACY_HOOK_PREFIXES = ['cmp-tk-hook-', 'cmp-tk-hook-relay-'];

let initialized = false;
let applyChain: Promise<ToolkitStatus> = Promise.resolve(emptyStatus());

export interface ToolkitStatus {
  paused: boolean;
  network: DnrStatus;
  ua: UaStatus;
  proxy: ProxyStatus;
  webrtc: WebRtcStatus;
  tech: {
    enabled: boolean;
    headerCapture: boolean;
    disabledHosts: string[];
    /** Session-storage budget/quota failure for snapshots or headers. */
    storageError: string;
  };
}

function emptyStatus(): ToolkitStatus {
  return {
    paused: false,
    network: {
      paused: false,
      networkEnabled: false,
      uaEnabled: false,
      activeProfileId: null,
      activeProfileName: '',
      networkRules: 0,
      uaRules: 0,
      errors: [],
    },
    ua: {
      enabled: false,
      groupCount: 0,
      patchNavigator: true,
      registered: 0,
      blockedByNetwork: false,
      note: '',
    },
    proxy: {
      available: false,
      levelOfControl: 'unknown',
      mode: 'system',
      enabled: false,
      activeProfileId: null,
      activeProfileName: '',
      activePoolId: null,
      activePoolName: '',
      poolMember: '',
      ruleCount: 0,
      chainRelayIds: [],
      note: '',
    },
    webrtc: {
      available: false,
      levelOfControl: 'unavailable',
      policy: 'default',
      enabled: false,
      blockSupport: false,
      blockEnumeration: false,
      blockAdditional: false,
    },
    tech: { enabled: false, headerCapture: false, disabledHosts: [], storageError: '' },
  };
}

async function applyAll(): Promise<ToolkitStatus> {
  const settings = await loadToolkitSettings();
  registerProxyAuth();
  // The rotation alarm must exist only while a rotatable in-use pool does;
  // re-evaluate here so disabling the proxy or switching to manual clears it.
  try {
    await syncProxyPoolAlarm(settings);
  } catch (error) {
    console.warn('[Toolkit] proxy pool alarm:', error);
  }
  const [dnr, ua, proxy, webrtc, tech] = await Promise.all([
    applyDnrRules(settings).catch((error) => {
      console.warn('[Toolkit] DNR:', error);
      return getDnrStatus();
    }),
    applyUaScripts(settings),
    // A transient proxy apply failure must not take the rest of the toolkit
    // down; surface the reason in the proxy status instead.
    applyProxy(settings).catch(async (error) => {
      const status = await proxyStatus();
      return { ...status, note: String(error?.message || error) };
    }),
    applyWebRtc(settings),
    techStatus(settings),
  ]);
  setHeaderCapture(settings.tech.enabled && !settings.core.pauseAll);
  // Installed scanners must stop (or resume) immediately when the module or
  // the current host exclusion changes.
  void broadcastTechControl(settings).catch(() => undefined);
  return {
    paused: settings.core.pauseAll,
    network: dnr,
    ua,
    proxy,
    webrtc,
    tech: {
      enabled: tech.enabled,
      headerCapture: settings.tech.enabled && !settings.core.pauseAll,
      disabledHosts: settings.tech.disabledHosts,
      storageError: tech.storageError,
    },
  };
}

export function scheduleToolkitApply(): Promise<ToolkitStatus> {
  applyChain = applyChain.then(
    () => applyAll(),
    () => applyAll(),
  );
  return applyChain;
}

/** Persist a full settings object and re-apply every module. */
export async function saveToolkitSettings(next: unknown): Promise<ToolkitStatus> {
  return saveSettings(next);
}

async function saveSettings(next: unknown): Promise<ToolkitStatus> {
  return withSettingsMutation(async () => {
    await persistToolkitSettings(next);
    return scheduleToolkitApply();
  });
}

async function getSettingsAndStatus(): Promise<{
  settings: WebToolkitSettings;
  status: ToolkitStatus;
}> {
  const settings = getToolkitSettings();
  return { settings, status: await applyChain.catch(() => emptyStatus()) };
}

async function resolveTabId(tabId?: unknown): Promise<number | null> {
  if (typeof tabId === 'number' && Number.isInteger(tabId)) return tabId;
  const [tab] = await chrome.tabs
    .query({ active: true, currentWindow: true })
    .catch(() => [] as chrome.tabs.Tab[]);
  return typeof tab?.id === 'number' ? tab.id : null;
}

/**
 * A content script left over from a previous document must not feed headers or
 * probe results into the new document's snapshot.
 */
function isStaleSender(sender: chrome.runtime.MessageSender): boolean {
  const tabId = sender.tab?.id;
  const documentId = sender.documentId;
  if (typeof tabId !== 'number' || !documentId) return false;
  const known = getTabDocument(tabId);
  return !!known && known !== documentId;
}

async function handleToolkitMessage(
  message: any,
  sender: chrome.runtime.MessageSender,
): Promise<{ handled: boolean; value?: unknown }> {
  const type = String(message?.type ?? '');
  if (!type.startsWith('tk_')) return { handled: false };

  if (type === 'tk_get_settings') {
    const { settings, status } = await getSettingsAndStatus();
    return { handled: true, value: { success: true, settings, status } };
  }
  if (type === 'tk_save_settings') {
    const status = await saveSettings(message.settings);
    return {
      handled: true,
      value: { success: true, settings: getToolkitSettings(), status },
    };
  }
  if (type === 'tk_apply_all') {
    return { handled: true, value: { success: true, status: await scheduleToolkitApply() } };
  }
  if (type === 'tk_proxy_status') {
    return { handled: true, value: { success: true, status: await proxyStatus() } };
  }
  if (type === 'tk_proxy_test') {
    return {
      handled: true,
      value: { success: true, result: await testProxy(getToolkitSettings()) },
    };
  }
  if (type === 'tk_proxy_pool_fetch') {
    try {
      const result = await fetchFofaProxies(message.input || {});
      return { handled: true, value: { success: true, result } };
    } catch (error: any) {
      return {
        handled: true,
        value: { success: false, error: String(error?.message || error) },
      };
    }
  }
  if (type === 'tk_proxy_pool_test') {
    try {
      const proxySettings = getToolkitSettings().proxy;
      const result = await testProxyUrl(
        String(message.url || ''),
        Math.min(
          60_000,
          Math.max(500, Number(message.timeoutMs) || proxySettings.testTimeoutMs || 4000),
        ),
        proxySettings.testUrl || 'https://api.ipify.org?format=json',
      );
      return { handled: true, value: { success: true, result } };
    } catch (error: any) {
      // An unexpected control-plane failure is not a proxy failure: report it
      // as skipped so the caller keeps the member's previous alive state.
      return {
        handled: true,
        value: {
          success: true,
          result: {
            ok: false,
            skipped: true,
            kind: 'control',
            controlPlane: true,
            latencyMs: 0,
            error: String(error?.message || error),
          },
        },
      };
    }
  }
  if (type === 'tk_workbench_read_page') {
    // The cache holds real credentials and POST bodies: only the tab itself
    // (content script) or a tab-less extension page may read it.
    const access = authorizeWorkbenchTabAccess(sender, message.tabId, chrome.runtime.id);
    if (!access.allowed) {
      return {
        handled: true,
        value: { success: false, error: access.error || '未授权的调用来源' },
      };
    }
    const tabId = access.tabId ?? (await resolveTabId());
    if (tabId === null) {
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    }
    // Arm a short-lived, per-tab capture only for this explicit read. If the
    // page already loaded before the session, the panel asks the user to
    // refresh and retry — nothing is captured in the background otherwise.
    const session = startPageRequestCapture(tabId, {
      ttlMs: typeof message.ttlMs === 'number' ? message.ttlMs : undefined,
    });
    const cached = await getCachedPageRequest(tabId, String(message.url || ''));
    if (cached?.request) {
      // The caller now owns a copy; stop capturing and drop the stored request.
      stopPageRequestCapture(tabId);
    }
    return {
      handled: true,
      value: {
        success: true,
        request: cached?.request || null,
        urlMatched: cached?.urlMatched ?? false,
        captureActive: !cached,
        captureExpiresAt: cached ? null : session.expiresAt,
        captureTtlMs: cached ? 0 : Math.max(0, session.expiresAt - Date.now()),
        storageError: getPageRequestCacheDiagnostics().lastError,
      },
    };
  }
  if (type === 'tk_workbench_preview') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null) {
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    }
    try {
      const result = await openWorkbenchPreview(tabId, String(message.url || ''), message.response);
      return { handled: true, value: { success: true, ...result } };
    } catch (error: any) {
      return { handled: true, value: { success: false, error: String(error?.message || error) } };
    }
  }
  if (type === 'tk_workbench_cancel') {
    return {
      handled: true,
      value: { success: true, cancelled: cancelWorkbenchRequest(String(message.requestId || '')) },
    };
  }
  if (type === 'tk_workbench_send') {
    try {
      return {
        handled: true,
        value: {
          success: true,
          result: await sendWorkbenchRequest(message.request, String(message.requestId || '')),
        },
      };
    } catch (error: any) {
      return {
        handled: true,
        value: { success: false, error: String(error?.message || error) },
      };
    }
  }
  if (type === 'tk_rtc_status') {
    return { handled: true, value: { success: true, status: await webrtcStatus() } };
  }
  if (type === 'tk_ua_status') {
    return {
      handled: true,
      value: { success: true, status: await getUaStatus(getToolkitSettings()) },
    };
  }
  if (type === 'tk_tech_get') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    return {
      handled: true,
      value: { success: true, snapshot: await getTechSnapshot(tabId), tabId },
    };
  }
  if (type === 'tk_tech_rescan') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    const result = await scanTab(tabId, await loadToolkitSettings(), true);
    return { handled: true, value: { success: result.started, tabId, error: result.reason } };
  }
  if (type === 'tk_tech_headers') {
    const tabId = sender.tab?.id;
    const headers =
      typeof tabId === 'number' && !isStaleSender(sender)
        ? await getHeadersForTab(tabId, sender.documentId)
        : {};
    return { handled: true, value: { success: true, data: headers } };
  }
  if (type === 'tk_tech_cookies') {
    const tabId = sender.tab?.id;
    if (typeof tabId !== 'number') return { handled: true, value: { success: true, data: {} } };
    try {
      const tab = await chrome.tabs.get(tabId);
      const list = await chrome.cookies.getAll({ url: String(tab.url || '') });
      const data: Record<string, string> = {};
      for (const cookie of list) {
        if (cookie.name) data[cookie.name.toLowerCase()] = cookie.value;
      }
      return { handled: true, value: { success: true, data } };
    } catch {
      return { handled: true, value: { success: true, data: {} } };
    }
  }
  if (type === 'tk_tech_probe') {
    const tabId = sender.tab?.id;
    const paths = Array.isArray(message.paths) ? message.paths.map(String) : [];
    if (typeof tabId !== 'number' || isStaleSender(sender)) {
      return { handled: true, value: { success: true, data: {}, stale: true } };
    }
    if (sender.documentId) noteTabDocument(tabId, sender.documentId);
    const values = await probeJsGlobals(tabId, paths);
    return { handled: true, value: { success: true, data: values } };
  }
  if (type === 'tk_tech_diag') {
    return {
      handled: true,
      value: {
        success: true,
        diag: headerCaptureDiagnostics(),
      },
    };
  }
  if (type === 'tk_tech_result') {
    const tabId = sender.tab?.id;
    if (typeof tabId !== 'number') {
      return { handled: true, value: { success: true, ignored: true } };
    }
    // Late results from a document that has already been replaced must not
    // overwrite the new page's snapshot.
    if (isStaleSender(sender)) {
      return { handled: true, value: { success: true, ignored: true, stale: true } };
    }
    const force = message.force === true;
    // Authoritative settings: on an MV3 wake the in-memory defaults are not
    // the user's saved state yet.
    const settings = await loadToolkitSettings();
    const url = String(message.url ?? sender.tab?.url ?? '');
    const host = url ? toolkitHostOf(url) : '';
    if (
      !force &&
      (settings.core.pauseAll || !settings.tech.enabled || isTechHostDisabled(settings, host))
    ) {
      return {
        handled: true,
        value: { success: true, ignored: true, reason: '技术识别已关闭或站点已排除' },
      };
    }
    const documentId = sender.documentId;
    if (documentId) noteTabDocument(tabId, documentId);
    const snapshot: TechSnapshotRecord = {
      tabId,
      url,
      time: Date.now(),
      detections: Array.isArray(message.detections) ? message.detections : [],
      documentId,
    };
    // Follow-up scans run while tag managers are still booting. Keep the
    // union for the same document so a later, narrower scan cannot erase a
    // technology the earlier scan already proved; document identity prevents
    // stale detections leaking across a reload.
    const previous = await getTechSnapshot(tabId);
    const db = await loadTechDb();
    snapshot.detections = mergeTechSnapshots(previous, snapshot, db).detections;
    await saveTechSnapshot(snapshot);
    // Push live updates so an open 技术栈识别 panel doesn't stay on the
    // first (possibly incomplete) scan.
    void chrome.runtime
      .sendMessage({ type: 'tk_tech_updated', tabId, snapshot })
      .catch(() => undefined);
    return { handled: true, value: { success: true } };
  }
  if (type === 'tk_intercept_start') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    try {
      const result = await startIntercept(tabId, {
        urlPattern: typeof message.urlPattern === 'string' ? message.urlPattern : '*',
        interceptResponse: message.interceptResponse === true,
        mode: message.mode === 'auto' ? 'auto' : 'manual',
        rules: Array.isArray(message.rules) ? message.rules : [],
        excludeHosts: Array.isArray(message.excludeHosts) ? message.excludeHosts : [],
        methods: Array.isArray(message.methods) ? message.methods : [],
        resourceTypes: Array.isArray(message.resourceTypes) ? message.resourceTypes : [],
      });
      return { handled: true, value: { success: true, tabId, ...result } };
    } catch (error: any) {
      return {
        handled: true,
        value: { success: false, error: String(error?.message || error) },
      };
    }
  }
  if (type === 'tk_intercept_stop') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    return { handled: true, value: { success: true, ...(await stopIntercept(tabId)) } };
  }
  if (type === 'tk_intercept_list') {
    return {
      handled: true,
      value: { success: true, sessions: listIntercepts(), ...getInterceptDiagnostics() },
    };
  }
  if (type === 'tk_intercept_snapshot') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    return {
      handled: true,
      value: { success: true, tabId, snapshot: await getInterceptSnapshot(tabId) },
    };
  }
  if (type === 'tk_intercept_action') {
    const tabId = await resolveTabId(message.tabId);
    if (tabId === null)
      return { handled: true, value: { success: false, error: '没有可用标签页' } };
    try {
      const result = await actOnIntercept(tabId, String(message.action ?? ''), message);
      return { handled: true, value: { success: true, result } };
    } catch (error: any) {
      return {
        handled: true,
        value: { success: false, error: String(error?.message || error) },
      };
    }
  }
  return { handled: true, value: { success: false, error: `未知的 Web 工具集消息：${type}` } };
}

/** Remove content-script registrations left over from the old JS-hook module. */
async function cleanupLegacyHooks(): Promise<void> {
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts();
    const ids = existing
      .map((script) => script.id)
      .filter((id) => LEGACY_HOOK_PREFIXES.some((prefix) => id.startsWith(prefix)));
    if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  } catch {
    // Best effort.
  }
}

async function rotateProxyPoolIfNeeded(): Promise<void> {
  // Serialize with settings saves and use the in-memory settings instead of
  // force-reloading storage, which would clobber an in-flight save.
  const rotated = await withSettingsMutation(async () => {
    const settings = await loadToolkitSettings();
    if (!rotateActivePoolIfDue(settings)) return false;
    await persistToolkitSettings(settings);
    return true;
  });
  if (rotated) await scheduleToolkitApply();
}

const ANTIDEBUG_MIGRATION_KEY = 'cmp.antidebug.migrated';

/**
 * One-time move: the AntiDebug bundle used to be a visible built-in user
 * script. Turn its enabled state into the toolkit setting and drop the list
 * entry so it no longer appears in the user-script UI.
 */
async function migrateAntidebugFromUserscripts(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([
      ANTIDEBUG_MIGRATION_KEY,
      STORAGE_KEYS.USER_SCRIPTS,
    ]);
    if (stored[ANTIDEBUG_MIGRATION_KEY]) return;
    // Remove the old built-in AntiDebug user script entry if it exists. The
    // feature itself is no longer part of ChromaBridge.
    await takeLegacyAntidebugScript();
    await chrome.storage.local.set({ [ANTIDEBUG_MIGRATION_KEY]: true });
  } catch (error) {
    console.warn('[Toolkit] anti-debug migration failed:', error);
  }
}

export function initToolkit(): void {
  if (initialized) return;
  initialized = true;

  // Synchronous listener registration (MV3 service worker wake correctness).
  installTechHeaderCapture();
  installPageRequestCache();
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string' || !message.type.startsWith('tk_')) {
      return false;
    }
    void handleToolkitMessage(message, sender)
      .then((result) => {
        if (result.handled) sendResponse(result.value);
      })
      .catch((error) => sendResponse({ success: false, error: String(error?.message || error) }));
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    if (adoptExternalToolkitSettings(changes[STORAGE_KEY].newValue)) {
      void scheduleToolkitApply();
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void clearTechSnapshot(tabId);
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void loadToolkitSettings()
      .then((settings) =>
        chrome.tabs.get(tabId).then((tab) => scheduleScan(tabId, tab.url ?? '', settings)),
      )
      .catch(() => undefined);
  });
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== 'complete') return;
    void loadToolkitSettings()
      .then((settings) => scheduleScan(tabId, tab.url ?? '', settings))
      .catch(() => undefined);
  });
  // Main-frame commits identify the new document: keep its already-captured
  // headers but drop the previous document's snapshot/header entries.
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0) return;
    noteTabDocument(details.tabId, details.documentId);
    void pruneTechForTab(details.tabId, details.documentId).catch(() => undefined);
  });
  // SPA route changes do not fire a load-complete event.
  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0) return;
    void loadToolkitSettings()
      .then((settings) => scheduleScan(details.tabId, details.url, settings))
      .catch(() => undefined);
  });
  // Do not create the rotation alarm here: applyAll() does it only when an
  // in-use pool actually rotates, so an idle toolkit never wakes the worker.
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === PROXY_POOL_ALARM) void rotateProxyPoolIfNeeded();
  });
  chrome.runtime.onStartup.addListener(() => void scheduleToolkitApply());
  chrome.runtime.onInstalled.addListener(() => void scheduleToolkitApply());

  void cleanupLegacyHooks()
    .then(() => loadToolkitSettings())
    .then(() => migrateAntidebugFromUserscripts())
    .then(() => scheduleToolkitApply())
    .catch((error) => console.warn('[Toolkit] init:', error));
  void stopAllIntercepts();
}

export type { WebToolkitSettings };
