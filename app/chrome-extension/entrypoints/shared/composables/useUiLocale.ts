/**
 * Shared reactive UI locale composable.
 *
 * One module-level ref and one storage listener are shared by every component
 * in the page. Call `preloadUiLocale()` from each page entry before mounting.
 */

import { getCurrentScope, onScopeDispose, ref, watch, type Ref } from 'vue';
import {
  applyDocumentLocale,
  DEFAULT_UI_LOCALE,
  getStoredUiLocale,
  normalizeUiLocale,
  onUiLocaleChanged,
  setStoredUiLocale,
  translate,
  type MessageParams,
  type UiLocale,
} from '@/common/i18n';

export type TranslateFn = (key: string, params?: MessageParams) => string;

export interface UseUiLocale {
  locale: Ref<UiLocale>;
  t: TranslateFn;
  setUiLocale: (locale: UiLocale) => Promise<void>;
  toggleUiLocale: () => Promise<void>;
}

const locale: Ref<UiLocale> = ref<UiLocale>(DEFAULT_UI_LOCALE);

let initialized = false;
let localeRevision = 0;
let preloadInFlight: Promise<UiLocale> | null = null;

function ensureSubscribed(): void {
  if (initialized) return;
  initialized = true;

  onUiLocaleChanged((next) => {
    const normalized = normalizeUiLocale(next);
    if (normalized === locale.value) return;
    localeRevision += 1;
    locale.value = normalized;
    applyDocumentLocale(normalized);
  });
}

const t: TranslateFn = (key, params) => translate(locale.value, key, params);

async function setUiLocale(next: UiLocale): Promise<void> {
  const normalized = normalizeUiLocale(next);
  localeRevision += 1;
  locale.value = normalized;
  applyDocumentLocale(normalized);
  // Persist only on explicit set/toggle; storage change events never write back.
  await setStoredUiLocale(normalized);
}

async function toggleUiLocale(): Promise<void> {
  await setUiLocale(locale.value === 'zh-CN' ? 'en' : 'zh-CN');
}

export function useUiLocale(): UseUiLocale {
  ensureSubscribed();
  return { locale, t, setUiLocale, toggleUiLocale };
}

/** Resolve an explicit locale override, otherwise read the shared reactive locale. */
export function resolveUiLocale(locale?: UiLocale): UiLocale {
  return locale ?? useUiLocale().locale.value;
}

/**
 * Load the persisted locale, apply `<html lang>`, and subscribe to cross-page
 * changes. Safe to call multiple times; concurrent calls share one load.
 */
export function preloadUiLocale(): Promise<UiLocale> {
  if (preloadInFlight) return preloadInFlight;

  ensureSubscribed();
  const revisionAtStart = localeRevision;
  const task = (async () => {
    const stored = normalizeUiLocale(await getStoredUiLocale());
    if (revisionAtStart !== localeRevision) {
      // A storage change event arrived while loading; it is newer than `stored`.
      return locale.value;
    }
    locale.value = stored;
    applyDocumentLocale(stored);
    return stored;
  })();

  preloadInFlight = task.finally(() => {
    preloadInFlight = null;
  });
  return preloadInFlight;
}

/**
 * Keep `document.title` in sync with locale and any reactive source values.
 * The watcher stops automatically when the calling component/scope disposes.
 */
export function useDocumentTitle(source: () => string): void {
  const stop = watch(
    [locale, () => source()],
    ([, title]) => {
      if (typeof document !== 'undefined') {
        document.title = title;
      }
    },
    { immediate: true },
  );

  if (getCurrentScope()) {
    onScopeDispose(stop);
  }
}
