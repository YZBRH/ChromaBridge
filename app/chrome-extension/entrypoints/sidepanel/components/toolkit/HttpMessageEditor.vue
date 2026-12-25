<script setup lang="ts">
import { computed, ref } from 'vue';
import { highlightMessage, type HighlightMode } from '@/common/toolkit/syntax-highlight';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    rows?: number;
    mode?: HighlightMode;
    contentType?: string;
    ariaLabel?: string;
    placeholder?: string;
    disabled?: boolean;
    readonly?: boolean;
  }>(),
  {
    rows: 6,
    mode: 'http',
    contentType: '',
    ariaLabel: '',
    placeholder: '',
    disabled: false,
    readonly: false,
  },
);
const emit = defineEmits<{ (event: 'update:modelValue', value: string): void }>();

const preRef = ref<HTMLElement | null>(null);

const highlighted = computed(() =>
  highlightMessage(props.modelValue || '', props.mode, props.contentType || ''),
);

function onInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value);
}

function syncScroll(event: Event): void {
  const area = event.target as HTMLTextAreaElement;
  const pre = preRef.value;
  if (!pre) return;
  pre.scrollTop = area.scrollTop;
  pre.scrollLeft = area.scrollLeft;
}
</script>

<template>
  <div class="http-editor">
    <pre ref="preRef" class="http-highlight" aria-hidden="true" v-html="highlighted"></pre>
    <textarea
      class="http-input"
      :value="modelValue"
      :rows="rows"
      :aria-label="ariaLabel"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :aria-readonly="readonly || undefined"
      spellcheck="false"
      @input="onInput"
      @scroll="syncScroll"
    ></textarea>
  </div>
</template>

<style scoped>
.http-editor {
  position: relative;
  width: 100%;
  min-height: 80px;
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-code-bg, #0d1117);
  overflow: hidden;
}
.http-editor:focus-within {
  border-color: var(--ac-focus-color, var(--ac-accent, #ac4d2f));
  box-shadow: 0 0 0 2px var(--ac-focus-ring, rgba(172, 77, 47, 0.28));
}
.http-highlight,
.http-input {
  margin: 0;
  padding: 8px 10px;
  font-family: var(--ac-font-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  line-height: 1.55;
  letter-spacing: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  tab-size: 2;
  border: 0;
}
.http-highlight {
  position: absolute;
  inset: 0;
  overflow-y: scroll;
  overflow-x: hidden;
  scrollbar-width: none;
  pointer-events: none;
  color: var(--ac-text, #f0ece4);
  background: transparent;
}
.http-input {
  position: relative;
  scrollbar-width: none;
  display: block;
  width: 100%;
  resize: vertical;
  background: transparent;
  color: transparent;
  caret-color: var(--ac-text, #f0ece4);
  outline: none;
}
.http-input::placeholder {
  color: var(--ac-text-subtle, #6b7280);
}
.http-input::selection {
  background: var(--ac-selection-bg, #f3d6c8);
  color: transparent;
}
.http-input[disabled] {
  opacity: 0.7;
  cursor: not-allowed;
}
.http-highlight::-webkit-scrollbar,
.http-input::-webkit-scrollbar {
  display: none;
}
.http-highlight :deep(.hl-method) {
  color: var(--ac-syntax-method, #f2a2c0);
  font-weight: 700;
}
.http-highlight :deep(.hl-url) {
  color: var(--ac-syntax-url, #9cc4f4);
}
.http-highlight :deep(.hl-proto),
.http-highlight :deep(.hl-status-text),
.http-highlight :deep(.hl-meta),
.http-highlight :deep(.hl-punct) {
  color: var(--ac-syntax-proto, #a9a396);
}
.http-highlight :deep(.hl-comment) {
  color: var(--ac-syntax-proto, #a9a396);
  font-style: italic;
}
.http-highlight :deep(.hl-status) {
  color: var(--ac-syntax-status, #8fdcae);
  font-weight: 700;
}
.http-highlight :deep(.hl-name) {
  color: var(--ac-syntax-name, #7fd7d2);
}
.http-highlight :deep(.hl-value) {
  color: var(--ac-syntax-value, #e8bf7a);
}
.http-highlight :deep(.hl-key),
.http-highlight :deep(.hl-property) {
  color: var(--ac-syntax-key, #9cc4f4);
}
.http-highlight :deep(.hl-str),
.http-highlight :deep(.hl-regex) {
  color: var(--ac-syntax-str, #8fdcae);
}
.http-highlight :deep(.hl-num) {
  color: var(--ac-syntax-num, #f2a8a2);
}
.http-highlight :deep(.hl-bool),
.http-highlight :deep(.hl-keyword) {
  color: var(--ac-syntax-bool, #c9b4f7);
}
.http-highlight :deep(.hl-tag),
.http-highlight :deep(.hl-selector) {
  color: var(--ac-syntax-tag, #f2a2c0);
}
.http-highlight :deep(.hl-attr) {
  color: var(--ac-syntax-attr, #e8bf7a);
}
.http-highlight :deep(.hl-function) {
  color: var(--ac-syntax-name, #7fd7d2);
}
</style>
