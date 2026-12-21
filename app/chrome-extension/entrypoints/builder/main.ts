import { createApp } from 'vue';
import App from './App.vue';
import { preloadUiLocale } from '../shared/composables/useUiLocale';

// Tailwind first, then custom tokens
import '../styles/tailwind.css';

async function init(): Promise<void> {
  await preloadUiLocale();
  createApp(App).mount('#app');
}

void init();
