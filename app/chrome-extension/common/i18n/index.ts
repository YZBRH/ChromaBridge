/**
 * Runtime UI localization (Chinese/English) for extension pages.
 *
 * Default locale is `zh-CN`; the selected locale is persisted in
 * `chrome.storage.local` under `STORAGE_KEYS.UI_LOCALE` (`uiLocale`).
 *
 * Adding page strings (page-component agents):
 * 1. Edit the matching domain module under `common/i18n/messages/`:
 *    `popup.ts`, `pages.ts`, `sidepanel.ts`, `toolkit-workbench.ts`,
 *    `toolkit-network.ts`, `overlays.ts`, or `overlay-scripts.ts`.
 * 2. Add the same key to both `zhCN` and `en` (compile-time checked).
 * 3. Use dot-separated, domain-prefixed keys, e.g. `popup.header.title`,
 *    `sidepanel.toolkit.proxyTitle`; reuse foundation keys in `common.ts`
 *    (`common.appName`, `common.switchLanguage`, ...).
 * 4. Interpolation uses `{name}` placeholders, e.g.
 *    `translate(locale, 'common.switchLanguageTo', { language: 'EN' })`.
 *
 * Usage in Vue components:
 *   const { locale, t } = useUiLocale();
 *   <h1>{{ t('popup.header.title') }}</h1>
 *   :title="t('popup.count', { n: total })"
 *
 * Also from `@/entrypoints/shared/composables`:
 *   await preloadUiLocale();              // call in each page main.ts before mount
 *   useDocumentTitle(() => t('pages.title')); // sync document.title with locale
 *
 * Translation behavior:
 * - Missing key in the active locale falls back to `zh-CN`, then to the key.
 * - Missing interpolation params leave their `{name}` placeholder intact.
 */

import { STORAGE_KEYS } from '../constants';
import { MESSAGES, MESSAGE_DOMAINS } from './messages';
import type { MessageParams, MessageTable, UiLocale } from './types';

export type { MessageParams, MessageModule, MessageTable, UiLocale } from './types';
export { defineMessages } from './types';
export { MESSAGE_DOMAINS, MESSAGES };
export type { MessageDomainName } from './messages';

export const UI_LOCALES = ['zh-CN', 'en'] as const satisfies readonly UiLocale[];

export const DEFAULT_UI_LOCALE: UiLocale = 'zh-CN';

/** Storage key holding the persisted UI locale. */
export const UI_LOCALE_STORAGE_KEY = STORAGE_KEYS.UI_LOCALE;

export function normalizeUiLocale(value: unknown): UiLocale {
  if (typeof value !== 'string') return DEFAULT_UI_LOCALE;
  const tag = value.trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return DEFAULT_UI_LOCALE;
  if (tag === 'zh' || tag === 'zh-cn' || tag.startsWith('zh-')) return 'zh-CN';
  if (tag === 'en' || tag === 'en-us' || tag.startsWith('en-')) return 'en';
  return DEFAULT_UI_LOCALE;
}

function lookupMessage(locale: UiLocale, key: string): string | undefined {
  const table = MESSAGES[locale];
  if (!Object.prototype.hasOwnProperty.call(table, key)) return undefined;
  const value = table[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Translate a key for a locale with `{name}` interpolation.
 * Missing keys fall back to `zh-CN`, then to the raw key string.
 * Missing/undefined params leave the placeholder in the output.
 */
export function translate(locale: UiLocale, key: string, params?: MessageParams): string {
  const normalized = normalizeUiLocale(locale);
  const template = lookupMessage(normalized, key) ?? lookupMessage(DEFAULT_UI_LOCALE, key);
  if (template === undefined) return key;
  if (!params) return template;

  return template.replace(/\{([^{}]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = (params as Record<string, unknown>)[name];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

export function hasMessage(locale: UiLocale, key: string): boolean {
  return lookupMessage(normalizeUiLocale(locale), key) !== undefined;
}

export function getMessageKeys(locale: UiLocale = DEFAULT_UI_LOCALE): string[] {
  return Object.keys(MESSAGES[normalizeUiLocale(locale)]);
}

/** Keys present in the default (zh-CN) table but missing from `locale`. */
export function getMissingMessageKeys(locale: UiLocale): string[] {
  const normalized = normalizeUiLocale(locale);
  return getMessageKeys(DEFAULT_UI_LOCALE).filter((key) => !hasMessage(normalized, key));
}

type ChromeStorageAreaLike = {
  get?: (
    keys?: string | string[] | Record<string, unknown> | null,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  set?: (items: Record<string, unknown>) => Promise<void> | void;
};

type ChromeStorageChangeLike = {
  oldValue?: unknown;
  newValue?: unknown;
};

type ChromeStorageOnChangedLike = {
  addListener?: (
    callback: (changes: Record<string, ChromeStorageChangeLike>, areaName: string) => void,
  ) => void;
  removeListener?: (
    callback: (changes: Record<string, ChromeStorageChangeLike>, areaName: string) => void,
  ) => void;
};

type ChromeStorageLike = {
  local?: ChromeStorageAreaLike;
  onChanged?: ChromeStorageOnChangedLike;
};

function getChromeStorage(): ChromeStorageLike | undefined {
  if (typeof chrome === 'undefined') return undefined;
  return (chrome as unknown as { storage?: ChromeStorageLike }).storage;
}

export async function getStoredUiLocale(): Promise<UiLocale> {
  const local = getChromeStorage()?.local;
  if (!local || typeof local.get !== 'function') return DEFAULT_UI_LOCALE;

  try {
    const result = await local.get(UI_LOCALE_STORAGE_KEY);
    if (result && typeof result === 'object') {
      return normalizeUiLocale((result as Record<string, unknown>)[UI_LOCALE_STORAGE_KEY]);
    }
  } catch {
    // Storage unavailable (unit tests / restricted contexts): use default.
  }
  return DEFAULT_UI_LOCALE;
}

export async function setStoredUiLocale(locale: UiLocale): Promise<void> {
  const local = getChromeStorage()?.local;
  if (!local || typeof local.set !== 'function') return;

  try {
    await local.set({ [UI_LOCALE_STORAGE_KEY]: normalizeUiLocale(locale) });
  } catch {
    // Keep the UI responsive even if persistence fails.
  }
}

export type UiLocaleListener = (locale: UiLocale) => void;

/**
 * Subscribe to locale changes made by other extension pages.
 * Returns an unsubscribe function; safe no-op when storage APIs are absent.
 */
export function onUiLocaleChanged(callback: UiLocaleListener): () => void {
  const onChanged = getChromeStorage()?.onChanged;
  if (!onChanged || typeof onChanged.addListener !== 'function') {
    return () => {};
  }

  const listener = (changes: Record<string, ChromeStorageChangeLike>, areaName: string): void => {
    if (areaName !== 'local' || !changes) return;
    const change = changes[UI_LOCALE_STORAGE_KEY];
    if (!change) return;
    callback(normalizeUiLocale(change.newValue));
  };

  try {
    onChanged.addListener(listener);
  } catch {
    return () => {};
  }

  return () => {
    try {
      onChanged.removeListener?.(listener);
    } catch {
      // Ignore teardown failures.
    }
  };
}

export function applyDocumentLocale(locale: UiLocale): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.lang = normalizeUiLocale(locale);
}

export function getMessageTable(locale: UiLocale): Readonly<MessageTable> {
  return MESSAGES[normalizeUiLocale(locale)];
}
