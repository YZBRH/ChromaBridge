<template>
  <div>
    <SelectorEditor :node="node" :allowPick="true" />
    <div class="form-section">
      <div class="form-group">
        <label class="form-label">{{ t('popup.property.eventType') }}</label>
        <input
          class="form-input"
          v-model="(node as any).config.event"
          :placeholder="t('popup.property.eventTypePlaceholder')"
        />
      </div>
      <div class="form-group checkbox-group">
        <label class="checkbox-label"
          ><input type="checkbox" v-model="(node as any).config.bubbles" />
          {{ t('popup.property.bubbles') }}</label
        >
        <label class="checkbox-label"
          ><input type="checkbox" v-model="(node as any).config.cancelable" />
          {{ t('popup.property.cancelable') }}</label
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
