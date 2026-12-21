import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick } from 'vue';
import { STORAGE_KEYS } from '@/common/constants';

interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

type ChangeListener = (changes: Record<string, StorageChange>, areaName: string) => void;

interface ChromeMockOptions {
  emitOnSet?: boolean;
}

function installChromeMock(initial: Record<string, unknown> = {}, options: ChromeMockOptions = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const listeners = new Set<ChangeListener>();

  const local = {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) return Object.fromEntries(store);
      const wanted =
        typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const result: Record<string, unknown> = {};
      for (const key of wanted) {
        if (store.has(key)) result[key] = store.get(key);
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, StorageChange> = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: store.get(key), newValue: value };
        store.set(key, value);
      }
      if (options.emitOnSet) {
        for (const listener of [...listeners]) listener(changes, 'local');
      }
    }),
    remove: vi.fn(async () => {}),
  };

  const onChanged = {
    addListener: vi.fn((listener: ChangeListener) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((listener: ChangeListener) => {
      listeners.delete(listener);
    }),
  };

  vi.stubGlobal('chrome', { storage: { local, onChanged } });

  return {
    store,
    listeners,
    local,
    onChanged,
    emit(changes: Record<string, StorageChange>, areaName = 'local'): void {
      for (const listener of [...listeners]) listener(changes, areaName);
    },
  };
}

async function loadI18n() {
  return await import('@/common/i18n');
}

async function loadComposable() {
  return await import('@/entrypoints/shared/composables/useUiLocale');
}

beforeEach(() => {
  vi.resetModules();
  document.documentElement.lang = 'zh-CN';
  document.title = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UI locale normalization', () => {
  it('accepts supported variants and defaults unknown values to zh-CN', async () => {
    const { DEFAULT_UI_LOCALE, UI_LOCALES, normalizeUiLocale } = await loadI18n();

    expect(DEFAULT_UI_LOCALE).toBe('zh-CN');
    expect(UI_LOCALES).toEqual(['zh-CN', 'en']);

    expect(normalizeUiLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeUiLocale('zh_cn')).toBe('zh-CN');
    expect(normalizeUiLocale(' zh_CN ')).toBe('zh-CN');
    expect(normalizeUiLocale('zh')).toBe('zh-CN');
    expect(normalizeUiLocale('en')).toBe('en');
    expect(normalizeUiLocale('en-US')).toBe('en');
    expect(normalizeUiLocale('EN_us')).toBe('en');

    expect(normalizeUiLocale('fr-FR')).toBe('zh-CN');
    expect(normalizeUiLocale('')).toBe('zh-CN');
    expect(normalizeUiLocale(null)).toBe('zh-CN');
    expect(normalizeUiLocale(undefined)).toBe('zh-CN');
    expect(normalizeUiLocale(42)).toBe('zh-CN');
  });
});

describe('translate', () => {
  it('looks up zh-CN and en values and interpolates {name} params', async () => {
    const i18n = await loadI18n();

    expect(i18n.translate('zh-CN', 'common.appName')).toBe('霁桥');
    expect(i18n.translate('en', 'common.appName')).toBe('ChromaBridge');
    expect(i18n.translate('en', 'common.switchLanguageTo', { language: '中文' })).toBe(
      'Switch to 中文',
    );
    expect(i18n.translate('zh-CN', 'common.switchLanguageTo', { language: 'EN' })).toBe('切换到EN');
    // Missing params keep the placeholder visible.
    expect(i18n.translate('en', 'common.switchLanguageTo')).toBe('Switch to {language}');
    expect(i18n.translate('en', 'common.switchLanguageTo', { language: 0 })).toBe('Switch to 0');
    expect(i18n.translate('en', 'common.currentLanguage', { language: '中文' })).toBe(
      'Current language: 中文',
    );
  });

  it('falls back to zh-CN when a key is missing in en, then returns the key', async () => {
    const i18n = await loadI18n();
    const key = 'common.appName';
    const savedEn = i18n.MESSAGES.en[key];

    try {
      delete i18n.MESSAGES.en[key];
      expect(i18n.hasMessage('en', key)).toBe(false);
      expect(i18n.hasMessage('zh-CN', key)).toBe(true);
      expect(i18n.translate('en', key)).toBe('霁桥');
      expect(i18n.getMissingMessageKeys('en')).toContain(key);
    } finally {
      i18n.MESSAGES.en[key] = savedEn;
    }

    expect(i18n.hasMessage('en', key)).toBe(true);
    expect(i18n.translate('en', 'does.not.exist')).toBe('does.not.exist');
    expect(i18n.translate('zh-CN', 'does.not.exist')).toBe('does.not.exist');
    expect(i18n.getMessageKeys('en')).toContain(key);
  });
});

