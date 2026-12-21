/**
 * Page-level WebRTC support shield: makes RTCPeerConnection and media capture
 * entry points unavailable for feature probing. Registered on demand.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  world: 'MAIN',
  registration: 'runtime',
  main() {
    const hide = (target: any, name: string) => {
      try {
        if (!target) return;
        Object.defineProperty(target, name, {
          configurable: true,
          enumerable: true,
          value: undefined,
        });
      } catch {
        // Page may freeze the object; nothing else to do.
      }
    };
    hide(window, 'RTCPeerConnection');
    hide(window, 'webkitRTCPeerConnection');
    hide(navigator, 'mediaDevices');
    hide(navigator, 'getUserMedia');
    hide(navigator, 'webkitGetUserMedia');
  },
});
