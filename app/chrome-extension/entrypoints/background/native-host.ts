import { NativeMessageType } from 'chromabridge-shared';
import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import { NATIVE_HOST, STORAGE_KEYS, ERROR_MESSAGES, SUCCESS_MESSAGES } from '@/common/constants';
import { handleCallTool } from './tools';
import { listPublished, getFlow } from './record-replay/flow-store';
import { acquireKeepalive } from './keepalive-manager';
import { connectBridge, type BridgePort } from './bridge-client';
import { isPairTokenFormatValid, normalizePairToken } from './bridge-auth';
import {
  canForwardToNative,
  isExtensionOriginSender,
  isExtensionPageSender,
} from './runtime-sender';
import { collectInstanceInfo } from '@/common/browser-instance';

const LOG_PREFIX = '[BridgeClient]';

let nativePort: BridgePort | null = null;

// ==================== Pairing Token ====================

let bridgeToken: string | null = null;
let bridgeTokenLoaded = false;
let bridgeTokenLoadPromise: Promise<void> | null = null;
/** Last handshake failure, surfaced to the popup. Cleared on success/new token. */
let lastAuthError: string | null = null;

/** Pairing token for bridge-internal HTTP calls (proxy chain administration). */
export async function getPairingToken(): Promise<string | null> {
  await loadPairToken();
  return bridgeToken;
}

async function loadPairToken(): Promise<void> {
  if (bridgeTokenLoadPromise) return bridgeTokenLoadPromise;
  bridgeTokenLoadPromise = (async () => {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEYS.NATIVE_PAIR_TOKEN]);
      const raw = result[STORAGE_KEYS.NATIVE_PAIR_TOKEN];
      bridgeToken = typeof raw === 'string' && raw.trim() ? normalizePairToken(raw) : null;
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to load pairing token`, error);
      bridgeToken = null;
    } finally {
      bridgeTokenLoaded = true;
      bridgeTokenLoadPromise = null;
    }
  })();
  return bridgeTokenLoadPromise;
}

function applyPairToken(raw: string): string | null {
  const normalized = normalizePairToken(raw);
  if (!isPairTokenFormatValid(normalized)) return null;
  bridgeToken = normalized;
  bridgeTokenLoaded = true;
  lastAuthError = null;
  return normalized;
}

async function persistPairToken(token: string): Promise<void> {
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.NATIVE_PAIR_TOKEN]: token });
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to persist pairing token`, error);
  }
}

async function clearPairToken(): Promise<void> {
  try {
    await chrome.storage.local.remove(STORAGE_KEYS.NATIVE_PAIR_TOKEN);
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to clear pairing token`, error);
  }
}

function hasPairToken(): boolean {
  return bridgeToken !== null;
}

/**
 * Pending bridge-side file operations. Tools run inside the service worker, and
 * chrome.runtime.sendMessage() is not delivered back to the sender itself, so
 * they cannot use the runtime-message bridge used by page contexts. They call
 * callNativeFileOperation() instead, which posts over the port and resolves
 * here when the response arrives.
 */
const pendingFileOperations = new Map<
  string,
  { resolve: (value: any) => void; timer: ReturnType<typeof setTimeout> }
>();

/**
 * Content-script file operations forwarded over the runtime message channel.
 * Track the requesting tab/frame so the base64 result goes back to that script
 * only instead of being broadcast to every context in the browser.
 */
const pendingForwardedFileOperations = new Map<
  string,
  { tabId: number; frameId?: number; timer: ReturnType<typeof setTimeout> }
>();

const FORWARDED_FILE_OPERATION_TTL_MS = 35_000;

function rememberForwardedFileOperation(message: any, sender: chrome.runtime.MessageSender): void {
  const requestId = message?.message?.requestId;
  const tabId = sender?.tab?.id;
  if (typeof requestId !== 'string' || !requestId || typeof tabId !== 'number') return;
  const existing = pendingForwardedFileOperations.get(requestId);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    pendingForwardedFileOperations.delete(requestId);
  }, FORWARDED_FILE_OPERATION_TTL_MS);
  pendingForwardedFileOperations.set(requestId, {
    tabId,
    frameId: typeof sender.frameId === 'number' ? sender.frameId : undefined,
    timer,
  });
}

/** Deliver a response to the requesting content script, if we tracked one. */
function deliverForwardedFileOperationResponse(message: any): boolean {
  const requestId = message?.responseToRequestId;
  if (typeof requestId !== 'string' || !requestId) return false;
  const pending = pendingForwardedFileOperations.get(requestId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingForwardedFileOperations.delete(requestId);
  try {
    const delivery =
      typeof pending.frameId === 'number'
        ? chrome.tabs.sendMessage(pending.tabId, message, { frameId: pending.frameId })
        : chrome.tabs.sendMessage(pending.tabId, message);
    delivery.catch(() => {
      // Tab may have navigated or closed; the caller already timed out.
    });
  } catch {
    // Same as above, best effort.
  }
  return true;
}

function clearForwardedFileOperations(): void {
  pendingForwardedFileOperations.forEach((pending) => clearTimeout(pending.timer));
  pendingForwardedFileOperations.clear();
}

export async function callNativeFileOperation(
  payload: Record<string, unknown>,
  timeoutMs = 30000,
): Promise<any> {
  if (!isBridgeConnected()) {
    return { success: false, error: 'Bridge is not connected' };
  }
  const requestId = `file-op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingFileOperations.delete(requestId);
      resolve({ success: false, error: 'Bridge file operation timed out' });
    }, timeoutMs);
    pendingFileOperations.set(requestId, { resolve, timer });
    try {
      nativePort!.postMessage({ type: 'file_operation', requestId, payload });
    } catch (error: any) {
      clearTimeout(timer);
      pendingFileOperations.delete(requestId);
      resolve({ success: false, error: error?.message || String(error) });
    }
  });
}

