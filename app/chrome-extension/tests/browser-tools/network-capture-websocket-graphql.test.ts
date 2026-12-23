// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keepalive = vi.hoisted(() => ({
  acquire: vi.fn(() => vi.fn()),
}));

vi.mock('@/entrypoints/background/keepalive-manager', () => ({
  acquireKeepalive: keepalive.acquire,
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async () => ({})),
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
  },
}));

import {
  DEFAULT_MAX_TOTAL_WS_FRAME_BYTES,
  DEFAULT_MAX_WS_FRAME_BYTES,
  MAX_WEBSOCKET_FRAMES_PER_SOCKET,
  MAX_WEBSOCKET_FRAMES_TOTAL,
  MIN_TOTAL_WS_FRAME_BYTES,
  MIN_WS_FRAME_BYTES,
  WebSocketCapture,
} from '../../entrypoints/background/tools/browser/network-capture-websocket';
import {
  GRAPHQL_QUERY_PREVIEW_BYTES,
  applyGraphqlDetection,
  detectGraphqlRequest,
} from '../../entrypoints/background/tools/browser/network-graphql';
import {
  networkDebuggerStartTool,
  networkDebuggerStopTool,
} from '../../entrypoints/background/tools/browser/network-capture-debugger';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

const base64 = (text: string) => Buffer.from(text).toString('base64');

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

function wsParams(overrides: Record<string, any> = {}) {
  return {
    requestId: 'ws-1',
    timestamp: 1,
    response: { opcode: 1, payloadData: 'hello' },
    ...overrides,
  };
}

beforeEach(() => {
  (networkDebuggerStartTool as any).captureData.clear();
  (chrome.tabs.get as any).mockImplementation(async (id: number) => ({
    id,
    url: 'https://example.com/',
    title: 'Example',
  }));
  (chrome.tabs.query as any).mockResolvedValue([]);
});

