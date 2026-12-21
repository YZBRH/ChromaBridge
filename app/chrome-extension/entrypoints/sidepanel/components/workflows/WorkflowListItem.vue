<template>
  <div
    class="workflow-item"
    :style="itemStyle"
    @mouseenter="showActions = true"
    @mouseleave="showActions = false"
    @keydown.esc.stop.prevent="closeMoreMenu()"
  >
    <div class="workflow-content">
      <!-- Title and description -->
      <div class="workflow-info">
        <div class="workflow-name" :style="nameStyle" :title="displayName">
          {{ displayName }}
        </div>
        <div class="workflow-desc" :style="descStyle" :title="displayDesc">
          {{ displayDesc }}
        </div>
        <!-- Tags -->
        <div v-if="hasTags" class="workflow-tags">
          <span v-if="flow.meta?.domain" class="workflow-tag" :style="tagDomainStyle">
            {{ flow.meta.domain }}
          </span>
          <span
            v-for="tag in flow.meta?.tags || []"
            :key="tag"
            class="workflow-tag"
            :style="tagStyle"
          >
            {{ tag }}
          </span>
        </div>
      </div>

      <!-- Actions -->
      <div class="workflow-actions" :class="{ 'workflow-actions-visible': showActions }">
        <button
          class="workflow-action workflow-action-primary"
          :style="actionPrimaryStyle"
          @click.stop="$emit('run', flow.id)"
          :title="t('sidepanel.workflows.replay')"
          :aria-label="t('sidepanel.workflows.replay')"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
        <button
          class="workflow-action"
          :style="actionStyle"
          @click.stop="$emit('edit', flow.id)"
          :title="t('sidepanel.workflows.editWorkflow')"
          :aria-label="t('sidepanel.workflows.editWorkflow')"
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
            />
          </svg>
        </button>
        <button
          ref="moreBtnRef"
          class="workflow-action workflow-action-more"
          :style="actionStyle"
          aria-haspopup="menu"
          :aria-expanded="showMoreMenu"
          :aria-label="t('sidepanel.workflows.more')"
          @click.stop="toggleMoreMenu"
          :title="t('sidepanel.workflows.more')"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <circle cx="12" cy="5" r="2" />
            <circle cx="12" cy="12" r="2" />
            <circle cx="12" cy="19" r="2" />
          </svg>
        </button>

        <!-- More menu dropdown -->
        <Transition name="menu-fade">
          <div
            v-if="showMoreMenu"
            ref="menuRef"
            class="workflow-more-menu"
            :style="menuStyle"
            role="menu"
            :aria-label="t('sidepanel.workflows.moreMenuAria', { name: displayName })"
            @click.stop
            @keydown="onMenuKeydown"
          >
            <button
              class="workflow-menu-item"
              role="menuitem"
              :aria-label="t('sidepanel.workflows.exportWorkflowAria', { name: displayName })"
              :style="menuItemStyle"
              @click="handleExport"
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
                />
              </svg>
              <span>{{ t('sidepanel.workflows.export') }}</span>
            </button>
            <button
              class="workflow-menu-item workflow-menu-item-danger"
              role="menuitem"
              :aria-label="t('sidepanel.workflows.deleteWorkflowAria', { name: displayName })"
              :style="menuItemDangerStyle"
              @click="handleDelete"
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                />
              </svg>
              <span>{{ t('sidepanel.workflows.delete') }}</span>
            </button>
          </div>
        </Transition>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onUnmounted, watch, nextTick } from 'vue';
import { useUiLocale } from '@/entrypoints/shared/composables';
interface FlowLite {
  id: string;
  name: string;
  description?: string;
  meta?: {
    domain?: string;
    tags?: string[];
    bindings?: any[];
  };
}

const props = defineProps<{
  flow: FlowLite;
}>();

const emit = defineEmits<{
  (e: 'run', id: string): void;
  (e: 'edit', id: string): void;
  (e: 'delete', id: string): void;
  (e: 'export', id: string): void;
}>();

const showActions = ref(false);
const showMoreMenu = ref(false);
const moreBtnRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);

const { t } = useUiLocale();
const displayName = computed(() => props.flow.name || t('sidepanel.workflows.unnamed'));
const displayDesc = computed(
  () => props.flow.description || t('sidepanel.workflows.noDescription'),
);

function menuItems(): HTMLElement[] {
  return Array.from(menuRef.value?.querySelectorAll<HTMLElement>('.workflow-menu-item') ?? []);
}

function focusFirstMenuItem(): void {
  void nextTick(() => menuItems()[0]?.focus({ preventScroll: true }));
}

const hasTags = computed(() => {
  return props.flow.meta?.domain || (props.flow.meta?.tags?.length ?? 0) > 0;
});

// Close menu when clicking outside. The document listener is only attached
// while a menu is open; with dozens of flows the old always-on listener meant
// every click dispatched to every row.
function handleClickOutside() {
  // Clicking elsewhere moves focus with it, so do not yank it back to the
  // trigger here.
  closeMoreMenu(false);
}

watch(showMoreMenu, (open) => {
  if (open) {
    document.addEventListener('click', handleClickOutside);
    focusFirstMenuItem();
  } else {
    document.removeEventListener('click', handleClickOutside);
  }
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
});

function toggleMoreMenu() {
  if (showMoreMenu.value) {
    closeMoreMenu();
    return;
  }
  showMoreMenu.value = true;
  focusFirstMenuItem();
}

