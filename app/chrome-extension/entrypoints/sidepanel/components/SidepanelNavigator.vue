<template>
  <div
    ref="wrapperRef"
    class="navigator-wrapper"
    :style="wrapperStyle"
    :class="{ 'navigator-dragging': isDragging, 'navigator-passthrough': altPassthrough }"
  >
    <!-- 触发按钮（同时作为拖拽手柄） -->
    <button
      ref="triggerRef"
      class="navigator-trigger"
      :class="{ 'navigator-trigger-active': isOpen }"
      aria-haspopup="menu"
      :aria-expanded="isOpen"
      :aria-label="t('sidepanel.nav.switchPage')"
      @click="handleTriggerClick"
      @dblclick="resetToDefault"
      :title="t('sidepanel.nav.triggerTitle')"
    >
      <svg
        class="navigator-icon"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>

    <!-- 浮层菜单 -->
    <Transition name="navigator-menu">
      <div v-if="isOpen" class="navigator-overlay" @click="closeMenu" @keydown.esc="closeMenu">
        <div
          class="navigator-menu"
          :style="menuStyle"
          role="menu"
          :aria-label="t('sidepanel.nav.switchPage')"
          @click.stop
          @keydown="onMenuKeydown"
        >
          <div class="navigator-header">
            <span class="navigator-title">{{ t('sidepanel.nav.switchPage') }}</span>
            <div class="navigator-header-actions">
              <LanguageToggle />
              <button
                class="navigator-close"
                :aria-label="t('sidepanel.nav.closeMenu')"
                @click="closeMenu"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
          <p class="navigator-help">{{ t('sidepanel.nav.help') }}</p>
          <div
            class="navigator-items"
            @dragover.prevent
            @dragleave="onToolkitDragLeave"
            @drop.prevent="onToolkitDrop"
          >
            <button
              class="navigator-item"
              role="menuitem"
              :class="{ 'navigator-item-active': activeTab === 'workflows' }"
              :aria-current="activeTab === 'workflows' ? 'page' : undefined"
              @click="selectTab('workflows')"
            >
              <div class="navigator-item-icon">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z"
                  />
                </svg>
              </div>
              <div class="navigator-item-content">
                <span class="navigator-item-title">{{ t('sidepanel.nav.tabWorkflows') }}</span>
                <span class="navigator-item-desc">{{ t('sidepanel.nav.tabWorkflowsDesc') }}</span>
              </div>
              <div v-if="activeTab === 'workflows'" class="navigator-item-check">
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </button>
            <button
              class="navigator-item"
              role="menuitem"
              :class="{ 'navigator-item-active': activeTab === 'element-markers' }"
              :aria-current="activeTab === 'element-markers' ? 'page' : undefined"
              @click="selectTab('element-markers')"
            >
              <div class="navigator-item-icon">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"
                  />
                </svg>
              </div>
              <div class="navigator-item-content">
                <span class="navigator-item-title">{{ t('sidepanel.nav.tabMarkers') }}</span>
                <span class="navigator-item-desc">{{ t('sidepanel.nav.tabMarkersDesc') }}</span>
              </div>
              <div v-if="activeTab === 'element-markers'" class="navigator-item-check">
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </button>
            <button
              class="navigator-item"
              role="menuitem"
              :class="{ 'navigator-item-active': activeTab === 'userscripts' }"
              :aria-current="activeTab === 'userscripts' ? 'page' : undefined"
              @click="selectTab('userscripts')"
            >
              <div class="navigator-item-icon">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M8 9l-3 3 3 3M16 9l3 3-3 3M14 5l-4 14"
                  />
                </svg>
              </div>
              <div class="navigator-item-content">
                <span class="navigator-item-title">{{ t('sidepanel.nav.tabUserscripts') }}</span>
                <span class="navigator-item-desc">{{ t('sidepanel.nav.tabUserscriptsDesc') }}</span>
              </div>
              <div v-if="activeTab === 'userscripts'" class="navigator-item-check">
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </button>
            <div class="navigator-section-title" role="presentation">
              {{ t('sidepanel.nav.more') }}
            </div>
            <button
              v-for="item in orderedToolkitViews"
              :key="item.key"
              class="navigator-item"
              :class="[
                `toolkit-${item.key}`,
                {
                  dragging: dragToolkitKey === item.key,
                  'drag-over': dragOverToolkitKey === item.key,
                  'navigator-item-active':
                    activeTab === 'toolkit' && activeToolkitView === item.key,
                },
              ]"
              role="menuitem"
              draggable="true"
              :title="t('sidepanel.nav.dragOrder', { title: item.title })"
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              @keydown="onToolkitItemKeydown(item.key, $event)"
              @dragstart="startToolkitDrag(item.key, $event)"
              @dragover.prevent="overToolkit(item.key)"
              @drop.prevent="onToolkitDrop"
              @dragend="endToolkitDrag"
              :aria-current="
                activeTab === 'toolkit' && activeToolkitView === item.key ? 'page' : undefined
              "
              @click="selectToolkitView(item.key)"
            >
              <div class="navigator-item-icon">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" :d="item.icon" />
                </svg>
              </div>
              <div class="navigator-item-content">
                <span class="navigator-item-title">{{ item.title }}</span>
                <span class="navigator-item-desc">{{ item.desc }}</span>
              </div>
              <div
                v-if="activeTab === 'toolkit' && activeToolkitView === item.key"
                class="navigator-item-check"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { useFloatingDrag } from '../composables/useFloatingDrag';
