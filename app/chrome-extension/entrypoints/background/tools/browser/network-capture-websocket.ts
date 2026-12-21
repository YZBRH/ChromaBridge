/**
 * Bounded WebSocket frame collection for the Debugger capture backend.
 *
 * CDP emits WebSocket lifecycle and frame events through Network.* on the
 * attached tab. This collector stores a compact, capped view per socket:
 *
 * - at most MAX_WEBSOCKET_FRAMES_PER_SOCKET frames per socket (default 200)
 * - at most `maxTotalFrameBytes` of retained payload per capture (default 256 KB)
 * - text frames are capped per frame (default 2 KB) unless `fullFrames`
 * - binary frames become { binary: true, byteLength } unless `fullFrames`
 *
 * Frames are compacted as they arrive; stop-time options cannot resurrect data
 * that was already omitted. Snapshotting is read-only and O(sockets + frames).
 */

import {
  base64ByteLength,
  truncateUtf8,
  utf8ByteLength,
  type BinaryBodyMarker,
} from './network-capture-budget';

export const MAX_WEBSOCKET_FRAMES_PER_SOCKET = 200;
/**
 * Backstop against many sockets with tiny/empty frames: the byte budget alone
 * does not bound per-frame object overhead, so the whole capture also stops
 * retaining frames after this many.
 */
export const MAX_WEBSOCKET_FRAMES_TOTAL = 2000;
export const DEFAULT_MAX_WS_FRAME_BYTES = 2048;
export const DEFAULT_MAX_TOTAL_WS_FRAME_BYTES = 262144;
/**
 * Lower bounds for the caps. `0` used to mean "unbounded", which let a capture
 * retain arbitrarily large frames while the 2000-frame backstop still counted
 * them. Clamp instead of honouring 0.
 */
export const MIN_WS_FRAME_BYTES = 256;
export const MIN_TOTAL_WS_FRAME_BYTES = 4096;

export type WebSocketDirection = 'sent' | 'received';

export interface WebSocketFrameInfo {
  requestId: string;
  url: string;
  direction: WebSocketDirection;
  opcode: number;
  payload: string | BinaryBodyMarker;
  timestamp: number;
  /** Original payload byte length before truncation. */
  length: number;
  /** True when the retained payload is shorter than the original (or omitted). */
  frameTruncated: boolean;
}

export interface WebSocketHandshakeInfo {
  requestTime?: number;
  requestHeaders?: Record<string, string>;
  responseTime?: number;
  responseStatus?: number;
  responseStatusText?: string;
  responseHeaders?: Record<string, string>;
}

export interface WebSocketSessionInfo {
  requestId: string;
  url: string;
  createdTime?: number;
  closedTime?: number;
  handshake: WebSocketHandshakeInfo;
  frames: WebSocketFrameInfo[];
  /** Number of retained frames (same as frames.length; kept for old clients). */
  frameCount: number;
  framesOmitted: number;
  /** Retained payload bytes for this socket. */
  byteLength: number;
  truncatedFrames: number;
  errors: number;
  lastError?: string;
}

export interface WebSocketCaptureOptions {
  includeWebSockets?: boolean;
  /** Per-frame retained text payload cap in bytes (default 2048). */
  maxFrameBytes?: number;
  /** Total retained payload cap in bytes across the capture (default 262144). */
  maxTotalFrameBytes?: number;
  /** Keep full text frames and binary bodies, still bounded by the total cap. */
  fullFrames?: boolean;
  /** Test/override seam; defaults to MAX_WEBSOCKET_FRAMES_PER_SOCKET. */
  maxFramesPerSocket?: number;
}

export interface WebSocketSnapshot {
  includeWebSockets: boolean;
  websockets: WebSocketSessionInfo[];
  websocketCount: number;
  websocketOpenCount: number;
  websocketClosedCount: number;
  websocketFrameCount: number;
  websocketSentFrameCount: number;
  websocketReceivedFrameCount: number;
  websocketFramesOmitted: number;
  websocketBytes: number;
  websocketTruncatedFrames: number;
  websocketErrors: number;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export function emptyWebSocketSnapshot(includeWebSockets = true): WebSocketSnapshot {
  return {
    includeWebSockets,
    websockets: [],
    websocketCount: 0,
    websocketOpenCount: 0,
    websocketClosedCount: 0,
    websocketFrameCount: 0,
    websocketSentFrameCount: 0,
    websocketReceivedFrameCount: 0,
    websocketFramesOmitted: 0,
    websocketBytes: 0,
    websocketTruncatedFrames: 0,
    websocketErrors: 0,
  };
}

export class WebSocketCapture {
  private readonly sessions = new Map<string, WebSocketSessionInfo>();
  private readonly includeWebSockets: boolean;
  private readonly maxFrameBytes: number;
  private readonly maxTotalFrameBytes: number;
  private readonly fullFrames: boolean;
  private readonly maxFramesPerSocket: number;