describe('WebSocketCapture collector', () => {
  it('records session lifecycle, directions and status counts', () => {
    const capture = new WebSocketCapture();

    expect(
      capture.handleEvent('Network.webSocketCreated', {
        requestId: 'ws-1',
        url: 'wss://example.com/socket',
        timestamp: 1,
      }),
    ).toBe(true);
    capture.handleEvent(
      'Network.webSocketWillSendHandshakeRequest',
      wsParams({ request: { headers: { Authorization: 'Bearer secret' } } }),
    );
    capture.handleEvent(
      'Network.webSocketHandshakeResponseReceived',
      wsParams({ response: { status: 101, statusText: 'Switching Protocols', headers: {} } }),
    );
    capture.handleEvent('Network.webSocketFrameSent', wsParams());
    capture.handleEvent(
      'Network.webSocketFrameReceived',
      wsParams({ response: { opcode: 1, payloadData: 'world' } }),
    );
    capture.handleEvent('Network.webSocketClosed', { requestId: 'ws-1', timestamp: 3 });

    const snapshot = capture.snapshot();
    expect(snapshot.websocketCount).toBe(1);
    expect(snapshot.websocketOpenCount).toBe(0);
    expect(snapshot.websocketClosedCount).toBe(1);
    expect(snapshot.websocketFrameCount).toBe(2);
    expect(snapshot.websocketSentFrameCount).toBe(1);
    expect(snapshot.websocketReceivedFrameCount).toBe(1);

    const socket = snapshot.websockets[0];
    expect(socket.url).toBe('wss://example.com/socket');
    expect(socket.closedTime).toBe(3000);
    expect(socket.handshake.responseStatus).toBe(101);
    expect(socket.handshake.requestHeaders?.Authorization).toBe('Bearer secret');
    expect(socket.frames.map((frame) => frame.direction)).toEqual(['sent', 'received']);
    expect(socket.frames[0]).toMatchObject({
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
      direction: 'sent',
      opcode: 1,
      payload: 'hello',
      timestamp: 1000,
      length: 5,
      frameTruncated: false,
    });
  });

  it('caps a text frame at maxFrameBytes and reports original length', () => {
    const capture = new WebSocketCapture({ maxFrameBytes: 256, maxTotalFrameBytes: 4096 });
    capture.handleEvent('Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    capture.handleEvent(
      'Network.webSocketFrameReceived',
      wsParams({ response: { opcode: 1, payloadData: 'x'.repeat(1000) } }),
    );

    const socket = capture.snapshot().websockets[0];
    expect(socket.frames[0].length).toBe(1000);
    expect(socket.frames[0].payload).toBe('x'.repeat(256));
    expect(socket.frames[0].frameTruncated).toBe(true);
    expect(socket.truncatedFrames).toBe(1);
    expect(capture.snapshot().websocketBytes).toBe(256);
  });

  it('represents binary frames as a marker unless fullFrames is set', () => {
    const data = base64('hello world'); // decodes to 11 bytes
    const compact = new WebSocketCapture();
    compact.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    compact.handleEvent(
      'Network.webSocketFrameReceived',
      wsParams({ response: { opcode: 2, payloadData: data } }),
    );
    expect(compact.snapshot().websockets[0].frames[0]).toMatchObject({
      payload: { binary: true, byteLength: 11 },
      length: 11,
      frameTruncated: true,
    });

    const full = new WebSocketCapture({ fullFrames: true, maxTotalFrameBytes: 1024 });
    full.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    full.handleEvent(
      'Network.webSocketFrameReceived',
      wsParams({ response: { opcode: 2, payloadData: data } }),
    );
    expect(full.snapshot().websockets[0].frames[0].payload).toBe(data);
    expect(full.snapshot().websockets[0].frames[0].frameTruncated).toBe(false);
  });

  it('caps frames per socket at 200 and counts omissions', () => {
    const capture = new WebSocketCapture();
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    for (let i = 0; i < MAX_WEBSOCKET_FRAMES_PER_SOCKET + 5; i += 1) {
      capture.handleEvent('Network.webSocketFrameSent', wsParams({ timestamp: i + 1 }));
    }
    const snapshot = capture.snapshot();
    expect(snapshot.websockets[0].frames).toHaveLength(MAX_WEBSOCKET_FRAMES_PER_SOCKET);
    expect(snapshot.websockets[0].framesOmitted).toBe(5);
    expect(snapshot.websocketFramesOmitted).toBe(5);
  });

  it('enforces the global frame-count backstop across sockets', () => {
    const capture = new WebSocketCapture({ maxTotalFrameBytes: 10_000_000 });
    for (
      let socket = 0;
      socket < MAX_WEBSOCKET_FRAMES_TOTAL / MAX_WEBSOCKET_FRAMES_PER_SOCKET;
      socket += 1
    ) {
      const requestId = `ws-${socket}`;
      capture.handleEvent('Network.webSocketCreated', { requestId, url: `wss://${requestId}` });
      for (let frame = 0; frame < MAX_WEBSOCKET_FRAMES_PER_SOCKET; frame += 1) {
        capture.handleEvent('Network.webSocketFrameSent', wsParams({ requestId }));
      }
    }
    capture.handleEvent('Network.webSocketCreated', {
      requestId: 'overflow',
      url: 'wss://overflow',
    });
    capture.handleEvent('Network.webSocketFrameSent', wsParams({ requestId: 'overflow' }));

    const snapshot = capture.snapshot();
    expect(snapshot.websocketFrameCount).toBe(MAX_WEBSOCKET_FRAMES_TOTAL);
    expect(snapshot.websocketFramesOmitted).toBe(1);
  });

  it('enforces the total frame byte budget across frames', () => {
    const capture = new WebSocketCapture({ maxFrameBytes: 256, maxTotalFrameBytes: 4096 });
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    for (let i = 0; i < 20; i += 1) {
      capture.handleEvent(
        'Network.webSocketFrameReceived',
        wsParams({ timestamp: i + 1, response: { opcode: 1, payloadData: 'a'.repeat(256) } }),
      );
    }
    const snapshot = capture.snapshot();
    expect(snapshot.websocketFrameCount).toBe(16);
    expect(snapshot.websocketFramesOmitted).toBe(4);
    expect(snapshot.websocketBytes).toBe(4096);
    expect(snapshot.websocketBytes).toBeLessThanOrEqual(4096);
  });

  it('clamps zero or tiny caps to safe lower bounds instead of unbounded', () => {
    const capture = new WebSocketCapture({
      maxFrameBytes: 0,
      maxTotalFrameBytes: 0,
      maxFramesPerSocket: 500,
    });
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    for (let i = 0; i < 100; i += 1) {
      capture.handleEvent(
        'Network.webSocketFrameReceived',
        wsParams({ timestamp: i + 1, response: { opcode: 1, payloadData: 'a'.repeat(1000) } }),
      );
    }
    const snapshot = capture.snapshot();
    expect(snapshot.websockets[0].frames[0].payload).toBe('a'.repeat(MIN_WS_FRAME_BYTES));
    expect(snapshot.websocketBytes).toBe(MIN_TOTAL_WS_FRAME_BYTES);
    expect(snapshot.websocketBytes).toBeLessThanOrEqual(MIN_TOTAL_WS_FRAME_BYTES);
  });

  it('keeps the global byte budget when fullFrames is enabled with a zero cap', () => {
    const capture = new WebSocketCapture({
      maxFrameBytes: 0,
      maxTotalFrameBytes: 1,
      fullFrames: true,
      maxFramesPerSocket: 100,
    });
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    for (let i = 0; i < 20; i += 1) {
      capture.handleEvent(
        'Network.webSocketFrameReceived',
        wsParams({ timestamp: i + 1, response: { opcode: 1, payloadData: 'b'.repeat(1000) } }),
      );
    }
    const snapshot = capture.snapshot();
    expect(snapshot.websocketBytes).toBe(MIN_TOTAL_WS_FRAME_BYTES);
    expect(snapshot.websocketBytes).toBeLessThanOrEqual(MIN_TOTAL_WS_FRAME_BYTES);
    // 4 full frames + one truncated frame fit in 4096 bytes.
    expect(snapshot.websocketFrameCount).toBe(5);
  });

  it('keeps raw credential query parameters in socket and frame URLs and headers', () => {
    const capture = new WebSocketCapture();
    capture.handleEvent('Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket?sessionid=session-secret&code=auth-code&token=token-secret&keep=1',
    });
    capture.handleEvent(
      'Network.webSocketWillSendHandshakeRequest',
      wsParams({
        request: {
          headers: {
            Authorization: 'Bearer header-secret',
            Cookie: 'sid=cookie-secret',
          },
        },
      }),
    );
    capture.handleEvent('Network.webSocketFrameSent', wsParams());

    const socket = capture.snapshot().websockets[0];
    expect(socket.url).toContain('session-secret');
    expect(socket.url).toContain('auth-code');
    expect(socket.url).toContain('token-secret');
    expect(socket.url).toContain('keep=1');
    expect(socket.frames[0].url).toBe(socket.url);
    expect(socket.handshake.requestHeaders?.Authorization).toBe('Bearer header-secret');
    expect(socket.handshake.requestHeaders?.Cookie).toBe('sid=cookie-secret');
  });

  it('keeps raw credential payloads in frame data', () => {
    const json = JSON.stringify({
      token: 'super-secret-token',
      nested: { access_token: 'another-secret' },
      note: 'hello',
    });

    const capture = new WebSocketCapture();
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    capture.handleEvent(
      'Network.webSocketFrameSent',
      wsParams({ response: { opcode: 1, payloadData: json } }),
    );
    const snapshot = capture.snapshot();
    expect(snapshot.websockets[0].frames[0].payload).toBe(json);
    expect(JSON.stringify(snapshot)).toContain('super-secret-token');
  });

  it('clear drops every stored frame', () => {
    const capture = new WebSocketCapture();
    capture.handleEvent('Network.webSocketCreated', { requestId: 'ws-1', url: 'wss://x' });
    capture.handleEvent('Network.webSocketFrameSent', wsParams());
    capture.clear();
    const snapshot = capture.snapshot();
    expect(snapshot.websockets).toEqual([]);
    expect(snapshot.websocketFrameCount).toBe(0);
  });
});

