<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.tabIdOptional') }}</label>
      <input
        class="form-input"
        type="number"
        v-model.number="(node as any).config.tabId"
        :placeholder="t('popup.property.numberPlaceholder')"
      />
    </div>
    <div class="form-group" :class="{ invalid: needOne && !hasAny }">
      <label class="form-label">{{ t('popup.property.urlContainsOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.urlContains"
        :placeholder="t('popup.property.substringPlaceholder')"
      />
    </div>
    <div class="form-group" :class="{ invalid: needOne && !hasAny }">
      <label class="form-label">{{ t('popup.property.titleContainsOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.titleContains"
        :placeholder="t('popup.property.substringPlaceholder')"
      />
    </div>
    <div
      v-if="needOne && !hasAny"
      class="text-xs text-slate-500"
      style="padding: 0 20px; color: var(--rr-danger)"
    >
      {{ t('popup.property.switchTabNeedOne') }}
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();
const props = defineProps<{ node: NodeBase }>();
const needOne = true;
const hasAny = computed(() => {
  const c: any = (props.node as any).config || {};
  return !!(c.tabId || c.urlContains || c.titleContains);
});
</script>

<style scoped></style>
