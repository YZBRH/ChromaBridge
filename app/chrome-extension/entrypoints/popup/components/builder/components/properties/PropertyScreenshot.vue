<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.selectorOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.selector"
        :placeholder="t('popup.property.screenshotSelectorPlaceholder')"
      />
    </div>
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="(node as any).config.fullPage" />
        {{ t('popup.property.fullPage') }}</label
      >
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.saveAs') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.saveAs"
        :placeholder="t('popup.property.saveAsShotPlaceholder')"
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
