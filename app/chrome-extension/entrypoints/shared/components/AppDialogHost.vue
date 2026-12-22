<template>
  <!-- Toast notices (non-blocking feedback replacing browser alerts) -->
  <div class="ad-toast-stack" aria-live="polite">
    <TransitionGroup name="ad-toast">
      <div
        v-for="toast in activeToasts"
        :key="toast.id"
        class="ad-toast"
        :class="`ad-toast--${toast.kind}`"
        :role="toast.kind === 'error' || toast.kind === 'warn' ? 'alert' : 'status'"
      >
        <span class="ad-toast-text">{{ text(toast.message) }}</span>
        <button
          type="button"
          class="ad-toast-dismiss"
          :aria-label="t('common.dismiss')"
          :title="t('common.dismiss')"
          @click="dismissToast(toast.id)"
        >
          ×
        </button>
      </div>
    </TransitionGroup>
  </div>

  <!-- Modal dialog host -->
  <div v-if="dialog" class="ad-dialog-overlay" @click.self="cancel" @mousedown.self.prevent>
    <div
      ref="dialogRef"
      class="ad-dialog"
      :class="{ 'ad-dialog--danger': dialog.tone === 'danger' }"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="titleId"
      :aria-describedby="describedById"
      tabindex="-1"
    >
      <h2 :id="titleId" class="ad-dialog-title">{{ text(dialog.title) }}</h2>
      <p v-if="dialog.message" :id="messageId" class="ad-dialog-message">
        {{ text(dialog.message) }}
      </p>

      <form v-if="dialog.kind === 'prompt'" class="ad-dialog-form" @submit.prevent="submitPrompt">
        <label v-if="dialog.label" :for="inputId" class="ad-dialog-label">
          {{ text(dialog.label) }}
        </label>
        <input
          :id="inputId"
          ref="inputRef"
          v-model="promptValue"
          class="ad-dialog-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          :placeholder="dialog.placeholder"
          :aria-label="dialog.label ? undefined : text(dialog.title)"
          :aria-invalid="validationError ? 'true' : undefined"
          :aria-describedby="validationError ? errorId : describedById"
        />
        <p v-if="validationError" :id="errorId" class="ad-dialog-error" role="alert">
          {{ validationError }}
        </p>

        <div class="ad-dialog-actions">
          <button ref="cancelButtonRef" type="button" class="ad-btn" @click="cancel">
            {{ text(dialog.cancelLabel ?? { key: 'common.cancel' }) }}
          </button>
          <button
            ref="confirmButtonRef"
            type="submit"
            class="ad-btn ad-btn--primary"
            :class="{ 'ad-btn--danger': dialog.tone === 'danger' }"
          >
            {{ text(dialog.confirmLabel ?? { key: 'common.confirm' }) }}
          </button>
        </div>
      </form>

      <div v-else class="ad-dialog-actions">
        <button ref="cancelButtonRef" type="button" class="ad-btn" @click="cancel">
          {{ text(dialog.cancelLabel ?? { key: 'common.cancel' }) }}
        </button>
        <button
          ref="confirmButtonRef"
          type="button"
          class="ad-btn ad-btn--primary"
          :class="{ 'ad-btn--danger': dialog.tone === 'danger' }"
          @click="accept"
        >
          {{ text(dialog.confirmLabel ?? { key: 'common.confirm' }) }}
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useUiLocale } from '@/entrypoints/shared/composables';
import {
  activeDialog,
  activeToasts,
  dismissToast,
  settleDialog,
  type DialogText,
} from '@/entrypoints/shared/dialogs';
import { resolveLocalizedMessage } from '@/common/i18n/localized-message';

const { t } = useUiLocale();

const dialogRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const cancelButtonRef = ref<HTMLButtonElement | null>(null);
const confirmButtonRef = ref<HTMLButtonElement | null>(null);
const promptValue = ref('');
const validationError = ref('');

const dialog = computed(() => activeDialog.value);
const titleId = computed(() => `ad-dialog-title-${dialog.value?.id ?? 'none'}`);
const messageId = computed(() => `ad-dialog-message-${dialog.value?.id ?? 'none'}`);
const errorId = computed(() => `ad-dialog-error-${dialog.value?.id ?? 'none'}`);
const inputId = computed(() => `ad-dialog-input-${dialog.value?.id ?? 'none'}`);
const describedById = computed(() => {
  if (validationError.value) return errorId.value;
  return dialog.value?.message ? messageId.value : undefined;
});

