/**
 * WebRTC device-enumeration shield. Registered on demand when the toolkit's
 * "block media device enumeration" option is enabled; the IP-leak policy itself
 * is applied through chrome.privacy in the background.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  world: 'MAIN',
  registration: 'runtime',
  main() {
    try {
      const mediaDevices = navigator.mediaDevices;
      if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') return;
      Object.defineProperty(mediaDevices, 'enumerateDevices', {
        configurable: true,
        enumerable: true,
        value: () => Promise.resolve([]),
      });
    } catch {
      // Page may freeze the prototype; nothing else to do.
    }
  },
});