import { STORAGE_KEYS } from '@/common/constants';
import { normalizeOrderList, sameOrder } from '@/common/toolkit/ui-sync';
import { useUiLocale } from '@/entrypoints/shared/composables';
import LanguageToggle from '@/entrypoints/shared/components/LanguageToggle.vue';

const { t } = useUiLocale();

type TabType = 'workflows' | 'element-markers' | 'userscripts' | 'toolkit';

const BUTTON_SIZE = 36;
const CLAMP_MARGIN = 12;

const _props = defineProps<{
  activeTab: TabType;
  activeToolkitView?: string;
}>();

const emit = defineEmits<{
  (e: 'change', tab: TabType): void;
  (e: 'toolkit-view', view: 'network' | 'tech' | 'proxy' | 'privacy'): void;
}>();

type ToolkitViewKey = 'network' | 'tech' | 'proxy' | 'privacy';

const TOOLKIT_VIEW_DEFS: Array<{
  key: ToolkitViewKey;
  titleKey: string;
  descKey: string;
  icon: string;
}> = [
  {
    key: 'network',
    titleKey: 'sidepanel.nav.toolkitNetwork',
    descKey: 'sidepanel.nav.toolkitNetworkDesc',
    icon: 'M3 12h3l2.5 7 5-14L16 12h5',
  },
  {
    key: 'tech',
    titleKey: 'sidepanel.nav.toolkitTech',
    descKey: 'sidepanel.nav.toolkitTechDesc',
    icon: 'M12 3l8 4.5-8 4.5-8-4.5L12 3zM4 12l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5',
  },
  {
    key: 'proxy',
    titleKey: 'sidepanel.nav.toolkitProxy',
    descKey: 'sidepanel.nav.toolkitProxyDesc',
    icon: 'M4 7h9a4 4 0 010 8H8l3-3M8 15l-3 3 3 3M17 4v5M14.5 6.5h5',
  },
  {
    key: 'privacy',
    titleKey: 'sidepanel.nav.toolkitPrivacy',
    descKey: 'sidepanel.nav.toolkitPrivacyDesc',
    icon: 'M12 3l7 3v5.5c0 4.2-3 7.5-7 9.5-4-2-7-5.3-7-9.5V6l7-3zM9.5 12l1.8 1.8 3.5-3.6',
  },
];

