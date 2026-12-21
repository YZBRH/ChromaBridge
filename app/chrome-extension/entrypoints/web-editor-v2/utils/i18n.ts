/**
 * Runtime locale helper for the injected Web Editor overlay.
 *
 * The overlay is a raw DOM UI bundle (no Vue components), so it keeps a
 * module-level locale that is loaded from `chrome.storage.local` and updated
 * from `chrome.storage.onChanged`.
 */

import {
  DEFAULT_UI_LOCALE,
  getStoredUiLocale,
  normalizeUiLocale,
  onUiLocaleChanged,
  translate,
  type MessageParams,
  type UiLocale,
} from '@/common/i18n';

let currentLocale: UiLocale = DEFAULT_UI_LOCALE;
let initialized = false;
let initPromise: Promise<UiLocale> | null = null;
let localeRevision = 0;
const localeListeners = new Set<(locale: UiLocale) => void>();

function applyLocale(next: unknown, fromStorageEvent = false): void {
  const normalized = normalizeUiLocale(next);
  if (fromStorageEvent) localeRevision += 1;
  if (normalized === currentLocale) return;
  currentLocale = normalized;
  for (const listener of [...localeListeners]) {
    try {
      listener(currentLocale);
    } catch {
      // Keep locale updates isolated from overlay listeners.
    }
  }
}

export function getEditorLocale(): UiLocale {
  return currentLocale;
}

export function editorT(key: string, params?: MessageParams): string {
  return translate(currentLocale, key, params);
}

/**
 * Load the stored locale, apply it, and subscribe to cross-page updates.
 * Safe to call repeatedly; concurrent calls share one storage read.
 */
export function initEditorLocale(): Promise<UiLocale> {
  if (!initPromise) {
    if (!initialized) {
      initialized = true;
      onUiLocaleChanged((next) => applyLocale(next, true));
    }
    const revisionAtStart = localeRevision;
    initPromise = getStoredUiLocale()
      .then((stored) => {
        if (revisionAtStart === localeRevision) {
          applyLocale(stored);
        }
        return currentLocale;
      })
      .catch(() => currentLocale);
  }
  return initPromise;
}

/** Subscribe to live locale changes. Returns an unsubscribe function. */
export function onEditorLocaleChanged(listener: (locale: UiLocale) => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}
