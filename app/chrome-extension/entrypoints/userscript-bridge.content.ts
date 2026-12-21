/**
 * GM bridge relay (extension world).
 *
 * Registered dynamically by the user-script engine only while a grant-using
 * script is enabled. It forwards GM traffic between each MAIN-world shim
 * (chrome.userScripts world) and the service worker, where storage, fetch with
 * @connect and tabs operations are executed.
 *
 * Security model:
 * - window.postMessage is page-observable. It carries only a non-secret
 *   bootstrap handshake: the shim asks to connect with its per-execution
 *   instanceId, and the relay answers with one end of a fresh MessageChannel
 *   plus a random per-execution challenge. No token, request, response or event
 *   payload ever crosses window.postMessage.
 * - The page can capture the transferred port. It therefore only ever sees
 *   ciphertext: after a token-bound authenticated hello, the relay generates a
 *   per-execution channel key and wraps it under the token-derived handshake
 *   key (HMAC-SHA-256). Every request, reply, event and command is protected
 *   with encrypt-then-MAC and a strict per-direction sequence number. A page
 *   cannot decrypt frames, forge them without the token/channel key, or replay
 *   captured frames.
 * - The service worker remains the authorization boundary: it re-checks the
 *   token, script enablement, @grant set, sender URL/frame match and short-lived
 *   manual-run grants.
 */
import { STORAGE_KEYS } from '@/common/constants';
import { createGmBridgeCrypto } from 'chromabridge-shared';

const gmCrypto = createGmBridgeCrypto();

interface BridgeConnect {
  __cmpUsBridgeConnect?: boolean;
  instanceId?: string;
}

interface RelayReply {
  ok?: boolean;
  value?: unknown;
  error?: string;
}

type MatchRule = [string, string];

interface MatchRuleData {
  include?: MatchRule[];
  exclude?: MatchRule[];
}

interface PendingCommand {
  resolve: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ChannelRecord {
  port: MessagePort;
  instanceId: string;
  /** Random per-execution challenge; the token-derived handshake key binds it. */
  challenge: string;
  /** Known only after the port authenticates. */
  scriptId: string;
  /** Shared bridge token learned from the authenticated port. */
  token: string;
  authenticated: boolean;
  authenticating: boolean;
  authTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
  /** Per-execution channel keys, installed after the handshake. */
  encKey: Uint8Array | null;
  macKey: Uint8Array | null;
  /** Strict per-direction sequence counters (replay/reorder protection). */
  recvSeq: number;
  sendSeq: number;
}

/** How long an unauthenticated port may live before it is closed. */
const AUTH_TIMEOUT_MS = 10_000;
/** Cap page-triggered pending channels to keep bootstrap floods cheap. */
const MAX_PENDING_CHANNELS = 32;
/** Same no-handler window the old window.postMessage relay used. */
const COMMAND_TIMEOUT_MS = 400;

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  // Injected on demand by the background (see userscripts/index.ts).
  registration: 'runtime',