const DEFAULT_TOOLKIT_ORDER: ToolkitViewKey[] = ['network', 'tech', 'proxy', 'privacy'];
const toolkitOrder = ref<ToolkitViewKey[]>([...DEFAULT_TOOLKIT_ORDER]);
const toolkitViews = computed(() =>
  TOOLKIT_VIEW_DEFS.map((item) => ({
    key: item.key,
    title: t(item.titleKey),
    desc: t(item.descKey),
    icon: item.icon,
  })),
);
const orderedToolkitViews = computed(() =>
  toolkitOrder.value
    .map((key) => toolkitViews.value.find((item) => item.key === key))
    .filter((item): item is (typeof toolkitViews.value)[number] => !!item),
);
const dragToolkitKey = ref<ToolkitViewKey | ''>('');
const dragOverToolkitKey = ref<ToolkitViewKey | ''>('');
let suppressToolkitClick = false;
let dragOriginToolkit: ToolkitViewKey[] = [];
let dragStartToolkit = '';
let toolkitDropped = false;
let pendingToolkitOrder: ToolkitViewKey[] | null = null;

function normalizeOrder(value: unknown): ToolkitViewKey[] {
  return normalizeOrderList(value, DEFAULT_TOOLKIT_ORDER);
}

async function loadToolkitOrder(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER);
    toolkitOrder.value = normalizeOrder(stored[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER]);
  } catch {
    toolkitOrder.value = [...DEFAULT_TOOLKIT_ORDER];
  }
}

function persistToolkitOrder(): void {
  void chrome.storage.local
    .set({ [STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER]: [...toolkitOrder.value] })
    .catch(() => undefined);
}

function moveToolkitKey(dragKey: ToolkitViewKey, targetKey: ToolkitViewKey): void {
  if (!dragKey || dragKey === targetKey) return;
  const next = [...toolkitOrder.value];
  const from = next.indexOf(dragKey);
  const to = next.indexOf(targetKey);
  if (from < 0 || to < 0) return;
  next.splice(from, 1);
  next.splice(to, 0, dragKey);
  toolkitOrder.value = next;
}

// Alt+Up/Down reorders toolkit items, matching the popup's tile reordering.
// Stop propagation so the menu's roving-focus arrow handler does not also run.
function onToolkitItemKeydown(key: ToolkitViewKey, event: KeyboardEvent): void {
  if (!event.altKey) return;
  const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
  if (!direction) return;
  event.preventDefault();
  event.stopPropagation();
  const from = toolkitOrder.value.indexOf(key);
  if (from < 0) return;
  const to = Math.max(0, Math.min(toolkitOrder.value.length - 1, from + direction));
  if (to === from) return;
  const next = [...toolkitOrder.value];
  next.splice(from, 1);
  next.splice(to, 0, key);
  toolkitOrder.value = next;
  persistToolkitOrder();
}

function startToolkitDrag(key: ToolkitViewKey, event: DragEvent): void {
  dragToolkitKey.value = key;
  dragOriginToolkit = [...toolkitOrder.value];
  dragStartToolkit = toolkitOrder.value.join('|');
  toolkitDropped = false;
  suppressToolkitClick = true;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
  }
}

function overToolkit(key: ToolkitViewKey): void {
  if (!dragToolkitKey.value) return;
  if (dragToolkitKey.value !== key) moveToolkitKey(dragToolkitKey.value, key);
  // The dragged tile now occupies the slot under the pointer.
  dragOverToolkitKey.value = dragToolkitKey.value;
}

// Dropping on section titles / container padding still counts as a reorder;
// only leaving the whole items container clears the highlight.
function onToolkitDragLeave(event: DragEvent): void {
  const container = event.currentTarget as HTMLElement | null;
  const to = event.relatedTarget as Node | null;
  if (container && to && container.contains(to)) return;
  dragOverToolkitKey.value = '';
}

function onToolkitDrop(): void {
  if (!dragToolkitKey.value) return;
  toolkitDropped = true;
  endToolkitDrag();
}