function settleFileOperation(message: any): boolean {
  const requestId = message?.responseToRequestId;
  if (!requestId) return false;
  const pending = pendingFileOperations.get(requestId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingFileOperations.delete(requestId);
  pending.resolve(
    message.error ? { success: false, error: message.error } : (message.payload ?? message),
  );
  return true;
}

function rejectPendingFileOperations(reason: string): void {
  pendingFileOperations.forEach((pending) => {
    clearTimeout(pending.timer);
    pending.resolve({ success: false, error: reason });
  });
  pendingFileOperations.clear();
  clearForwardedFileOperations();
}
export const BRIDGE_PATH = '/bridge';

function isBridgeConnected(): boolean {
  return nativePort !== null && nativePort.isAuthenticated();
}

/**
 * Tell the bridge about this instance (id, alias, browser info, window/tab
 * state) so tools can target a specific profile and windowless background
 * Chrome instances do not become the default target.
 */
let instanceReportTimer: ReturnType<typeof setTimeout> | null = null;

async function reportInstanceInfo(): Promise<void> {
  const port = nativePort;
  if (!port || !port.isAuthenticated()) return;
  try {
    const info = await collectInstanceInfo();
    port.postMessage({ type: 'client_info', payload: info });
  } catch {
    // Reporting is best-effort; tool traffic still works without it.
  }
}

function scheduleInstanceReport(delayMs = 400): void {
  if (instanceReportTimer) clearTimeout(instanceReportTimer);
  instanceReportTimer = setTimeout(() => {
    instanceReportTimer = null;
    void reportInstanceInfo();
  }, delayMs);
}

/**
 * Wait for the pairing handshake to settle after an explicit user connect, so
 * the popup can report success/failure instead of "socket initiated".
 */
function waitForConnectionOutcome(
  timeoutMs: number,
): Promise<{ connected: boolean; authError: string | null }> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (isBridgeConnected()) {
        resolve({ connected: true, authError: null });
        return;
      }
      if (lastAuthError) {
        resolve({ connected: false, authError: lastAuthError });
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve({ connected: false, authError: lastAuthError });
        return;
      }
      setTimeout(tick, 100);
    };
    tick();
  });
}

// ==================== Reconnect Configuration ====================

const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 60_000;
const RECONNECT_MAX_FAST_ATTEMPTS = 8;
const RECONNECT_COOLDOWN_DELAY_MS = 5 * 60_000;

// ==================== Auto-connect State ====================