  main() {
    const state = window as unknown as { __cmpUsRelayInstalled?: boolean };
    if (state.__cmpUsRelayInstalled) return;
    state.__cmpUsRelayInstalled = true;

    const clientId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

    let token = '';
    let tokenPromise: Promise<string> | null = null;

    const loadToken = (): Promise<string> => {
      if (tokenPromise) return tokenPromise;
      tokenPromise = chrome.storage.local
        .get(STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN)
        .then((stored) => {
          const value = stored[STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN];
          if (typeof value === 'string' && value) token = value;
          // The token may not be written yet on first install. Do not cache an
          // empty result: the next authentication retries the storage read.
          if (!token) tokenPromise = null;
          return token;
        })
        .catch(() => {
          // Allow a later authentication to retry the storage read.
          tokenPromise = null;
          return token;
        });
      return tokenPromise;
    };

    // Authentication waits for the relay to know the shared token; the
    // bootstrap itself never waits on storage.
    void loadToken();

    /** Drop an event when the script cannot run in this frame. */
    const matchesFrame = (rules: MatchRuleData | undefined): boolean => {
      if (!rules) return true;
      const compile = (entry: unknown): RegExp | null => {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') return null;
        try {
          return new RegExp(entry[0], typeof entry[1] === 'string' ? entry[1] : '');
        } catch {
          return null;
        }
      };
      const url = location.href;
      const include = (rules.include ?? []).map(compile).filter(Boolean) as RegExp[];
      const exclude = (rules.exclude ?? []).map(compile).filter(Boolean) as RegExp[];
      if (exclude.some((re) => re.test(url))) return false;
      if (include.length && !include.some((re) => re.test(url))) return false;
      return true;
    };

    /** Per-execution private channels. Never exposed on window. */
    const channels = new Set<ChannelRecord>();
    const pendingCommands = new Map<string, PendingCommand>();
    const commandKey = (scriptId: string, id: string, instanceId: string) =>
      `${scriptId}:${id}:${instanceId || '*'}`;

    const resolveCommand = (scriptId: string, id: string, instanceId: string): boolean => {
      const keys = instanceId
        ? [commandKey(scriptId, id, instanceId), commandKey(scriptId, id, '')]
        : [commandKey(scriptId, id, '')];
      for (const key of keys) {
        const pending = pendingCommands.get(key);
        if (!pending) continue;
        clearTimeout(pending.timer);
        pendingCommands.delete(key);
        pending.resolve(true);
        return true;
      }
      return false;
    };

    const closeChannel = (record: ChannelRecord): void => {
      if (record.authTimer) clearTimeout(record.authTimer);
      record.authTimer = null;
      channels.delete(record);
      try {
        record.port.onmessage = null;
      } catch {
        // Detached port.
      }
      try {
        record.port.onmessageerror = null;
      } catch {
        // Detached port.
      }
      try {
        record.port.close();
      } catch {
        // Already closed.
      }
    };

    /**
     * Encrypt + authenticate one relay→shim frame, then post it. Only call for
     * authenticated channels; `sendSeq` starts at 1 and never repeats, so a
     * captured frame cannot be replayed to the shim or the relay.
     */
    const sendOnChannel = (record: ChannelRecord, payload: unknown): void => {
      if (!record.authenticated || !record.encKey || !record.macKey) return;
      try {
        record.port.postMessage(
          gmCrypto.seal(record.encKey, record.macKey, 's2c', ++record.sendSeq, payload),
        );
      } catch {
        closeChannel(record);
      }
    };

    /** Authenticated channels for one script, optionally one execution. */
    const channelsFor = (scriptId: string, instanceId?: string): ChannelRecord[] =>
      [...channels].filter(
        (record) =>
          record.authenticated &&
          record.scriptId === scriptId &&
          (!instanceId || record.instanceId === instanceId),
      );

    const handleRpc = async (record: ChannelRecord, data: any): Promise<void> => {
      const requestId = Number(data.id);
      let reply: RelayReply | undefined;
      try {
        reply = await chrome.runtime.sendMessage({
          type: 'us_gm_rpc',
          token: record.token,
          scriptId: record.scriptId,
          instanceId: record.instanceId,
          op: String(data.op ?? ''),
          args: data.args,
          clientId,
        });
      } catch (error: any) {
        if (!channels.has(record)) return;
        sendOnChannel(record, {
          t: 'res',
          id: requestId,
          ok: false,
          error: String(error?.message || error),
        });
        return;
      }
      if (!channels.has(record)) return;
      sendOnChannel(record, {
        t: 'res',
        id: requestId,
        ok: reply?.ok === true,
        value: reply?.value,
        error: reply?.error || (reply ? '' : 'no response from extension'),
      });
    };

    const handlePortMessage = (record: ChannelRecord, event: MessageEvent): void => {
      const frame = event.data as any;
      if (!frame || typeof frame !== 'object') return;

      if (!record.authenticated) {
        // Pre-auth accepts exactly one sealed hello. Its MAC proves knowledge
        // of the bridge token bound to this channel's random challenge; a page
        // holding the transferred port cannot produce it.
        if (record.authenticating) return;
        record.authenticating = true;
        void (async () => {
          const expected = await loadToken();
          if (!channels.has(record)) return;
          if (!expected) {
            closeChannel(record);
            return;
          }
          let opened: any;
          let authEncKey: Uint8Array;
          let authMacKey: Uint8Array;
          try {
            const authKey = gmCrypto.deriveAuthKey(expected, record.challenge, record.instanceId);
            authEncKey = gmCrypto.deriveSubkey(authKey, 'enc');
            authMacKey = gmCrypto.deriveSubkey(authKey, 'mac');
            opened = gmCrypto.open(authEncKey, authMacKey, 'c2s', 1, frame);
          } catch {
            closeChannel(record);
            return;
          }
          if (
            !opened ||
            opened.t !== 'hello' ||
            typeof opened.scriptId !== 'string' ||
            !opened.scriptId ||
            String(opened.instanceId ?? '') !== record.instanceId
          ) {
            closeChannel(record);
            return;
          }
          // Generate the per-execution channel secret in the isolated world and
          // wrap it under the token-derived handshake key. The page sees the
          // ciphertext but can derive neither key.
          const channelKey = gmCrypto.randomBytes(32);
          record.encKey = gmCrypto.deriveSubkey(channelKey, 'enc');
          record.macKey = gmCrypto.deriveSubkey(channelKey, 'mac');
          record.recvSeq = 0;
          record.sendSeq = 0;
          record.authenticated = true;
          record.authenticating = false;
          record.scriptId = opened.scriptId;
          record.token = expected;
          if (record.authTimer) {
            clearTimeout(record.authTimer);
            record.authTimer = null;
          }
          try {
            record.port.postMessage(
              gmCrypto.seal(authEncKey, authMacKey, 's2c', 1, {
                t: 'ready',
                key: gmCrypto.b64(channelKey),
              }),
            );
          } catch {
            closeChannel(record);
          }
        })();
        return;
      }

      let data: any;
      try {
        data = gmCrypto.open(record.encKey!, record.macKey!, 'c2s', record.recvSeq + 1, frame);
      } catch {
        // Wrong key, stale/replayed sequence or tampered tag: drop the channel.
        closeChannel(record);
        return;
      }
      record.recvSeq += 1;

      if (data.t === 'req') {
        void handleRpc(record, data);
        return;
      }
      if (data.t === 'ack') {
        resolveCommand(record.scriptId, String(data.id ?? ''), record.instanceId);
      }
    };

    const createChannel = (instanceId: string): void => {
      // The shim retries the non-secret connect signal until it receives this
      // bootstrap. Keep the freshly created pending channel for a duplicate
      // retry; only replace a stale one (also allows a torn-down execution to
      // re-bootstrap).
      for (const record of [...channels]) {
        if (record.instanceId !== instanceId) continue;
        // Keep a freshly created channel for a duplicate connect retry. A
        // stale record is replaced so an execution can re-bootstrap after its
        // port was torn down.
        if (Date.now() - record.createdAt < 5000) return;
        closeChannel(record);
      }
      let pendingCount = 0;
      for (const record of channels) if (!record.authenticated) pendingCount += 1;
      if (pendingCount >= MAX_PENDING_CHANNELS) {
        // Insertion order: drop the oldest pending bootstrap.
        for (const record of channels) {
          if (!record.authenticated) {
            closeChannel(record);
            break;
          }
        }
      }

      const channel = new MessageChannel();
      const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));
      const record: ChannelRecord = {
        port: channel.port1,
        instanceId,
        challenge,
        scriptId: '',
        token: '',
        authenticated: false,
        authenticating: false,
        authTimer: null,
        createdAt: Date.now(),
        encKey: null,
        macKey: null,
        recvSeq: 0,
        sendSeq: 0,
      };
      record.port.onmessage = (event) => handlePortMessage(record, event);
      record.port.onmessageerror = () => closeChannel(record);
      record.authTimer = setTimeout(() => {
        if (!record.authenticated) closeChannel(record);
      }, AUTH_TIMEOUT_MS);
      channels.add(record);
      try {
        record.port.start();
      } catch {
        // start() is optional when onmessage is set; ignore double-start.
      }
      try {
        // Single, non-secret bootstrap message: instance id + a random
        // challenge. The transferred port is observable by the page, which is
        // why every subsequent frame is encrypted/authenticated.
        window.postMessage({ __cmpUsBridgeBootstrap: true, instanceId, challenge }, '*', [
          channel.port2,
        ]);
      } catch {
        closeChannel(record);
      }
    };

    // The only window.message accepted after the MessagePort migration is the
    // shim's non-secret reconnect signal. Legacy RPC/event/command messages are
    // deliberately ignored so page scripts cannot forge GM traffic.
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data as BridgeConnect | undefined;
      if (!data || typeof data !== 'object') return;
      if (data.__cmpUsBridgeConnect !== true) return;
      const instanceId = typeof data.instanceId === 'string' ? data.instanceId : '';
      if (!instanceId || instanceId.length > 128) return;
      createChannel(instanceId);
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message.type !== 'string') return false;
      const scriptId = typeof message.scriptId === 'string' ? message.scriptId : '';
      const instanceId = typeof message.instanceId === 'string' ? message.instanceId : '';

      if (message.type === 'us_gm_value_changed') {
        // Only deliver to frames where the script can actually run. The SW
        // already filters tabs; this protects iframes.
        if (message.skipMatch !== true && !matchesFrame(message.matchRules)) return false;
        for (const record of channelsFor(scriptId)) {
          sendOnChannel(record, {
            t: 'event',
            kind: 'value',
            scriptId,
            key: message.key,
            oldValue: message.oldValue,
            newValue: message.newValue,
            deleted: message.deleted === true,
            originInstanceId: message.originInstanceId,
            remote: message.clientId !== clientId,
          });
        }
        return false;
      }

      const eventKind =
        message.type === 'us_gm_notification_event'
          ? 'notification'
          : message.type === 'us_gm_tab_event'
            ? 'tab'
            : message.type === 'us_gm_webrequest_event'
              ? 'webrequest'
              : message.type === 'us_gm_xhr_event'
                ? 'xhr'
                : message.type === 'us_gm_download_event'
                  ? 'download'
                  : '';
      if (eventKind) {
        // Events are addressed to one execution; a port-less broadcast would
        // deliver to the wrong shim (or to a page-held port).
        if (!instanceId) return false;
        for (const record of channelsFor(scriptId, instanceId)) {
          sendOnChannel(record, {
            t: 'event',
            kind: eventKind,
            scriptId,
            instanceId,
            requestId: message.requestId,
            event: message.event,
            action: message.action,
            data: message.data,
            byUser: message.byUser,
            buttonIndex: message.buttonIndex,
          });
        }
        return false;
      }

      if (message.type !== 'us_gm_command') return false;
      if (!scriptId || !message.commandId) return false;
      const commandId = String(message.commandId);
      const targets = channelsFor(scriptId, instanceId || undefined);
      if (!targets.length) {
        sendResponse({ ok: false, error: 'no-handler' });
        return false;
      }
      const key = commandKey(scriptId, commandId, instanceId);
      const timer = setTimeout(() => {
        if (!pendingCommands.delete(key)) return;
        sendResponse({ ok: false, error: 'no-handler' });
      }, COMMAND_TIMEOUT_MS);
      pendingCommands.set(key, {
        resolve: (ok) => sendResponse(ok ? { ok: true } : { ok: false, error: 'no-handler' }),
        timer,
      });
      for (const record of targets) {
        sendOnChannel(record, {
          t: 'command',
          scriptId,
          id: commandId,
          instanceId: instanceId || undefined,
        });
      }
      return true;
    });

    const cleanup = (): void => {
      for (const record of [...channels]) closeChannel(record);
      for (const pending of pendingCommands.values()) {
        clearTimeout(pending.timer);
        pending.resolve(false);
      }
      pendingCommands.clear();
    };

    window.addEventListener('pagehide', (event) => {
      // Keep ports alive across back/forward cache restores; a real unload
      // destroys the document and the ports with it.
      if ((event as PageTransitionEvent).persisted) return;
      cleanup();
    });
  },
});