function endToolkitDrag(): void {
  const dropped = toolkitDropped;
  if (!dropped && dragOriginToolkit.length) {
    // Esc or release outside an item: roll the live preview back.
    toolkitOrder.value = [...dragOriginToolkit];
  }
  const toolkitChanged = toolkitOrder.value.join('|') !== dragStartToolkit;
  if (dropped && toolkitChanged) persistToolkitOrder();
  // Adopt a concurrent order write if this drag didn't itself move a module.
  if (!toolkitChanged && pendingToolkitOrder) {
    toolkitOrder.value = [...pendingToolkitOrder];
  }
  pendingToolkitOrder = null;
  dragToolkitKey.value = '';
  dragOverToolkitKey.value = '';
  dragOriginToolkit = [];
  dragStartToolkit = '';
  toolkitDropped = false;
  setTimeout(() => {
    suppressToolkitClick = false;
  }, 150);
}

function handleToolkitOrderStorage(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
) {
  if (area !== 'local' || !changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER]) return;
  const next = normalizeOrder(changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER].newValue);
  if (dragToolkitKey.value) {
    pendingToolkitOrder = next;
    return;
  }
  // Ignore our own echo / a redundant external write: re-assigning the same
  // order is harmless but persisting it back would create a storage loop.
  if (sameOrder(next, toolkitOrder.value)) return;
  toolkitOrder.value = next;
}

function selectToolkitView(view: ToolkitViewKey) {
  if (suppressToolkitClick) return;
  emit('change', 'toolkit');
  emit('toolkit-view', view);
  closeMenu();
}

const isOpen = ref(false);
const wrapperRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLElement | null>(null);
// Holding Alt lets clicks pass through the floating trigger to whatever it
// covers (useful when the user has dragged it over a row action).
const altPassthrough = ref(false);

function onAltKey(event: KeyboardEvent): void {
  if (event.key === 'Alt') altPassthrough.value = event.type === 'keydown';
}
function clearAlt(): void {
  altPassthrough.value = false;
}

onMounted(async () => {
  // Hydrate before subscribing so an early storage event cannot be overwritten
  // by the initial read resolving afterwards.
  await loadToolkitOrder();
  chrome.storage.onChanged.addListener(handleToolkitOrderStorage);
  window.addEventListener('keydown', onAltKey);
  window.addEventListener('keyup', onAltKey);
  window.addEventListener('blur', clearAlt);
});
onUnmounted(() => {
  chrome.storage.onChanged.removeListener(handleToolkitOrderStorage);
  window.removeEventListener('keydown', onAltKey);
  window.removeEventListener('keyup', onAltKey);
  window.removeEventListener('blur', clearAlt);
});

// Initialize floating drag
const { position, positionStyle, isDragging, resetToDefault } = useFloatingDrag(
  triggerRef,
  wrapperRef,
  {
    clampMargin: CLAMP_MARGIN,
    clickThresholdMs: 150,
    moveThresholdPx: 5,
    getDefaultPosition: () => ({
      left: window.innerWidth - BUTTON_SIZE - CLAMP_MARGIN,
      top: window.innerHeight - BUTTON_SIZE - CLAMP_MARGIN,
    }),
  },
);

// Wrapper style with dynamic position
const wrapperStyle = computed(() => ({
  left: positionStyle.value.left,
  top: positionStyle.value.top,
}));

// Menu opens next to the trigger (wherever it was dragged), not at a fixed corner.
const MENU_WIDTH = 280;
const MENU_GAP = 8;

const menuStyle = computed<Record<string, string>>(() => {
  const viewportWidth = typeof window === 'undefined' ? 360 : window.innerWidth;
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  // CSS caps the menu at min(280px, calc(100vw - 16px)); mirror that here so
  // the left/top math and transform origin stay correct on narrow panels.
  const menuWidth = Math.min(MENU_WIDTH, Math.max(0, viewportWidth - 16));
  const triggerLeft = position.value.left;
  const triggerTop = position.value.top;
  const openUp = triggerTop > viewportHeight / 2;

  const left = Math.min(
    Math.max(MENU_GAP, triggerLeft + BUTTON_SIZE - menuWidth),
    Math.max(MENU_GAP, viewportWidth - menuWidth - MENU_GAP),
  );
  // Scale from the trigger's actual corner, even when the menu is clamped left.
  const originX = Math.min(Math.max(0, triggerLeft + BUTTON_SIZE - left), menuWidth);

  if (openUp) {
    const style: Record<string, string> = {
      left: `${left}px`,
      bottom: `${viewportHeight - triggerTop + MENU_GAP}px`,
      maxHeight: `${Math.max(160, triggerTop - MENU_GAP * 2)}px`,
      transformOrigin: `${originX}px bottom`,
      // Start slightly toward the trigger, settle away from it.
      '--menu-enter-y': '6px',
    };
    return style;
  }

  const top = triggerTop + BUTTON_SIZE + MENU_GAP;
  const style: Record<string, string> = {
    left: `${left}px`,
    top: `${top}px`,
    maxHeight: `${Math.max(160, viewportHeight - top - MENU_GAP)}px`,
    transformOrigin: `${originX}px top`,
    '--menu-enter-y': '-6px',
  };
  return style;
});

