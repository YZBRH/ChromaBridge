/** Grouping helpers for the bundled User-Agent preset catalog. */

import { translate, type UiLocale } from '@/common/i18n';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';

export interface UaPresetLike {
  id?: string;
  label: string;
  ua: string;
  platform?: string;
  mobile?: boolean;
  browser?: string;
  major?: string;
}

export type UaFamilyKey = 'chrome' | 'edge' | 'firefox' | 'safari' | 'opera' | 'other';

export type UaPlatformKey =
  'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'bsd' | 'solaris' | 'other';

function resolveLocale(locale?: UiLocale): UiLocale {
  return locale ?? useUiLocale().locale.value;
}

export const FAMILY_FILTERS: Array<{ id: UaFamilyKey | 'all'; label: string }> = [
  {
    id: 'all',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyAll');
    },
  },
  {
    id: 'chrome',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyChrome');
    },
  },
  {
    id: 'edge',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyEdge');
    },
  },
  {
    id: 'firefox',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyFirefox');
    },
  },
  {
    id: 'safari',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familySafari');
    },
  },
  {
    id: 'opera',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyOpera');
    },
  },
  {
    id: 'other',
    get label() {
      return translate(resolveLocale(), 'toolkitWorkbench.ua.familyOther');
    },
  },
];

const BROWSER_LABEL_KEYS: Record<UaFamilyKey, string> = {
  chrome: 'toolkitWorkbench.ua.browserChrome',
  edge: 'toolkitWorkbench.ua.browserEdge',
  firefox: 'toolkitWorkbench.ua.browserFirefox',
  safari: 'toolkitWorkbench.ua.browserSafari',
  opera: 'toolkitWorkbench.ua.browserOpera',
  other: 'toolkitWorkbench.ua.browserOther',
};

const FAMILY_ORDER: UaFamilyKey[] = ['chrome', 'edge', 'firefox', 'safari', 'opera', 'other'];

const PLATFORM_LABEL_KEYS: Record<UaPlatformKey | 'all', string> = {
  all: 'toolkitWorkbench.ua.platformAll',
  windows: 'toolkitWorkbench.ua.platformWindows',
  macos: 'toolkitWorkbench.ua.platformMacos',
  linux: 'toolkitWorkbench.ua.platformLinux',
  android: 'toolkitWorkbench.ua.platformAndroid',
  ios: 'toolkitWorkbench.ua.platformIos',
  bsd: 'toolkitWorkbench.ua.platformBsd',
  solaris: 'toolkitWorkbench.ua.platformSolaris',
  other: 'toolkitWorkbench.ua.platformOther',
};

export const PLATFORM_OPTIONS: Array<{ id: UaPlatformKey | 'all'; label: string }> = [
  {
    id: 'all',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.all);
    },
  },
  {
    id: 'windows',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.windows);
    },
  },
  {
    id: 'macos',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.macos);
    },
  },
  {
    id: 'linux',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.linux);
    },
  },
  {
    id: 'android',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.android);
    },
  },
  {
    id: 'ios',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.ios);
    },
  },
  {
    id: 'bsd',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.bsd);
    },
  },
  {
    id: 'solaris',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.solaris);
    },
  },
  {
    id: 'other',
    get label() {
      return translate(resolveLocale(), PLATFORM_LABEL_KEYS.other);
    },
  },
];

export function uaFamilyKey(browser: string | undefined): UaFamilyKey {
  const value = String(browser ?? '').toLowerCase();
  if (!value) return 'other';
  if (/opera|opr|opera mini|opera mobi|opera tablet|opera touch/.test(value)) return 'opera';
  if (/edge|edg\b|edg\//.test(value)) return 'edge';
  if (/firefox|fennec|iceweasel|seamonkey|waterfox|palemoon/.test(value)) return 'firefox';
  if (/safari|webkit|mobile safari/.test(value)) return 'safari';
  if (/chrome|chromium|brave|vivaldi|yandex|whale|samsung internet|silk|headless/.test(value)) {
    return 'chrome';
  }
  return 'other';
}

/** Localized browser-family label. Reactive to the shared locale when omitted. */
export function uaFamilyLabel(key: UaFamilyKey, locale?: UiLocale): string {
  const messageKey = BROWSER_LABEL_KEYS[key] ?? BROWSER_LABEL_KEYS.other;
  return translate(resolveLocale(locale), messageKey);
}

export function uaPlatformGroup(platform: string | undefined): UaPlatformKey {
  const value = String(platform ?? '').toLowerCase();
  if (!value) return 'other';
  if (/android/.test(value)) return 'android';
  if (/ios|iphone|ipad/.test(value)) return 'ios';
  if (/mac/.test(value)) return 'macos';
  if (/windows/.test(value) && !/phone/.test(value)) return 'windows';
  if (/bsd/.test(value)) return 'bsd';
  if (/solaris|sunos/.test(value)) return 'solaris';
  if (/linux|debian|ubuntu|fedora|gentoo|mint|unix/.test(value)) return 'linux';
  return 'other';
}

/** Localized platform label. Reactive to the shared locale when omitted. */
export function uaPlatformLabel(key: UaPlatformKey, locale?: UiLocale): string {
  const messageKey = PLATFORM_LABEL_KEYS[key] ?? PLATFORM_LABEL_KEYS.other;
  return translate(resolveLocale(locale), messageKey);
}

export interface UaFilter {
  family: UaFamilyKey | 'all';
  platform: UaPlatformKey | 'all';
  mobileOnly: boolean;
  query: string;
}

export function filterUaPresets<T extends UaPresetLike>(list: T[], filter: UaFilter): T[] {
  const query = filter.query.trim().toLowerCase();
  return list.filter((preset) => {
    if (filter.family !== 'all' && uaFamilyKey(preset.browser) !== filter.family) return false;
    if (filter.platform !== 'all' && uaPlatformGroup(preset.platform) !== filter.platform) {
      return false;
    }
    if (filter.mobileOnly && !preset.mobile) return false;
    if (!query) return true;
    return (
      preset.label.toLowerCase().includes(query) ||
      preset.ua.toLowerCase().includes(query) ||
      String(preset.browser ?? '')
        .toLowerCase()
        .includes(query)
    );
  });
}

export interface UaGroup<T> {
  key: UaFamilyKey;
  label: string;
  items: T[];
}

export function groupUaPresets<T extends UaPresetLike>(
  list: T[],
  locale?: UiLocale,
): Array<UaGroup<T>> {
  const buckets = new Map<UaFamilyKey, T[]>();
  for (const preset of list) {
    const key = uaFamilyKey(preset.browser);
    const bucket = buckets.get(key) ?? [];
    bucket.push(preset);
    buckets.set(key, bucket);
  }
  return FAMILY_ORDER.filter((key) => (buckets.get(key)?.length ?? 0) > 0).map((key) => ({
    key,
    label: uaFamilyLabel(key, locale),
    items: (buckets.get(key) ?? []).sort(
      (a, b) =>
        uaPlatformGroup(a.platform).localeCompare(uaPlatformGroup(b.platform)) ||
        Number(!!b.mobile) - Number(!!a.mobile) ||
        a.label.localeCompare(b.label),
    ),
  }));
}
