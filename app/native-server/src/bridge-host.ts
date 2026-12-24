/**
 * BridgeHost - WebSocket hub that replaces the native-messaging host.
 *
 * The Chrome extension can only make outbound connections, so the connection
 * direction is inverted: this process listens on 127.0.0.1 and the extension
 * connects to it. The message protocol is identical to the legacy
 * native-messaging protocol, which keeps the extension-side dispatch logic and
 * the MCP tool forwarding untouched.
 */
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import {
  NativeMessageType,
  normalizeBrowserInstanceInfo,
  type BrowserInstanceInfo,
  type BrowserInstanceSummary,
} from 'chromabridge-shared';
import { BRIDGE_AUTH_MESSAGE, BRIDGE_AUTH_PROTOCOL_VERSION } from 'chromabridge-shared';
import {
  AUTH_TIMEOUT_MS,
  createHubProof as computeHubProof,
  createServerProof,
  generateNonce,
  isValidToken,
  normalizeToken,
  safeEqualHex,
  verifyClientProof,
} from './bridge-auth';
import { CHROME_EXTENSION_ORIGIN_PREFIX, RELEASE_EXTENSION_ID, TIMEOUTS } from './constant';
import fileHandler from './file-handler';
import {
  type BackgroundBrowserController,
  type BackgroundBrowserOptions,
  type BackgroundBrowserStartOptions,
  type BackgroundBrowserStatus,
} from './background-browser';
import { BackgroundBrowserManager } from './background-browser-manager';
import type { Server } from './server';

const LOG_PREFIX = '[BridgeHost]';

const EXTENSION_ORIGIN_PREFIX = CHROME_EXTENSION_ORIGIN_PREFIX;
const BRIDGE_PATH = '/bridge';
const HEARTBEAT_INTERVAL_MS = 30_000;

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  timeoutId: NodeJS.Timeout;
  /** Socket the request was sent to; closing it must reject only these calls. */
  socket: WebSocket;
}

interface ResolvedTarget {
  socket: WebSocket;
  background: boolean;
  /** Browser instance that actually received the request. */
  effectiveInstanceId: string;
  /** True when an omitted/default route fell back to the user/active browser. */
  fellBack: boolean;
  fallbackReason?: string;
}

const BACKGROUND_START_HINT =
  'Ensure CHROME_MCP_EXTENSION_PATH (or --extension-path) points to the unpacked extension directory ' +
  'containing manifest.json, and CHROME_MCP_BROWSER_PATH (or --browser-path) points to a ' +
  'Chromium/Chrome executable. To use the connected user browser instead, start the bridge with ' +
  '--no-background (or CHROME_MCP_BACKGROUND=0).';

export interface BridgeHostOptions {
  /** Extra `chrome-extension://<id>` origins to accept. */
  allowedExtensionIds?: string[];
  /** Development escape hatch: accept any chrome-extension:// origin. */
  allowAnyExtensionOrigin?: boolean;
  /**
   * Pairing token required from the extension. `null`/`undefined` disables the
   * handshake; the standalone entry always requires `--token` (or
   * CHROME_MCP_BRIDGE_TOKEN), so this is only for embedders and tests.
   */
  authToken?: string | null;
  /** Reject connections that do not complete the handshake within this window. */
  authTimeoutMs?: number;
}

interface ConnectionAuthState {
  authenticated: boolean;
  serverNonce: string | null;
  clientNonce: string | null;
  timer: NodeJS.Timeout | null;
}

const MAX_PENDING_AUTH_SOCKETS = 8;