describe('message domain parity', () => {
  it('keeps zhCN and en keys identical in every domain module', async () => {
    const { MESSAGE_DOMAINS, MESSAGES } = await import('@/common/i18n/messages');

    expect(Object.keys(MESSAGE_DOMAINS).sort()).toEqual(
      [
        'common',
        'popup',
        'pages',
        'sidepanel',
        'toolkitWorkbench',
        'toolkitNetwork',
        'overlays',
        'overlayScripts',
      ].sort(),
    );

    const entries = Object.entries(MESSAGE_DOMAINS);
    for (const [name, domain] of entries) {
      const zhTable = domain.zhCN as Record<string, unknown>;
      const enTable = domain.en as Record<string, unknown>;
      const zhKeys = Object.keys(zhTable).sort();
      const enKeys = Object.keys(enTable).sort();
      expect(enKeys, `${name}: en keys must match zhCN keys`).toEqual(zhKeys);
      for (const key of zhKeys) {
        expect(typeof zhTable[key], `${name}.zhCN.${key}`).toBe('string');
        expect(typeof enTable[key], `${name}.en.${key}`).toBe('string');
      }
    }

    expect(Object.keys(MESSAGES['zh-CN']).sort()).toEqual(Object.keys(MESSAGES.en).sort());
    const totalKeys = entries.reduce(
      (count, [, domain]) => count + Object.keys(domain.zhCN).length,
      0,
    );
    expect(Object.keys(MESSAGES['zh-CN'])).toHaveLength(totalKeys);
  });
});

