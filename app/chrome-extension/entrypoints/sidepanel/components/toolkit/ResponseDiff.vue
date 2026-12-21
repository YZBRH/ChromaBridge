<script setup lang="ts">
import { computed, ref } from 'vue';
import { diffHeaders, diffStatus, diffText, prepareDiffBodies } from '@/common/toolkit/text-diff';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();

interface DiffResponseSide {
  label: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  contentType?: string;
  truncated?: boolean;
}

const props = defineProps<{ left: DiffResponseSide; right: DiffResponseSide }>();
defineEmits<{ (event: 'close'): void }>();

const showSameHeaders = ref(false);
const maxChars = 128 * 1024;
const maxLines = 1000;

const bodies = computed(() =>
  prepareDiffBodies(
    props.left.body || '',
    props.right.body || '',
    props.left.contentType || props.right.contentType || '',
  ),
);
const bodyDiff = computed(() =>
  diffText(bodies.value.left, bodies.value.right, { maxChars, maxLines }),
);
const status = computed(() => diffStatus(props.left, props.right));
const headerRows = computed(() => diffHeaders(props.left.headers, props.right.headers));
const visibleHeaders = computed(() =>
  showSameHeaders.value
    ? headerRows.value
    : headerRows.value.filter((row) => row.status !== 'same'),
);
const changedHeaderCount = computed(
  () => headerRows.value.filter((row) => row.status !== 'same').length,
);
const bothBodiesEmpty = computed(() => !props.left.body && !props.right.body);
const truncatedText = computed(() => {
  if (!bodyDiff.value.truncated) return '';
  const reason = bodyDiff.value.truncatedReason;
  const kb = Math.round(maxChars / 1024);
  if (reason === 'chars') return t('toolkitNetwork.responseDiff.truncatedChars', { kb });
  if (reason === 'lines')
    return t('toolkitNetwork.responseDiff.truncatedLines', { lines: maxLines });
  return t('toolkitNetwork.responseDiff.truncatedBoth', { kb, lines: maxLines });
});

function headerStatusText(value: string): string {
  if (value === 'changed') return t('toolkitNetwork.responseDiff.headerChanged');
  if (value === 'added') return t('toolkitNetwork.responseDiff.headerAdded');
  if (value === 'removed') return t('toolkitNetwork.responseDiff.headerRemoved');
  return t('toolkitNetwork.responseDiff.headerSame');
}

function statusClass(value: number): string {
  return value >= 200 && value < 300 ? 'ok' : value >= 400 ? 'err' : 'warn';
}
</script>