/** Reject an HTTP upgrade without letting a malformed target throw out of the listener. */
function rejectUpgrade(socket: any, status: string, message: string): void {
  const response =
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain\r\n` +
    `Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`;
  try {
    socket.on('error', () => {});
    socket.end(response);
  } catch {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  }
}

export class BridgeHost {
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private associatedServer: Server | null = null;
  private configuredPort = 0;
  private allowedExtensionIds: Set<string>;
  private allowAnyExtensionOrigin: boolean;
  /** Normalized pairing token; null disables the handshake. */
  private authToken: string | null = null;
  private authTimeoutMs = AUTH_TIMEOUT_MS;

  /**
   * Handshake state is per connection so an unauthenticated newcomer can never
   * evict or de-authenticate the extension that is currently serving traffic.
   */
  private authStates = new WeakMap<WebSocket, ConnectionAuthState>();
  private pendingSockets = new Set<WebSocket>();

  /**
   * Every authenticated extension socket stays connected. The newest one is
   * "active" and receives bridge requests; older ones remain as standbys.
   * Closing a live socket whenever another profile reconnects made two Chrome
   * profiles evict each other in a ~1s loop, which the popup showed as
   * connected/disconnected flicker.
   */
  private authenticatedSockets = new Set<WebSocket>();
  private socketAliveState = new Map<WebSocket, boolean>();
  /** Windows reported by each extension instance; used to avoid routing to a windowless background Chrome. */
  private clientWindowCounts = new Map<WebSocket, number>();
  /** Full instance metadata reported by each extension profile. */
  private clientInfos = new Map<WebSocket, BrowserInstanceInfo>();
  private connectedAtMap = new Map<WebSocket, number>();
  private lastSeenAtMap = new Map<WebSocket, number>();
  /** Fallback ids for extension builds that do not report instance metadata. */
  private syntheticIds = new Map<WebSocket, string>();
  private syntheticIdCounter = 0;
  /** Silent headless browsers (one or more) used when no instanceId is given. */
  private backgroundManager: BackgroundBrowserManager | null = null;
  /** Legacy single-controller injection for tests and embedders. */
  private backgroundBrowser: BackgroundBrowserController | null = null;
  /** Most recent routing decision (also attached to object responses). */
  private lastResolvedRoute: Omit<ResolvedTarget, 'socket' | 'background'> | null = null;

  constructor(options: BridgeHostOptions = {}) {
    this.allowedExtensionIds = new Set([
      RELEASE_EXTENSION_ID,
      ...(options.allowedExtensionIds ?? []).map((id) =>
        id.startsWith(EXTENSION_ORIGIN_PREFIX) ? id.slice(EXTENSION_ORIGIN_PREFIX.length) : id,
      ),
    ]);
    this.allowAnyExtensionOrigin = options.allowAnyExtensionOrigin === true;
    this.applyAuthToken(options.authToken);
    if (options.authTimeoutMs !== undefined && options.authTimeoutMs > 0) {
      this.authTimeoutMs = options.authTimeoutMs;
    }
  }

  public setServer(serverInstance: Server): void {
    this.associatedServer = serverInstance;
  }

  /**
   * Update options after construction (the exported singleton is created
   * before CLI arguments are parsed).
   */
  public configure(options: BridgeHostOptions): void {
    for (const id of options.allowedExtensionIds ?? []) {
      this.allowedExtensionIds.add(
        id.startsWith(EXTENSION_ORIGIN_PREFIX) ? id.slice(EXTENSION_ORIGIN_PREFIX.length) : id,
      );
    }
    if (options.allowAnyExtensionOrigin === true) {
      this.allowAnyExtensionOrigin = true;
    }
    if (options.authToken !== undefined) {
      this.applyAuthToken(options.authToken);
    }
    if (options.authTimeoutMs !== undefined && options.authTimeoutMs > 0) {
      this.authTimeoutMs = options.authTimeoutMs;
    }
  }

  /** Validate and apply a pairing token; empty/invalid values are rejected. */
  private applyAuthToken(value: string | null | undefined): void {
    if (value === undefined) return;
    if (value === null) {
      this.authToken = null;
      return;
    }
    const normalized = normalizeToken(value);
    if (!isValidToken(normalized)) {
      throw new Error('Invalid pairing token: expected at least 32 hex characters.');
    }
    this.authToken = normalized;
  }

  public isAuthEnabled(): boolean {
    return this.authToken !== null;
  }

  /** Prove to another bridge process that this hub knows the pairing token. */
  public createHubProof(nonce: string): string | null {
    if (!this.authToken) return null;
    return computeHubProof(this.authToken, nonce);
  }

  /** Constant-time check used by the HTTP MCP routes. */
  public verifyToken(raw: string | null | undefined): boolean {
    if (this.authToken === null) return true;
    if (typeof raw !== 'string') return false;
    return safeEqualHex(this.authToken, normalizeToken(raw));
  }

  public isExtensionConnected(): boolean {
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (this.authToken === null) return true;
      if (this.authStates.get(ws)?.authenticated === true) return true;
    }
    return false;
  }

  /**
   * Attach the WebSocket server to an existing HTTP server.
   */
  public attach(httpServer: HttpServer, port: number): void {
    if (this.wss) return;
    this.configuredPort = port;

    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    httpServer.on('upgrade', (request: IncomingMessage, socket, head) => {
      let url: URL;
      try {
        url = new URL(request.url || '/', 'http://127.0.0.1');
      } catch {
        console.warn(
          `${LOG_PREFIX} Rejected malformed WebSocket upgrade target: ${String(request.url)}`,
        );
        rejectUpgrade(socket, '400 Bad Request', 'malformed request target');
        return;
      }
      if (url.pathname !== BRIDGE_PATH) {
        socket.destroy();
        return;
      }
      if (!this.isOriginAllowed(request.headers.origin)) {
        console.warn(
          `${LOG_PREFIX} Rejected WebSocket upgrade from origin: ${request.headers.origin ?? '<none>'}`,
        );
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      try {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } catch (error: any) {
        console.warn(`${LOG_PREFIX} Failed to upgrade WebSocket:`, error?.message || error);
        try {
          socket.destroy();
        } catch {
          // ignore
        }
      }
    });

    wss.on('connection', (ws, request) => this.handleConnection(ws, request));
    this.startHeartbeat();

    console.log(
      `${LOG_PREFIX} Listening for the extension at ws://127.0.0.1:${port}${BRIDGE_PATH}`,
    );
  }

  private isOriginAllowed(origin: string | undefined): boolean {
    if (!origin) return false;
    if (!origin.startsWith(EXTENSION_ORIGIN_PREFIX)) return false;
    if (this.allowAnyExtensionOrigin) return true;
    const id = origin.slice(EXTENSION_ORIGIN_PREFIX.length);
    return this.allowedExtensionIds.has(id);
  }

  private handleConnection(ws: WebSocket, request: IncomingMessage): void {
    const state = this.getAuthState(ws);

    ws.on('pong', () => {
      if (this.authenticatedSockets.has(ws)) {
        this.socketAliveState.set(ws, true);
        this.lastSeenAtMap.set(ws, Date.now());
      }
    });

    ws.on('message', (raw) => {
      let message: any;
      try {
        message = JSON.parse(String(raw));
      } catch (error: any) {
        // Pending handshakes are not promoted yet, so they get no error frame.
        if (this.authenticatedSockets.has(ws)) {
          this.sendError(`Failed to parse message: ${error?.message || String(error)}`, ws);
        }
        return;
      }
      void this.handleMessage(ws, message);
    });

    ws.on('close', () => {
      const socketState = this.authStates.get(ws);
      if (socketState?.timer) {
        clearTimeout(socketState.timer);
        socketState.timer = null;
      }
      this.authStates.delete(ws);
      this.pendingSockets.delete(ws);
      this.authenticatedSockets.delete(ws);
      this.socketAliveState.delete(ws);
      this.clientWindowCounts.delete(ws);
      this.clientInfos.delete(ws);
      this.connectedAtMap.delete(ws);
      this.lastSeenAtMap.delete(ws);
      this.syntheticIds.delete(ws);
      // A standby may have been serving an explicit request; do not leave that
      // caller waiting for the full request timeout when its socket closes.
      this.rejectPendingForSocket(
        ws,
        'Chrome extension disconnected while waiting for a response.',
      );

      if (this.socket === ws) {
        // Promote a still-open standby instead of declaring the extension
        // disconnected; only report a loss when no authenticated socket remains.
        const fallback = this.pickActiveSocket();
        this.socket = fallback;
        if (fallback) {
          this.socketAliveState.set(fallback, true);
          console.log(`${LOG_PREFIX} Active extension connection closed; switched to a standby`);
        } else {
          this.rejectAllPending('Chrome extension disconnected.');
          console.warn(`${LOG_PREFIX} Extension disconnected`);
        }
      }
    });

    ws.on('error', (error) => {
      console.warn(`${LOG_PREFIX} WebSocket error:`, error?.message || error);
    });

    if (this.authToken !== null) {
      this.pendingSockets.add(ws);
      this.limitPendingSockets();
      console.log(
        `${LOG_PREFIX} Extension connection awaiting pairing ` +
          `(origin=${request.headers.origin ?? 'unknown'})`,
      );
      this.beginAuth(ws);
      return;
    }

    console.warn(
      `${LOG_PREFIX} Authentication is DISABLED; accepting the extension without a pairing token.`,
    );
    state.authenticated = true;
    this.promote(ws, request);
  }

  private getAuthState(ws: WebSocket): ConnectionAuthState {
    let state = this.authStates.get(ws);
    if (!state) {
      state = { authenticated: false, serverNonce: null, clientNonce: null, timer: null };
      this.authStates.set(ws, state);
    }
    return state;
  }

  /** Bound the number of half-open handshakes so a local process cannot exhaust resources. */
  private limitPendingSockets(): void {
    while (this.pendingSockets.size > MAX_PENDING_AUTH_SOCKETS) {
      const oldest = this.pendingSockets.values().next().value as WebSocket | undefined;
      if (!oldest) return;
      this.pendingSockets.delete(oldest);
      try {
        oldest.close(1008, 'too many pending connections');
      } catch {
        // ignore
      }
    }
  }

  /** Send the challenge and arm the handshake timeout. */
  private beginAuth(ws: WebSocket): void {
    const state = this.getAuthState(ws);
    state.serverNonce = generateNonce();
    state.clientNonce = null;
    state.authenticated = false;

    this.sendTo(ws, {
      type: BRIDGE_AUTH_MESSAGE.CHALLENGE,
      payload: { v: BRIDGE_AUTH_PROTOCOL_VERSION, nonce: state.serverNonce },
    });

    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      if (state.authenticated) return;
      console.warn(
        `${LOG_PREFIX} Connection did not complete pairing within ${this.authTimeoutMs}ms`,
      );
      this.failAuth(ws, 'auth_timeout');
    }, this.authTimeoutMs);
    state.timer.unref?.();
  }

  private handleAuthResponse(ws: WebSocket, message: any): void {
    if (this.authToken === null) return;
    const state = this.getAuthState(ws);
    if (state.authenticated) return;
    if (!state.serverNonce) {
      this.failAuth(ws, 'no_challenge');
      return;
    }

    const clientNonce =
      typeof message?.payload?.clientNonce === 'string' ? message.payload.clientNonce : '';
    const proof = typeof message?.payload?.proof === 'string' ? message.payload.proof : '';

    if (!verifyClientProof(this.authToken, state.serverNonce, clientNonce, proof)) {
      this.failAuth(ws, 'invalid_proof');
      return;
    }

    state.clientNonce = clientNonce;
    state.authenticated = true;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    this.pendingSockets.delete(ws);

    this.sendTo(ws, {
      type: BRIDGE_AUTH_MESSAGE.OK,
      payload: { proof: createServerProof(this.authToken, state.serverNonce, clientNonce) },
    });
    console.log(`${LOG_PREFIX} Extension authenticated`);
    this.promote(ws);
  }

  private failAuth(ws: WebSocket, reason: string): void {
    const state = this.authStates.get(ws);
    if (state?.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    this.pendingSockets.delete(ws);
    console.warn(`${LOG_PREFIX} Extension pairing failed: ${reason}`);
    this.sendTo(ws, {
      type: BRIDGE_AUTH_MESSAGE.FAILED,
      payload: { reason },
    });
    try {
      ws.close(1008, `pairing failed: ${reason}`);
    } catch {
      // ignore
    }
  }

  /**
   * Make an authenticated socket the active connection. Previous authenticated
   * sockets are kept as standbys (not closed) so an additional Chrome profile
   * cannot kick the current connection and start a reconnect loop.
   */
  private promote(ws: WebSocket, request?: IncomingMessage): void {
    const previous = this.socket;
    const now = Date.now();
    this.authenticatedSockets.add(ws);
    this.socketAliveState.set(ws, true);
    this.connectedAtMap.set(ws, now);
    this.lastSeenAtMap.set(ws, now);
    this.socket = ws;

    if (previous && previous !== ws) {
      const openStandbys = [...this.authenticatedSockets].filter(
        (s) => s !== ws && s.readyState === WebSocket.OPEN,
      ).length;
      if (openStandbys > 0) {
        console.log(
          `${LOG_PREFIX} New extension connection is now active; ` +
            `${openStandbys} previous connection(s) kept as standby`,
        );
      }
    }

    this.announceServerStarted(request);
  }

  /** Prefer the most recently authenticated socket that has at least one browser window. */
  private pickActiveSocket(): WebSocket | null {
    let candidate: WebSocket | null = null;
    let candidateWindows = Number.NEGATIVE_INFINITY;
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const windows = this.clientWindowCounts.get(ws) ?? -1;
      if (windows >= candidateWindows) {
        candidate = ws;
        candidateWindows = windows;
      }
    }
    return candidate;
  }

  /** The same profile reconnected: keep the newest socket and close the stale one. */
  private supersedeSameInstance(ws: WebSocket, instanceId: string): void {
    for (const [other, info] of this.clientInfos) {
      if (other === ws || info.instanceId !== instanceId) continue;
      if (other.readyState !== WebSocket.OPEN) continue;
      console.log(`${LOG_PREFIX} Closing stale connection for instance ${instanceId}`);
      try {
        other.close(1000, 'superseded by a newer connection from the same instance');
      } catch {
        // ignore
      }
    }
  }

  private instanceIdForSocket(ws: WebSocket): string {
    const info = this.clientInfos.get(ws);
    if (info) return info.instanceId;
    let synthetic = this.syntheticIds.get(ws);
    if (!synthetic) {
      synthetic = `legacy-${++this.syntheticIdCounter}`;
      this.syntheticIds.set(ws, synthetic);
    }
    return synthetic;
  }

  private findSocketByInstanceId(instanceId: string): WebSocket | null {
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (this.instanceIdForSocket(ws) === instanceId) return ws;
    }
    return null;
  }

  /**
   * Newest connected instance marked as a silent background browser. With an
   * id, only that exact managed instance matches; without one, the most
   * recently connected background socket wins.
   */
  private findBackgroundSocket(id?: string): WebSocket | null {
    let candidate: WebSocket | null = null;
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const info = this.clientInfos.get(ws);
      if (info?.background !== true) continue;
      if (id && info.instanceId !== id) continue;
      candidate = ws;
    }
    return candidate;
  }

  /** Newest connected user (non-background) instance, or null. */
  private findUserSocket(): WebSocket | null {
    if (
      this.socket &&
      this.socket.readyState === WebSocket.OPEN &&
      this.clientInfos.get(this.socket)?.background !== true
    ) {
      return this.socket;
    }
    let candidate: WebSocket | null = null;
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (this.clientInfos.get(ws)?.background === true) continue;
      candidate = ws;
    }
    // Never fall back to this.socket here: if it is a background instance,
    // instanceId:"user" would silently drive the silent browser.
    return candidate;
  }

  public configureBackgroundBrowser(
    options: Omit<BackgroundBrowserOptions, 'hasBackgroundInstance'>,
    managerOptions: {
      createController?: (options: BackgroundBrowserOptions) => BackgroundBrowserController;
    } = {},
  ): void {
    void this.backgroundManager?.disposeAll();
    this.backgroundBrowser?.dispose();
    this.backgroundBrowser = null;
    // Managers always own per-instance profiles. The single-instance legacy
    // profile flags are still honored: map them to explicit retained paths that
    // managed controllers use for a single-instance start and never delete.
    const {
      instanceId: _instanceId,
      retainProfile: _retainProfile,
      profileDir: legacyProfileDir,
      regularProfileDir: legacyRegularProfileDir,
      ...base
    } = options;
    this.backgroundManager = new BackgroundBrowserManager({
      ...base,
      legacyProfileDir,
      legacyRegularProfileDir,
      ...(managerOptions.createController
        ? { createController: managerOptions.createController }
        : {}),
      hasBackgroundInstance: (instanceId?: string) => !!this.findBackgroundSocket(instanceId),
    });
  }

  /** Inject a single legacy controller (tests / embedders). */
  public setBackgroundBrowserController(controller: BackgroundBrowserController | null): void {
    void this.backgroundManager?.disposeAll();
    this.backgroundManager = null;
    this.backgroundBrowser?.dispose();
    this.backgroundBrowser = controller;
  }

  public hasBackgroundBrowser(): boolean {
    return (this.backgroundManager?.enabled ?? this.backgroundBrowser?.enabled) === true;
  }

  /** Legacy default status: the most recently used running managed instance. */
  public backgroundBrowserStatus(): BackgroundBrowserStatus | null {
    if (this.backgroundManager) return this.backgroundManager.status();
    return this.backgroundBrowser?.status() ?? null;
  }

  /** Status of every live (and retained stopped) managed instance. */
  public backgroundBrowserStatuses(): BackgroundBrowserStatus[] {
    if (this.backgroundManager) return this.backgroundManager.statuses();
    const status = this.backgroundBrowser?.status();
    return status ? [status] : [];
  }

  /** Ensure one default instance is running; returns its status. */
  private async ensureBackgroundStatus(
    options: BackgroundBrowserStartOptions = {},
  ): Promise<BackgroundBrowserStatus> {
    if (this.backgroundManager) {
      if (!this.backgroundManager.enabled) {
        throw new Error(
          'Background browser is disabled. Start the bridge without --no-background (or set CHROME_MCP_BACKGROUND=1).',
        );
      }
      return this.backgroundManager.ensureOne(options);
    }
    if (!this.backgroundBrowser) {
      throw new Error('Background browser is not configured on this bridge.');
    }
    if (!this.backgroundBrowser.enabled) {
      throw new Error(
        'Background browser is disabled. Start the bridge without --no-background (or set CHROME_MCP_BACKGROUND=1).',
      );
    }
    const ok = await this.backgroundBrowser.ensureStarted(true, options);
    if (!ok) {
      const status = this.backgroundBrowser.status();
      throw new Error(`Background browser could not start: ${status.lastError || 'unknown error'}`);
    }
    return this.backgroundBrowser.status();
  }

  /** Ensure one default instance is running. */
  public async ensureBackgroundBrowser(
    options: BackgroundBrowserStartOptions = {},
  ): Promise<boolean> {
    await this.ensureBackgroundStatus(options);
    return true;
  }

  /** Start `count` fresh isolated instances and return their statuses. */
  public async startBackgroundBrowsers(
    count = 1,
    options: BackgroundBrowserStartOptions = {},
  ): Promise<BackgroundBrowserStatus[]> {
    if (this.backgroundManager) {
      return this.backgroundManager.startMany(count, options);
    }
    if (!this.backgroundBrowser) {
      throw new Error('Background browser is not configured on this bridge.');
    }
    if (count !== 1) {
      throw new Error(
        'Starting multiple instances requires the managed background browser; this bridge has a single legacy controller.',
      );
    }
    await this.ensureBackgroundStatus(options);
    return [this.backgroundBrowser.status()];
  }

  /**
   * Stop managed instances: `all` stops every one, `id` stops that instance,
   * and neither stops the default instance.
   */
  public async stopBackgroundBrowsers(options: { id?: string; all?: boolean } = {}): Promise<void> {
    if (this.backgroundManager) {
      if (options.all) await this.backgroundManager.stopAll('manual');
      else await this.backgroundManager.stop(options.id, 'manual');
      return;
    }
    await this.backgroundBrowser?.stop('manual');
  }

  public async stopBackgroundBrowser(id?: string): Promise<void> {
    if (this.backgroundManager) {
      await this.backgroundManager.stop(id, 'manual');
      return;
    }
    await this.backgroundBrowser?.stop('manual');
  }

  /** Kill every background browser process immediately (used on bridge shutdown). */
  public async disposeBackgroundBrowser(): Promise<void> {
    const manager = this.backgroundManager;
    this.backgroundManager = null;
    try {
      await manager?.disposeAll();
    } catch {
      // ignore
    }
    try {
      this.backgroundBrowser?.dispose();
    } catch {
      // ignore
    }
    this.backgroundBrowser = null;
  }

  /** Most recent resolved route, for callers that need to know which browser ran. */
  public getLastResolvedRoute(): Omit<ResolvedTarget, 'socket' | 'background'> | null {
    return this.lastResolvedRoute ? { ...this.lastResolvedRoute } : null;
  }

  private backgroundPolicy(): 'enabled' | 'disabled' | 'unconfigured' {
    const controller = this.backgroundManager ?? this.backgroundBrowser;
    if (!controller) return 'unconfigured';
    return controller.enabled ? 'enabled' : 'disabled';
  }

  /** True while an explicit instance is stopping (its socket may still be open). */
  private isInstanceStopping(id: string): boolean {
    if (this.backgroundManager?.isStopping(id)) return true;
    const legacyStatus = this.backgroundBrowser?.status();
    if (legacyStatus?.stopping) {
      const socket = this.findSocketByInstanceId(id);
      if (socket && this.clientInfos.get(socket)?.background === true) return true;
      if (legacyStatus.instanceId === id) return true;
    }
    return false;
  }

  /** True when the background browser has no usable instance and one is stopping. */
  private backgroundStoppingOnly(): boolean {
    if (this.backgroundManager) {
      if (!this.backgroundManager.isStopping()) return false;
      return !this.backgroundManager
        .statuses()
        .some((status) => !status.stopping && (status.running || status.starting));
    }
    return this.backgroundBrowser?.status().stopping === true;
  }

  private resolveFallbackTarget(fallbackReason: string): ResolvedTarget {
    const ws = this.findUserSocket() ?? this.pickActiveSocket();
    if (!ws) {
      const detail =
        fallbackReason === 'background-disabled'
          ? ' Background browsing is disabled (--no-background / CHROME_MCP_BACKGROUND=0) and no ' +
            'connected user browser instance is available.'
          : fallbackReason === 'background-launch-disabled'
            ? ' Background browser launch is disabled for this request and no connected browser ' +
              'instance is available.'
            : '';
      throw new Error(
        'Chrome extension is not connected. Make sure the extension is enabled and the browser is running.' +
          detail,
      );
    }
    return {
      socket: ws,
      background: this.clientInfos.get(ws)?.background === true,
      effectiveInstanceId: this.instanceIdForSocket(ws),
      fellBack: true,
      fallbackReason,
    };
  }

  /**
   * Resolve the socket a tool call should go to.
   * - explicit `background` -> silent headless browser (starts it on demand)
   * - explicit `user` / `active` -> newest user (non-background) instance
   * - explicit instanceId -> that instance
   * - omitted -> background browser; fails closed when background browsing is
   *   enabled but cannot start, and only falls back to the user/active socket
   *   when background browsing was explicitly disabled (`--no-background`).
   */
  private async resolveTarget(
    requested?: string,
    allowBackgroundLaunch = true,
  ): Promise<ResolvedTarget> {
    const id = typeof requested === 'string' ? requested.trim() : '';
    if (id === 'background') {
      if (this.backgroundStoppingOnly()) {
        throw new Error(
          'Background browser is stopping; wait for it to exit or start another instance.',
        );
      }
      const status = await this.ensureBackgroundStatus();
      if (this.backgroundManager?.isStopping(status.instanceId)) {
        throw new Error(
          `Background browser instance ${status.instanceId} is stopping; wait for it to exit or start another instance.`,
        );
      }
      // Match the exact instance that was just ensured so N managed instances
      // cannot satisfy each other.
      const ws = this.findBackgroundSocket(status.instanceId);
      if (!ws) {
        throw new Error(
          `Background browser is enabled but not connected. ${BACKGROUND_START_HINT}`,
        );
      }
      if (this.backgroundManager) this.backgroundManager.markUsed(status.instanceId);
      else this.backgroundBrowser?.markUsed();
      return {
        socket: ws,
        background: true,
        effectiveInstanceId: status.instanceId || this.instanceIdForSocket(ws),
        fellBack: false,
      };
    }
    if (id === 'user' || id === 'active') {
      const ws = this.findUserSocket();
      if (!ws)
        throw new Error(
          'No user browser instance is connected. Use chrome_list_instances to inspect instances.',
        );
      return {
        socket: ws,
        background: false,
        effectiveInstanceId: this.instanceIdForSocket(ws),
        fellBack: false,
      };
    }
    if (id) {
      if (this.isInstanceStopping(id)) {
        throw new Error(
          `Background browser instance ${id} is stopping; wait for it to exit or start another instance.`,
        );
      }
      const ws = this.findSocketByInstanceId(id);
      if (!ws) {
        const ids = this.listInstances().map((i) => i.instanceId);
        throw new Error(
          `Browser instance ${id} is not connected. ` +
            `Connected instances: ${ids.length ? ids.join(', ') : '(none)'}. ` +
            'Use chrome_list_instances to inspect them.',
        );
      }
      const background = this.clientInfos.get(ws)?.background === true;
      if (background) {
        if (this.backgroundManager) {
          if (this.backgroundManager.findByInstanceId(id)) this.backgroundManager.markUsed(id);
          else this.backgroundManager.markUsed();
        } else {
          this.backgroundBrowser?.markUsed();
        }
      }
      return {
        socket: ws,
        background,
        effectiveInstanceId: id,
        fellBack: false,
      };
    }

    // Diagnostics may explicitly forbid launching the background browser
    // (tools/list probes); they route to a connected browser without starting one.
    if (!allowBackgroundLaunch) {
      return this.resolveFallbackTarget('background-launch-disabled');
    }

    const policy = this.backgroundPolicy();
    if (policy === 'disabled') {
      return this.resolveFallbackTarget('background-disabled');
    }
    if (policy === 'unconfigured') {
      throw new Error(
        'Default routing requires the background browser, but it is not configured on this bridge. ' +
          'Configure the background browser, or start the bridge with --no-background ' +
          '(or CHROME_MCP_BACKGROUND=0) to explicitly use the connected user browser.',
      );
    }

    if (this.backgroundStoppingOnly()) {
      throw new Error(
        'Background browser is stopping; wait for it to exit or start another instance.',
      );
    }

    let status: BackgroundBrowserStatus | null = null;
    try {
      status = await this.ensureBackgroundStatus();
    } catch (error: any) {
      throw new Error(
        `Background browser is enabled but could not start: ${error?.message || error}. ` +
          BACKGROUND_START_HINT,
      );
    }
    if (status && this.backgroundManager?.isStopping(status.instanceId)) {
      throw new Error(
        `Background browser instance ${status.instanceId} is stopping; wait for it to exit or start another instance.`,
      );
    }
    const ws = status ? this.findBackgroundSocket(status.instanceId) : null;
    if (!ws) {
      throw new Error(
        'Background browser is enabled but its extension connection is not ready. ' +
          BACKGROUND_START_HINT,
      );
    }
    if (status && this.backgroundManager && status.instanceId) {
      this.backgroundManager.markUsed(status.instanceId);
    } else {
      this.backgroundBrowser?.markUsed();
    }
    return {
      socket: ws,
      background: true,
      effectiveInstanceId: status?.instanceId || this.instanceIdForSocket(ws),
      fellBack: false,
    };
  }

  /** Connected browser profiles with browser/OS info and live window/tab state. */
  public listInstances(): BrowserInstanceSummary[] {
    const summaries: BrowserInstanceSummary[] = [];
    for (const ws of this.authenticatedSockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const instanceId = this.instanceIdForSocket(ws);
      const info = this.clientInfos.get(ws);
      const base: BrowserInstanceInfo = info ?? {
        instanceId,
        alias: '',
        extensionVersion: '',
        browserName: 'Chrome',
        browserVersion: '',
        userAgent: '',
        platform: '',
        os: '',
        arch: '',
        language: '',
        languages: [],
        incognito: false,
        background: false,
        windowCount: this.clientWindowCounts.get(ws) ?? 0,
        focusedWindowId: null,
        tabCount: 0,
        activeTab: null,
        reportedAt: 0,
      };
      summaries.push({
        ...base,
        instanceId,
        active: ws === this.socket,
        connected: true,
        connectedAt: this.connectedAtMap.get(ws) ?? 0,
        lastSeenAt: this.lastSeenAtMap.get(ws) ?? 0,
      });
    }
    summaries.sort((a, b) => Number(b.active) - Number(a.active) || b.connectedAt - a.connectedAt);
    return summaries;
  }

  private announceServerStarted(request?: IncomingMessage): void {
    if (request) {
      console.log(
        `${LOG_PREFIX} Extension connected (origin=${request.headers.origin ?? 'unknown'})`,
      );
    }
    // Tell the extension the HTTP MCP server is available.
    this.sendMessage({
      type: NativeMessageType.SERVER_STARTED,
      payload: { port: this.configuredPort },
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const ws of [...this.authenticatedSockets]) {
        if (ws.readyState !== WebSocket.OPEN) {
          this.authenticatedSockets.delete(ws);
          this.socketAliveState.delete(ws);
          continue;
        }
        if (this.socketAliveState.get(ws) === false) {
          console.warn(`${LOG_PREFIX} Heartbeat lost, closing connection`);
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        this.socketAliveState.set(ws, false);
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  private async handleMessage(ws: WebSocket, message: any): Promise<void> {
    if (!message || typeof message !== 'object') {
      if (this.authenticatedSockets.has(ws)) this.sendError('Invalid message format', ws);
      return;
    }

    const state = this.getAuthState(ws);

    // Nothing except the pairing response is accepted before authentication.
    if (this.authToken !== null && !state.authenticated) {
      if (message.type === BRIDGE_AUTH_MESSAGE.RESPONSE) {
        this.handleAuthResponse(ws, message);
      } else {
        this.failAuth(ws, 'auth_required');
      }
      return;
    }

    // Every authenticated socket may report responses; only the active one
    // receives new requests. Standbys stay connected so adding a second Chrome
    // profile does not evict the first one.
    if (!this.authenticatedSockets.has(ws)) return;
    this.lastSeenAtMap.set(ws, Date.now());
    if (message.type === BRIDGE_AUTH_MESSAGE.RESPONSE) return;

    // Responses to bridge requests
    if (message.responseToRequestId) {
      const pending = this.pendingRequests.get(message.responseToRequestId);
      if (!pending) return;
      clearTimeout(pending.timeoutId);
      this.pendingRequests.delete(message.responseToRequestId);
      if (message.error) {
        pending.reject(new Error(message.error));
      } else {
        pending.resolve(message.payload);
      }
      return;
    }

    try {
      switch (message.type) {
        case NativeMessageType.START:
          // The HTTP server is already running; the extension just needs the port.
          this.sendTo(ws, {
            type: NativeMessageType.SERVER_STARTED,
            payload: { port: message.payload?.port ?? this.configuredPort },
          });
          break;
        case NativeMessageType.STOP:
          this.sendTo(ws, { type: NativeMessageType.SERVER_STOPPED });
          break;
        case 'ping_from_extension':
          this.sendTo(ws, { type: 'pong_to_extension' });
          break;
        case 'client_info': {
          const info = normalizeBrowserInstanceInfo(message.payload);
          if (!info) break;
          this.clientInfos.set(ws, info);
          this.clientWindowCounts.set(ws, info.windowCount);
          this.lastSeenAtMap.set(ws, Date.now());
          this.supersedeSameInstance(ws, info.instanceId);
          // Another instance with windows should take over from a windowless
          // background Chrome (re-evaluate on every update, in either order).
          const preferred = this.pickActiveSocket();
          if (preferred && preferred !== this.socket) {
            this.socket = preferred;
            console.log(`${LOG_PREFIX} Switched active extension connection by window count`);
          }
          break;
        }
        case 'file_operation':
          await this.handleFileOperation(ws, message);
          break;
        default:
          this.sendError(`Unknown message type: ${message.type || 'no type'}`, ws);
      }
    } catch (error: any) {
      this.sendError(`Failed to handle directive message: ${error?.message || String(error)}`, ws);
    }
  }

  private async handleFileOperation(ws: WebSocket, message: any): Promise<void> {
    try {
      const result = await fileHandler.handleFileRequest(message.payload);
      if (message.requestId) {
        // Reply to the socket that asked; another extension profile must never
        // receive this profile's file_operation_response.
        this.sendTo(ws, {
          type: 'file_operation_response',
          responseToRequestId: message.requestId,
          payload: result,
        });
      } else {
        // Legacy untargeted form has no requester; preserve broadcast behavior.
        this.sendMessage({ type: 'file_operation_result', payload: result });
      }
    } catch (error: any) {
      const errorMessage = error?.message || 'Unknown error during file operation';
      if (message.requestId) {
        this.sendTo(ws, {
          type: 'file_operation_response',
          responseToRequestId: message.requestId,
          error: errorMessage,
        });
      } else {
        this.sendError(`File operation failed: ${errorMessage}`);
      }
    }
  }

  /**
   * Send a request to the Chrome extension and wait for its response.
   *
   * Routing:
   * - `instanceId` = "background" -> silent headless browser (started on demand)
   * - `instanceId` = "user" / "active" -> newest user (non-background) instance
   * - a real instanceId -> that browser profile
   * - omitted -> background browser if available, otherwise the active instance
   */
  public async sendRequestToExtensionAndWait(
    messagePayload: any,
    messageType: string = 'request_data',
    timeoutMs: number = TIMEOUTS.DEFAULT_REQUEST_TIMEOUT,
    options: { instanceId?: string; allowBackgroundLaunch?: boolean } = {},
  ): Promise<any> {
    const target = await this.resolveTarget(
      options.instanceId,
      options.allowBackgroundLaunch !== false,
    );
    this.lastResolvedRoute = {
      effectiveInstanceId: target.effectiveInstanceId,
      fellBack: target.fellBack,
      ...(target.fallbackReason ? { fallbackReason: target.fallbackReason } : {}),
    };
    if (target.socket.readyState !== WebSocket.OPEN) {
      throw new Error(
        `Chrome extension disconnected before request could be sent (effectiveInstanceId=${target.effectiveInstanceId}, fellBack=${target.fellBack}).`,
      );
    }
    const routing = this.lastResolvedRoute;
    return new Promise((resolve, reject) => {
      const requestId = uuidv4();
      const timeoutId = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        const toolName =
          typeof messagePayload?.name === 'string' && messagePayload.name.trim()
            ? messagePayload.name.trim()
            : null;
        const action =
          typeof messagePayload?.args?.action === 'string' && messagePayload.args.action.trim()
            ? messagePayload.args.action.trim()
            : null;
        reject(
          new Error(
            `Request timed out after ${timeoutMs}ms ` +
              `(stage=awaiting_extension_response, type=${messageType}` +
              `${toolName ? `, tool=${toolName}` : ''}` +
              `${action ? `, action=${action}` : ''}, ` +
              `effectiveInstanceId=${routing.effectiveInstanceId}, fellBack=${routing.fellBack})`,
          ),
        );
      }, timeoutMs);

      this.pendingRequests.set(requestId, {
        resolve: (value) => resolve(this.attachRouting(value, routing)),
        reject,
        timeoutId,
        socket: target.socket,
      });
      this.sendTo(target.socket, { type: messageType, payload: messagePayload, requestId });
    });
  }

  /** Attach the effective route to object responses so callers know which browser ran. */
  private attachRouting<T>(payload: T, routing: Omit<ResolvedTarget, 'socket' | 'background'>): T {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
    const proto = Object.getPrototypeOf(payload);
    if (proto !== Object.prototype && proto !== null) return payload;
    return { ...(payload as Record<string, unknown>), ...routing } as T;
  }

  /**
   * Send a raw message to the connected extension.
   */
  public sendMessage(message: any): void {
    let ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      ws = this.pickActiveSocket();
      this.socket = ws;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      console.warn(`${LOG_PREFIX} Cannot send message: extension is not connected`);
      return;
    }
    try {
      ws.send(JSON.stringify(message));
    } catch (error: any) {
      console.warn(`${LOG_PREFIX} Failed to send message:`, error?.message || error);
    }
  }

  /** Send a frame to a specific socket (used before authentication). */
  private sendTo(ws: WebSocket, message: any): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch (error: any) {
      console.warn(`${LOG_PREFIX} Failed to send message:`, error?.message || error);
    }
  }

  private sendError(errorMessage: string, target?: WebSocket): void {
    const message = {
      type: NativeMessageType.ERROR_FROM_NATIVE_HOST,
      payload: { message: errorMessage },
    };
    if (target) {
      this.sendTo(target, message);
      return;
    }
    this.sendMessage(message);
  }

  /** Reject pending requests sent to a socket that has just closed. */
  private rejectPendingForSocket(ws: WebSocket, reason: string): void {
    for (const [requestId, pending] of [...this.pendingRequests]) {
      if (pending.socket !== ws) continue;
      clearTimeout(pending.timeoutId);
      this.pendingRequests.delete(requestId);
      pending.reject(new Error(reason));
    }
  }

  private rejectAllPending(reason: string): void {
    this.pendingRequests.forEach((pending) => {
      clearTimeout(pending.timeoutId);
      pending.reject(new Error(reason));
    });
    this.pendingRequests.clear();
  }

  public async shutdown(): Promise<void> {
    await this.disposeBackgroundBrowser();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.rejectAllPending('Bridge host is shutting down.');

    for (const ws of this.pendingSockets) {
      const state = this.authStates.get(ws);
      if (state?.timer) clearTimeout(state.timer);
      try {
        ws.close(1001, 'bridge shutting down');
      } catch {
        // ignore
      }
    }
    this.pendingSockets.clear();

    for (const ws of [...this.authenticatedSockets]) {
      const state = this.authStates.get(ws);
      if (state?.timer) clearTimeout(state.timer);
      try {
        ws.close(1001, 'bridge shutting down');
      } catch {
        // ignore
      }
    }
    this.authenticatedSockets.clear();
    this.socketAliveState.clear();
    this.clientWindowCounts.clear();
    this.clientInfos.clear();
    this.connectedAtMap.clear();
    this.lastSeenAtMap.clear();
    this.syntheticIds.clear();
    this.socket = null;
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}

const bridgeHostInstance = new BridgeHost();
export default bridgeHostInstance;
