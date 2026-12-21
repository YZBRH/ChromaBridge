/**
 * WebSocket client that replaces chrome.runtime.connectNative.
 *
 * Chrome extensions cannot listen on ports, so the local bridge listens on
 * 127.0.0.1 and the extension connects to it. This module exposes the same
 * Port-like surface used by native-host.ts, so the existing message dispatch
 * logic stays unchanged.
 *
 * The socket is not usable until the pairing handshake succeeds: the extension
 * proves knowledge of the pairing token, verifies the bridge's proof, and only
 * then flushes queued messages. A process squatting on the bridge port never
 * receives queued tool traffic.
 */
import { BRIDGE_AUTH_MESSAGE } from 'chromabridge-shared';
import {
  createClientProof,
  normalizePairToken,
  randomNonce,
  verifyServerProof,
} from './bridge-auth';

const LOG_PREFIX = '[BridgeClient]';

const OPEN_TIMEOUT_MS = 8_000;
const AUTH_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 20_000;
const MAX_QUEUED_MESSAGES = 200;

type Listener<T extends (...args: any[]) => void> = T;

class PortEvent<T extends (...args: any[]) => void> {
  private listeners: Listener<T>[] = [];

  addListener(listener: Listener<T>): void {
    if (!this.listeners.includes(listener)) {
      this.listeners.push(listener);
    }
  }

  removeListener(listener: Listener<T>): void {
    this.listeners = this.listeners.filter((item) => item !== listener);
  }

  hasListener(listener: Listener<T>): boolean {
    return this.listeners.includes(listener);
  }

  emit(...args: Parameters<T>): void {
    for (const listener of [...this.listeners]) {
      try {
        const result = (listener as any)(...args);
        if (result && typeof result.catch === 'function') {
          result.catch((error: any) => {
            console.error(`${LOG_PREFIX} Message listener failed:`, error);
          });
        }
      } catch (error) {
        console.error(`${LOG_PREFIX} Message listener failed:`, error);
      }
    }
  }
}

export interface BridgePort {
  readonly url: string;
  postMessage(message: any): void;
  disconnect(): void;
  /** Raw socket is open (may still be authenticating). */
  isOpen(): boolean;
  /** Socket is open and the pairing handshake succeeded. */
  isAuthenticated(): boolean;
  onMessage: PortEvent<(message: any) => void | Promise<void>>;
  onDisconnect: PortEvent<(port: BridgePort) => void>;
  onAuthError: PortEvent<(error: string) => void>;
}

/**
 * A chrome.runtime.Port-compatible wrapper around a WebSocket.
 */
export class WebSocketBridgePort implements BridgePort {
  public readonly url: string;
  public readonly onMessage = new PortEvent<(message: any) => void | Promise<void>>();
  public readonly onDisconnect = new PortEvent<(port: BridgePort) => void>();
  public readonly onAuthError = new PortEvent<(error: string) => void>();

  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private opened = false;
  private authenticated = false;
  private closed = false;
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private authServerNonce: string | null = null;
  private authClientNonce: string | null = null;