<template>
  <div class="diff-wrap" :aria-label="t('toolkitNetwork.responseDiff.aria')">
    <div class="diff-head">
      <h3>{{ t('toolkitNetwork.responseDiff.title') }}</h3>
      <button class="tk-btn small ghost" type="button" @click="$emit('close')">
        {{ t('toolkitNetwork.responseDiff.close') }}
      </button>
    </div>
    <p class="diff-sides">
      <span class="diff-side-label">{{
        t('toolkitNetwork.responseDiff.sideLeft', { label: left.label })
      }}</span>
      <span class="diff-side-label">{{
        t('toolkitNetwork.responseDiff.sideRight', { label: right.label })
      }}</span>
    </p>

    <div class="diff-summary" role="status" aria-live="polite">
      <span class="diff-chip" :class="statusClass(left.status)">
        {{ status.left }} {{ status.leftText }}
      </span>
      <span aria-hidden="true">→</span>
      <span class="diff-chip" :class="statusClass(right.status)">
        {{ status.right }} {{ status.rightText }}
      </span>
      <span :class="status.changed ? 'diff-badge changed' : 'diff-badge same'">
        {{
          status.changed
            ? t('toolkitNetwork.responseDiff.statusChanged')
            : t('toolkitNetwork.responseDiff.statusSame')
        }}
      </span>
    </div>

    <section class="diff-block">
      <h4>
        {{ t('toolkitNetwork.responseDiff.headers') }}
        <span class="diff-count">{{
          t('toolkitNetwork.responseDiff.headerDiffCount', { count: changedHeaderCount })
        }}</span>
      </h4>
      <p v-if="!visibleHeaders.length" class="tk-hint">
        {{
          headerRows.length
            ? t('toolkitNetwork.responseDiff.allHeadersSame')
            : t('toolkitNetwork.responseDiff.noHeaders')
        }}
      </p>
      <div v-else class="diff-headers">
        <div v-for="row in visibleHeaders" :key="row.name" class="diff-header-row">
          <span class="diff-hname" :title="row.name">{{ row.name }}</span>
          <span class="diff-hstatus" :class="row.status">{{ headerStatusText(row.status) }}</span>
          <span class="diff-hval" :title="row.left">
            <span class="diff-sign" aria-hidden="true">−</span
            >{{ row.left ?? t('toolkitNetwork.responseDiff.missing') }}
          </span>
          <span class="diff-hval" :title="row.right">
            <span class="diff-sign" aria-hidden="true">+</span
            >{{ row.right ?? t('toolkitNetwork.responseDiff.missing') }}
          </span>
        </div>
      </div>
      <label v-if="headerRows.length" class="tk-switch diff-show-same">
        <input v-model="showSameHeaders" type="checkbox" />
        {{ t('toolkitNetwork.responseDiff.showSameHeaders') }}
      </label>
    </section>

    <section class="diff-block">
      <h4>
        {{ t('toolkitNetwork.responseDiff.body') }}
        <span class="diff-count">{{
          t('toolkitNetwork.responseDiff.bodyDiffCount', {
            added: bodyDiff.added,
            removed: bodyDiff.removed,
          })
        }}</span>
      </h4>
      <p v-if="bodies.formatted" class="tk-hint">
        {{ t('toolkitNetwork.responseDiff.jsonFormatted') }}
      </p>
      <p v-if="left.truncated || right.truncated" class="tk-warn" role="status">
        {{ t('toolkitNetwork.responseDiff.truncatedHistory') }}
      </p>
      <p v-if="truncatedText" class="tk-warn" role="status">{{ truncatedText }}</p>
      <p v-if="bothBodiesEmpty" class="tk-hint">{{ t('toolkitNetwork.responseDiff.bothEmpty') }}</p>
      <div
        v-else
        class="diff-body"
        role="region"
        :aria-label="t('toolkitNetwork.responseDiff.bodyAria')"
        tabindex="0"
      >
        <div
          v-for="(line, index) in bodyDiff.lines"
          :key="index"
          class="diff-line"
          :class="line.type"
        >
          <span class="diff-ln">{{ line.oldLine ?? '' }}</span>
          <span class="diff-ln">{{ line.newLine ?? '' }}</span>
          <span class="diff-mark" aria-hidden="true">{{
            line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '
          }}</span>
          <span class="diff-text">{{ line.text || ' ' }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.diff-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.diff-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
}
.diff-sides {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
}
.diff-side-label {
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
  overflow-wrap: anywhere;
}
.diff-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.diff-chip {
  padding: 1px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 11px;
  font-weight: 700;
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
.diff-chip.ok {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.diff-chip.warn {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.diff-chip.err {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.diff-badge {
  margin-left: auto;
  padding: 1px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 10.5px;
  font-weight: 650;
}
.diff-badge.changed {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.diff-badge.same {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.diff-block h4 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 650;
}
.diff-count {
  font-size: 10.5px;
  font-weight: 400;
  color: var(--ac-text-subtle, #6f685c);
}
.diff-headers {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.diff-header-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 6px;
  padding: 6px 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  font-size: 11px;
}
.diff-hname {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--ac-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-weight: 650;
}
.diff-hstatus {
  justify-self: end;
  padding: 0 6px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 10px;
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
.diff-hstatus.changed {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.diff-hstatus.added {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.diff-hstatus.removed {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.diff-hval {
  grid-column: 1 / -1;
  overflow-wrap: anywhere;
  font-family: var(--ac-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  color: var(--ac-text-muted, #5d574d);
}
.diff-sign {
  display: inline-block;
  width: 14px;
  color: var(--ac-text-subtle, #6f685c);
}
.diff-show-same {
  margin-top: 6px;
  font-size: 11px;
  min-height: 28px;
}
.diff-body {
  max-height: 380px;
  overflow: auto;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  font:
    11px/1.5 ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace;
}
.diff-body:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}
.diff-line {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 0 8px;
  min-height: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.diff-line.add {
  background: var(--ac-diff-add-bg, rgba(30, 122, 77, 0.09));
  color: var(--ac-diff-add-text, #17603d);
}
.diff-line.del {
  background: var(--ac-diff-del-bg, rgba(178, 58, 53, 0.08));
  color: var(--ac-diff-del-text, #8f2c28);
}
.diff-ln {
  flex: none;
  width: 24px;
  text-align: right;
  color: var(--ac-text-subtle, #6f685c);
  user-select: none;
}
.diff-mark {
  flex: none;
  width: 12px;
  user-select: none;
}
.diff-text {
  flex: 1;
  min-width: 0;
}
@media (max-width: 340px) {
  .diff-ln {
    display: none;
  }
}
</style>
