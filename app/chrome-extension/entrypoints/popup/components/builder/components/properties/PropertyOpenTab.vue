<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.urlOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.url"
        placeholder="https://example.com"
      />
    </div>
    <div class="form-group checkbox-group">
      <label class="checkbox-label"
        ><input type="checkbox" v-model="(node as any).config.newWindow" />
        {{ t('popup.property.newWindow') }}</label
      >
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
