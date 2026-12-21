/**
 * Composable for managing AgentChat theme.
 * Handles theme persistence and application.
 */
import { ref, type Ref } from 'vue';

/** Available theme identifiers */
export type AgentThemeId =
  | 'warm-editorial'
  | 'blueprint-architect'
  | 'zen-journal'
  | 'neo-pop'
  | 'dark-console'
  | 'swiss-grid';

/** User-facing theme modes (minimal auto/light/dark control). */
export type AgentThemeMode = 'auto' | 'light' | 'dark-console';

/** Storage key for persisting the explicit theme preference */
const STORAGE_KEY_THEME = 'agentTheme';
/** Storage key for persisting the auto/light/dark mode */
const STORAGE_KEY_THEME_MODE = 'agentThemeMode';

/** Default theme when none is set */
const DEFAULT_THEME: AgentThemeId = 'warm-editorial';

/** Valid theme IDs for validation */
const VALID_THEMES: AgentThemeId[] = [
  'warm-editorial',
  'blueprint-architect',
  'zen-journal',
  'neo-pop',
  'dark-console',
  'swiss-grid',
];

const VALID_MODES: AgentThemeMode[] = ['auto', 'light', 'dark-console'];
const MODE_CYCLE: AgentThemeMode[] = ['auto', 'light', 'dark-console'];

/** Theme display names for UI */
export const THEME_LABELS: Record<AgentThemeId, string> = {
  'warm-editorial': 'Editorial',
  'blueprint-architect': 'Blueprint',
  'zen-journal': 'Zen',
  'neo-pop': 'Neo-Pop',
  'dark-console': 'Console',
  'swiss-grid': 'Swiss',
};

/** Mode display names used by the theme toggle. */
export const THEME_MODE_LABELS: Record<AgentThemeMode, string> = {
  auto: '跟随系统',
  light: '浅色',
  'dark-console': '深色',
};

export interface UseAgentTheme {
  /** Current effective theme ID */
  theme: Ref<AgentThemeId>;
  /** Current auto/light/dark mode */
  mode: Ref<AgentThemeMode>;
  /** Whether theme has been loaded from storage */
  ready: Ref<boolean>;
  /** Set and persist an explicit theme */
  setTheme: (id: AgentThemeId) => Promise<void>;
  /** Set and persist an auto/light/dark mode */
  setMode: (mode: AgentThemeMode) => Promise<void>;
  /** Advance auto -> light -> dark -> auto */
  cycleMode: () => Promise<void>;
  /** Load theme from storage (call on mount) */
  initTheme: () => Promise<void>;
  /** Apply theme to a DOM element */
  applyTo: (el: HTMLElement) => void;
  /** Get the preloaded theme from document (set by main.ts) */
  getPreloadedTheme: () => AgentThemeId;
}

/**
 * Check if a string is a valid theme ID
 */
function isValidTheme(value: unknown): value is AgentThemeId {
  return typeof value === 'string' && VALID_THEMES.includes(value as AgentThemeId);
}

function isValidMode(value: unknown): value is AgentThemeMode {
  return typeof value === 'string' && VALID_MODES.includes(value as AgentThemeMode);
}

/** Resolve the effective theme for a mode, honoring prefers-color-scheme in auto. */
function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function resolveModeTheme(mode: AgentThemeMode): AgentThemeId {
  if (mode === 'auto') return systemPrefersDark() ? 'dark-console' : DEFAULT_THEME;
  if (mode === 'dark-console') return 'dark-console';
  return DEFAULT_THEME;
}

/**
 * Get theme from document element (preloaded by main.ts)
 */
function getThemeFromDocument(): AgentThemeId {
  const value = document.documentElement.dataset.agentTheme;
  return isValidTheme(value) ? value : DEFAULT_THEME;
}

/**
 * Get the preloaded mode from the document (set by preloadAgentTheme).
 */
function getModeFromDocument(): AgentThemeMode {
  const value = document.documentElement.dataset.agentThemeMode;
  return isValidMode(value) ? value : 'auto';
}

/**
 * Persist the effective theme and mode, and mirror them on <html> for the
 * pre-mount paint and for tests inspecting the resolved palette.
 */
function applyThemeToDocument(themeId: AgentThemeId, mode: AgentThemeMode): void {
  document.documentElement.dataset.agentTheme = themeId;
  document.documentElement.dataset.agentThemeMode = mode;
}

/**
 * Composable for managing AgentChat theme
 */
