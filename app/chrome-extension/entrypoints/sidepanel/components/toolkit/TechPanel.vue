<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { hostMatchesTarget, normalizeToolkitHost } from 'chromabridge-shared';
import type { TechDetection, TechSnapshot, WebToolkitSettings } from 'chromabridge-shared';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import {
  MAX_TECH_EXCLUDES,
  parseTechExcludeEntries,
  techCategoryLabel,
  techConfidencePercent,
  techToneClass,
} from '@/common/toolkit/tech-labels';
import { isFreshTechSnapshot } from '@/common/toolkit/ui-sync';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t, locale } = useUiLocale();

const props = defineProps<{
  settings: WebToolkitSettings;
  status: ToolkitStatus | null;
  busy: boolean;
}>();
const emit = defineEmits<{ (event: 'save', text?: string): void }>();

const CATEGORY_ORDER = [
  'CMS',
  'Blogs',
  'Ecommerce',
  'JavaScript frameworks',
  'JavaScript libraries',
  'Web frameworks',
  'Programming languages',
  'Web servers',
  'Reverse proxies',
  'CDN',
  'Security',
  'Analytics',
  'Tag managers',
  'Advertising',
  'Font scripts',
  'Databases',
  'Development',
];

const snapshot = ref<TechSnapshot | null>(null);
const tabId = ref<number | null>(null);
const host = ref('');
const note = useLiveText();
const loading = ref(true);
const scanning = ref(false);
const query = ref('');
const copied = ref(false);
const selected = ref<TechDetection | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const dialogRef = ref<HTMLElement | null>(null);
let lastActive: HTMLElement | null = null;
const excludeEditing = ref(false);
const excludeDraft = ref('');

const tech = computed(() => props.settings.tech);
const excludedCount = computed(() => tech.value.disabledHosts.length);
const excludedPreview = computed(() => tech.value.disabledHosts.slice(0, 6));
const excludedRest = computed(() =>
  Math.max(0, tech.value.disabledHosts.length - excludedPreview.value.length),
);
const disabledHere = computed(() => {
  const normalized = normalizeToolkitHost(host.value);
  if (!normalized) return false;
  return tech.value.disabledHosts.some((entry) => hostMatchesTarget(normalized, entry));
});
const detections = computed(() => {
  const needle = query.value.trim().toLowerCase();
  const list = snapshot.value?.detections ?? [];
  if (!needle) return list;
  return list.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      (item.version ?? '').toLowerCase().includes(needle) ||
      item.categories.some(
        (category) =>
          category.toLowerCase().includes(needle) ||
          techCategoryLabel(category).toLowerCase().includes(needle),
      ),
  );
});
const grouped = computed(() => {
  const map = new Map<string, TechDetection[]>();
  for (const item of detections.value) {
    const category = primaryCategory(item);
    const list = map.get(category) ?? [];
    list.push(item);
    map.set(category, list);
  }
  const orderOf = (category: string) => {
    const index = CATEGORY_ORDER.indexOf(category);
    return index === -1 ? CATEGORY_ORDER.length : index;
  };
  return [...map.entries()]
    .sort(([left], [right]) => orderOf(left) - orderOf(right) || left.localeCompare(right))
    .map(([category, items]) => ({ category, items }));
});
const categoryCount = computed(() => grouped.value.length);
const scannedAt = computed(() =>
  snapshot.value ? new Date(snapshot.value.time).toLocaleTimeString(locale.value) : '',
);

function primaryCategory(item: TechDetection): string {
  return item.categories[0] || '';
}

function displayCategory(category: string): string {
  return category ? techCategoryLabel(category) : t('toolkitNetwork.tech.uncategorized');
}

function categoryText(categories: string[]): string {
  if (!categories.length) return t('toolkitNetwork.tech.uncategorized');
  return categories.map((category) => techCategoryLabel(category)).join(' · ');
}

