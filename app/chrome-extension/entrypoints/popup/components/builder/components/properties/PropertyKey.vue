<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.keySequence') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.keys"
        :placeholder="t('popup.property.keySequencePlaceholder')"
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