function text(value: DialogText | undefined): string {
  if (!value) return '';
  return typeof value === 'string' ? value : resolveLocalizedMessage(value, t);
}

function resolveValidation(value: DialogText | null | undefined): string {
  if (!value) return '';
  return typeof value === 'string' ? value : resolveLocalizedMessage(value, t);
}

function focusInitial(): void {
  const active = activeDialog.value;
  if (!active) return;
  void nextTick(() => {
    if (!activeDialog.value || activeDialog.value.id !== active.id) return;
    if (active.kind === 'prompt') {
      inputRef.value?.focus();
      inputRef.value?.select();
      return;
    }
    if (active.tone === 'danger') {
      cancelButtonRef.value?.focus();
    } else {
      (confirmButtonRef.value ?? cancelButtonRef.value ?? dialogRef.value)?.focus();
    }
  });
}

watch(
  () => activeDialog.value?.id,
  (id, oldId) => {
    if (id === oldId) return;
    validationError.value = '';
    if (activeDialog.value?.kind === 'prompt') {
      promptValue.value = activeDialog.value.defaultValue;
    } else {
      promptValue.value = '';
    }
    if (activeDialog.value) focusInitial();
  },
  { immediate: true },
);

function cancel(): void {
  const active = activeDialog.value;
  if (!active) return;
  settleDialog(active.id, active.kind === 'confirm' ? false : null);
}

function accept(): void {
  const active = activeDialog.value;
  if (!active || active.kind !== 'confirm') return;
  settleDialog(active.id, true);
}

function submitPrompt(): void {
  const active = activeDialog.value;
  if (!active || active.kind !== 'prompt') return;
  const value = promptValue.value;
  const error = active.validate ? resolveValidation(active.validate(value)) : '';
  if (error) {
    validationError.value = error;
    inputRef.value?.focus();
    return;
  }
  validationError.value = '';
  settleDialog(active.id, value);
}

function focusableItems(): HTMLElement[] {
  const root = dialogRef.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  );
}

function trapFocus(event: KeyboardEvent): void {
  const items = focusableItems();
  if (!items.length) {
    event.preventDefault();
    dialogRef.value?.focus();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  const inside = Boolean(active && dialogRef.value?.contains(active));
  if (event.shiftKey && (active === first || !inside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !inside)) {
    event.preventDefault();
    first.focus();
  }
}

function onWindowKeydown(event: KeyboardEvent): void {
  const active = activeDialog.value;
  if (!active) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    cancel();
    return;
  }
  if (event.key === 'Tab') {
    trapFocus(event);
  }
}

onMounted(() => window.addEventListener('keydown', onWindowKeydown, true));
onUnmounted(() => window.removeEventListener('keydown', onWindowKeydown, true));
</script>

<style scoped>
.ad-dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--rr-scrim, var(--ac-scrim, rgba(33, 28, 20, 0.36)));
  animation: ad-overlay-in 120ms ease-out;
}

