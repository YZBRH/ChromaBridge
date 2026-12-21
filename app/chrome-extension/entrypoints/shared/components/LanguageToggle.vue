<script setup lang="ts">
import { computed } from 'vue';
import { useUiLocale } from '../composables/useUiLocale';

const { locale, t, toggleUiLocale } = useUiLocale();

const currentLabel = computed(() =>
  locale.value === 'en' ? t('common.languageEnglish') : t('common.languageChinese'),
);

const nextLabel = computed(() =>
  locale.value === 'en' ? t('common.languageChinese') : t('common.languageEnglish'),
);

const ariaLabel = computed(() => t('common.switchLanguageTo', { language: nextLabel.value }));

function handleToggle(): void {
  void toggleUiLocale();
}
</script>

<template>
  <button
    type="button"
    class="language-toggle"
    :title="ariaLabel"
    :aria-label="ariaLabel"
    @click="handleToggle"
  >
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a13.5 13.5 0 0 1 0 18a13.5 13.5 0 0 1 0-18z" />
    </svg>
    <span class="language-toggle-label">{{ currentLabel }}</span>
  </button>
</template>

<style scoped>
.language-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text, #211f1b);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.language-toggle:hover {
  background: var(--ac-hover-bg, #ece8df);
}

.language-toggle:focus-visible {
  outline: 2px solid var(--ac-accent, #ac4d2f);
  outline-offset: 2px;
}

.language-toggle-label {
  display: inline-block;
  /* Fixed slot wide enough for two CJK glyphs ("中文") so the button keeps
     the same width across 中文/EN and never shifts adjacent controls. */
  width: 2.25em;
  text-align: center;
  white-space: nowrap;
}

@media (max-width: 360px) {
  .language-toggle {
    padding: 0 6px;
  }
  .language-toggle-label {
    display: none;
  }
}
</style>
