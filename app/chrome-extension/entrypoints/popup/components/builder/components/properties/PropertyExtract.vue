<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.selectorOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.selector"
        :placeholder="t('popup.property.cssSelectorPlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.attr') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.attr"
        :placeholder="t('popup.property.attrPlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.customJs') }}</label>
      <textarea
        class="form-textarea"
        v-model="(node as any).config.js"
        rows="3"
        placeholder="return document.title"
      ></textarea>
    </div>
    <div class="form-group" :class="{ invalid: !(node as any).config?.saveAs }">
      <label class="form-label">{{ t('popup.property.saveAs') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.saveAs"
        :placeholder="t('popup.property.varNamePlaceholder')"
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
