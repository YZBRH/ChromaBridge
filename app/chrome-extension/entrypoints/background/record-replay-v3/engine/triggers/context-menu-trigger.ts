/**
 * @fileoverview ContextMenu Trigger Handler (P4-05)
 * @description
 * Uses `chrome.contextMenus` API to create right-click menu items that fire triggers.
 *
 * Design notes:
 * - Each trigger creates a separate menu item with unique ID
 * - Menu item ID is prefixed with 'rr_v3_' to avoid conflicts
 * - Context types: 'page', 'selection', 'link', 'image', 'video', 'audio', etc.
 * - Captures click info and tab info for trigger context
 */

import type { TriggerId } from '../../domain/ids';
import type { TriggerSpecByKind } from '../../domain/triggers';
import type {
  TriggerDispatchEvent,
  TriggerFireCallback,
  TriggerHandler,
  TriggerHandlerFactory,
} from './trigger-handler';

// ==================== Types ====================

export interface ContextMenuTriggerHandlerDeps {
  logger?: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;
}

type ContextMenuTriggerSpec = TriggerSpecByKind<'contextMenu'>;

interface InstalledContextMenuTrigger {
  spec: ContextMenuTriggerSpec;
  menuItemId: string;
}

// ==================== Constants ====================

const MENU_ITEM_PREFIX = 'rr_v3_';

/**
 * Persisted menu id list. chrome.contextMenus entries survive service-worker
 * restarts, but our in-memory `installed` map does not. Persisting the ids lets
 * uninstallAll remove stale entries without touching other extensions' menus.
 */
const MENU_IDS_STORAGE_KEY = 'rr_v3_context_menu_ids';

/**
 * @types/chrome models `ContextType` as a string-valued enum with no runtime object, while
 * Chrome accepts the raw string values. Use the template-literal form so values like 'page'
 * type-check without introducing a runtime `chrome.contextMenus.ContextType.PAGE` lookup.
 */
type ContextMenuContextType = `${chrome.contextMenus.ContextType}`;
type ContextMenuContextList = [ContextMenuContextType, ...ContextMenuContextType[]];

// Default context types if not specified
const DEFAULT_CONTEXTS: ContextMenuContextList = ['page'];

// ==================== Handler Implementation ====================

/**
 * Create context menu trigger handler factory
 */
export function createContextMenuTriggerHandlerFactory(
  deps?: ContextMenuTriggerHandlerDeps,
): TriggerHandlerFactory<'contextMenu'> {
  return (fireCallback) => createContextMenuTriggerHandler(fireCallback, deps);
}

/**
 * Create context menu trigger handler
 */
