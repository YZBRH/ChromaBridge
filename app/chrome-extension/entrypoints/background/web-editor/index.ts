import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import {
  DEFAULT_UI_LOCALE,
  getStoredUiLocale,
  normalizeUiLocale,
  onUiLocaleChanged,
  translate,
  type UiLocale,
} from '@/common/i18n';
import {
  WEB_EDITOR_V2_ACTIONS,
  WEB_EDITOR_V1_ACTIONS,
  type ElementChangeSummary,
  type WebEditorApplyBatchPayload,
  type WebEditorTxChangedPayload,
  type WebEditorHighlightElementPayload,
  type WebEditorRevertElementPayload,
  type WebEditorCancelExecutionPayload,
  type WebEditorCancelExecutionResponse,
} from '@/common/web-editor-types';

const CONTEXT_MENU_ID = 'web_editor_toggle';
const COMMAND_KEY = 'toggle_web_editor';
const DEFAULT_NATIVE_SERVER_PORT = 12307;

let currentUiLocale: UiLocale = DEFAULT_UI_LOCALE;

function syncActionTitle(): void {
  try {
    const action = (
      chrome as unknown as { action?: { setTitle?: (details: { title: string }) => unknown } }
    ).action;
    const result = action?.setTitle?.({
      title: translate(currentUiLocale, 'common.appName'),
    });
    if (result && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch(() => {});
    }
  } catch {
    // Best-effort: action API may be unavailable in tests.
  }
}

/** Storage key prefix for TX change session data (per-tab isolation) */
const WEB_EDITOR_TX_CHANGED_SESSION_KEY_PREFIX = 'web-editor-v2-tx-changed-';
const WEB_EDITOR_SELECTION_SESSION_KEY_PREFIX = 'web-editor-v2-selection-';

/** Storage key prefix for excluded element keys (per-tab isolation, managed by sidepanel) */
const WEB_EDITOR_EXCLUDED_KEYS_SESSION_KEY_PREFIX = 'web-editor-v2-excluded-keys-';

/**
 * Web Editor version configuration
 * - v1: Legacy inject-scripts/web-editor.js (IIFE, ~850 lines)
 * - v2: New TypeScript-based web-editor-v2.js (WXT unlisted script)
 *
 * Set USE_WEB_EDITOR_V2 to true to enable v2.
 * This flag allows gradual rollout and easy rollback.
 */
const USE_WEB_EDITOR_V2 = true;

/** Script path for v1 (legacy) */
const V1_SCRIPT_PATH = 'inject-scripts/web-editor.js';

/** Script path for v2 (WXT unlisted script output) */
const V2_SCRIPT_PATH = 'web-editor-v2.js';

/** Script path for Phase 7 props agent (MAIN world) */
const PROPS_AGENT_SCRIPT_PATH = 'inject-scripts/props-agent.js';

type WebEditorInstructionType = 'update_text' | 'update_style';

interface WebEditorFingerprint {
  tag: string;
  id?: string;
  classes: string[];
  text?: string;
}

/** Debug source from React/Vue fiber (file, line, component name) */
interface DebugSource {
  file: string;
  line?: number;
  column?: number;
  componentName?: string;
}

/** Style operation details (before/after diff) */
interface StyleOperation {
  type: 'update_style';
  before: Record<string, string>;
  after: Record<string, string>;
  removed: string[];
}

interface WebEditorApplyPayload {
  pageUrl: string;
  targetFile?: string;
  fingerprint: WebEditorFingerprint;
  techStackHint?: string[];
  instruction: {
    type: WebEditorInstructionType;
    description: string;
    text?: string;
    style?: Record<string, string>;
  };

  // V2 extended fields (best-effort, optional)
  selectorCandidates?: string[];
  debugSource?: DebugSource;
  operation?: StyleOperation;
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeString(item)).filter(Boolean);
}

function normalizeStyleMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = normalizeString(k).trim();
    const val = normalizeString(v).trim();
    if (!key || !val) continue;
    out[key] = val;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeStyleMapAllowEmpty(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = normalizeString(k).trim();
    if (!key) continue;
    // Allow empty values (represents removed styles)
    out[key] = normalizeString(v).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeDebugSource(value: unknown): DebugSource | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  const file = normalizeString(obj.file).trim();
  if (!file) return undefined;

  const source: DebugSource = { file };
  const line = Number(obj.line);
  if (Number.isFinite(line) && line > 0) source.line = line;
  const column = Number(obj.column);
  if (Number.isFinite(column) && column >= 0) source.column = column;
  const componentName = normalizeString(obj.componentName).trim();
  if (componentName) source.componentName = componentName;

  return source;
}

function normalizeOperation(value: unknown): StyleOperation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  if (obj.type !== 'update_style') return undefined;

  const before = normalizeStyleMapAllowEmpty(obj.before);
  const after = normalizeStyleMapAllowEmpty(obj.after);
  const removed = normalizeStringArray(obj.removed);

  if (!before && !after && removed.length === 0) return undefined;

  return {
    type: 'update_style',
    before: before ?? {},
    after: after ?? {},
    removed,
  };
}

async function ensureContextMenu(): Promise<void> {
  try {
    if (!(chrome as any).contextMenus?.create) return;
    try {
      await chrome.contextMenus.remove(CONTEXT_MENU_ID);
    } catch {}
    await chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: translate(currentUiLocale, 'overlays.contextMenu.webEditorToggle'),
      contexts: ['all'],
    });
  } catch (error) {
    console.warn('[WebEditor] Failed to ensure context menu:', error);
  }
}

/**
 * Get the appropriate action constants based on version
 */
function getActions() {
  return USE_WEB_EDITOR_V2 ? WEB_EDITOR_V2_ACTIONS : WEB_EDITOR_V1_ACTIONS;
}

/**
 * Ensure the web editor script is injected into the tab
 * Supports both v1 (legacy) and v2 (new) versions
 *
 * V1 and V2 use different action names to avoid conflicts:
 * - V1: web_editor_ping, web_editor_toggle, etc.
 * - V2: web_editor_ping_v2, web_editor_toggle_v2, etc.
 */
async function ensureEditorInjected(tabId: number): Promise<void> {
  const scriptPath = USE_WEB_EDITOR_V2 ? V2_SCRIPT_PATH : V1_SCRIPT_PATH;
  const logPrefix = USE_WEB_EDITOR_V2 ? '[WebEditorV2]' : '[WebEditor]';
  const actions = getActions();

  // Try to ping existing instance using version-specific action
  try {
    const pong: { status?: string; version?: number } = await chrome.tabs.sendMessage(
      tabId,
      { action: actions.PING },
      { frameId: 0 },
    );

    if (pong?.status === 'pong') {
      // Already injected with correct version
      return;
    }
  } catch {
    // No existing instance, fallthrough to inject
  }

  // Inject the script
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [scriptPath],
      world: 'ISOLATED',
    });
    console.log(`${logPrefix} Script injected successfully`);
  } catch (error) {
    console.warn(`${logPrefix} Failed to inject editor script:`, error);
  }
}

/**
 * Inject props agent into MAIN world for Phase 7 Props editing
 * Only inject for v2 editor
 */
async function ensurePropsAgentInjected(tabId: number): Promise<void> {
  if (!USE_WEB_EDITOR_V2) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [PROPS_AGENT_SCRIPT_PATH],
      world: 'MAIN',
    });
  } catch (error) {
    // Best-effort: some pages (chrome://, extensions, PDF) block injection
    console.warn('[WebEditorV2] Failed to inject props agent:', error);
  }
}

/**
 * Send cleanup event to props agent
 */
async function sendPropsAgentCleanup(tabId: number): Promise<void> {
  if (!USE_WEB_EDITOR_V2) return;

  try {
    // Dispatch cleanup event in ISOLATED world
    // CustomEvent crosses worlds and is observed by MAIN agent
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        try {
          window.dispatchEvent(new CustomEvent('web-editor-props:cleanup'));
        } catch {
          // ignore
        }
      },
      world: 'ISOLATED',
    });
  } catch (error) {
    // Best-effort cleanup; ignore failures if tab is gone or injection blocked
    console.warn('[WebEditorV2] Failed to send props agent cleanup:', error);
  }
}