function initials(name: string): string {
  const words = name.split(/[\s/_.-]+/).filter(Boolean);
  if (words.length > 1) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

const ICON_BASE = 'https://www.wappalyzer.com/images/icons/';
const failedLogos = ref<Record<string, true>>({});
const logoUrls = ref<Record<string, string>>({});
const pendingLogos = new Set<string>();
let logosDisposed = false;

function techIconUrl(icon?: string): string {
  if (!icon || icon === 'default.svg' || failedLogos.value[icon]) return '';
  return logoUrls.value[icon] || '';
}

function markLogoFailed(icon?: string): void {
  if (!icon) return;
  failedLogos.value = { ...failedLogos.value, [icon]: true };
  const existing = logoUrls.value[icon];
  if (existing) {
    URL.revokeObjectURL(existing);
    const next = { ...logoUrls.value };
    delete next[icon];
    logoUrls.value = next;
  }
  // <img> decode errors also mean the cached response is unusable; drop it so
  // a later scan can retry instead of reusing the poisoned entry forever.
  void deleteCachedIcon(icon);
}

// v2 invalidates HTML-200 responses poisoned into the v1 cache.
const ICON_CACHE = 'cmp-tech-icons-v2';

function iconCacheKey(icon: string): string {
  return `${ICON_BASE}${encodeURIComponent(icon)}`;
}

function iconContentType(response: Response): string {
  return String(response.headers.get('content-type') || '')
    .trim()
    .toLowerCase();
}

/** Decode probe for responses that arrive without a usable content-type. */
async function canDecodeImage(blob: Blob): Promise<boolean> {
  if (typeof createImageBitmap !== 'function') return false;
  try {
    const bitmap = await createImageBitmap(blob);
    bitmap.close?.();
    return true;
  } catch {
    return false;
  }
}

async function deleteCachedIcon(icon: string): Promise<void> {
  try {
    const cache = await caches.open(ICON_CACHE);
    await cache.delete(iconCacheKey(icon));
  } catch {
    // Cache API unavailable — nothing to evict.
  }
}

async function fetchIconBlob(url: string): Promise<Blob> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(ICON_CACHE);
    const hit = await cache.match(url);
    if (hit) {
      const type = iconContentType(hit);
      if (type && type.startsWith('image/')) return hit.blob();
      // An empty content-type is acceptable only when the bytes really decode
      // as an image. Anything else (notably cached HTML 200 pages) is evicted.
      const cachedBlob = await hit
        .clone()
        .blob()
        .catch(() => null);
      if (cachedBlob && (await canDecodeImage(cachedBlob))) return cachedBlob;
      try {
        await cache.delete(url);
      } catch {
        // Ignore: the network response below is still authoritative.
      }
    }
  } catch {
    // Cache API unavailable — fall through to the network.
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const type = iconContentType(response);
  if (type && !type.startsWith('image/')) throw new Error(`unexpected content-type: ${type}`);
  if (!type) {
    // No content-type header: accept only when the payload decodes as an image.
    const blob = await response.clone().blob();
    if (!(await canDecodeImage(blob))) throw new Error('unexpected content-type: empty');
    if (cache) {
      try {
        await cache.put(url, response);
      } catch {
        // Quota/private mode: the icon still renders from the network response.
      }
    }
    return blob;
  }
  if (cache) {
    try {
      await cache.put(url, response.clone());
    } catch {
      // Quota/private mode: the icon still renders from the network response.
    }
  }
  return response.blob();
}

async function loadLogo(icon: string): Promise<void> {
  if (
    !icon ||
    icon === 'default.svg' ||
    logoUrls.value[icon] ||
    failedLogos.value[icon] ||
    pendingLogos.has(icon)
  ) {
    return;
  }
  pendingLogos.add(icon);
  try {
    // Fetch as a blob instead of using <img src=https://…> directly: the
    // extension pages are COEP require-corp, and the Wappalyzer CDN does not
    // send CORP/CORS headers, which would make plain cross-origin images fail.
    const blob = await fetchIconBlob(iconCacheKey(icon));
    if (logosDisposed) return;
    logoUrls.value = { ...logoUrls.value, [icon]: URL.createObjectURL(blob) };
  } catch {
    markLogoFailed(icon);
  } finally {
    pendingLogos.delete(icon);
  }
}

let logoQueue: Promise<void> = Promise.resolve();

function loadLogos(items: TechDetection[]): void {
  const icons = [...new Set(items.map((item) => item.icon).filter(Boolean) as string[])];
  // Queue small batches instead of firing every icon at once: a page can
  // match dozens of technologies and the Wappalyzer CDN should not see a
  // burst of parallel requests.
  for (let index = 0; index < icons.length; index += 6) {
    const batch = icons.slice(index, index + 6);
    logoQueue = logoQueue
      .then(() => Promise.all(batch.map((icon) => loadLogo(icon))))
      .then(
        () => undefined,
        () => undefined,
      );
  }
}

