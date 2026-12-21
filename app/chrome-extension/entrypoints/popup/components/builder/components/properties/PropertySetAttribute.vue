<template>
  <div>
    <SelectorEditor :node="node" :allowPick="true" />
    <div class="form-section">
      <div class="form-group">
        <label class="form-label">{{ t('popup.property.attrName') }}</label>
        <input
          class="form-input"
          v-model="(node as any).config.name"
          :placeholder="t('popup.property.attrNamePlaceholder')"
        />
      </div>
      <div class="form-group">
        <label class="form-label">{{ t('popup.property.attrValue') }}</label>
        <input
          class="form-input"
          v-model="(node as any).config.value"
          :placeholder="t('popup.property.attrValuePlaceholder')"
        />
      </div>
      <div class="form-group checkbox-group">
        <label class="checkbox-label"
          ><input type="checkbox" v-model="(node as any).config.remove" />
          {{ t('popup.property.removeAttr') }}</label
        >
      </div>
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

<style scoped></style>