  private storedBytes = 0;
  private frameCount = 0;
  private sentFrames = 0;
  private receivedFrames = 0;
  private framesOmitted = 0;
  private truncatedFrames = 0;
  private errors = 0;

  constructor(options: WebSocketCaptureOptions = {}) {
    this.includeWebSockets = options.includeWebSockets !== false;
    this.maxFrameBytes = clampInt(
      options.maxFrameBytes,
      DEFAULT_MAX_WS_FRAME_BYTES,
      MIN_WS_FRAME_BYTES,
      Number.MAX_SAFE_INTEGER,
    );
    this.maxTotalFrameBytes = clampInt(
      options.maxTotalFrameBytes,
      DEFAULT_MAX_TOTAL_WS_FRAME_BYTES,
      MIN_TOTAL_WS_FRAME_BYTES,
      Number.MAX_SAFE_INTEGER,
    );
    this.fullFrames = options.fullFrames === true;
    this.maxFramesPerSocket = clampInt(
      options.maxFramesPerSocket,
      MAX_WEBSOCKET_FRAMES_PER_SOCKET,
      1,
      Number.MAX_SAFE_INTEGER,
    );
  }

  get enabled(): boolean {
    return this.includeWebSockets;
  }

  /** Returns true when the method was a WebSocket event this collector owns. */
  handleEvent(method: string, params: any): boolean {
    if (!this.includeWebSockets) return false;
    if (method === 'Network.webSocketCreated') {
      const requestId = String(params?.requestId || '');
      if (!requestId) return false;
      this.ensureSession(requestId, params?.url, params?.timestamp);
      return true;
    }
    if (method === 'Network.webSocketWillSendHandshakeRequest') {
      const session = this.ensureSession(
        String(params?.requestId || ''),
        undefined,
        params?.timestamp,
      );
      if (!session) return false;
      session.handshake.requestTime = this.toMs(params?.timestamp);
      session.handshake.requestHeaders = params?.request?.headers;
      return true;
    }
    if (method === 'Network.webSocketHandshakeResponseReceived') {
      const session = this.ensureSession(
        String(params?.requestId || ''),
        undefined,
        params?.timestamp,
      );
      if (!session) return false;
      session.handshake.responseTime = this.toMs(params?.timestamp);
      session.handshake.responseStatus = Number(params?.response?.status);
      session.handshake.responseStatusText = params?.response?.statusText;
      session.handshake.responseHeaders = params?.response?.headers;
      return true;
    }
    if (method === 'Network.webSocketFrameReceived') {
      this.addFrame('received', params);
      return true;
    }
    if (method === 'Network.webSocketFrameSent') {
      this.addFrame('sent', params);
      return true;
    }
    if (method === 'Network.webSocketFrameError') {
      const session = this.ensureSession(
        String(params?.requestId || ''),
        undefined,
        params?.timestamp,
      );
      if (!session) return false;
      session.errors += 1;
      session.lastError = String(params?.errorMessage || '');
      this.errors += 1;
      return true;
    }
    if (method === 'Network.webSocketClosed') {
      const session = this.ensureSession(
        String(params?.requestId || ''),
        undefined,
        params?.timestamp,
      );
      if (!session) return false;
      session.closedTime = this.toMs(params?.timestamp) ?? Date.now();
      return true;
    }
    return false;
  }

  private toMs(timestamp: unknown): number | undefined {
    const n = Number(timestamp);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return n * 1000;
  }

  private ensureSession(
    requestId: string,
    url?: string,
    timestamp?: unknown,
  ): WebSocketSessionInfo | undefined {
    if (!requestId) return undefined;
    let session = this.sessions.get(requestId);
    if (!session) {
      session = {
        requestId,
        url: typeof url === 'string' ? url : '',
        createdTime: this.toMs(timestamp),
        handshake: {},
        frames: [],
        frameCount: 0,
        framesOmitted: 0,
        byteLength: 0,
        truncatedFrames: 0,
        errors: 0,
      };
      this.sessions.set(requestId, session);
    } else if (!session.url && typeof url === 'string') {
      session.url = url;
    }
    return session;
  }