watch(detections, (items) => loadLogos(items), { immediate: true });

function confidenceLevel(item: TechDetection): 'high' | 'medium' | 'low' {
  const value = techConfidencePercent(item.confidence);
  return value >= 80 ? 'high' : value >= 50 ? 'medium' : 'low';
}

async function send(payload: Record<string, unknown>): Promise<any> {
  const reply = await chrome.runtime.sendMessage(payload);
  if (!reply || reply.success === false)
    throw new Error(reply?.error || t('toolkitNetwork.common.operationFailed'));
  return reply;
}

// Overlapping load() calls (rapid tab switches) resolve in arbitrary order.
// Only the latest request may write tab/host/snapshot; older replies are
// dropped. tabEpoch is bumped whenever the selected page changes so rescan
// polling knows it no longer belongs to the current tab.
let loadSeq = 0;
let tabEpoch = 0;
let disposed = false;

async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (seq !== loadSeq || disposed) return;
    const pageUrl = String(tab?.url || '');
    // Side panel pages (and chrome:// pages) have no tech snapshot; keep the
    // last real page instead of overwriting it with an extension host.
    if (!/^https?:/i.test(pageUrl)) {
      // Never keep showing the previous site's technologies after the user
      // switches to a chrome:// / extension page.
      tabEpoch += 1;
      scanning.value = false;
      tabId.value = null;
      host.value = '';
      snapshot.value = null;
      note.set('toolkitNetwork.tech.unsupportedPage');
      return;
    }
    tabEpoch += 1;
    scanning.value = false;
    const requestedTabId = typeof tab?.id === 'number' ? tab.id : null;
    tabId.value = requestedTabId;
    try {
      host.value = new URL(pageUrl).hostname.toLowerCase();
    } catch {
      host.value = '';
    }
    try {
      const reply = await send({ type: 'tk_tech_get', tabId: requestedTabId ?? undefined });
      if (seq !== loadSeq || disposed) return;
      snapshot.value = reply.snapshot ?? null;
    } catch (error: any) {
      if (seq !== loadSeq || disposed) return;
      // A failed read must not leave the previous tab's detections on screen.
      snapshot.value = null;
      note.setRaw(error?.message || error);
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function rescan(): Promise<void> {
  if (scanning.value || disposed) return;
  scanning.value = true;
  note.clear();
  // Capture the target and page epoch before the first await: a tab switch or
  // unmount must abort the polling loop instead of retargeting the new tab.
  const scanTabId = tabId.value;
  const epochAtStart = tabEpoch;
  const startedAt = Date.now();
  const isCurrent = () => !disposed && epochAtStart === tabEpoch && tabId.value === scanTabId;
  try {
    const reply = await send({ type: 'tk_tech_rescan', tabId: scanTabId ?? undefined });
    if (!isCurrent()) return;
    if (!reply.success) {
      if (reply.error) note.setRaw(reply.error);
      else note.set('toolkitNetwork.tech.cannotStartScan');
    }
    for (let i = 0; i < 30; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (!isCurrent()) return;
      const got = await send({ type: 'tk_tech_get', tabId: scanTabId ?? undefined });
      if (!isCurrent()) return;
      if (got.snapshot) {
        if (isFreshTechSnapshot(got.snapshot.time, startedAt)) {
          snapshot.value = got.snapshot;
        }
        // A snapshot older than startedAt is pre-rescan data. Do not adopt it
        // and stop polling: the live tk_tech_updated push delivers the new
        // scan result when it lands.
        break;
      }
    }
    if (!isCurrent()) return;
    if (!snapshot.value?.detections.length)
      if (!note.value) note.set('toolkitNetwork.tech.tryAgainLater');
  } catch (error: any) {
    if (isCurrent()) note.setRaw(error?.message || error);
  } finally {
    scanning.value = false;
  }
}

function startExcludeEdit(): void {
  excludeDraft.value = tech.value.disabledHosts.join('\n');
  excludeEditing.value = true;
}

function cancelExcludeEdit(): void {
  excludeEditing.value = false;
  excludeDraft.value = tech.value.disabledHosts.join('\n');
}

function saveExcludes(): void {
  const list = parseTechExcludeEntries(excludeDraft.value);
  tech.value.disabledHosts = list;
  excludeEditing.value = false;
  emit(
    'save',
    list.length
      ? t('toolkitNetwork.tech.savedExcludes', { count: list.length })
      : t('toolkitNetwork.tech.excludesCleared'),
  );
}

function addCurrentHost(): void {
  const normalized = normalizeToolkitHost(host.value);
  if (!normalized) return;
  const list = parseTechExcludeEntries(excludeDraft.value);
  if (!list.includes(normalized)) list.push(normalized);
  excludeDraft.value = list.slice(0, MAX_TECH_EXCLUDES).join('\n');
}

async function copyJson(): Promise<void> {
  const payload = JSON.stringify(snapshot.value?.detections ?? [], null, 2);
  try {
    await navigator.clipboard.writeText(payload);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
  } catch {
    note.set('toolkitNetwork.tech.copyFailed');
  }
}

function save(): void {
  emit('save', t('toolkitNetwork.tech.settingsSaved'));
}

function focusableItems(): HTMLElement[] {
  const root = dialogRef.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null || element === document.activeElement);
}

