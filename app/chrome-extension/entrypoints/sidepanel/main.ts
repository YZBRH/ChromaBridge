import { createApp } from 'vue';
import { NativeMessageType } from 'chromabridge-shared';
import App from './App.vue';

// Tailwind first, then custom tokens
import '../styles/tailwind.css';
// AgentChat theme tokens
import './styles/agent-chat.css';

import { preloadAgentTheme } from './composables';
import { preloadUiLocale } from '../shared/composables/useUiLocale';

/**
 * Initialize and mount the Vue app.
 * Preloads theme and UI locale before mounting to prevent flash.
 */
async function init(): Promise<void> {
  // Preload theme and locale from storage and apply them to the document
  // before Vue mounts, preventing theme/language flash.
  await Promise.all([preloadAgentTheme(), preloadUiLocale()]);

  // Trigger ensure native connection (fire-and-forget, don't block UI mounting)
  void chrome.runtime.sendMessage({ type: NativeMessageType.ENSURE_NATIVE }).catch(() => {
    // Silent failure - background will handle reconnection
  });

  // Mount Vue app
  createApp(App).mount('#app');
}

void init();
