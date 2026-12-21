<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.delayMs') }}</label>
      <input class="form-input" type="number" v-model.number="(node as any).config.ms" min="0" />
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
