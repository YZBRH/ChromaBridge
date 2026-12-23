import { initNativeHostListener } from './native-host';
import { initRecordReplayListeners } from './record-replay';
import { initElementMarkerListeners } from './element-marker';
import { initWebEditorListeners } from './web-editor';
import { initUserScripts } from './userscripts';
import { initToolkit } from './toolkit';

// Record-Replay V3 (feature flag)
import { bootstrapV3 } from './record-replay-v3/bootstrap';

/**
 * Feature flag for RR-V3
 * Set to true to enable the new Record-Replay V3 engine
 */
const ENABLE_RR_V3 = true;

/**
 * Background script entry point
 * Initializes all background services and listeners
 */
export default defineBackground(() => {
  // Open welcome page on first install
  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === 'install') {
      // Background browser profiles are provisioned by the bridge; skip
      // onboarding there so the silent instance starts on a clean blank tab.
      void chrome.storage.local.get(['browserInstanceBackground']).then((stored) => {
        if (stored?.browserInstanceBackground === true) return;
        void chrome.tabs.create({
          url: chrome.runtime.getURL('/welcome.html'),
        });
      });
    }
  });

  // Initialize core services
  initNativeHostListener();
  // Record & Replay V1/V2 listeners
  initRecordReplayListeners();

  // Record & Replay V3 (new engine)
  if (ENABLE_RR_V3) {
    bootstrapV3()
      .then((runtime) => {
        console.log(`[RR-V3] Bootstrap complete, ownerId: ${runtime.ownerId}`);
      })
      .catch((error) => {
        console.error('[RR-V3] Bootstrap failed:', error);
      });
  }

  // Element marker: context menu + CRUD listeners
  initElementMarkerListeners();
  // Web editor: toggle edit-mode overlay
  initWebEditorListeners();
  // User scripts: seed defaults, register triggers, message API
  void initUserScripts();
  // Web toolkit: network rules, UA, hooks, tech detection, proxy, WebRTC
  initToolkit();
});