function openDetail(item: TechDetection, event: MouseEvent): void {
  lastActive =
    event.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  selected.value = item;
  void nextTick(() => closeRef.value?.focus({ preventScroll: true }));
}

function closeDetail(): void {
  selected.value = null;
  const target = lastActive;
  lastActive = null;
  void nextTick(() => target?.focus?.({ preventScroll: true }));
}

function openWebsite(url?: string): void {
  if (!url || !/^https?:\/\//i.test(url)) return;
  void chrome.tabs.create({ url, active: true });
}

function onKeydown(event: KeyboardEvent): void {
  if (!selected.value) return;
  if (event.key === 'Escape') {
    closeDetail();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = focusableItems();
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && !!dialogRef.value?.contains(active);
  if (!items.length) {
    event.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

watch(
  () => tech.value.disabledHosts.join('\n'),
  (value) => {
    if (!excludeEditing.value) excludeDraft.value = value;
  },
);

function onRuntimeMessage(message: { type?: string; tabId?: number; snapshot?: TechSnapshot }) {
  if (message?.type !== 'tk_tech_updated') return;
  if (typeof message.tabId !== 'number' || message.tabId !== tabId.value) return;
  if (message.snapshot) snapshot.value = message.snapshot;
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  void load();
  chrome.tabs.onActivated.addListener(onTabActivated);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
});

onUnmounted(() => {
  disposed = true;
  tabEpoch += 1;
  loadSeq += 1;
  logosDisposed = true;
  for (const url of Object.values(logoUrls.value)) URL.revokeObjectURL(url);
  logoUrls.value = {};
  window.removeEventListener('keydown', onKeydown);
  chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  chrome.tabs.onActivated.removeListener(onTabActivated);
  chrome.tabs.onUpdated.removeListener(onTabUpdated);
});

// Keep the snapshot/host in sync when the user switches the active tab.
async function onTabActivated(): Promise<void> {
  note.clear();
  selected.value = null;
  await load();
}

function onTabUpdated(tabId2: number, changeInfo: chrome.tabs.TabChangeInfo): void {
  if (tabId.value !== null && tabId2 !== tabId.value) return;
  if (changeInfo.url || changeInfo.status === 'complete') void onTabActivated();
}
</script>

<template>
  <div class="tk-form" :inert="selected ? true : undefined">
    <section class="tk-section">
      <div class="tk-row">
        <label class="tk-switch">
          <input v-model="tech.enabled" type="checkbox" />
          {{ t('toolkitNetwork.tech.enableAuto') }}
        </label>
        <button class="tk-btn small" type="button" :disabled="scanning" @click="rescan">
          {{ scanning ? t('toolkitNetwork.tech.rescanning') : t('toolkitNetwork.tech.rescan') }}
        </button>
      </div>
      <div class="tk-row">
        <span class="tk-hint tech-host" :title="host">{{
          host || t('toolkitNetwork.tech.unsupportedPage')
        }}</span>
        <span v-if="disabledHere" class="tech-excluded-badge">{{
          t('toolkitNetwork.tech.excludedBadge')
        }}</span>
      </div>
      <p class="tk-hint">{{ t('toolkitNetwork.tech.scanHint') }}</p>
    </section>

    <section class="tk-section">
      <div class="tk-row">
        <div class="tech-exclude-head">
          <strong>{{ t('toolkitNetwork.tech.excludeTitle') }}</strong>
          <span class="tk-hint">
            {{
              excludedCount
                ? t('toolkitNetwork.tech.excludedCount', { count: excludedCount })
                : t('toolkitNetwork.tech.noExcludes')
            }}
          </span>
        </div>
        <button
          class="tk-btn small ghost"
          type="button"
          @click="excludeEditing ? cancelExcludeEdit() : startExcludeEdit()"
        >
          {{
            excludeEditing ? t('toolkitNetwork.common.collapse') : t('toolkitNetwork.common.edit')
          }}
        </button>
      </div>

      <div v-if="!excludeEditing" class="tech-exclude-summary">
        <span v-if="!excludedCount" class="tk-hint">
          {{ t('toolkitNetwork.tech.allSitesDetected') }}
        </span>
        <template v-else>
          <span
            v-for="entry in excludedPreview"
            :key="entry"
            class="tech-exclude-chip"
            :title="entry"
          >
            {{ entry }}
          </span>
          <span v-if="excludedRest" class="tk-hint">+{{ excludedRest }}</span>
        </template>
      </div>

      <div v-else class="tech-exclude-editor">
        <textarea
          v-model="excludeDraft"
          rows="6"
          spellcheck="false"
          placeholder="example.com&#10;10.0.0.1"
          :aria-label="t('toolkitNetwork.tech.excludeEditorAria')"
        />
        <div class="tech-exclude-actions">
          <span class="tk-hint">{{ t('toolkitNetwork.tech.excludeEditorHint') }}</span>
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="!host || disabledHere"
            @click="addCurrentHost"
          >
            {{ t('toolkitNetwork.tech.addCurrentSite') }}
          </button>
        </div>
        <div class="tech-exclude-save">
          <button class="tk-btn small" type="button" @click="cancelExcludeEdit">
            {{ t('toolkitNetwork.common.cancel') }}
          </button>
          <button class="tk-btn small primary" type="button" @click="saveExcludes">
            {{ t('toolkitNetwork.tech.saveExcludes') }}
          </button>
        </div>
      </div>
    </section>

    <section class="tk-section">
      <div class="tech-summary">
        <div class="tech-summary-main">
          <template v-if="loading">
            <span class="tech-total tech-total-loading">—</span>
            <span class="tech-summary-label">{{ t('toolkitNetwork.tech.readingStack') }}</span>
          </template>
          <template v-else>
            <span class="tech-total">{{ snapshot?.detections.length ?? 0 }}</span>
            <span class="tech-summary-label">
              {{ t('toolkitNetwork.tech.summaryLabel', { categories: categoryCount }) }}
            </span>
          </template>
        </div>
        <span v-if="scannedAt" class="tk-hint">{{ scannedAt }}</span>
      </div>

      <div class="tech-toolbar">
        <input
          v-model="query"
          :placeholder="t('toolkitNetwork.tech.searchPlaceholder')"
          :aria-label="t('toolkitNetwork.tech.searchAria')"
        />
        <button class="tk-btn small" type="button" @click="copyJson">
          {{ copied ? t('toolkitNetwork.tech.copied') : t('toolkitNetwork.tech.copyJson') }}
        </button>
      </div>

      <div v-if="grouped.length" class="tech-groups">
        <section v-for="group in grouped" :key="group.category" class="tech-group">
          <header class="tech-group-head">
            <span class="tech-group-dot" :class="techToneClass(group.category)" />
            <span class="tech-group-name" :title="displayCategory(group.category)">
              {{ displayCategory(group.category) }}
            </span>
            <span class="tech-group-count">{{ group.items.length }}</span>
          </header>
          <div class="tech-rows">
            <button
              v-for="item in group.items"
              :key="item.name"
              class="tech-row"
              type="button"
              @click="openDetail(item, $event)"
            >
              <span
                class="tech-avatar"
                :class="[
                  techToneClass(primaryCategory(item)),
                  { 'has-logo': !!techIconUrl(item.icon) },
                ]"
                aria-hidden="true"
              >
                <img
                  v-if="techIconUrl(item.icon)"
                  class="tech-logo"
                  :src="techIconUrl(item.icon)"
                  alt=""
                  decoding="async"
                  referrerpolicy="no-referrer"
                  @error="markLogoFailed(item.icon)"
                />
                <template v-else>{{ initials(item.name) }}</template>
              </span>
              <span class="tech-row-main">
                <span class="tech-row-title">
                  <span class="tech-row-name">{{ item.name }}</span>
                  <span v-if="item.version" class="tech-version">{{ item.version }}</span>
                </span>
                <span class="tech-row-sub" :title="categoryText(item.categories)">
                  {{ categoryText(item.categories) }}
                </span>
              </span>
              <span
                class="tech-conf"
                :class="confidenceLevel(item)"
                :title="
                  t('toolkitNetwork.tech.confidence', {
                    percent: techConfidencePercent(item.confidence),
                  })
                "
                :aria-label="
                  t('toolkitNetwork.tech.confidence', {
                    percent: techConfidencePercent(item.confidence),
                  })
                "
              />
              <span class="tech-chevron" aria-hidden="true">›</span>
            </button>
          </div>
        </section>
      </div>
      <div v-else-if="loading" class="tk-empty-inline">
        {{ t('toolkitNetwork.tech.identifying') }}
      </div>
      <div v-else class="tk-empty-inline">
        {{
          note ||
          (query ? t('toolkitNetwork.tech.noMatches') : t('toolkitNetwork.tech.notDetected'))
        }}
      </div>
    </section>

    <div class="tk-actions">
      <button class="tk-btn primary" type="button" :disabled="busy" @click="save">
        {{ busy ? t('toolkitNetwork.common.saving') : t('toolkitNetwork.tech.saveSettings') }}
      </button>
    </div>

    <!-- Teleport inside the theme root so dialogs inherit --ac-* tokens. -->
    <Teleport to=".agent-theme">
      <div v-if="selected" class="tech-detail-backdrop" @click.self="closeDetail">
        <div
          ref="dialogRef"
          class="tech-detail"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tech-detail-title"
        >
          <header class="tech-detail-head">
            <span
              class="tech-avatar large"
              :class="[
                techToneClass(primaryCategory(selected)),
                { 'has-logo': !!techIconUrl(selected.icon) },
              ]"
              aria-hidden="true"
            >
              <img
                v-if="techIconUrl(selected.icon)"
                class="tech-logo"
                :src="techIconUrl(selected.icon)"
                alt=""
                decoding="async"
                referrerpolicy="no-referrer"
                @error="markLogoFailed(selected.icon)"
              />
              <template v-else>{{ initials(selected.name) }}</template>
            </span>
            <div class="tech-detail-title">
              <h3 id="tech-detail-title">{{ selected.name }}</h3>
              <span v-if="selected.version" class="tech-version">v{{ selected.version }}</span>
            </div>
            <button
              ref="closeRef"
              class="tech-close"
              type="button"
              :aria-label="t('toolkitNetwork.tech.closeAria')"
              @click="closeDetail"
            >
              ×
            </button>
          </header>

          <div class="tech-detail-categories">
            <span
              v-for="category in selected.categories"
              :key="category"
              class="tech-category-chip"
              :class="techToneClass(category)"
              :title="displayCategory(category)"
            >
              {{ displayCategory(category) }}
            </span>
            <span v-if="!selected.categories.length" class="tech-category-chip tone-gray">
              {{ t('toolkitNetwork.tech.uncategorized') }}
            </span>
          </div>

          <details v-if="selected.description" class="tech-detail-desc">
            <summary>{{ t('toolkitNetwork.tech.showDescription') }}</summary>
            <p>{{ selected.description }}</p>
          </details>

          <div class="tech-detail-meta">
            <span class="tk-hint">{{
              t('toolkitNetwork.tech.confidence', {
                percent: techConfidencePercent(selected.confidence),
              })
            }}</span>
            <button
              v-if="selected.website"
              class="tk-btn small ghost"
              type="button"
              @click="openWebsite(selected.website)"
            >
              {{ t('toolkitNetwork.tech.openWebsite') }}
            </button>
          </div>

          <footer class="tech-detail-foot">
            <button class="tk-btn small" type="button" @click="closeDetail">
              {{ t('toolkitNetwork.common.close') }}
            </button>
          </footer>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.tech-host {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tk-row .tk-switch {
  flex: none;
}
.tech-excluded-badge {
  flex: none;
  padding: 1px 7px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 10px;
  line-height: 1.6;
}
.tech-exclude-head {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.tech-exclude-head strong {
  font-size: 12px;
}
.tech-exclude-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 7px;
}
.tech-exclude-chip {
  max-width: 100%;
  padding: 1px 7px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 10.5px;
  line-height: 1.7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tech-exclude-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.tech-exclude-editor textarea {
  width: 100%;
  min-height: 96px;
  resize: vertical;
  box-sizing: border-box;
  padding: 7px 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.55;
}
.tech-exclude-editor textarea:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 1px;
}
.tech-exclude-actions {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.tech-exclude-actions .tk-hint {
  flex: 1;
  min-width: 160px;
  line-height: 1.5;
}
.tech-exclude-save {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.tech-detail-desc summary {
  cursor: pointer;
  color: var(--ac-text-muted, #5d574d);
  font-size: 11px;
  line-height: 1.6;
}
.tech-detail-desc p {
  margin: 6px 0 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  line-height: 1.6;
}
.tech-summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.tech-summary-main {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.tech-total {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
}
.tech-total-loading {
  color: var(--ac-text-subtle, #6f685c);
}
.tech-row:focus-visible,
.tech-close:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: -2px;
}
.tech-summary-label {
  color: var(--ac-text-muted, #5d574d);
  font-size: 11px;
}
.tech-toolbar {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.tech-toolbar input {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
}
.tech-groups {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 430px;
  overflow-y: auto;
  padding-right: 2px;
}
.tech-group {
  min-width: 0;
}
.tech-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 2px 5px;
  color: var(--ac-text-muted, #5d574d);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.tech-group-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}
.tech-group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tech-group-count {
  margin-left: auto;
  flex: none;
  color: var(--ac-text-subtle, #6f685c);
  font-weight: 500;
}
.tech-rows {
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  overflow: hidden;
  background: var(--ac-surface, #fffefb);
}
.tech-row {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
  min-height: 46px;
}
.tech-row:last-child {
  border-bottom: 0;
}
.tech-row:hover {
  background: var(--ac-hover-bg, #f9fafb);
}
.tech-avatar {
  position: relative;
  overflow: hidden;
  width: 28px;
  height: 28px;
  border-radius: var(--ac-radius-inner, 8px);
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.01em;
  line-height: 1;
}
.tech-avatar.large {
  width: 42px;
  height: 42px;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 14px;
}
.tech-avatar.has-logo {
  background: #fff;
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.1);
}
.tech-avatar.large.has-logo {
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.12);
}
.tech-logo {
  width: 100%;
  height: 100%;
  padding: 3px;
  object-fit: contain;
}
.tech-avatar.large .tech-logo {
  padding: 5px;
}
.tech-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.tech-row-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.tech-row-name {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tech-version {
  flex: none;
  padding: 0 5px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 9.5px;
  line-height: 1.7;
}
.tech-row-sub {
  font-size: 10px;
  color: var(--ac-text-muted, #5d574d);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tech-conf {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.tech-conf.high {
  background: var(--ac-success, #1b7046);
}
.tech-conf.medium {
  background: var(--ac-warning, #85560f);
}
.tech-conf.low {
  background: var(--ac-text-subtle, #6f685c);
}
.tech-chevron {
  flex: none;
  color: var(--ac-text-subtle, #6f685c);
  font-size: 16px;
  line-height: 1;
}
.tech-detail-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  background: var(--ac-scrim, rgba(33, 28, 20, 0.36));
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.tech-detail {
  width: min(400px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  color: var(--ac-text, #211f1b);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-float, 0 12px 32px rgba(0, 0, 0, 0.35));
  padding: 14px;
}
.tech-detail-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.tech-detail-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}
.tech-detail-title h3 {
  margin: 0;
  font-size: 15px;
  overflow-wrap: anywhere;
}
.tech-close {
  flex: none;
  border: 0;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 22px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: var(--ac-radius-inner, 8px);
  cursor: pointer;
}
.tech-close:hover {
  background: var(--ac-hover-bg, #f3f4f6);
  color: var(--ac-text, #211f1b);
}
.tech-detail-categories {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 10px;
}
.tech-category-chip {
  padding: 2px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 10.5px;
  line-height: 1.6;
}
.tech-detail-desc {
  margin: 12px 0 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  line-height: 1.6;
}
.tech-detail-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 12px;
}
.tech-detail-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--ac-border, #e2ddd2);
}
.tone-purple {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: var(--ac-accent, #ac4d2f);
}
.tone-blue {
  background: var(--ac-info-bg, #e5eef8);
  color: var(--ac-info, #2563a8);
}
.tone-green {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.tone-orange {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.tone-yellow {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.tone-teal {
  background: var(--ac-info-bg, #e5eef8);
  color: var(--ac-info, #2563a8);
}
.tone-pink {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: var(--ac-accent, #ac4d2f);
}
.tone-red {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.tone-gray {
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
</style>