// =============================================================================
// Phase 7.1.6: Early Injection for Props Agent
// =============================================================================

/**
 * Content script ID prefix for early injection (document_start).
 * Registered scripts persist across sessions and survive browser restarts.
 */
const PROPS_AGENT_EARLY_INJECTION_ID_PREFIX = 'mcp_we_props_early';

/**
 * Result of early injection registration
 */
interface EarlyInjectionResult {
  id: string;
  host: string;
  matches: string[];
  alreadyRegistered: boolean;
}

/**
 * Sanitize a string for use in content script ID
 * Only allows alphanumeric, underscore, and hyphen
 */
function sanitizeContentScriptId(input: string): string {
  const cleaned = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 80) || 'site';
}

/**
 * Build match patterns from tab URL for early injection.
 * Returns patterns for the specific host only (not all URLs).
 */
function buildEarlyInjectionPatterns(tabUrl: string): { host: string; matches: string[] } {
  let url: URL;
  try {
    url = new URL(tabUrl);
  } catch {
    throw new Error('Invalid tab URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Early injection only supports http/https pages (got ${url.protocol})`);
  }

  const host = url.hostname.trim();
  if (!host) {
    throw new Error('Unable to derive host from tab URL');
  }

  // Match all paths on this host for both http and https
  return { host, matches: [`*://${host}/*`] };
}

/**
 * Register props agent for early injection (document_start, MAIN world).
 * This allows capturing React DevTools hook before React initializes.
 *
 * The registration is per-host and persists across sessions.
 */
async function registerPropsAgentEarlyInjection(tabUrl: string): Promise<EarlyInjectionResult> {
  const { host, matches } = buildEarlyInjectionPatterns(tabUrl);
  const id = `${PROPS_AGENT_EARLY_INJECTION_ID_PREFIX}_${sanitizeContentScriptId(host)}`;

  // Check if already registered (idempotent)
  let alreadyRegistered = false;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    alreadyRegistered = existing.some((s) => s.id === id);
  } catch {
    // API might not support getRegisteredContentScripts in all contexts
    alreadyRegistered = false;
  }

  if (!alreadyRegistered) {
    await chrome.scripting.registerContentScripts([
      {
        id,
        js: [PROPS_AGENT_SCRIPT_PATH],
        matches,
        runAt: 'document_start',
        world: 'MAIN',
        allFrames: false,
        persistAcrossSessions: true,
      },
    ]);
    console.log(`[WebEditorV2] Registered early injection for ${host}`);
  }

  return { id, host, matches, alreadyRegistered };
}

export async function toggleEditorInTab(tabId: number): Promise<{ active?: boolean }> {
  await ensureEditorInjected(tabId);
  const logPrefix = USE_WEB_EDITOR_V2 ? '[WebEditorV2]' : '[WebEditor]';
  const actions = getActions();

  try {
    const resp: { active?: boolean } = await chrome.tabs.sendMessage(
      tabId,
      { action: actions.TOGGLE },
      { frameId: 0 },
    );
    const active = typeof resp?.active === 'boolean' ? resp.active : undefined;

    // Phase 7: Inject props agent on start; cleanup on stop
    if (active === true) {
      await ensurePropsAgentInjected(tabId);
    } else if (active === false) {
      await sendPropsAgentCleanup(tabId);
    }

    return { active };
  } catch (error) {
    console.warn(`${logPrefix} Failed to toggle editor in tab:`, error);
    return {};
  }
}

export async function webEditorStatus(tabId?: number): Promise<{
  tabId: number;
  active: boolean;
  injected: boolean;
  version?: number;
}> {
  const id = tabId ?? (await getActiveTabId());
  if (id === null) throw new Error(translate(currentUiLocale, 'overlays.webEditor.noActiveTab'));
  try {
    const response: { status?: string; active?: boolean; version?: number } =
      await chrome.tabs.sendMessage(id, { action: getActions().PING }, { frameId: 0 });
    return {
      tabId: id,
      active: response?.active === true,
      injected: response?.status === 'pong',
      version: response?.version,
    };
  } catch {
    return { tabId: id, active: false, injected: false };
  }
}