function closeMoreMenu(restoreFocus = true) {
  if (!showMoreMenu.value) return;
  showMoreMenu.value = false;
  if (restoreFocus) {
    void nextTick(() => moreBtnRef.value?.focus({ preventScroll: true }));
  }
}

// Roving focus for role="menu". Tab is deliberately left alone: it moves focus
// on naturally without dismissing the menu.
function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMoreMenu();
    return;
  }
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const items = menuItems();
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  let next = 0;
  if (event.key === 'End') next = items.length - 1;
  else if (event.key === 'ArrowDown') next = (current + 1) % items.length;
  else if (event.key === 'ArrowUp') next = (current - 1 + items.length) % items.length;
  items[next]?.focus({ preventScroll: true });
}

function handleDelete() {
  closeMoreMenu();
  emit('delete', props.flow.id);
}

function handleExport() {
  closeMoreMenu();
  emit('export', props.flow.id);
}

// Computed styles using CSS variables
const itemStyle = computed(() => ({
  backgroundColor: 'var(--ac-surface)',
  borderRadius: 'var(--ac-radius-card, 12px)',
  border: 'var(--ac-border-width, 1px) solid var(--ac-border, #e7e5e4)',
  transition:
    'background-color var(--ac-motion-fast, 120ms) ease, border-color var(--ac-motion-fast, 120ms) ease, box-shadow var(--ac-motion-fast, 120ms) ease, transform var(--ac-motion-fast, 120ms) ease',
}));

const nameStyle = computed(() => ({
  color: 'var(--ac-text, #1a1a1a)',
}));

const descStyle = computed(() => ({
  color: 'var(--ac-text-muted, #6e6e6e)',
}));

const tagDomainStyle = computed(() => ({
  backgroundColor: 'var(--ac-accent-subtle, rgba(217, 119, 87, 0.12))',
  color: 'var(--ac-accent, #d97757)',
}));

const tagStyle = computed(() => ({
  backgroundColor: 'var(--ac-surface-muted, #f2f0eb)',
  color: 'var(--ac-text-muted, #6e6e6e)',
}));

const actionStyle = computed(() => ({
  backgroundColor: 'var(--ac-surface-muted, #f2f0eb)',
  color: 'var(--ac-text-muted, #6e6e6e)',
  borderRadius: 'var(--ac-radius-button, 8px)',
}));

const actionPrimaryStyle = computed(() => ({
  backgroundColor: 'var(--ac-accent, #d97757)',
  color: 'var(--ac-accent-contrast, #ffffff)',
  borderRadius: 'var(--ac-radius-button, 8px)',
}));

const menuStyle = computed(() => ({
  backgroundColor: 'var(--ac-surface, #ffffff)',
  border: 'var(--ac-border-width, 1px) solid var(--ac-border, #e7e5e4)',
  // 12px outer with 4px padding and 8px items keeps corners concentric.
  borderRadius: 'var(--ac-radius-card, 12px)',
  boxShadow: 'var(--ac-shadow-float, 0 4px 20px -2px rgba(0, 0, 0, 0.1))',
}));

const menuItemStyle = computed(() => ({
  color: 'var(--ac-text, #1a1a1a)',
}));

const menuItemDangerStyle = computed(() => ({
  color: 'var(--ac-danger)',
}));
</script>

<style scoped>
.workflow-item {
  padding: 16px;
  cursor: pointer;
}

.workflow-item:hover {
  background-color: var(--ac-hover-bg, #f5f5f4) !important;
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
}

.workflow-content {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.workflow-info {
  flex: 1;
  min-width: 0;
}

.workflow-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  margin-bottom: 2px;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.workflow-desc {
  font-size: 13px;
  line-height: 1.4;
  margin-bottom: 8px;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.workflow-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.workflow-tag {
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 500;
  border-radius: var(--ac-radius-xs, 4px);
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.workflow-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  opacity: 0;
  transition: opacity var(--ac-motion-fast, 120ms) ease;
  position: relative;
}

.workflow-actions-visible {
  opacity: 1;
}

.workflow-actions:focus-within {
  opacity: 1;
}

/* Touch devices cannot hover: keep the actions visible and tappable. */
@media (hover: none) {
  .workflow-actions {
    opacity: 1;
  }
}

.workflow-action {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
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

.workflow-action:hover {
  transform: translateY(-1px);
  box-shadow: var(--ac-shadow-float, 0 4px 20px -2px rgba(0, 0, 0, 0.05));
}

.workflow-action-primary:hover {
  background-color: var(--ac-accent-hover, #c4664a) !important;
}

.workflow-more-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 140px;
  padding: 4px;
  z-index: 100;
}

.workflow-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 13px;
  background: transparent;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  cursor: pointer;
  transition: background-color var(--ac-motion-fast, 120ms) ease;
  text-align: left;
}

.workflow-menu-item:hover {
  background-color: var(--ac-hover-bg, #f5f5f4);
}

.workflow-menu-item:focus-visible {
  outline-offset: -2px;
}

.workflow-menu-item-danger:hover {
  background-color: var(--ac-danger-subtle, rgba(178, 58, 53, 0.09));
}

/* Menu fade transition */
.menu-fade-enter-active,
.menu-fade-leave-active {
  transition:
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease;
}

.menu-fade-enter-from,
.menu-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