let keepaliveRelease: (() => void) | null = null;
let autoConnectEnabled = true;
let autoConnectLoaded = false;
let ensurePromise: Promise<boolean> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;

/**
 * Server status management interface
 */
interface ServerStatus {
  isRunning: boolean;
  port?: number;
  lastUpdated: number;
}

let currentServerStatus: ServerStatus = {
  isRunning: false,
  lastUpdated: Date.now(),
};

/**
 * Save server status to chrome.storage
 */
async function saveServerStatus(status: ServerStatus): Promise<void> {
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.SERVER_STATUS]: status });
  } catch (error) {
    console.error(ERROR_MESSAGES.SERVER_STATUS_SAVE_FAILED, error);
  }
}

/**
 * Load server status from chrome.storage
 */
async function loadServerStatus(): Promise<ServerStatus> {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEYS.SERVER_STATUS]);
    if (result[STORAGE_KEYS.SERVER_STATUS]) {
      return result[STORAGE_KEYS.SERVER_STATUS];
    }
  } catch (error) {
    console.error(ERROR_MESSAGES.SERVER_STATUS_LOAD_FAILED, error);
  }
  return {
    isRunning: false,
    lastUpdated: Date.now(),
  };
}

/**
 * Broadcast server status change to all listeners
 */
function broadcastServerStatusChange(status: ServerStatus): void {
  chrome.runtime
    .sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.SERVER_STATUS_CHANGED,
      payload: status,
    })
    .catch(() => {
      // Ignore errors if no listeners are present
    });
}

// ==================== Port Normalization ====================

/**
 * Normalize a port value to a valid port number or null.
 */
function normalizePort(value: unknown): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) return null;
  const port = Math.floor(n);
  if (port <= 0 || port > 65535) return null;
  return port;
}

// ==================== Reconnect Utilities ====================

/**
 * Add jitter to a delay value to avoid thundering herd.
 */
function withJitter(ms: number): number {
  const ratio = 0.7 + Math.random() * 0.6;
  return Math.max(0, Math.round(ms * ratio));
}

/**
 * Calculate reconnect delay based on attempt number.
 * Uses exponential backoff with jitter, then switches to cooldown interval.
 */
function getReconnectDelayMs(attempt: number): number {
  if (attempt >= RECONNECT_MAX_FAST_ATTEMPTS) {
    return withJitter(RECONNECT_COOLDOWN_DELAY_MS);
  }
  const delay = Math.min(RECONNECT_BASE_DELAY_MS * Math.pow(2, attempt), RECONNECT_MAX_DELAY_MS);
  return withJitter(delay);
}

/**
 * Clear the reconnect timer if active.
 */
function clearReconnectTimer(): void {
  if (!reconnectTimer) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

/**
 * Reset reconnect state after successful connection.
 */
function resetReconnectState(): void {
  reconnectAttempts = 0;
  clearReconnectTimer();
}

// ==================== Keepalive Management ====================

/**
 * Sync keepalive hold based on autoConnectEnabled state.
 * When auto-connect is enabled, we hold a keepalive reference to keep SW alive.
 */
function syncKeepaliveHold(): void {
  if (autoConnectEnabled) {
    if (!keepaliveRelease) {
      keepaliveRelease = acquireKeepalive('native-host');
      console.debug(`${LOG_PREFIX} Acquired keepalive`);
    }
    return;
  }
  if (keepaliveRelease) {
    try {
      keepaliveRelease();
      console.debug(`${LOG_PREFIX} Released keepalive`);
    } catch {
      // Ignore
    }
    keepaliveRelease = null;
  }
}

// ==================== Auto-connect Settings ====================

/**
 * Load the nativeAutoConnectEnabled setting from storage.
 */
async function loadNativeAutoConnectEnabled(): Promise<boolean> {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEYS.NATIVE_AUTO_CONNECT_ENABLED]);
    const raw = result[STORAGE_KEYS.NATIVE_AUTO_CONNECT_ENABLED];
    if (typeof raw === 'boolean') return raw;
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to load nativeAutoConnectEnabled`, error);
  }
  return true; // Default to enabled
}

/**
 * Set the nativeAutoConnectEnabled setting and persist to storage.
 */
async function setNativeAutoConnectEnabled(enabled: boolean): Promise<void> {
  autoConnectEnabled = enabled;
  autoConnectLoaded = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.NATIVE_AUTO_CONNECT_ENABLED]: enabled });
    console.debug(`${LOG_PREFIX} Set nativeAutoConnectEnabled=${enabled}`);
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to persist nativeAutoConnectEnabled`, error);
  }
  syncKeepaliveHold();
}