async function getActiveTabId(): Promise<number | null> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs?.[0]?.id;
    return typeof tabId === 'number' ? tabId : null;
  } catch {
    return null;
  }
}

export function initWebEditorListeners(): void {
  let localeRevision = 0;
  onUiLocaleChanged((next) => {
    localeRevision += 1;
    currentUiLocale = normalizeUiLocale(next);
    syncActionTitle();
    void ensureContextMenu().catch(() => {});
  });

  const revisionAtStart = localeRevision;
  void getStoredUiLocale()
    .then((stored) => {
      if (revisionAtStart === localeRevision) {
        currentUiLocale = normalizeUiLocale(stored);
      }
      syncActionTitle();
      return ensureContextMenu();
    })
    .catch(() => {});

  // Clean up session storage when tab is closed to avoid stale data
  chrome.tabs.onRemoved.addListener((tabId) => {
    try {
      const keys = [
        `${WEB_EDITOR_TX_CHANGED_SESSION_KEY_PREFIX}${tabId}`,
        `${WEB_EDITOR_SELECTION_SESSION_KEY_PREFIX}${tabId}`,
        `${WEB_EDITOR_EXCLUDED_KEYS_SESSION_KEY_PREFIX}${tabId}`,
      ];
      chrome.storage.session.remove(keys).catch(() => {});
    } catch {}
  });

  if ((chrome as any).contextMenus?.onClicked?.addListener) {
    chrome.contextMenus.onClicked.addListener(async (info, tab) => {
      try {
        if (info.menuItemId !== CONTEXT_MENU_ID) return;
        const tabId = tab?.id;
        if (typeof tabId !== 'number') return;
        await toggleEditorInTab(tabId);
      } catch {}
    });
  }

  chrome.commands.onCommand.addListener(async (command) => {
    try {
      if (command !== COMMAND_KEY) return;
      const tabId = await getActiveTabId();
      if (typeof tabId !== 'number') return;
      await toggleEditorInTab(tabId);
    } catch {}
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      // Phase 7.1.6: Handle early injection registration request
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_PROPS_REGISTER_EARLY_INJECTION) {
        (async () => {
          const senderTab = (_sender as chrome.runtime.MessageSender)?.tab;
          const senderTabId = senderTab?.id;
          const senderTabUrl = senderTab?.url;

          if (typeof senderTabId !== 'number' || typeof senderTabUrl !== 'string') {
            return sendResponse({
              success: false,
              error: 'Sender tab information is required',
            });
          }

          try {
            const result = await registerPropsAgentEarlyInjection(senderTabUrl);

            // Respond first, then reload (to avoid message port closing during navigation)
            sendResponse({ success: true, ...result });

            // Small delay to ensure response is sent before navigation
            await new Promise((resolve) => setTimeout(resolve, 50));

            // Reload the tab so early injection takes effect
            try {
              await chrome.tabs.reload(senderTabId);
            } catch {
              // Best-effort: some tabs may block reload
            }
          } catch (err) {
            sendResponse({
              success: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        return true; // Async response
      }

      // =====================================================================
      // WEB_EDITOR_OPEN_SOURCE: Open component source file in VSCode
      // =====================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_TOGGLE) {
        getActiveTabId()
          .then(async (tabId) => {
            if (typeof tabId !== 'number') return sendResponse({ success: false });
            const result = await toggleEditorInTab(tabId);
            sendResponse({ success: true, ...result });
          })
          .catch(() => sendResponse({ success: false }));
        return true;
      }

      // =======================================================================
      // Phase 1.5: Handle TX_CHANGED broadcast from web-editor
      // =======================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_TX_CHANGED) {
        (async () => {
          const senderTabId = (_sender as chrome.runtime.MessageSender)?.tab?.id;
          if (typeof senderTabId !== 'number') {
            sendResponse({ success: false, error: 'Sender tabId is required' });
            return;
          }

          const rawPayload = message.payload as WebEditorTxChangedPayload | undefined;
          if (!rawPayload || typeof rawPayload !== 'object') {
            sendResponse({ success: false, error: 'Invalid payload' });
            return;
          }

          // Hydrate payload with tabId from sender
          const payload: WebEditorTxChangedPayload = { ...rawPayload, tabId: senderTabId };
          const storageKey = `${WEB_EDITOR_TX_CHANGED_SESSION_KEY_PREFIX}${senderTabId}`;

          // Persist to session storage for cold-start recovery
          // Remove keys on clear to avoid stale data (rollback still has edits, so keep it)
          if (payload.action === 'clear') {
            // Clear TX state and excluded keys together
            const excludedKey = `${WEB_EDITOR_EXCLUDED_KEYS_SESSION_KEY_PREFIX}${senderTabId}`;
            await chrome.storage.session.remove([storageKey, excludedKey]);
          } else {
            await chrome.storage.session.set({ [storageKey]: payload });
          }

          // Broadcast to sidepanel (best-effort, ignore errors if sidepanel is closed)
          chrome.runtime
            .sendMessage({
              type: BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_TX_CHANGED,
              payload,
            })
            .catch(() => {
              // Ignore errors - sidepanel may be closed
            });

          sendResponse({ success: true });
        })().catch((error) => {
          sendResponse({
            success: false,
            error: String(error instanceof Error ? error.message : error),
          });
        });
        return true;
      }

      // =======================================================================
      // Selection sync: Handle SELECTION_CHANGED broadcast from web-editor
      // =======================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_SELECTION_CHANGED) {
        (async () => {
          const senderTabId = (_sender as chrome.runtime.MessageSender)?.tab?.id;
          if (typeof senderTabId !== 'number') {
            sendResponse({ success: false, error: 'Sender tabId is required' });
            return;
          }

          const rawPayload = message.payload as
            import('@/common/web-editor-types').WebEditorSelectionChangedPayload | undefined;
          if (!rawPayload || typeof rawPayload !== 'object') {
            sendResponse({ success: false, error: 'Invalid payload' });
            return;
          }

          // Hydrate payload with tabId from sender
          const payload = { ...rawPayload, tabId: senderTabId };
          const storageKey = `${WEB_EDITOR_SELECTION_SESSION_KEY_PREFIX}${senderTabId}`;

          // Persist to session storage for cold-start recovery
          // Remove key on deselection to avoid stale data
          if (payload.selected === null) {
            await chrome.storage.session.remove(storageKey);
          } else {
            await chrome.storage.session.set({ [storageKey]: payload });
          }

          // Broadcast to sidepanel (best-effort, ignore errors if sidepanel is closed)
          chrome.runtime
            .sendMessage({
              type: BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_SELECTION_CHANGED,
              payload,
            })
            .catch(() => {
              // Ignore errors - sidepanel may be closed
            });

          sendResponse({ success: true });
        })().catch((error) => {
          sendResponse({
            success: false,
            error: String(error instanceof Error ? error.message : error),
          });
        });
        return true;
      }

      // =======================================================================
      // Clear selection: Handle CLEAR_SELECTION from sidepanel (after send)
      // =======================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_CLEAR_SELECTION) {
        (async () => {
          const payload = message.payload as { tabId?: number } | undefined;
          const targetTabId = payload?.tabId;

          if (typeof targetTabId !== 'number' || targetTabId <= 0) {
            sendResponse({ success: false, error: 'Invalid tabId' });
            return;
          }

          // Forward to content script (web-editor-v2)
          try {
            await chrome.tabs.sendMessage(targetTabId, {
              action: WEB_EDITOR_V2_ACTIONS.CLEAR_SELECTION,
            });
            sendResponse({ success: true });
          } catch (error) {
            // Tab may be closed or web-editor not active - this is expected
            sendResponse({
              success: false,
              error: error instanceof Error ? error.message : 'Failed to send to tab',
            });
          }
        })().catch((error) => {
          // Catch any unhandled errors in the async IIFE
          sendResponse({
            success: false,
            error: String(error instanceof Error ? error.message : error),
          });
        });
        return true;
      }

      // =======================================================================
      // Phase 1.5: Handle APPLY_BATCH from web-editor toolbar
      // =======================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_HIGHLIGHT_ELEMENT) {
        const payload = message.payload as WebEditorHighlightElementPayload | undefined;
        (async () => {
          // Validate payload
          const tabId = payload?.tabId;
          if (typeof tabId !== 'number' || !Number.isFinite(tabId) || tabId <= 0) {
            sendResponse({ success: false, error: 'Invalid tabId' });
            return;
          }

          const mode = payload?.mode;
          if (mode !== 'hover' && mode !== 'clear') {
            sendResponse({ success: false, error: 'Invalid mode' });
            return;
          }

          // Clear mode: forward directly without locator/selector validation
          // This prevents overlay residue when sidepanel unmounts
          if (mode === 'clear') {
            try {
              const response = await chrome.tabs.sendMessage(tabId, {
                action: WEB_EDITOR_V2_ACTIONS.HIGHLIGHT_ELEMENT,
                mode: 'clear',
              });
              sendResponse({ success: true, response });
            } catch (error) {
              sendResponse({
                success: false,
                error: String(error instanceof Error ? error.message : error),
              });
            }
            return;
          }

          // Hover mode: validate and forward locator
          const locator = payload?.locator;
          if (!locator || typeof locator !== 'object') {
            sendResponse({ success: false, error: 'Invalid locator' });
            return;
          }

          // Extract best selector for fallback highlighting
          const selectors = Array.isArray(locator.selectors) ? locator.selectors : [];
          const primarySelector = selectors.find(
            (s): s is string => typeof s === 'string' && s.trim().length > 0,
          );

          if (!primarySelector) {
            sendResponse({ success: false, error: 'No valid selector in locator' });
            return;
          }

          // Forward to web-editor content script
          try {
            const response = await chrome.tabs.sendMessage(tabId, {
              action: WEB_EDITOR_V2_ACTIONS.HIGHLIGHT_ELEMENT,
              locator, // Full locator for Shadow DOM/iframe support
              selector: primarySelector, // Backward compatibility fallback
              mode,
              elementKey: payload.elementKey,
            });

            sendResponse({ success: true, response });
          } catch (error) {
            // Content script might not be available
            sendResponse({
              success: false,
              error: String(error instanceof Error ? error.message : error),
            });
          }
        })().catch((error) => {
          sendResponse({
            success: false,
            error: String(error instanceof Error ? error.message : error),
          });
        });
        return true;
      }

      // =======================================================================
      // Phase 2: Handle REVERT_ELEMENT from sidepanel chips
      // =======================================================================
      if (message?.type === BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_REVERT_ELEMENT) {
        const payload = message.payload as WebEditorRevertElementPayload | undefined;
        (async () => {
          // Validate payload
          const tabId = payload?.tabId;
          if (typeof tabId !== 'number' || !Number.isFinite(tabId) || tabId <= 0) {
            sendResponse({ success: false, error: 'Invalid tabId' });
            return;
          }

          const elementKey = payload?.elementKey;
          if (typeof elementKey !== 'string' || !elementKey.trim()) {
            sendResponse({ success: false, error: 'Invalid elementKey' });
            return;
          }

          // Forward to web-editor content script (frameId: 0 for main frame only)
          try {
            const response = await chrome.tabs.sendMessage(
              tabId,
              {
                action: WEB_EDITOR_V2_ACTIONS.REVERT_ELEMENT,
                elementKey,
              },
              { frameId: 0 },
            );

            sendResponse({ success: true, ...response });
          } catch (error) {
            // Content script might not be available
            sendResponse({
              success: false,
              error: String(error instanceof Error ? error.message : error),
            });
          }
        })().catch((error) => {
          sendResponse({
            success: false,
            error: String(error instanceof Error ? error.message : error),
          });
        });
        return true;
      }
    } catch (error) {
      sendResponse({
        success: false,
        error: String(error instanceof Error ? error.message : error),
      });
    }
    return false;
  });
}