  private addFrame(direction: WebSocketDirection, params: any): void {
    const requestId = String(params?.requestId || '');
    if (!requestId) return;
    const session = this.ensureSession(requestId, undefined, params?.timestamp);
    if (!session) return;

    const response = params?.response || {};
    const opcode = Number.isFinite(Number(response.opcode)) ? Number(response.opcode) : 0;
    const payloadData = typeof response.payloadData === 'string' ? response.payloadData : '';
    const binary = opcode === 2;
    const originalBytes = binary ? base64ByteLength(payloadData) : utf8ByteLength(payloadData);

    if (session.frames.length >= this.maxFramesPerSocket) {
      this.omitFrame(session);
      return;
    }
    if (this.frameCount >= MAX_WEBSOCKET_FRAMES_TOTAL) {
      this.omitFrame(session);
      return;
    }

    const remaining = this.maxTotalFrameBytes - this.storedBytes;
    if (remaining <= 0) {
      this.omitFrame(session);
      return;
    }

    let payload: string | BinaryBodyMarker;
    let frameTruncated = false;
    let retainedBytes = 0;

    if (binary && !this.fullFrames) {
      payload = { binary: true, byteLength: originalBytes };
      retainedBytes = utf8ByteLength(JSON.stringify(payload));
      frameTruncated = true;
      if (retainedBytes > remaining) {
        this.omitFrame(session);
        return;
      }
    } else {
      let text = payloadData;
      const perFrameLimit = this.fullFrames ? Infinity : this.maxFrameBytes;
      const allowed = Math.min(perFrameLimit, remaining);
      if (allowed <= 0) {
        this.omitFrame(session);
        return;
      }
      const textBytes = utf8ByteLength(text);
      if (textBytes > allowed) {
        const cut = truncateUtf8(text, Math.floor(allowed));
        text = cut.text;
        retainedBytes = cut.bytes;
        frameTruncated = true;
      } else {
        retainedBytes = textBytes;
      }
      payload = text;
    }

    const frame: WebSocketFrameInfo = {
      requestId,
      url: session.url,
      direction,
      opcode,
      payload,
      timestamp: this.toMs(params?.timestamp) ?? Date.now(),
      length: originalBytes,
      frameTruncated,
    };
    session.frames.push(frame);
    session.frameCount = session.frames.length;
    session.byteLength += retainedBytes;
    if (frameTruncated) session.truncatedFrames += 1;

    this.storedBytes += retainedBytes;
    this.frameCount += 1;
    if (direction === 'sent') this.sentFrames += 1;
    else this.receivedFrames += 1;
    if (frameTruncated) this.truncatedFrames += 1;
  }

  private omitFrame(session: WebSocketSessionInfo): void {
    session.framesOmitted += 1;
    this.framesOmitted += 1;
  }

  snapshot(): WebSocketSnapshot {
    if (!this.includeWebSockets) return emptyWebSocketSnapshot(false);
    const websockets = Array.from(this.sessions.values())
      .map((session) => ({
        ...session,
        handshake: { ...session.handshake },
        frames: session.frames.map((frame) => ({ ...frame })),
      }))
      .sort((a, b) => (a.createdTime || 0) - (b.createdTime || 0));

    let open = 0;
    for (const session of websockets) if (!session.closedTime) open += 1;

    return {
      includeWebSockets: true,
      websockets,
      websocketCount: websockets.length,
      websocketOpenCount: open,
      websocketClosedCount: websockets.length - open,
      websocketFrameCount: this.frameCount,
      websocketSentFrameCount: this.sentFrames,
      websocketReceivedFrameCount: this.receivedFrames,
      websocketFramesOmitted: this.framesOmitted,
      websocketBytes: this.storedBytes,
      websocketTruncatedFrames: this.truncatedFrames,
      websocketErrors: this.errors,
    };
  }

  /** Drop all references immediately on stop/tab close. */
  clear(): void {
    this.sessions.clear();
    this.storedBytes = 0;
    this.frameCount = 0;
    this.sentFrames = 0;
    this.receivedFrames = 0;
    this.framesOmitted = 0;
    this.truncatedFrames = 0;
    this.errors = 0;
  }
}