export function useAgentTheme(): UseAgentTheme {
  // Initialize with preloaded values (or defaults)
  const theme = ref<AgentThemeId>(getThemeFromDocument());
  const mode = ref<AgentThemeMode>(getModeFromDocument());
  const ready = ref(false);
  let mediaQuery: MediaQueryList | null = null;

  function handleSystemThemeChange(): void {
    if (mode.value !== 'auto') return;
    theme.value = resolveModeTheme('auto');
    applyThemeToDocument(theme.value, 'auto');
  }

  function watchSystemTheme(): void {
    if (mediaQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener('change', handleSystemThemeChange);
  }

  /**
   * Load theme and mode from chrome.storage.local
   */
  async function initTheme(): Promise<void> {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEY_THEME, STORAGE_KEY_THEME_MODE]);
      const storedTheme = result[STORAGE_KEY_THEME];
      const storedMode = result[STORAGE_KEY_THEME_MODE];

      if (isValidMode(storedMode)) {
        mode.value = storedMode;
      } else if (storedTheme === 'dark-console') {
        mode.value = 'dark-console';
      } else if (isValidTheme(storedTheme)) {
        // Backward compatibility: keep an explicitly chosen non-dark theme.
        mode.value = 'light';
      } else {
        mode.value = 'auto';
      }

      if (mode.value === 'light' && isValidTheme(storedTheme) && storedTheme !== 'dark-console') {
        theme.value = storedTheme;
      } else {
        theme.value = resolveModeTheme(mode.value);
      }
      applyThemeToDocument(theme.value, mode.value);
      watchSystemTheme();
    } catch (error) {
      console.error('[useAgentTheme] Failed to load theme:', error);
      theme.value = getThemeFromDocument();
      mode.value = getModeFromDocument();
    } finally {
      ready.value = true;
    }
  }

  /**
   * Set and persist an explicit theme
   */
  async function setTheme(id: AgentThemeId): Promise<void> {
    if (!isValidTheme(id)) {
      console.warn('[useAgentTheme] Invalid theme ID:', id);
      return;
    }

    mode.value = id === 'dark-console' ? 'dark-console' : 'light';
    theme.value = id;
    applyThemeToDocument(id, mode.value);

    try {
      await chrome.storage.local.set({
        [STORAGE_KEY_THEME]: id,
        [STORAGE_KEY_THEME_MODE]: mode.value,
      });
    } catch (error) {
      console.error('[useAgentTheme] Failed to save theme:', error);
    }
  }

  /**
   * Set and persist auto/light/dark; auto follows prefers-color-scheme.
   */
  async function setMode(next: AgentThemeMode): Promise<void> {
    if (!isValidMode(next)) {
      console.warn('[useAgentTheme] Invalid theme mode:', next);
      return;
    }

    mode.value = next;
    theme.value = resolveModeTheme(next);
    applyThemeToDocument(theme.value, next);
    watchSystemTheme();

    try {
      await chrome.storage.local.set({
        [STORAGE_KEY_THEME]: theme.value,
        [STORAGE_KEY_THEME_MODE]: next,
      });
    } catch (error) {
      console.error('[useAgentTheme] Failed to save theme mode:', error);
    }
  }

  async function cycleMode(): Promise<void> {
    const current = MODE_CYCLE.indexOf(mode.value);
    await setMode(MODE_CYCLE[(current + 1) % MODE_CYCLE.length]);
  }

  /**
   * Apply theme to a DOM element
   */
  function applyTo(el: HTMLElement): void {
    el.dataset.agentTheme = theme.value;
  }

  /**
   * Get the preloaded theme from document
   */
  function getPreloadedTheme(): AgentThemeId {
    return getThemeFromDocument();
  }

  return {
    theme,
    mode,
    ready,
    setTheme,
    setMode,
    cycleMode,
    initTheme,
    applyTo,
    getPreloadedTheme,
  };
}

/**
 * Preload theme before Vue mounts (call in main.ts)
 * This prevents theme flashing on page load.
 */
export async function preloadAgentTheme(): Promise<AgentThemeId> {
  let themeId: AgentThemeId = DEFAULT_THEME;
  let mode: AgentThemeMode = 'auto';

  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_THEME, STORAGE_KEY_THEME_MODE]);
    const stored = result[STORAGE_KEY_THEME];
    const storedMode = result[STORAGE_KEY_THEME_MODE];

    if (isValidMode(storedMode)) {
      mode = storedMode;
    } else if (stored === 'dark-console') {
      mode = 'dark-console';
    } else if (isValidTheme(stored)) {
      mode = 'light';
    }

    if (mode === 'light' && isValidTheme(stored) && stored !== 'dark-console') {
      themeId = stored;
    } else {
      themeId = resolveModeTheme(mode);
    }
  } catch (error) {
    console.error('[preloadAgentTheme] Failed to load theme:', error);
  }

  // Set on document element for immediate application
  applyThemeToDocument(themeId, mode);

  return themeId;
}
