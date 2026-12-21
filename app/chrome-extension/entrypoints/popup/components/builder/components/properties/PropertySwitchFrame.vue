<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.frameUrlContains') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.frame.urlContains"
        :placeholder="t('popup.property.frameUrlContainsPlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.frameIndex') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.frame.index"
        :placeholder="t('popup.property.frameIndexPlaceholder')"
      />
    </div>
    <div class="text-xs text-slate-500" style="padding: 0 20px">
      {{ t('popup.property.frameHint') }}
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
