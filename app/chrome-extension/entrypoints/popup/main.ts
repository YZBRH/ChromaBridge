import { createApp } from 'vue';
import { NativeMessageType } from 'chromabridge-shared';
import './style.css';
// Keep the AgentChat theme tokens so the popup matches the sidepanel/builder.
import '../sidepanel/styles/agent-chat.css';
import { preloadAgentTheme } from '../sidepanel/composables/useAgentTheme';
import { preloadUiLocale } from '../shared/composables/useUiLocale';
import App from './App.vue';

// Avoid a theme/language flash: preload stored preferences before mounting.
void Promise.all([preloadAgentTheme(), preloadUiLocale()]).then(() => {
  // Trigger ensure native connection (fire-and-forget, don't block UI mounting)
  void chrome.runtime.sendMessage({ type: NativeMessageType.ENSURE_NATIVE }).catch(() => {
    // Silent failure - background will handle reconnection
  });

  createApp(App).mount('#app');
});
