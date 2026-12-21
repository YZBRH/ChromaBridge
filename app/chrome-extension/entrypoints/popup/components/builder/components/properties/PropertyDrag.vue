<template>
  <div>
    <SelectorEditor
      :node="node"
      :allowPick="true"
      :title="t('popup.property.startSelector')"
      targetKey="start"
    />
    <SelectorEditor
      :node="node"
      :allowPick="true"
      :title="t('popup.property.endSelector')"
      targetKey="end"
    />
    <div class="hint">
      <small>{{ t('popup.property.dragHint') }}</small>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';
import SelectorEditor from './SelectorEditor.vue';

const { t } = useUiLocale();
defineProps<{ node: NodeBase }>();
</script>

<style scoped>
.hint {
  color: var(--rr-muted);
  margin-top: 8px;
}
</style>
