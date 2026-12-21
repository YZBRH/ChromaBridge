<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  FAMILY_FILTERS,
  PLATFORM_OPTIONS,
  filterUaPresets,
  groupUaPresets,
  uaPlatformGroup,
  uaPlatformLabel,
  type UaFamilyKey,
  type UaPlatformKey,
} from '@/common/toolkit/ua-groups';
import { handleRovingKeydown } from '@/common/toolkit/roving';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t } = useUiLocale();

interface UaPreset {
  id: string;
  label: string;
  ua: string;
  platform: string;
  mobile: boolean;
  vendor: string;
  browser?: string;
  major?: string;
}

const props = defineProps<{
  open: boolean;
  currentUa: string;
  targetLabel: string;
}>();
const emit = defineEmits<{
  (event: 'select', preset: UaPreset): void;
  (event: 'close'): void;
}>();

const presets = ref<UaPreset[]>([]);
const loading = ref(false);
const loadError = useLiveText();
function loadErrorText(): string {
  return loadError.value;
}
const query = ref('');
const family = ref<UaFamilyKey | 'all'>('all');
const platform = ref<UaPlatformKey | 'all'>('all');
const mobileOnly = ref(false);
const limit = ref(60);
const closeRef = ref<HTMLButtonElement | null>(null);
const dialogRef = ref<HTMLElement | null>(null);
let lastActive: HTMLElement | null = null;

const filtered = computed(() =>
  filterUaPresets(presets.value, {
    family: family.value,
    platform: platform.value,
    mobileOnly: mobileOnly.value,
    query: query.value,
  }),
);
const visible = computed(() => filtered.value.slice(0, limit.value));
const groups = computed(() => groupUaPresets(visible.value));
const truncated = computed(() => filtered.value.length > visible.value.length);

async function loadPresets(): Promise<void> {
  loading.value = true;
  loadError.clear();
  try {
    const response = await fetch(chrome.runtime.getURL('toolkit/ua/catalog.json'));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const list = (await response.json()) as UaPreset[];
    if (!Array.isArray(list)) {
      loadError.set('toolkitNetwork.uaPicker.invalidCatalog');
      throw new Error('invalid-catalog');
    }
    presets.value = list;
  } catch (error: any) {
    presets.value = [];
    if (!loadError.value) {
      const detail = error?.message || error;
      if (detail) loadError.setRaw(detail);
      else loadError.set('toolkitNetwork.uaPicker.loadFailed');
    }
  } finally {
    loading.value = false;
  }
}

function resetPaging(): void {
  limit.value = 60;
}

function select(preset: UaPreset): void {
  emit('select', preset);
}