// ==================== Port Preference ====================

/**
 * Get the preferred port for connecting to native server.
 * Priority: explicit override > user preference > last known port > default
 */
async function getPreferredPort(override?: unknown): Promise<number> {
  const explicit = normalizePort(override);
  if (explicit) return explicit;

  try {
    const result = await chrome.storage.local.get([
      STORAGE_KEYS.NATIVE_SERVER_PORT,
      STORAGE_KEYS.SERVER_STATUS,
    ]);

    const userPort = normalizePort(result[STORAGE_KEYS.NATIVE_SERVER_PORT]);
    if (userPort) return userPort;

    const status = result[STORAGE_KEYS.SERVER_STATUS] as Partial<ServerStatus> | undefined;
    const statusPort = normalizePort(status?.port);
    if (statusPort) return statusPort;
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to read preferred port`, error);
  }

  const inMemoryPort = normalizePort(currentServerStatus.port);
  if (inMemoryPort) return inMemoryPort;

  return NATIVE_HOST.DEFAULT_PORT;
}

// ==================== Reconnect Scheduling ====================

/**
 * Schedule a reconnect attempt with exponential backoff.
 */
function scheduleReconnect(reason: string): void {
  if (nativePort) return;
  if (!autoConnectEnabled) return;
  if (reconnectTimer) return;

  const delay = getReconnectDelayMs(reconnectAttempts);
  console.debug(
    `${LOG_PREFIX} Reconnect scheduled in ${delay}ms (attempt=${reconnectAttempts}, reason=${reason})`,
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (nativePort) return;
    if (!autoConnectEnabled) return;

    reconnectAttempts += 1;
    void ensureNativeConnected(`reconnect:${reason}`).catch(() => {});
  }, delay);
}

// ==================== Server Status Update ====================

/**
 * Mark server as stopped and broadcast the change.
 */
async function markServerStopped(reason: string): Promise<void> {
  currentServerStatus = {
    isRunning: false,
    port: currentServerStatus.port,
    lastUpdated: Date.now(),
  };
  try {
    await saveServerStatus(currentServerStatus);
  } catch {
    // Ignore
  }
  broadcastServerStatusChange(currentServerStatus);
  console.debug(`${LOG_PREFIX} Server marked stopped (${reason})`);
}

// ==================== Core Ensure Function ====================

/**
 * Ensure native connection is established.
 * This is the main entry point for auto-connect logic.
 *
 * @param trigger - Description of what triggered this call (for logging)
 * @param portOverride - Optional explicit port to use
 * @returns Whether the connection is now established
 */
async function ensureNativeConnected(trigger: string, portOverride?: unknown): Promise<boolean> {
  // Concurrency protection: only one ensure flow at a time
  if (ensurePromise) return ensurePromise;

  ensurePromise = (async () => {
    // Load auto-connect setting if not yet loaded
    if (!autoConnectLoaded) {
      autoConnectEnabled = await loadNativeAutoConnectEnabled();
      autoConnectLoaded = true;
      syncKeepaliveHold();
    }

    // If auto-connect is disabled, do nothing
    if (!autoConnectEnabled) {
      console.debug(`${LOG_PREFIX} Auto-connect disabled, skipping ensure (trigger=${trigger})`);
      return false;
    }

    // Pairing is mandatory: without a token the bridge would reject us anyway.
    if (!bridgeTokenLoaded) await loadPairToken();
    if (!bridgeToken) {
      console.debug(`${LOG_PREFIX} Not paired yet, skipping ensure (trigger=${trigger})`);
      return false;
    }

    // Sync keepalive hold
    syncKeepaliveHold();

    // Already connected
    if (nativePort) {
      console.debug(`${LOG_PREFIX} Already connected (trigger=${trigger})`);
      return true;
    }

    // Get the port to use
    const port = await getPreferredPort(portOverride);
    console.debug(`${LOG_PREFIX} Attempting connection on port ${port} (trigger=${trigger})`);

    // Attempt connection
    const ok = connectNativeHost(port);
    if (!ok) {
      console.warn(`${LOG_PREFIX} Connection failed (trigger=${trigger})`);
      scheduleReconnect(`connect_failed:${trigger}`);
      return false;
    }

    console.debug(`${LOG_PREFIX} Connection initiated successfully (trigger=${trigger})`);
    // Note: Don't reset reconnect state here. Wait for SERVER_STARTED confirmation.
    // Chrome may return a Port but disconnect immediately if native host is missing.
    return true;
  })().finally(() => {
    ensurePromise = null;
  });

  return ensurePromise;
}

/**
 * Connect to the local bridge over WebSocket.
 * @returns Whether the connection was initiated successfully
 */
export function connectNativeHost(port: number = NATIVE_HOST.DEFAULT_PORT): boolean {
  if (nativePort) {
    return true;
  }

  const token = bridgeToken;
  if (!token) {
    console.debug(`${LOG_PREFIX} Cannot connect: pairing token is missing`);
    return false;
  }

  try {
    // A new attempt starts a new error epoch; ignore stale errors from old ports.
    lastAuthError = null;
    const bridgePort = connectBridge(port, token);
    if (!bridgePort) {
      scheduleReconnect('bridge_create_failed');
      return false;
    }
    nativePort = bridgePort;

    bridgePort.onAuthError.addListener((reason) => {
      if (nativePort !== bridgePort) return;
      lastAuthError = reason;
      console.warn(`${LOG_PREFIX} Pairing rejected by the bridge: ${reason}`);
      broadcastServerStatusChange(currentServerStatus);
    });

    bridgePort.onMessage.addListener(async (message) => {
      if (nativePort !== bridgePort) return;
      if (message.type === NativeMessageType.PROCESS_DATA && message.requestId) {
        const requestId = message.requestId;
        const requestPayload = message.payload;

        bridgePort.postMessage({
          responseToRequestId: requestId,
          payload: {
            status: 'success',
            message: SUCCESS_MESSAGES.TOOL_EXECUTED,
            data: requestPayload,
          },
        });
      } else if (message.type === NativeMessageType.CALL_TOOL && message.requestId) {
        const requestId = message.requestId;
        try {
          const result = await handleCallTool(message.payload);
          if (nativePort !== bridgePort) return;
          bridgePort.postMessage({
            responseToRequestId: requestId,
            payload: {
              status: 'success',
              message: SUCCESS_MESSAGES.TOOL_EXECUTED,
              data: result,
            },
          });
        } catch (error) {
          if (nativePort !== bridgePort) return;
          bridgePort.postMessage({
            responseToRequestId: requestId,
            payload: {
              status: 'error',
              message: ERROR_MESSAGES.TOOL_EXECUTION_FAILED,
              error: error instanceof Error ? error.message : String(error),
            },
          });
        }
      } else if (message.type === 'rr_list_published_flows' && message.requestId) {
        const requestId = message.requestId;
        try {
          const published = await listPublished();
          const items = [] as any[];
          for (const p of published) {
            const flow = await getFlow(p.id);
            if (!flow) continue;
            items.push({
              id: p.id,
              slug: p.slug,
              version: p.version,
              name: p.name,
              description: p.description || flow.description || '',
              variables: flow.variables || [],
              meta: flow.meta || {},
            });
          }
          if (nativePort !== bridgePort) return;
          bridgePort.postMessage({
            responseToRequestId: requestId,
            payload: { status: 'success', items },
          });
        } catch (error: any) {
          if (nativePort !== bridgePort) return;
          bridgePort.postMessage({
            responseToRequestId: requestId,
            payload: { status: 'error', error: error?.message || String(error) },
          });
        }
      } else if (message.type === NativeMessageType.SERVER_STARTED) {
        const port = message.payload?.port;
        lastAuthError = null;
        currentServerStatus = {
          isRunning: true,
          port: port,
          lastUpdated: Date.now(),
        };
        await saveServerStatus(currentServerStatus);
        broadcastServerStatusChange(currentServerStatus);
        // Server is confirmed running - now we can reset reconnect state
        resetReconnectState();
        scheduleInstanceReport(0);
        console.log(`${SUCCESS_MESSAGES.SERVER_STARTED} on port ${port}`);
      } else if (message.type === NativeMessageType.SERVER_STOPPED) {
        currentServerStatus = {
          isRunning: false,
          port: currentServerStatus.port, // Keep last known port for reconnection
          lastUpdated: Date.now(),
        };
        await saveServerStatus(currentServerStatus);
        broadcastServerStatusChange(currentServerStatus);
        console.log(SUCCESS_MESSAGES.SERVER_STOPPED);
      } else if (message.type === NativeMessageType.ERROR_FROM_NATIVE_HOST) {
        console.error('Error from native host:', message.payload?.message || 'Unknown error');
      } else if (message.type === 'file_operation_response') {
        // Resolve service-worker callers directly; route content-script
        // requests back through the sender only. Only untracked responses are
        // broadcast (legacy page-context compatibility).
        const settled = settleFileOperation(message);
        if (!deliverForwardedFileOperationResponse(message) && !settled) {
          chrome.runtime.sendMessage(message).catch(() => {
            // Ignore if no listeners
          });
        }
      }
    });

    bridgePort.onDisconnect.addListener(() => {
      if (nativePort !== bridgePort) return;
      console.warn(ERROR_MESSAGES.NATIVE_DISCONNECTED, chrome.runtime.lastError);
      nativePort = null;
      rejectPendingFileOperations('Bridge disconnected');

      // Mark server as stopped since native host disconnection means server is down
      void markServerStopped('native_port_disconnected');

      if (!autoConnectEnabled) return;
      scheduleReconnect('native_port_disconnected');
    });

    bridgePort.postMessage({ type: NativeMessageType.START, payload: { port } });
    // Note: Don't reset reconnect state here. Wait for SERVER_STARTED confirmation.
    // Chrome may return a Port but disconnect immediately if native host is missing.
    return true;
  } catch (error) {
    console.warn(ERROR_MESSAGES.NATIVE_CONNECTION_FAILED, error);
    nativePort = null;
    return false;
  }
}

/**
 * Initialize native host listeners and load initial state
 */
export const initNativeHostListener = () => {
  // Initialize server status from storage
  loadServerStatus()
    .then((status) => {
      currentServerStatus = status;
    })
    .catch((error) => {
      console.error(ERROR_MESSAGES.SERVER_STATUS_LOAD_FAILED, error);
    });

  // Load the pairing token before the first connection attempt.
  void loadPairToken().catch(() => {});

  // Keep the in-memory token in sync when storage is edited elsewhere.
  try {
    chrome.storage.onChanged.addListener(
      (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
        if (areaName !== 'local') return;
        if (
          changes[STORAGE_KEYS.BROWSER_INSTANCE_ALIAS] ||
          changes[STORAGE_KEYS.BROWSER_INSTANCE_ID]
        ) {
          scheduleInstanceReport(0);
        }
        if (!changes[STORAGE_KEYS.NATIVE_PAIR_TOKEN]) return;
        const raw = changes[STORAGE_KEYS.NATIVE_PAIR_TOKEN].newValue;
        bridgeToken = typeof raw === 'string' && raw.trim() ? normalizePairToken(raw) : null;
        bridgeTokenLoaded = true;
        lastAuthError = null;
      },
    );
  } catch {
    // Best-effort; the CONNECT_NATIVE message path still updates the token.
  }

  // Auto-connect on SW activation (covers SW restart after idle termination)
  void ensureNativeConnected('sw_startup').catch(() => {});

  // Auto-connect on Chrome browser startup
  chrome.runtime.onStartup.addListener(() => {
    void ensureNativeConnected('onStartup').catch(() => {});
  });

  // Keep the bridge's active-connection choice in sync with real windows and
  // tabs, and refresh the instance metadata shown by chrome_list_instances.
  try {
    chrome.windows.onCreated.addListener(() => scheduleInstanceReport());
    chrome.windows.onRemoved.addListener(() => scheduleInstanceReport());
    chrome.tabs.onActivated.addListener(() => scheduleInstanceReport());
    chrome.tabs.onUpdated.addListener(() => scheduleInstanceReport(1000));
  } catch {
    // tabs/windows permission missing; instance state stays best-effort
  }

  // Auto-connect on extension install/update
  chrome.runtime.onInstalled.addListener(() => {
    void ensureNativeConnected('onInstalled').catch(() => {});
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Privileged bridge/tool messages are accepted only from this extension's
    // own contexts. call_tool/forward_to_native stay strict (tab-less extension
    // pages); the pairing/status control channel also accepts extension pages
    // opened in a tab (e.g. the background-browser bootstrap drives popup.html
    // through chrome.runtime.sendMessage, which stamps sender.tab). A content
    // script's sender.url is its web page, so it still cannot pass.
    const fromExtensionPage = isExtensionPageSender(sender, chrome.runtime.id);
    const fromExtensionOrigin = isExtensionOriginSender(sender, chrome.runtime.id);

    // Allow UI to call tools directly
    if (message && message.type === 'call_tool' && message.name) {
      if (!fromExtensionPage) {
        sendResponse({ success: false, error: 'Untrusted sender for call_tool' });
        return true;
      }
      handleCallTool({ name: message.name, args: message.args })
        .then((res) => sendResponse({ success: true, result: res }))
        .catch((err) =>
          sendResponse({ success: false, error: err instanceof Error ? err.message : String(err) }),
        );
      return true;
    }

    const msgType = typeof message === 'string' ? message : message?.type;

    // ENSURE_NATIVE: Trigger ensure without changing autoConnectEnabled
    if (msgType === NativeMessageType.ENSURE_NATIVE) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for ENSURE_NATIVE' });
        return true;
      }
      const portOverride = typeof message === 'object' ? message.port : undefined;
      ensureNativeConnected('ui_ensure', portOverride)
        .then((connected) => {
          sendResponse({ success: true, connected, autoConnectEnabled });
        })
        .catch((e) => {
          sendResponse({ success: false, connected: isBridgeConnected(), error: String(e) });
        });
      return true;
    }

    // CONNECT_NATIVE: Explicit user connect, re-enables auto-connect
    if (msgType === NativeMessageType.CONNECT_NATIVE) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for CONNECT_NATIVE' });
        return true;
      }
      const portOverride = typeof message === 'object' ? message.port : undefined;
      const normalized = normalizePort(portOverride);
      const tokenInput =
        typeof message === 'object' && typeof message.token === 'string'
          ? message.token
          : undefined;

      (async () => {
        // Explicit user connect: re-enable auto-connect and start a fresh
        // error epoch so a stale failure is not reported for this attempt.
        await setNativeAutoConnectEnabled(true);
        lastAuthError = null;

        const previousToken = bridgeToken;
        let pendingToken: string | null = null;
        if (tokenInput !== undefined) {
          pendingToken = applyPairToken(tokenInput);
          if (!pendingToken) {
            lastAuthError = 'invalid_pair_token';
            return {
              connected: false,
              pairingRequired: !hasPairToken(),
              authError: lastAuthError,
              error: '配对码格式无效，请从转发器启动日志重新复制',
            };
          }
          // Persist optimistically so a token entered while the bridge is down
          // is not lost; roll back below if the bridge rejects it.
          await persistPairToken(pendingToken);

          // Apply the new token with a fresh handshake. Let any in-flight
          // ensure settle first so it cannot recreate a socket with the old
          // token after we disconnect.
          if (ensurePromise) {
            try {
              await ensurePromise;
            } catch {
              // Ignore; the outcome is handled by the fresh attempt below.
            }
          }
          clearReconnectTimer();
          reconnectAttempts = 0;
          if (nativePort) {
            try {
              nativePort.disconnect();
            } catch {
              // Ignore
            }
            nativePort = null;
            rejectPendingFileOperations('Bridge reconnecting with a new pairing token');
          }
        }

        if (normalized) {
          // Best-effort: persist preferred port
          try {
            await chrome.storage.local.set({ [STORAGE_KEYS.NATIVE_SERVER_PORT]: normalized });
          } catch {
            // Ignore
          }
        }

        if (!hasPairToken()) {
          return { connected: false, pairingRequired: true, authError: null };
        }

        await ensureNativeConnected('ui_connect', normalized ?? undefined);
        const outcome = await waitForConnectionOutcome(6000);

        // A definite handshake failure (wrong token, impostor, old protocol)
        // must not replace a previously working token with the rejected one.
        if (pendingToken && !outcome.connected && outcome.authError) {
          bridgeToken = previousToken;
          if (previousToken) {
            await persistPairToken(previousToken);
          } else {
            await clearPairToken();
          }
        }

        // No handshake verdict (bridge unreachable/slow): keep retrying.
        if (!outcome.connected && !outcome.authError) {
          scheduleReconnect('ui_connect_timeout');
        }

        return {
          connected: outcome.connected,
          pairingRequired: !hasPairToken(),
          authError: outcome.authError,
        };
      })()
        .then((result) => {
          sendResponse({ success: true, ...result });
        })
        .catch((e) => {
          sendResponse({
            success: false,
            connected: isBridgeConnected(),
            pairingRequired: !hasPairToken(),
            authError: lastAuthError,
            error: String(e),
          });
        });
      return true;
    }

    if (msgType === NativeMessageType.PING_NATIVE) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for PING_NATIVE' });
        return true;
      }
      const connected = isBridgeConnected();
      sendResponse({
        connected,
        autoConnectEnabled,
        pairingRequired: !hasPairToken(),
        authError: lastAuthError,
      });
      return true;
    }

    // DISCONNECT_NATIVE: Explicit user disconnect, disables auto-connect
    if (msgType === NativeMessageType.DISCONNECT_NATIVE) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for DISCONNECT_NATIVE' });
        return true;
      }
      (async () => {
        // Explicit user disconnect: disable auto-connect and stop reconnect loop
        await setNativeAutoConnectEnabled(false);
        clearReconnectTimer();
        reconnectAttempts = 0;
        syncKeepaliveHold();

        if (nativePort) {
          try {
            nativePort.disconnect();
          } catch {
            // Ignore
          }
          nativePort = null;
          rejectPendingFileOperations('Bridge disconnected');
        }
        await markServerStopped('manual_disconnect');
      })()
        .then(() => {
          sendResponse({ success: true });
        })
        .catch((e) => {
          sendResponse({ success: false, error: String(e) });
        });
      return true;
    }

    if (message.type === BACKGROUND_MESSAGE_TYPES.GET_SERVER_STATUS) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for GET_SERVER_STATUS' });
        return true;
      }
      sendResponse({
        success: true,
        serverStatus: currentServerStatus,
        connected: isBridgeConnected(),
        pairingRequired: !hasPairToken(),
        authError: lastAuthError,
      });
      return true;
    }

    if (message.type === BACKGROUND_MESSAGE_TYPES.REFRESH_SERVER_STATUS) {
      if (!fromExtensionOrigin) {
        sendResponse({ success: false, error: 'Untrusted sender for REFRESH_SERVER_STATUS' });
        return true;
      }
      loadServerStatus()
        .then((storedStatus) => {
          currentServerStatus = storedStatus;
          sendResponse({
            success: true,
            serverStatus: currentServerStatus,
            connected: isBridgeConnected(),
            pairingRequired: !hasPairToken(),
            authError: lastAuthError,
          });
        })
        .catch((error) => {
          console.error(ERROR_MESSAGES.SERVER_STATUS_LOAD_FAILED, error);
          sendResponse({
            success: false,
            error: ERROR_MESSAGES.SERVER_STATUS_LOAD_FAILED,
            serverStatus: currentServerStatus,
            connected: isBridgeConnected(),
            pairingRequired: !hasPairToken(),
            authError: lastAuthError,
          });
        });
      return true;
    }

    // Forward file operation messages to native host. Extension pages may
    // forward anything; content scripts only the narrow readBase64File action.
    if (message.type === 'forward_to_native' && message.message) {
      if (!canForwardToNative(message, sender, chrome.runtime.id)) {
        sendResponse({ success: false, error: 'Untrusted sender for forward_to_native' });
        return true;
      }
      if (nativePort) {
        rememberForwardedFileOperation(message, sender);
        nativePort.postMessage(message.message);
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'Native host not connected' });
      }
      return true;
    }
  });
};
