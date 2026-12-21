/**
 * Shadow DOM host used by in-page overlays (element picker).
 *
 * Provides CSS/event isolation and syncs the AgentChat theme so the panel keeps
 * the same look as the sidepanel and editor. The stylesheet is the original
 * overlay stylesheet (theme tokens + panel/button/layout classes).
 */
import { OVERLAY_STYLES } from './overlay-styles';

export interface ShadowHostElements {
  host: HTMLElement;
  shadowRoot: ShadowRoot;
  /** Pointer-events:none container spanning the viewport. */
  uiRoot: HTMLElement;
  /** Element UI components are mounted into. */
  root: HTMLElement;
}

export interface ShadowHostManager {
  getElements: () => ShadowHostElements | null;
  isOverlayElement: (node: unknown) => boolean;
  isEventFromUi: (event: Event) => boolean;
  dispose: () => void;
}

export interface ShadowHostOptions {
  hostId?: string;
  zIndex?: number;
}

const DEFAULT_HOST_ID = '__mcp_overlay_host__';
const DEFAULT_Z_INDEX = 2147483647;
const UI_CONTAINER_ID = '__mcp_overlay_ui__';
const ROOT_ID = '__mcp_overlay_root__';

const THEME_STORAGE_KEY = 'agentTheme';
const DEFAULT_THEME_ID = 'warm-editorial';
const DARK_THEME_ID = 'dark-console';
const VALID_THEME_IDS = new Set([
  'warm-editorial',
  'blueprint-architect',
  'zen-journal',
  'neo-pop',
  'dark-console',
  'swiss-grid',
]);
const LIGHT_THEME_IDS = new Set([
  'warm-editorial',
  'blueprint-architect',
  'zen-journal',
  'neo-pop',
  'swiss-grid',
]);

const BLOCKED_EVENT_TYPES = [
  'click',
  'dblclick',
  'mousedown',
  'mouseup',
  'pointerdown',
  'pointerup',
  'keydown',
  'keyup',
  'keypress',
  'wheel',
  'contextmenu',
] as const;

function setImportantStyle(el: HTMLElement, property: string, value: string): void {
  el.style.setProperty(property, value, 'important');
}

function normalizeThemeId(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_THEME_ID;
  const trimmed = value.trim();
  return VALID_THEME_IDS.has(trimmed) ? trimmed : DEFAULT_THEME_ID;
}

function systemPrefersDark(): boolean {
  try {
    return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

function getEffectiveThemeId(baseThemeId: string): string {
  if (systemPrefersDark() && LIGHT_THEME_IDS.has(baseThemeId)) return DARK_THEME_ID;
  return baseThemeId;
}

async function readStoredThemeId(): Promise<string> {
  try {
    if (!chrome?.storage?.local) return DEFAULT_THEME_ID;
    const result = await chrome.storage.local.get(THEME_STORAGE_KEY);
    return normalizeThemeId(result[THEME_STORAGE_KEY]);
  } catch {
    return DEFAULT_THEME_ID;
  }
}

function applyThemeId(root: HTMLElement, themeId: string): void {
  root.dataset.agentTheme = getEffectiveThemeId(normalizeThemeId(themeId));
}

export function mountShadowHost(options: ShadowHostOptions = {}): ShadowHostManager {
  let elements: ShadowHostElements | null = null;
  const cleanups: Array<() => void> = [];
  const hostId = options.hostId ?? DEFAULT_HOST_ID;
  const zIndex = options.zIndex ?? DEFAULT_Z_INDEX;

  document.getElementById(hostId)?.remove();

  const host = document.createElement('div');
  host.id = hostId;
  host.setAttribute('data-mcp-overlay', 'true');
  setImportantStyle(host, 'position', 'fixed');
  setImportantStyle(host, 'inset', '0');
  setImportantStyle(host, 'z-index', String(zIndex));
  setImportantStyle(host, 'pointer-events', 'none');
  setImportantStyle(host, 'contain', 'layout style paint');
  setImportantStyle(host, 'isolation', 'isolate');

  const shadowRoot = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = OVERLAY_STYLES;
  shadowRoot.append(styleEl);

  const uiRoot = document.createElement('div');
  uiRoot.id = UI_CONTAINER_ID;
  setImportantStyle(uiRoot, 'position', 'fixed');
  setImportantStyle(uiRoot, 'inset', '0');
  setImportantStyle(uiRoot, 'pointer-events', 'none');
  shadowRoot.append(uiRoot);

  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.className = 'qp-root agent-theme';
  // Apply synchronously to avoid a theme flash before storage responds.
  root.dataset.agentTheme = getEffectiveThemeId(DEFAULT_THEME_ID);
  uiRoot.append(root);

  (document.documentElement ?? document.body).append(host);

  const stopPropagation = (event: Event) => event.stopPropagation();
  for (const eventType of BLOCKED_EVENT_TYPES) {
    root.addEventListener(eventType, stopPropagation);
    cleanups.push(() => root.removeEventListener(eventType, stopPropagation));
  }

  // Theme sync: stored preference + system dark-mode changes.
  let currentStoredThemeId = DEFAULT_THEME_ID;
  void (async () => {
    currentStoredThemeId = await readStoredThemeId();
    applyThemeId(root, currentStoredThemeId);
  })();

  try {
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !changes[THEME_STORAGE_KEY]) return;
      currentStoredThemeId = normalizeThemeId(changes[THEME_STORAGE_KEY].newValue);
      applyThemeId(root, currentStoredThemeId);
    };
    chrome?.storage?.onChanged?.addListener(handleStorageChange);
    cleanups.push(() => chrome?.storage?.onChanged?.removeListener(handleStorageChange));
  } catch {
    // Theme sync is best-effort.
  }

  try {
    const darkModeMediaQuery = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
    if (darkModeMediaQuery) {
      const handleDarkModeChange = () => applyThemeId(root, currentStoredThemeId);
      if (typeof darkModeMediaQuery.addEventListener === 'function') {
        darkModeMediaQuery.addEventListener('change', handleDarkModeChange);
        cleanups.push(() => darkModeMediaQuery.removeEventListener('change', handleDarkModeChange));
      }
    }
  } catch {
    // Dark-mode detection is best-effort.
  }

  elements = { host, shadowRoot, uiRoot, root };

  const manager: ShadowHostManager = {
    getElements: () => elements,
    isOverlayElement: (node) => {
      if (!node || typeof node !== 'object') return false;
      const el = node as Node;
      return el === host || host.contains(el) || el.getRootNode?.() === shadowRoot;
    },
    isEventFromUi: (event) => {
      const path = event.composedPath?.() ?? [];
      return path.some((node) => node === host || node === shadowRoot || node === uiRoot);
    },
    dispose: () => {
      elements = null;
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // best effort
        }
      }
      try {
        host.remove();
      } catch {
        // best effort
      }
    },
  };

  return manager;
}
