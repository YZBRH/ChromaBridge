<template>
  <div class="form-section">
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.code') }}</label>
      <textarea
        class="form-textarea"
        v-model="(node as any).config.code"
        rows="6"
        placeholder="// your JS code"
      ></textarea>
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.execEnv') }}</label>
      <select class="form-select" v-model="(node as any).config.world">
        <option value="ISOLATED">ISOLATED</option>
        <option value="MAIN">MAIN</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.execTiming') }}</label>
      <select class="form-select" v-model="(node as any).config.when">
        <option value="before">before</option>
        <option value="after">after</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.saveAsOptional') }}</label>
      <input
        class="form-input"
        v-model="(node as any).config.saveAs"
        :placeholder="t('popup.property.varNamePlaceholder')"
      />
    </div>
    <div class="form-group">
      <label class="form-label">{{ t('popup.property.resultMapping') }}</label>
      <KeyValueEditor v-model="(node as any).config.assign" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import KeyValueEditor from '@/entrypoints/popup/components/builder/components/KeyValueEditor.vue';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();
defineProps<{ node: NodeBase }>();
</script>

<style scoped></style>
