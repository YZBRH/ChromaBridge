<template>
  <div>
    <div class="form-row">
      <label class="form-label">{{ t('popup.property.scrollMode') }}</label>
      <select v-model="cfg.mode" class="form-select-sm">
        <option value="element">{{ t('popup.property.scrollToElement') }}</option>
        <option value="offset">{{ t('popup.property.scrollOffset') }}</option>
        <option value="container">{{ t('popup.property.containerOffset') }}</option>
      </select>
    </div>

    <div v-if="cfg.mode === 'element'" class="mt-2">
      <SelectorEditor
        :node="node"
        :allowPick="true"
        :title="t('popup.property.targetElement')"
        targetKey="target"
      />
    </div>

    <div v-if="cfg.mode !== 'element'" class="mt-2">
      <div class="form-row">
        <label class="form-label">{{ t('popup.property.offsetX') }}</label>
        <input type="number" class="form-input-sm" v-model.number="cfg.offset.x" placeholder="0" />
      </div>
      <div class="form-row">
        <label class="form-label">{{ t('popup.property.offsetY') }}</label>
        <input
          type="number"
          class="form-input-sm"
          v-model.number="cfg.offset.y"
          placeholder="300"
        />
      </div>
      <div v-if="cfg.mode === 'container'" class="mt-2">
        <SelectorEditor
          :node="node"
          :allowPick="true"
          :title="t('popup.property.containerSelector')"
          targetKey="target"
        />
        <div class="hint">
          <small>{{ t('popup.property.containerHint') }}</small>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';
import SelectorEditor from './SelectorEditor.vue';

const { t } = useUiLocale();
const props = defineProps<{ node: NodeBase }>();

function ensure() {
  const n: any = props.node;
  n.config = n.config || {};
  if (!n.config.mode) n.config.mode = 'offset';
  if (!n.config.offset) n.config.offset = { x: 0, y: 300 };
  if (!n.config.target) n.config.target = { candidates: [] };
}

const cfg = {
  get mode() {
    ensure();
    return (props.node as any).config.mode;
  },
  set mode(v: any) {
    ensure();
    (props.node as any).config.mode = v;
  },
  get offset() {
    ensure();
    return (props.node as any).config.offset;
  },
  set offset(v: any) {
    ensure();
    (props.node as any).config.offset = v;
  },
} as any;
</script>

<style scoped>
.hint {
  color: var(--rr-muted);
  margin-top: 8px;
}
.mt-2 {
  margin-top: 8px;
}
.form-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
}
.form-label {
  width: 80px;
  color: var(--rr-text);
  font-size: 12px;
}
.form-input-sm,
.form-select-sm {
  flex: 1;
  padding: 6px 8px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-inner, 8px);
}
</style>