export function createContextMenuTriggerHandler(
  fireCallback: TriggerFireCallback,
  deps?: ContextMenuTriggerHandlerDeps,
): TriggerHandler<'contextMenu'> {
  const logger = deps?.logger ?? console;

  // Map menuItemId -> triggerId for fast lookup
  const menuItemIdToTriggerId = new Map<string, TriggerId>();
  const installed = new Map<TriggerId, InstalledContextMenuTrigger>();
  let listening = false;

  /**
   * Generate unique menu item ID for a trigger
   */
  function generateMenuItemId(triggerId: TriggerId): string {
    return `${MENU_ITEM_PREFIX}${triggerId}`;
  }

  function isDuplicateIdError(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return /duplicate/i.test(message);
  }

  async function loadPersistedMenuIds(): Promise<Set<string>> {
    try {
      const area = (globalThis.chrome as any)?.storage?.local;
      if (!area?.get) return new Set();
      const result = await area.get(MENU_IDS_STORAGE_KEY);
      const list = result?.[MENU_IDS_STORAGE_KEY];
      if (!Array.isArray(list)) return new Set();
      return new Set(list.filter((v: unknown): v is string => typeof v === 'string'));
    } catch {
      return new Set();
    }
  }

  async function persistMenuIds(ids: Set<string>): Promise<void> {
    try {
      const area = (globalThis.chrome as any)?.storage?.local;
      if (!area?.set) return;
      await area.set({ [MENU_IDS_STORAGE_KEY]: Array.from(ids) });
    } catch {
      // Best-effort; duplicate-id handling still keeps triggers functional.
    }
  }

  async function removeMenuItem(menuItemId: string): Promise<void> {
    if (!chrome.contextMenus?.remove) return;
    await new Promise<void>((resolve) => {
      chrome.contextMenus.remove(menuItemId, () => {
        if (chrome.runtime.lastError) {
          logger.debug(
            `[ContextMenuTriggerHandler] Failed to remove menu item: ${chrome.runtime.lastError.message}`,
          );
        }
        resolve();
      });
    });
  }

  async function createMenuItem(
    menuItemId: string,
    trigger: ContextMenuTriggerSpec,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      chrome.contextMenus.create(
        {
          id: menuItemId,
          title: trigger.title,
          contexts: normalizeContexts(trigger.contexts),
        },
        () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve();
          }
        },
      );
    });
  }

  function forget(triggerId: TriggerId): void {
    const entry = installed.get(triggerId);
    if (entry) menuItemIdToTriggerId.delete(entry.menuItemId);
    installed.delete(triggerId);
    if (installed.size === 0) stopListening();
  }

  /**
   * Resolve and fire a context-menu click. Shared by the live listener and the
   * cold-start replay path so dedupe keys stay identical.
   */
  async function dispatchClick(
    menuItemId: string,
    pageUrl?: string,
    tab?: { id?: number; url?: string },
  ): Promise<boolean> {
    const triggerId = menuItemIdToTriggerId.get(menuItemId);
    if (!triggerId) return false;

    const trigger = installed.get(triggerId);
    if (!trigger) return false;

    try {
      await fireCallback.onFire(
        triggerId,
        {
          sourceTabId: tab?.id,
          sourceUrl: pageUrl ?? tab?.url,
        },
        { eventKey: `contextMenu:${menuItemId}:${tab?.id ?? ''}` },
      );
    } catch (e) {
      logger.error(`[ContextMenuTriggerHandler] onFire failed for trigger "${triggerId}":`, e);
    }
    return true;
  }

  /**
   * Handle chrome.contextMenus.onClicked event
   */
  const onClicked = (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void => {
    // Fire and forget: chrome event listeners should not block
    void dispatchClick(String(info.menuItemId), info.pageUrl ?? tab?.url, tab);
  };

  /**
   * Ensure listener is registered
   */
  function ensureListening(): void {
    if (listening) return;
    if (!chrome.contextMenus?.onClicked?.addListener) {
      logger.warn('[ContextMenuTriggerHandler] chrome.contextMenus.onClicked is unavailable');
      return;
    }
    chrome.contextMenus.onClicked.addListener(onClicked);
    listening = true;
  }

  /**
   * Stop listening
   */
  function stopListening(): void {
    if (!listening) return;
    try {
      chrome.contextMenus.onClicked.removeListener(onClicked);
    } catch (e) {
      logger.debug('[ContextMenuTriggerHandler] removeListener failed:', e);
    } finally {
      listening = false;
    }
  }

  /**
   * Convert context types from spec to chrome API format
   */
  function normalizeContexts(contexts: ReadonlyArray<string> | undefined): ContextMenuContextList {
    if (!contexts || contexts.length === 0) {
      return DEFAULT_CONTEXTS;
    }
    // Caller-provided strings are passed through unchanged; Chrome validates the values.
    return contexts as ContextMenuContextList;
  }

  return {
    kind: 'contextMenu',

    async install(trigger: ContextMenuTriggerSpec): Promise<void> {
      const { id, title, contexts } = trigger;
      const menuItemId = generateMenuItemId(id);

      // Check if chrome.contextMenus.create is available
      if (!chrome.contextMenus?.create) {
        logger.warn('[ContextMenuTriggerHandler] chrome.contextMenus.create is unavailable');
        return;
      }

      // Register mapping and listener BEFORE create. Menu items can survive a
      // service-worker restart, in which case create fails with a duplicate id;
      // the click must still resolve to this trigger.
      installed.set(id, { spec: { ...trigger, title, contexts }, menuItemId });
      menuItemIdToTriggerId.set(menuItemId, id);
      ensureListening();

      const persistedIds = await loadPersistedMenuIds();
      persistedIds.add(menuItemId);
      await persistMenuIds(persistedIds);

      try {
        await createMenuItem(menuItemId, trigger);
      } catch (e) {
        if (isDuplicateIdError(e)) {
          // Stale item from a previous service-worker lifetime: replace it.
          try {
            await removeMenuItem(menuItemId);
            await createMenuItem(menuItemId, trigger);
            return;
          } catch (retryErr) {
            forget(id);
            throw retryErr;
          }
        }
        forget(id);
        throw e;
      }
    },

    async uninstall(triggerId: string): Promise<void> {
      const trigger = installed.get(triggerId as TriggerId);
      if (!trigger) return;

      await removeMenuItem(trigger.menuItemId);

      menuItemIdToTriggerId.delete(trigger.menuItemId);
      installed.delete(triggerId as TriggerId);

      const persistedIds = await loadPersistedMenuIds();
      persistedIds.delete(trigger.menuItemId);
      await persistMenuIds(persistedIds);

      if (installed.size === 0) {
        stopListening();
      }
    },

    async uninstallAll(): Promise<void> {
      // Remove menu items created in this SW lifetime AND those persisted from
      // earlier lifetimes (the in-memory map is empty after a restart).
      const persistedIds = await loadPersistedMenuIds();
      const ids = new Set<string>(persistedIds);
      for (const trigger of installed.values()) ids.add(trigger.menuItemId);

      await Promise.all(Array.from(ids).map((id) => removeMenuItem(id)));
      await persistMenuIds(new Set());

      installed.clear();
      menuItemIdToTriggerId.clear();
      stopListening();
    },

    getInstalledIds(): string[] {
      return Array.from(installed.keys());
    },

    dispatchEvent(event: TriggerDispatchEvent): boolean | Promise<boolean> {
      if (event.kind !== 'contextMenu') return false;
      return dispatchClick(event.menuItemId, event.sourceUrl, {
        id: event.sourceTabId,
        url: event.sourceUrl,
      });
    },
  };
}
