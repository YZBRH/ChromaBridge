/**
 * Offscreen document entry.
 *
 * The offscreen document exists for two reasons:
 * - GIF encoding (gifenc) while the service worker records frames
 * - Record-Replay V3 keepalive so long-running flows survive SW suspension
 */
import { MessageTarget } from '@/common/message-types';
import { handleGifMessage } from './gif-encoder';
import { initKeepalive } from './rr-keepalive';

initKeepalive();

chrome.runtime.onMessage.addListener(
  (
    message: { target?: string; type?: string },
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (message?.target !== MessageTarget.Offscreen) return false;
    if (handleGifMessage(message, sendResponse)) return true;
    return false;
  },
);
