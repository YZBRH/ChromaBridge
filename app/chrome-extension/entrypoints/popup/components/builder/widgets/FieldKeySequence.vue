<template>
  <div class="keys">
    <input class="form-input" :placeholder="placeholder" :value="text" @input="onInput" />
    <div class="help">{{ t('popup.field.keySequenceHelp') }}</div>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref, watchEffect } from 'vue';
import { useUiLocale } from '@/entrypoints/shared/composables';
const { t } = useUiLocale();
const props = defineProps<{ modelValue?: string; field?: any }>();
const emit = defineEmits<{ (e: 'update:modelValue', v?: string): void }>();
const text = ref<string>(props.modelValue ?? '');
const placeholder = computed(
  () => props.field?.placeholder || t('popup.field.keySequencePlaceholder'),
);
function onInput(ev: any) {
  const v = String(ev?.target?.value ?? '');
  text.value = v;
  emit('update:modelValue', v);
}
watchEffect(() => (text.value = props.modelValue ?? ''));
</script>