describe('chrome.storage integration', () => {
  it('normalizes stored values and persists through chrome.storage.local', async () => {
    const mock = installChromeMock({ [STORAGE_KEYS.UI_LOCALE]: 'en-US' });
    const i18n = await loadI18n();

    expect(STORAGE_KEYS.UI_LOCALE).toBe('uiLocale');
    expect(i18n.UI_LOCALE_STORAGE_KEY).toBe('uiLocale');

    await expect(i18n.getStoredUiLocale()).resolves.toBe('en');

    mock.local.get.mockResolvedValueOnce({ [STORAGE_KEYS.UI_LOCALE]: 'zh_cn' });
    await expect(i18n.getStoredUiLocale()).resolves.toBe('zh-CN');

    mock.local.get.mockResolvedValueOnce({});
    await expect(i18n.getStoredUiLocale()).resolves.toBe('zh-CN');

    await i18n.setStoredUiLocale('en');
    expect(mock.local.set).toHaveBeenCalledWith({ uiLocale: 'en' });
    expect(mock.store.get('uiLocale')).toBe('en');
  });

  it('handles missing chrome.storage gracefully', async () => {
    vi.stubGlobal('chrome', undefined);
    const i18n = await loadI18n();

    await expect(i18n.getStoredUiLocale()).resolves.toBe('zh-CN');
    await expect(i18n.setStoredUiLocale('en')).resolves.toBeUndefined();

    const unsubscribe = i18n.onUiLocaleChanged(() => {
      throw new Error('listener should not be called without storage');
    });
    expect(() => unsubscribe()).not.toThrow();

    i18n.applyDocumentLocale('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('subscribes to local-area changes and unsubscribes cleanly', async () => {
    const mock = installChromeMock();
    const i18n = await loadI18n();
    const callback = vi.fn();

    const unsubscribe = i18n.onUiLocaleChanged(callback);
    mock.emit({ [STORAGE_KEYS.UI_LOCALE]: { oldValue: 'zh-CN', newValue: 'en-US' } });
    expect(callback).toHaveBeenLastCalledWith('en');

    mock.emit({ [STORAGE_KEYS.UI_LOCALE]: { newValue: 'zh-CN' } }, 'sync');
    mock.emit({ other: { newValue: 'en' } });
    expect(callback).toHaveBeenCalledTimes(1);

    unsubscribe();
    mock.emit({ [STORAGE_KEYS.UI_LOCALE]: { newValue: 'en' } });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(mock.onChanged.removeListener).toHaveBeenCalledTimes(1);
  });
});

describe('useUiLocale composable', () => {
  it('preloads stored locale, applies document lang, and syncs cross-context changes', async () => {
    const mock = installChromeMock({ [STORAGE_KEYS.UI_LOCALE]: 'en' });
    const { preloadUiLocale, useUiLocale } = await loadComposable();

    await expect(preloadUiLocale()).resolves.toBe('en');
    expect(document.documentElement.lang).toBe('en');

    const { locale, t } = useUiLocale();
    expect(locale.value).toBe('en');
    expect(t('common.appName')).toBe('ChromaBridge');
    expect(mock.onChanged.addListener).toHaveBeenCalledTimes(1);

    // Repeated preload is safe and does not add another listener.
    await expect(preloadUiLocale()).resolves.toBe('en');
    expect(mock.onChanged.addListener).toHaveBeenCalledTimes(1);

    const label = computed(() => t('common.appName'));
    expect(label.value).toBe('ChromaBridge');

    mock.emit({ [STORAGE_KEYS.UI_LOCALE]: { oldValue: 'en', newValue: 'zh_cn' } });
    await nextTick();
    expect(locale.value).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(label.value).toBe('霁桥');
    expect(mock.local.set).not.toHaveBeenCalled();

    mock.emit({ [STORAGE_KEYS.UI_LOCALE]: { newValue: 'en' } }, 'sync');
    mock.emit({ unrelated: { newValue: 'en' } });
    await nextTick();
    expect(locale.value).toBe('zh-CN');
  });

  it('preloads zh-CN and applies it when nothing is stored', async () => {
    installChromeMock({});
    const i18n = await loadI18n();
    i18n.applyDocumentLocale('en');
    expect(document.documentElement.lang).toBe('en');

    const { preloadUiLocale } = await loadComposable();
    await expect(preloadUiLocale()).resolves.toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('toggles between zh-CN and en and persists explicit changes without loops', async () => {
    const mock = installChromeMock({}, { emitOnSet: true });
    const { preloadUiLocale, useUiLocale } = await loadComposable();
    await preloadUiLocale();

    const { locale, t, setUiLocale, toggleUiLocale } = useUiLocale();
    expect(locale.value).toBe('zh-CN');
    expect(t('common.appName')).toBe('霁桥');

    await toggleUiLocale();
    expect(locale.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(t('common.appName')).toBe('ChromaBridge');
    expect(mock.store.get(STORAGE_KEYS.UI_LOCALE)).toBe('en');
    expect(mock.local.set).toHaveBeenCalledTimes(1);

    await toggleUiLocale();
    expect(locale.value).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(mock.store.get(STORAGE_KEYS.UI_LOCALE)).toBe('zh-CN');
    expect(mock.local.set).toHaveBeenCalledTimes(2);

    // Explicit set persists once; its self-emitted change event is ignored.
    await setUiLocale('en');
    expect(locale.value).toBe('en');
    expect(mock.local.set).toHaveBeenCalledTimes(3);
  });

  it('updates document.title on locale change and stops on scope dispose', async () => {
    installChromeMock({}, { emitOnSet: true });
    const { preloadUiLocale, useUiLocale, useDocumentTitle } = await loadComposable();
    await preloadUiLocale();

    const { t, setUiLocale } = useUiLocale();
    const scope = effectScope();
    scope.run(() => {
      useDocumentTitle(() => `${t('common.appName')} — 测试`);
    });

    expect(document.title).toBe('霁桥 — 测试');

    await setUiLocale('en');
    await nextTick();
    expect(document.title).toBe('ChromaBridge — 测试');

    scope.stop();
    const titleBefore = document.title;
    await setUiLocale('zh-CN');
    await nextTick();
    expect(document.title).toBe(titleBefore);
  });
});