.ad-dialog {
  width: min(420px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow: auto;
  padding: 18px 18px 16px;
  border: 1px solid var(--rr-border, var(--ac-border, #e2ddd2));
  border-radius: var(--rr-radius-card, var(--ac-radius-card, 12px));
  background: var(--rr-elevated, var(--ac-surface-raised, #fffefb));
  color: var(--rr-text, var(--ac-text, #211f1b));
  box-shadow: var(--rr-shadow-float, var(--ac-shadow-float, 0 20px 50px rgba(33, 28, 20, 0.28)));
  animation: ad-dialog-in 140ms cubic-bezier(0.23, 1, 0.32, 1);
}

.ad-dialog:focus {
  outline: none;
}

.ad-dialog--danger {
  border-color: var(--rr-danger-border, var(--ac-danger-border, #e3b2ac));
}

.ad-dialog-title {
  margin: 0;
  color: var(--rr-text, var(--ac-text, #211f1b));
  font-family: var(--ac-font-body, ui-sans-serif, system-ui, sans-serif);
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.ad-dialog-message {
  margin: 10px 0 0;
  color: var(--rr-text-secondary, var(--ac-text-muted, #5d574d));
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.ad-dialog-form {
  margin-top: 14px;
}

.ad-dialog-label {
  display: block;
  margin-bottom: 6px;
  color: var(--rr-text-secondary, var(--ac-text-muted, #5d574d));
  font-size: 12px;
  font-weight: 500;
}

.ad-dialog-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--rr-border-strong, var(--ac-border-strong, #c9c2b4));
  border-radius: var(--rr-radius-inner, var(--ac-radius-inner, 8px));
  background: var(--rr-card, var(--ac-surface, #fffefb));
  color: var(--rr-text, var(--ac-text, #211f1b));
  font-size: 13px;
  line-height: 1.4;
}

.ad-dialog-input:focus {
  outline: 2px solid var(--rr-accent, var(--ac-focus-color, #ac4d2f));
  outline-offset: 1px;
}

.ad-dialog-input[aria-invalid='true'] {
  border-color: var(--rr-danger, var(--ac-danger, #b23a35));
}

.ad-dialog-error {
  margin: 6px 0 0;
  color: var(--rr-danger, var(--ac-danger, #b23a35));
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-line;
}

.ad-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.ad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 6px 14px;
  border: 1px solid var(--rr-border-strong, var(--ac-border-strong, #c9c2b4));
  border-radius: var(--rr-radius-button, var(--ac-radius-button, 8px));
  background: var(--rr-card, var(--ac-surface, #fffefb));
  color: var(--rr-text, var(--ac-text, #211f1b));
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    border-color 120ms ease,
    filter 120ms ease;
}

.ad-btn:hover {
  background: var(--rr-subtle, var(--ac-hover-bg, #efebe3));
}

.ad-btn--primary {
  border-color: var(--rr-brand-strong, var(--ac-accent, #ac4d2f));
  background: var(--rr-brand-strong, var(--ac-accent, #ac4d2f));
  color: var(--rr-accent-contrast, var(--ac-accent-contrast, #fffaf7));
}

.ad-btn--primary:hover {
  background: var(--rr-accent-hover, var(--ac-accent-hover, #963f26));
  filter: brightness(1.02);
}

.ad-btn--danger {
  border-color: var(--rr-danger, var(--ac-danger, #b23a35));
  background: var(--rr-danger, var(--ac-danger, #b23a35));
  color: #fffaf7;
}

.ad-btn--danger:hover {
  background: var(--rr-danger, var(--ac-danger, #b23a35));
  filter: brightness(0.94);
}

.ad-toast-stack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483100;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}

.ad-toast {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--rr-border, var(--ac-border, rgba(255, 255, 255, 0.14)));
  border-left: 3px solid var(--rr-info, var(--ac-info, #2563a8));
  border-radius: var(--rr-radius-inner, var(--ac-radius-inner, 8px));
  background: var(--ac-toast-bg, var(--rr-text, #2b2822));
  color: var(--ac-toast-text, var(--rr-bg, #f7f4ee));
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.24);
  font-size: 12.5px;
  line-height: 1.45;
  pointer-events: auto;
}

.ad-toast--ok {
  border-left-color: var(--rr-success, var(--ac-success, #1b7046));
}

.ad-toast--warn {
  border-left-color: var(--rr-warn, var(--ac-warning, #85560f));
}

.ad-toast--error {
  border-left-color: var(--rr-danger, var(--ac-danger, #b23a35));
}

.ad-toast-text {
  flex: 1;
  min-width: 0;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.ad-toast-dismiss {
  flex: 0 0 auto;
  margin: -2px -4px 0 0;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  opacity: 0.72;
  font-size: 15px;
  line-height: 1.2;
  cursor: pointer;
}

.ad-toast-dismiss:hover {
  opacity: 1;
}

.ad-toast-enter-active,
.ad-toast-leave-active {
  transition:
    opacity 140ms ease,
    transform 140ms ease;
}

.ad-toast-enter-from,
.ad-toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@keyframes ad-overlay-in {
  from {
    opacity: 0;
  }
}

@keyframes ad-dialog-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.985);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ad-dialog-overlay,
  .ad-dialog {
    animation: none;
  }

  .ad-toast-enter-active,
  .ad-toast-leave-active {
    transition: none;
  }
}
</style>
