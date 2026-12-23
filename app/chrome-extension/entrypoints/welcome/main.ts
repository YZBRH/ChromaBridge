import { createApp } from 'vue';
import App from './App.vue';

// Tailwind first, then shared agent theme tokens (matches popup/sidepanel)
import '../styles/tailwind.css';
import '../sidepanel/styles/agent-chat.css';
import { preloadAgentTheme } from '../sidepanel/composables/useAgentTheme';
import { preloadUiLocale } from '../shared/composables/useUiLocale';

void Promise.all([preloadAgentTheme(), preloadUiLocale()]).then(() => {
  createApp(App).mount('#app');
});
