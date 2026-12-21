<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.filenameContains') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.filenameContains"
        :placeholder="t('popup.property.filenameContainsPlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.timeoutMs') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.timeoutMs"
        :placeholder="t('popup.property.default60000')"
      />
    </div>
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="(node as any).config.waitForComplete" />
        {{ t('popup.property.waitForComplete') }}</label
      >
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.saveToVariable') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.saveAs"
        :placeholder="t('popup.property.defaultDownload')"
      />
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';
const { t } = useUiLocale();
defineProps<{ node: NodeBase }>();
</script>

<style scoped></style>
