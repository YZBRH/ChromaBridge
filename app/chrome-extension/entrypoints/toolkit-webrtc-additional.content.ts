/**
 * Additional WebRTC object shield: hides candidate/session/data classes that
 * some fingerprinting scripts probe after RTCPeerConnection is unavailable.
 */
export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  world: 'MAIN',
  registration: 'runtime',
  main() {
    const hide = (name: string) => {
      try {
        Object.defineProperty(window, name, {
          configurable: true,
          enumerable: true,
          value: undefined,
        });
      } catch {
        // Page may freeze the object; nothing else to do.
      }
    };
    hide('RTCIceCandidate');
    hide('RTCDataChannel');
    hide('RTCConfiguration');
    hide('RTCSessionDescription');
  },
});
