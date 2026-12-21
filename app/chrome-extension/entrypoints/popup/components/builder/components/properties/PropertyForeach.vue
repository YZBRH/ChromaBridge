<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.listVar') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.listVar"
        placeholder="workflow.list"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.itemVar') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.itemVar"
        :placeholder="t('popup.property.defaultItem')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.subflowId') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.subflowId"
        :placeholder="t('popup.property.subflowPlaceholder')"
      />
      <button class="btn-sm" style="margin-top: 8px" @click="onCreateSubflow">
        {{ t('popup.property.newSubflow') }}
      </button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();
const props = defineProps<{ node: NodeBase }>();
const emit = defineEmits<{ (e: 'create-subflow', id: string): void }>();

function onCreateSubflow() {
  const id = prompt(t('popup.property.subflowIdPrompt'));
  if (!id) return;
  emit('create-subflow', id);
  const n = props.node as any;
  if (n && n.config) n.config.subflowId = id;
}
</script>

<style scoped></style>