  constructor(port: number, token: string, host = '127.0.0.1') {
    this.url = `ws://${host}:${port}/bridge`;
    const normalizedToken = normalizePairToken(token);

    try {
      this.ws = new WebSocket(this.url);
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to create WebSocket:`, error);
      this.closed = true;
      queueMicrotask(() => this.emitDisconnect());
      return;
    }

    this.openTimer = setTimeout(() => {
      if (!this.opened) {
        console.warn(`${LOG_PREFIX} Connection timed out after ${OPEN_TIMEOUT_MS}ms`);
        this.closeSocket();
      }
    }, OPEN_TIMEOUT_MS);

    this.ws.onopen = () => {
      this.opened = true;
      if (this.openTimer) {
        clearTimeout(this.openTimer);
        this.openTimer = null;
      }
      console.debug(`${LOG_PREFIX} Connected to ${this.url}, waiting for pairing challenge`);

      // Do not flush the queue here: wait for the handshake to complete.
      this.authTimer = setTimeout(() => {
        if (!this.authenticated) {
          this.failAuth('auth_timeout');
        }
      }, AUTH_TIMEOUT_MS);
    };

    this.ws.onmessage = (event) => {
      let message: any;
      try {
        message = JSON.parse(String(event.data));
      } catch (error) {
        console.warn(`${LOG_PREFIX} Failed to parse message:`, error);
        return;
      }
      void this.handleIncoming(message, normalizedToken);
    };

    this.ws.onerror = () => {
      // The close event always follows; keep this quiet to avoid duplicate logs.
    };

    this.ws.onclose = () => {
      // Emit disconnect so the reconnect loop in native-host.ts can run.
      this.closeSocket(true);
    };
  }

  private async handleIncoming(message: any, token: string): Promise<void> {
    if (!message || typeof message !== 'object') return;

    if (message.type === BRIDGE_AUTH_MESSAGE.CHALLENGE) {
      await this.handleChallenge(message, token);
      return;
    }
    if (message.type === BRIDGE_AUTH_MESSAGE.OK) {
      await this.handleAuthOk(message, token);
      return;
    }
    if (message.type === BRIDGE_AUTH_MESSAGE.FAILED) {
      this.failAuth(String(message?.payload?.reason || 'auth_failed'));
      return;
    }

    // Never surface bridge traffic before the handshake completes.
    if (!this.authenticated) return;
    if (message.type === 'pong_to_extension') return;
    this.onMessage.emit(message);
  }

  private async handleChallenge(message: any, token: string): Promise<void> {
    if (this.authenticated || this.authServerNonce) return;
    const serverNonce = typeof message?.payload?.nonce === 'string' ? message.payload.nonce : '';
    if (!/^[0-9a-f]{16,}$/i.test(serverNonce)) {
      this.failAuth('bad_challenge');
      return;
    }
    this.authServerNonce = serverNonce;
    const clientNonce = randomNonce();
    this.authClientNonce = clientNonce;

    try {
      const proof = await createClientProof(token, serverNonce, clientNonce);
      if (this.closed || !this.authServerNonce) return;
      this.sendRaw(
        JSON.stringify({
          type: BRIDGE_AUTH_MESSAGE.RESPONSE,
          payload: { clientNonce, proof },
        }),
      );
    } catch (error: any) {
      console.warn(`${LOG_PREFIX} Failed to compute pairing proof:`, error);
      this.failAuth('crypto_error');
    }
  }

  private async handleAuthOk(message: any, token: string): Promise<void> {
    if (this.authenticated) return;
    const serverNonce = this.authServerNonce;
    const clientNonce = this.authClientNonce;
    const proof = typeof message?.payload?.proof === 'string' ? message.payload.proof : '';
    if (!serverNonce || !clientNonce) {
      this.failAuth('auth_unexpected');
      return;
    }

    const ok = await verifyServerProof(token, serverNonce, clientNonce, proof);
    if (!ok) {
      this.failAuth('invalid_server_proof');
      return;
    }
    if (this.closed) return;

    this.authenticated = true;
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    console.debug(`${LOG_PREFIX} Pairing verified for ${this.url}`);

    this.pingTimer = setInterval(() => {
      this.postMessage({ type: 'ping_from_extension' });
    }, PING_INTERVAL_MS);

    const pending = this.queue;
    this.queue = [];
    for (const queued of pending) {
      this.sendRaw(queued);
    }
  }

  private failAuth(reason: string): void {
    if (this.closed) return;
    console.warn(`${LOG_PREFIX} Pairing failed: ${reason}`);
    try {
      this.onAuthError.emit(reason);
    } catch (error) {
      console.error(`${LOG_PREFIX} Auth error listener failed:`, error);
    }
    this.closeSocket(true);
  }

  postMessage(message: any): void {
    if (this.closed) {
      console.warn(`${LOG_PREFIX} Port is closed, dropping message`, message?.type);
      return;
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(message);
    } catch (error) {
      console.error(`${LOG_PREFIX} Failed to serialize message:`, error);
      return;
    }

    if (!this.opened || !this.authenticated) {
      if (this.queue.length < MAX_QUEUED_MESSAGES) {
        this.queue.push(serialized);
      } else {
        console.warn(`${LOG_PREFIX} Send queue is full, dropping message`, message?.type);
      }
      return;
    }

    this.sendRaw(serialized);
  }

  disconnect(): void {
    this.closed = true;
    this.closeSocket(true);
  }

  isOpen(): boolean {
    return this.opened && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  isAuthenticated(): boolean {
    return this.isOpen() && this.authenticated;
  }

  private sendRaw(serialized: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(serialized);
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to send message:`, error);
    }
  }

  private closeSocket(emit = true): void {
    if (this.openTimer) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState <= WebSocket.OPEN) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    const wasClosed = this.closed;
    this.closed = true;
    this.opened = false;
    this.authenticated = false;
    this.authServerNonce = null;
    this.authClientNonce = null;
    this.queue = [];
    if (emit && !wasClosed) {
      this.emitDisconnect();
    }
  }

  private emitDisconnect(): void {
    try {
      this.onDisconnect.emit(this);
    } catch (error) {
      console.error(`${LOG_PREFIX} Disconnect listener failed:`, error);
    }
  }
}

/**
 * Create a WebSocket connection to the local bridge.
 * Returns null when the token is missing or the URL cannot be constructed.
 */
export function connectBridge(port: number, token: string): BridgePort | null {
  if (!normalizePairToken(token)) {
    console.warn(`${LOG_PREFIX} Refusing to connect: pairing token is missing`);
    return null;
  }
  try {
    return new WebSocketBridgePort(port, token);
  } catch (error) {
    console.warn(`${LOG_PREFIX} connectBridge failed:`, error);
    return null;
  }
}
