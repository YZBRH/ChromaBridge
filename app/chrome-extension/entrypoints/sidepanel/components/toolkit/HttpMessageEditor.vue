<script setup lang="ts">
import { computed, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    rows?: number;
    mode?: 'http' | 'headers' | 'body';
    ariaLabel?: string;
    placeholder?: string;
    disabled?: boolean;
    readonly?: boolean;
  }>(),
  { rows: 6, mode: 'http', ariaLabel: '', placeholder: '', disabled: false, readonly: false },
);
const emit = defineEmits<{ (event: 'update:modelValue', value: string): void }>();

const preRef = ref<HTMLElement | null>(null);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightBody(raw: string): string {
  const escaped = escapeHtml(raw);
  // Very large bodies (up to 2 MB in the workbench) are shown without token
  // coloring to keep typing responsive.
  if (raw.length > 200_000) return escaped;
  if (/^\s*[[{]/.test(raw)) {
    return escaped
      .replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)/g, '<span class="hl-key">$1</span>$2')
      .replace(/(:\s*)(&quot;(?:[^&]|&(?!quot;))*?&quot;)/g, '$1<span class="hl-str">$2</span>')
      .replace(/\b(true|false|null)\b/g, '<span class="hl-bool">$1</span>')
      .replace(/(?<![\w"])(-?\d+(?:\.\d+)?)(?![\w"])/g, '<span class="hl-num">$1</span>');
  }
  if (/<\w+[\s>]/.test(raw)) {
    return escaped
      .replace(/(&lt;\/?)([A-Za-z][\w:-]*)/g, '$1<span class="hl-tag">$2</span>')
      .replace(/([A-Za-z-]+)=(&quot;.*?&quot;)/g, '<span class="hl-attr">$1</span>=$2');
  }
  return escaped;
}

function highlightHeaderLine(line: string): string {
  const request =
    /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE|PROPFIND|[A-Z]{3,10})\s+(\S+)\s+(HTTP\/[\d.]+)$/.exec(
      line,
    );
  if (request) {
    return `<span class="hl-method">${request[1]}</span> <span class="hl-url">${escapeHtml(
      request[2],
    )}</span> <span class="hl-proto">${request[3]}</span>`;
  }
  const bareRequest = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/.exec(line);
  if (bareRequest) {
    return `<span class="hl-method">${bareRequest[1]}</span> <span class="hl-url">${escapeHtml(
      bareRequest[2],
    )}</span>`;
  }
  const response = /^(HTTP\/[\d.]+)\s+(\d{3})\s*(.*)$/.exec(line);
  if (response) {
    return `<span class="hl-proto">${response[1]}</span> <span class="hl-status">${
      response[2]
    }</span> <span class="hl-status-text">${escapeHtml(response[3])}</span>`;
  }
  const header = /^([^:\s][^:]*)(:)(.*)$/.exec(line);
  if (header) {
    return `<span class="hl-name">${escapeHtml(header[1])}</span>${header[2]}<span class="hl-value">${highlightBody(
      header[3],
    )}</span>`;
  }
  return highlightBody(line);
}

const highlighted = computed(() => {
  const text = props.modelValue || '';
  if (props.mode === 'body') return highlightBody(text);
  const lines = text.split('\n');
  if (props.mode === 'headers') return lines.map(highlightHeaderLine).join('\n');
  // Very large messages: keep the editor responsive and skip token coloring.
  if (text.length > 200_000) return escapeHtml(text);
  const blank = lines.findIndex((line) => !line.trim());
  if (blank < 0) return lines.map(highlightHeaderLine).join('\n');
  const head = lines.slice(0, blank).map(highlightHeaderLine).join('\n');
  const body = lines.slice(blank + 1).join('\n');
  return `${head}\n\n${highlightBody(body)}`;
});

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
  color: var(--ac-syntax-method);
  font-weight: 700;
}
.http-highlight :deep(.hl-url) {
  color: var(--ac-syntax-url);
}
.http-highlight :deep(.hl-proto),
.http-highlight :deep(.hl-status-text) {
  color: var(--ac-syntax-proto);
}
.http-highlight :deep(.hl-status) {
  color: var(--ac-syntax-status);
  font-weight: 700;
}
.http-highlight :deep(.hl-name) {
  color: var(--ac-syntax-name);
}
.http-highlight :deep(.hl-value) {
  color: var(--ac-syntax-value);
}
.http-highlight :deep(.hl-key) {
  color: var(--ac-syntax-key);
}
.http-highlight :deep(.hl-str) {
  color: var(--ac-syntax-str);
}
.http-highlight :deep(.hl-num) {
  color: var(--ac-syntax-num);
}
.http-highlight :deep(.hl-bool) {
  color: var(--ac-syntax-bool);
}
.http-highlight :deep(.hl-tag) {
  color: var(--ac-syntax-tag);
}
.http-highlight :deep(.hl-attr) {
  color: var(--ac-syntax-attr);
}
</style>