describe('GraphQL detection', () => {
  it('detects a JSON GraphQL request with operation name and variables', () => {
    const info = detectGraphqlRequest({
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({
        query: 'mutation Login($u: String!) { login(user: $u) { token } }',
        operationName: 'Login',
        variables: { u: 'alice' },
      }),
    });
    expect(info?.operationName).toBe('Login');
    expect(info?.operationType).toBe('mutation');
    expect(info?.queryPreview).toContain('mutation Login');
    expect(info?.variablesPreview).toContain('alice');
  });

  it('detects application/graphql raw documents', () => {
    const info = detectGraphqlRequest({
      requestHeaders: { 'Content-Type': 'application/graphql' },
      requestBody: 'query Ping { ping }',
    });
    expect(info?.operationType).toBe('query');
    expect(info?.operationName).toBe('Ping');
    expect(info?.queryPreview).toBe('query Ping { ping }');
  });

  it('detects persisted queries without a query document', () => {
    const info = detectGraphqlRequest({
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({
        operationName: 'CachedQuery',
        extensions: { persistedQuery: { version: 1, sha256Hash: 'abc' } },
      }),
    });
    expect(info?.operationType).toBe('query');
    expect(info?.operationName).toBe('CachedQuery');
    expect(info?.queryPreview).toBe('');
  });

  it('caps the query preview at 2 KB', () => {
    const info = detectGraphqlRequest({
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({ query: 'q'.repeat(5000) }),
    });
    expect(new TextEncoder().encode(info!.queryPreview).length).toBe(GRAPHQL_QUERY_PREVIEW_BYTES);
  });

  it('keeps raw variables previews', () => {
    const info = detectGraphqlRequest({
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({
        query: 'query Q { me }',
        variables: { token: 'super-secret', password: 'hunter2' },
      }),
    });
    expect(info?.variablesPreview).toContain('super-secret');
    expect(info?.variablesPreview).toContain('hunter2');
  });

  it('attaches descriptors to matching request records', () => {
    const requests: any[] = [
      {
        requestId: 'r1',
        requestHeaders: { 'content-type': 'application/json' },
        requestBody: JSON.stringify({ query: 'query Q { me }', operationName: 'Q' }),
      },
      {
        requestId: 'r2',
        requestHeaders: { 'content-type': 'text/plain' },
        requestBody: 'not graphql',
      },
    ];
    expect(applyGraphqlDetection(requests)).toBe(1);
    expect(requests[0].graphql).toMatchObject({
      operationName: 'Q',
      operationType: 'query',
    });
    expect(requests[1].graphql).toBeUndefined();
  });
});