function close(): void {
  emit('close');
  lastActive?.focus?.({ preventScroll: true });
  lastActive = null;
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

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = focusableItems();
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      lastActive?.focus?.({ preventScroll: true });
      lastActive = null;
      return;
    }
    query.value = '';
    limit.value = 60;
    family.value = 'all';
    platform.value = 'all';
    mobileOnly.value = false;
    if (!presets.value.length) void loadPresets();
    lastActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void nextTick(() => closeRef.value?.focus({ preventScroll: true }));
  },
);

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <!-- Teleport inside the theme root so dialogs inherit --ac-* tokens. -->
  <Teleport to=".agent-theme">
    <div v-if="open" class="ua-picker-backdrop" role="presentation" @click.self="close">
      <div
        ref="dialogRef"
        class="ua-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ua-picker-title"
      >
        <header class="ua-picker-head">
          <div>
            <h3 id="ua-picker-title">{{ t('toolkitNetwork.uaPicker.title') }}</h3>
            <p class="tk-hint">
              {{ t('toolkitNetwork.uaPicker.appliesTo', { target: targetLabel }) }}
            </p>
          </div>
          <button
            ref="closeRef"
            class="ua-picker-close"
            type="button"
            :aria-label="t('toolkitNetwork.uaPicker.closeAria')"
            @click="close"
          >
            ×
          </button>
        </header>

        <div class="ua-picker-filters">
          <div class="tk-chips" @keydown="handleRovingKeydown">
            <button
              v-for="item in FAMILY_FILTERS"
              :key="item.id"
              class="ua-chip"
              :class="{ active: family === item.id }"
              :aria-pressed="family === item.id"
              type="button"
              @click="
                family = item.id;
                resetPaging();
              "
            >
              {{ item.label }}
            </button>
          </div>
          <div class="ua-picker-row">
            <select
              v-model="platform"
              :aria-label="t('toolkitNetwork.uaPicker.platformFilterAria')"
              @change="resetPaging"
            >
              <option v-for="item in PLATFORM_OPTIONS" :key="item.id" :value="item.id">
                {{ item.label }}
              </option>
            </select>
            <label class="tk-switch">
              <input v-model="mobileOnly" type="checkbox" @change="resetPaging" />
              {{ t('toolkitNetwork.uaPicker.mobileOnly') }}
            </label>
          </div>
          <input
            v-model="query"
            :placeholder="t('toolkitNetwork.uaPicker.searchPlaceholder')"
            :aria-label="t('toolkitNetwork.uaPicker.searchAria')"
            @input="resetPaging"
          />
        </div>

        <div class="ua-picker-list">
          <div v-for="group in groups" :key="group.key" class="ua-group">
            <div class="ua-group-head">
              <span>{{ group.label }}</span>
              <span class="tk-hint">{{ group.items.length }}</span>
            </div>
            <button
              v-for="preset in group.items"
              :key="preset.id"
              type="button"
              class="ua-item"
              :class="{ active: !!preset.ua && preset.ua === currentUa }"
              @click="select(preset)"
            >
              <span class="ua-label" :title="preset.label">{{ preset.label }}</span>
              <span class="ua-meta">
                <span class="tk-chip">{{ uaPlatformLabel(uaPlatformGroup(preset.platform)) }}</span>
                <span v-if="preset.mobile" class="tk-chip">{{
                  t('toolkitNetwork.uaPicker.mobile')
                }}</span>
                <span v-if="preset.ua === currentUa" class="ua-active">{{
                  t('toolkitNetwork.uaPicker.current')
                }}</span>
              </span>
            </button>
          </div>
          <div v-if="loading" class="tk-empty-inline">
            {{ t('toolkitNetwork.uaPicker.loading') }}
          </div>
          <div v-else-if="loadError" class="ua-load-error" role="alert">
            <p class="tk-warn">
              {{ t('toolkitNetwork.uaPicker.loadError', { error: loadErrorText() }) }}
            </p>
            <button class="tk-btn small" type="button" @click="loadPresets">
              {{ t('toolkitNetwork.common.retry') }}
            </button>
          </div>
          <div v-else-if="!groups.length" class="tk-empty-inline">
            {{ t('toolkitNetwork.uaPicker.empty') }}
          </div>
        </div>

        <footer class="ua-picker-foot">
          <span class="tk-hint">{{
            t('toolkitNetwork.uaPicker.matchCount', { count: filtered.length })
          }}</span>
          <button v-if="truncated" class="tk-btn small" type="button" @click="limit += 60">
            {{
              t('toolkitNetwork.uaPicker.loadMore', {
                count: filtered.length - visible.length,
              })
            }}
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ua-picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  background: var(--ac-scrim, rgba(33, 28, 20, 0.36));
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.ua-picker {
  width: min(440px, calc(100vw - 24px));
  max-height: min(680px, calc(100vh - 24px));
  display: flex;
  flex-direction: column;
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  color: var(--ac-text, #211f1b);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-float, 0 12px 32px rgba(0, 0, 0, 0.35));
  overflow: hidden;
}
.ua-picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
}
.ua-picker-head h3 {
  margin: 0;
  font-size: 14px;
}
.ua-picker-close {
  flex: none;
  border: 0;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 20px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: var(--ac-radius-inner, 8px);
  cursor: pointer;
}
.ua-picker-close:hover {
  background: var(--ac-hover-bg, #f3f4f6);
  color: var(--ac-text, #211f1b);
}
.ua-picker-filters {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
}
.ua-picker-filters > input,
.ua-picker-row select {
  padding: 6px 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
  min-height: 32px;
}
.ua-picker-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 10px;
  align-items: center;
}
.ua-picker-row select {
  flex: 1 1 140px;
  min-width: 0;
}
.ua-picker-row .tk-switch {
  flex: none;
  white-space: nowrap;
}
.ua-picker-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border-top: 0;
}
.ua-load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 12px;
}
.ua-load-error p {
  margin: 0;
  overflow-wrap: anywhere;
}
.ua-chip:focus-visible,
.ua-item:focus-visible,
.ua-picker-close:focus-visible,
.ua-picker select:focus-visible,
.ua-picker-filters > input:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}
/* Rows fill the scrollable list width, so keep their ring inside the row. */
.ua-item:focus-visible {
  outline-offset: -2px;
}
.ua-picker-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid var(--ac-border, #e2ddd2);
}
.ua-chip {
  border: 1px solid var(--ac-border, #e2ddd2);
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  border-radius: var(--ac-radius-pill, 999px);
  padding: 3px 9px;
  font-size: 11px;
  cursor: pointer;
  min-height: 30px;
  display: inline-flex;
  align-items: center;
}
.ua-chip.active {
  border-color: var(--ac-accent, #ac4d2f);
  background: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
}
.ua-group {
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
}
.ua-group-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  justify-content: space-between;
  padding: 5px 12px;
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 10px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.ua-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: 0;
  border-top: 1px solid var(--ac-border, #e2ddd2);
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
  min-height: 36px;
}
.ua-item:hover {
  background: var(--ac-hover-bg, #f9fafb);
}
.ua-item.active {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
}
.ua-label {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ua-meta {
  display: inline-flex;
  gap: 4px;
  flex: none;
}
.ua-active {
  align-self: center;
  color: var(--ac-accent, #ac4d2f);
  font-size: 10px;
  font-weight: 650;
}
</style>
