<template>
  <div>
    <SelectorEditor :node="node" :allowPick="true" />
    <div class="form-section">
      <div class="form-group" data-field="fill.value">
        <label class="form-label">{{ t('popup.property.inputValue') }}</label>
        <VarInput
          v-model="value"
          :variables="variables"
          :placeholder="t('popup.property.inputValuePlaceholder')"
        />
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import type { NodeBase } from '@/entrypoints/background/record-replay/types';
import type { VariableOption } from '@/entrypoints/popup/components/builder/model/variables';
import SelectorEditor from './SelectorEditor.vue';
import VarInput from '@/entrypoints/popup/components/builder/widgets/VarInput.vue';
import { useUiLocale } from '@/entrypoints/shared/composables';

const { t } = useUiLocale();
const props = defineProps<{ node: NodeBase; variables?: VariableOption[] }>();
const variables = computed<VariableOption[]>(() => (props.variables || []).slice());
const value = computed<string>({
  get() {
    return String((props.node as any)?.config?.value ?? '');
  },
  set(v: string) {
    if (!props.node) return;
    if (!(props.node as any).config) (props.node as any).config = {} as any;
    (props.node as any).config.value = v;
  },
});
</script>

<style scoped></style>