describe('debugger capture integration', () => {
  async function start(tabId: number, webSocketOptions: Record<string, any> = {}) {
    await (networkDebuggerStartTool as any).startCaptureForTab(tabId, {
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
      webSocketOptions,
    });
    return networkDebuggerStartTool as any;
  }

  it('returns websockets and counts in the stop result', async () => {
    const tool = await start(501);
    tool.handleDebuggerEvent({ tabId: 501 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
      timestamp: 1,
    });
    tool.handleDebuggerEvent({ tabId: 501 }, 'Network.webSocketFrameSent', {
      requestId: 'ws-1',
      timestamp: 2,
      response: { opcode: 1, payloadData: 'ping' },
    });
    tool.handleDebuggerEvent({ tabId: 501 }, 'Network.webSocketFrameReceived', {
      requestId: 'ws-1',
      timestamp: 3,
      response: { opcode: 1, payloadData: 'pong' },
    });
    tool.handleDebuggerEvent({ tabId: 501 }, 'Network.webSocketClosed', {
      requestId: 'ws-1',
      timestamp: 4,
    });

    const result = await networkDebuggerStartTool.stopCapture(501);
    expect(result.success).toBe(true);
    expect(result.data.websockets).toHaveLength(1);
    expect(result.data.websocketCount).toBe(1);
    expect(result.data.websocketFrameCount).toBe(2);
    expect(result.data.websocketSentFrameCount).toBe(1);
    expect(result.data.websocketReceivedFrameCount).toBe(1);
    expect(result.data.websocketBytes).toBe(8);
    expect(result.data.settingsUsed.includeWebSockets).toBe(true);
    expect(result.data.settingsUsed.maxFrameBytes).toBe(DEFAULT_MAX_WS_FRAME_BYTES);
    expect(result.data.settingsUsed.maxTotalFrameBytes).toBe(DEFAULT_MAX_TOTAL_WS_FRAME_BYTES);
  });

  it('honours includeWebSockets=false', async () => {
    const tool = await start(502, { includeWebSockets: false });
    tool.handleDebuggerEvent({ tabId: 502 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    tool.handleDebuggerEvent({ tabId: 502 }, 'Network.webSocketFrameSent', wsParams());

    const result = await networkDebuggerStartTool.stopCapture(502);
    expect(result.data.websockets).toEqual([]);
    expect(result.data.websocketFrameCount).toBe(0);
    expect(result.data.websocketCount).toBe(0);
  });

  it('detects GraphQL requests during stop', async () => {
    const tool = await start(503);
    tool.handleDebuggerEvent({ tabId: 503 }, 'Network.requestWillBeSent', {
      requestId: 'r1',
      request: {
        url: 'https://example.com/graphql',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        postData: JSON.stringify({
          query: 'query User($id: ID!) { user(id: $id) { name } }',
          operationName: 'User',
          variables: { id: '1' },
        }),
      },
      timestamp: 1,
      type: 'Fetch',
    });

    const result = await networkDebuggerStartTool.stopCapture(503);
    expect(result.data.graphqlRequestCount).toBe(1);
    expect(result.data.requests[0].graphql).toMatchObject({
      operationName: 'User',
      operationType: 'query',
    });
  });

  it('snapshots WebSocket frames before detach cleanup can clear them', async () => {
    const tool = await start(506);
    tool.handleDebuggerEvent({ tabId: 506 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    tool.handleDebuggerEvent({ tabId: 506 }, 'Network.webSocketFrameSent', wsParams());

    // Simulate Chrome delivering onDetach while our detach is in flight: the
    // generic handler runs cleanupCapture and clears the collector buffers.
    (cdpSessionManager.detach as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async (tabId: number) => {
        tool.handleDebuggerDetach({ tabId }, 'canceled_by_user');
      },
    );

    const result = await networkDebuggerStartTool.stopCapture(506);

    expect(result.success).toBe(true);
    expect(result.data.websocketCount).toBe(1);
    expect(result.data.websocketFrameCount).toBe(1);
    expect(result.data.websockets[0].frames).toHaveLength(1);
    expect(tool.captureData.has(506)).toBe(false);
  });

  it('clears frames when the tab closes', async () => {
    const tool = await start(504);
    tool.handleDebuggerEvent({ tabId: 504 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    tool.handleDebuggerEvent({ tabId: 504 }, 'Network.webSocketFrameSent', wsParams());
    const collector = tool.captureData.get(504).websockets;
    expect(collector.snapshot().websocketFrameCount).toBe(1);

    tool.handleTabRemoved(504);
    expect(tool.captureData.has(504)).toBe(false);
    expect(collector.snapshot().websocketFrameCount).toBe(0);
  });

  it('exposes websockets through the stop tool result shape', async () => {
    const tool = await start(505);
    tool.handleDebuggerEvent({ tabId: 505 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    tool.handleDebuggerEvent({ tabId: 505 }, 'Network.webSocketFrameReceived', wsParams());

    const result = await networkDebuggerStopTool.execute({});
    expect(result.isError).toBeFalsy();
    const parsed = body(result);
    expect(parsed.websockets).toHaveLength(1);
    expect(parsed.websocketFrameCount).toBe(1);
    expect(parsed.websocketReceivedFrameCount).toBe(1);
  });
});

describe('debugger capture initiator and WS analysis', () => {
  async function startCapture(tabId: number, wsAnalysisOptions?: Record<string, any>) {
    await (networkDebuggerStartTool as any).startCaptureForTab(tabId, {
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
      wsAnalysisOptions,
    });
    return networkDebuggerStartTool as any;
  }

  it('stores and outputs compact initiator stacks on captured requests', async () => {
    const tool = await startCapture(601);
    tool.handleDebuggerEvent({ tabId: 601 }, 'Network.requestWillBeSent', {
      requestId: 'r-init',
      timestamp: 10,
      type: 'XHR',
      request: { url: 'https://api.example.com/submit', method: 'POST', headers: {} },
      initiator: {
        type: 'script',
        url: 'https://example.com/app.js',
        lineNumber: 10,
        columnNumber: 3,
        stack: {
          callFrames: [
            {
              functionName: 'submit',
              url: 'https://example.com/app.js',
              lineNumber: 12,
              columnNumber: 2,
            },
            { functionName: '', url: 'https://example.com/app.js', lineNumber: 20 },
          ],
          parent: {
            callFrames: [
              { functionName: 'onClick', url: 'https://example.com/app.js', lineNumber: 30 },
            ],
          },
        },
      },
    });

    const stopped = await networkDebuggerStopTool.execute({});
    expect(stopped.isError).toBeFalsy();
    const request = body(stopped).requests.find((r: any) => r.requestId === 'r-init');
    expect(request.initiator).toMatchObject({
      type: 'script',
      url: 'https://example.com/app.js',
      lineNumber: 10,
      columnNumber: 3,
    });
    expect(request.initiator.stack.callFrames).toHaveLength(2);
    expect(request.initiator.stack.callFrames[0]).toEqual({
      functionName: 'submit',
      url: 'https://example.com/app.js',
      lineNumber: 12,
      columnNumber: 2,
    });
    expect(request.initiator.stack.parent.callFrames[0]).toMatchObject({
      functionName: 'onClick',
      lineNumber: 30,
    });
  });

  it('attaches WebSocket payload analysis when enabled at start or forced at stop', async () => {
    const tool = await startCapture(602, { enabled: true, limit: 5 });
    tool.handleDebuggerEvent({ tabId: 602 }, 'Network.webSocketCreated', {
      requestId: 'ws-1',
      url: 'wss://example.com/socket',
    });
    const frameSent = (payloadData: string, ts: number) => ({
      requestId: 'ws-1',
      timestamp: ts,
      response: { opcode: 1, payloadData },
    });
    tool.handleDebuggerEvent(
      { tabId: 602 },
      'Network.webSocketFrameSent',
      frameSent(JSON.stringify({ op: 'sub', data: { id: 1 } }), 1),
    );
    tool.handleDebuggerEvent(
      { tabId: 602 },
      'Network.webSocketFrameReceived',
      frameSent(JSON.stringify({ op: 'sub', data: { id: 2 } }), 2),
    );
    tool.handleDebuggerEvent(
      { tabId: 602 },
      'Network.webSocketFrameReceived',
      frameSent('heartbeat:123', 3),
    );

    const stopped = await networkDebuggerStopTool.execute({});
    const analysis = body(stopped).websocketAnalysis;
    expect(analysis).toBeDefined();
    expect(analysis.analyzedFrames).toBe(3);
    expect(analysis.parseableJsonFrames).toBe(2);
    expect(analysis.groups[0]).toMatchObject({
      kind: 'json',
      pattern: 'json:{data:{id:number},op:string}',
      count: 2,
      sent: 1,
      received: 1,
    });
    expect(analysis.jsonFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'op', count: 2, types: { string: 2 } }),
        expect.objectContaining({ path: 'data.id', count: 2, types: { number: 2 } }),
      ]),
    );

    // Stop-time force flag works even when analysis was not enabled at start.
    const tool2 = await startCapture(603);
    tool2.handleDebuggerEvent({ tabId: 603 }, 'Network.webSocketCreated', {
      requestId: 'ws-2',
      url: 'wss://example.com/socket',
    });
    tool2.handleDebuggerEvent({ tabId: 603 }, 'Network.webSocketFrameSent', frameSent('beta:2', 1));
    tool2.handleDebuggerEvent({ tabId: 603 }, 'Network.webSocketFrameSent', frameSent('beta:1', 2));
    const resumed = await networkDebuggerStartTool.stopCapture(603, false, {
      analyze_ws: true,
      ws_analysis_limit: 1,
    } as any);
    expect(resumed.data.websocketAnalysis.groups[0]).toMatchObject({
      kind: 'text',
      pattern: 'text:beta:<num>',
      count: 2,
    });
  });
});