function handleTriggerClick() {
  // Only toggle menu if not currently dragging
  if (!isDragging.value) {
    isOpen.value = !isOpen.value;
  }
}

function closeMenu() {
  isOpen.value = false;
}

// Move focus into the menu, and hand it back to the trigger on close.
watch(isOpen, async (open) => {
  await nextTick();
  if (open) {
    wrapperRef.value?.querySelector<HTMLElement>('.navigator-item')?.focus();
  } else {
    triggerRef.value?.focus();
  }
});

function selectTab(tab: TabType) {
  emit('change', tab);
  closeMenu();
}

// Roving focus for role="menu": arrows cycle, Home/End jump.
function onMenuKeydown(event: KeyboardEvent) {
  // Keep focus inside the menu: Tab closes it and returns to the trigger
  // instead of leaving an invisible overlay open behind the next control.
  if (event.key === 'Tab') {
    event.preventDefault();
    closeMenu();
    return;
  }
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const items = Array.from(
    wrapperRef.value?.querySelectorAll<HTMLElement>('.navigator-item') ?? [],
  );
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  let next = 0;
  if (event.key === 'End') next = items.length - 1;
  else if (event.key === 'ArrowDown') next = (current + 1) % items.length;
  else if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length;
  items[next]?.focus();
}
</script>

<style scoped>
.navigator-wrapper {
  position: fixed;
  z-index: 1000;
  touch-action: none;
}

.navigator-dragging {
  cursor: grabbing;
}

.navigator-passthrough {
  pointer-events: none;
  opacity: 0.3;
}

.navigator-trigger {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ac-surface, #fffefb);
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-button, 8px);
  color: var(--ac-text-muted, #5d574d);
  cursor: grab;
  transition:
    background-color var(--ac-motion-fast, 120ms) ease,
    color var(--ac-motion-fast, 120ms) ease,
    border-color var(--ac-motion-fast, 120ms) ease,
    box-shadow var(--ac-motion-fast, 120ms) ease,
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease,
    outline-color var(--ac-motion-fast, 120ms) ease;
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
  touch-action: none;
  user-select: none;
}

.navigator-trigger:hover {
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
  box-shadow: var(--ac-shadow-float, 0 4px 20px -2px rgba(0, 0, 0, 0.05));
}

.navigator-trigger:active,
.navigator-dragging .navigator-trigger {
  cursor: grabbing;
}

.navigator-trigger:active {
  transform: scale(0.96);
}

.navigator-dragging .navigator-trigger {
  transform: none;
}

.navigator-trigger-active {
  background: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
  border-color: var(--ac-accent, #ac4d2f);
}

.navigator-trigger-active:hover {
  background: var(--ac-accent-hover, #963f26);
  color: var(--ac-accent-contrast, #fffaf7);
}

.navigator-icon {
  flex-shrink: 0;
  pointer-events: none;
}

.navigator-overlay {
  position: fixed;
  inset: 0;
  background: var(--ac-scrim, rgba(33, 28, 20, 0.36));
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 12px;
}

.navigator-menu {
  position: fixed;
  width: min(280px, calc(100vw - 16px));
  max-height: calc(100vh - 80px);
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
  overflow: auto;
  overscroll-behavior: contain;
}

.navigator-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
}

.navigator-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ac-text, #211f1b);
}

.navigator-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.navigator-help {
  box-sizing: border-box;
  margin: 0;
  padding: 6px 16px 8px;
  font-size: 11px;
  line-height: 1.5;
  /* Reserve exactly two lines (33px) plus padding (14px) and border (1px) so
     zh/en help blocks keep the menu height and top position identical. */
  min-height: calc(3em + 14px + var(--ac-border-width, 1px));
  color: var(--ac-text-muted, #5d574d);
  border-bottom: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
}

.navigator-close {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  color: var(--ac-text-muted, #5d574d);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 120ms) ease,
    color var(--ac-motion-fast, 120ms) ease,
    border-color var(--ac-motion-fast, 120ms) ease,
    box-shadow var(--ac-motion-fast, 120ms) ease,
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease,
    outline-color var(--ac-motion-fast, 120ms) ease;
}

.navigator-close:hover {
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
}

.navigator-items {
  padding: 8px;
}

.navigator-section-title {
  padding: 10px 10px 4px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.02em;
  color: var(--ac-text-muted, #5d574d);
}

.navigator-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  background: transparent;
  border: none;
  border-radius: var(--ac-radius-inner, 8px);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 120ms) ease,
    color var(--ac-motion-fast, 120ms) ease,
    border-color var(--ac-motion-fast, 120ms) ease,
    box-shadow var(--ac-motion-fast, 120ms) ease,
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease,
    outline-color var(--ac-motion-fast, 120ms) ease;
  text-align: left;
}

.navigator-item[draggable='true'] {
  cursor: grab;
}
.navigator-item[draggable='true']:active {
  cursor: grabbing;
}
.navigator-item.dragging {
  opacity: 0.55;
}
.navigator-item.drag-over {
  box-shadow: inset 0 0 0 1px var(--ac-accent, #ac4d2f);
}
/* Module tiles share the neutral surface; the single accent marks selection. */
.navigator-item.toolkit-network .navigator-item-icon,
.navigator-item.toolkit-tech .navigator-item-icon,
.navigator-item.toolkit-proxy .navigator-item-icon,
.navigator-item.toolkit-privacy .navigator-item-icon {
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
.navigator-item-active.toolkit-network .navigator-item-icon,
.navigator-item-active.toolkit-tech .navigator-item-icon,
.navigator-item-active.toolkit-proxy .navigator-item-icon,
.navigator-item-active.toolkit-privacy .navigator-item-icon {
  background: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
}
.navigator-item:hover {
  background: var(--ac-hover-bg, #ece8df);
}

.navigator-item:focus-visible,
.navigator-trigger:focus-visible,
.navigator-close:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: -2px;
}

.navigator-item-active {
  background: var(--ac-accent-subtle, rgba(217, 119, 87, 0.12));
}

.navigator-item-active:hover {
  background: var(--ac-accent-subtle, rgba(217, 119, 87, 0.12));
}

.navigator-item-icon {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ac-surface-muted, #efebe3);
  border-radius: var(--ac-radius-button, 8px);
  color: var(--ac-text-muted, #5d574d);
  flex-shrink: 0;
}

.navigator-item-active .navigator-item-icon {
  background: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
}

.navigator-item-content {
  flex: 1;
  min-width: 0;
}

.navigator-item-title {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--ac-text, #211f1b);
  line-height: 1.3;
}

.navigator-item-desc {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  line-height: 1.3;
  min-height: 2.6em;
  margin-top: 2px;
}

.navigator-item-check {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ac-accent, #ac4d2f);
  flex-shrink: 0;
}

/* Transition animations */
.navigator-menu-enter-active,
.navigator-menu-leave-active {
  transition: opacity 150ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.navigator-menu-enter-active .navigator-menu,
.navigator-menu-leave-active .navigator-menu {
  transition:
    transform 160ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    opacity 160ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.navigator-menu-enter-from,
.navigator-menu-leave-to {
  opacity: 0;
}

.navigator-menu-enter-from .navigator-menu,
.navigator-menu-leave-to .navigator-menu {
  opacity: 0;
  transform: translateY(var(--menu-enter-y, 6px)) scale(0.98);
}
</style>
