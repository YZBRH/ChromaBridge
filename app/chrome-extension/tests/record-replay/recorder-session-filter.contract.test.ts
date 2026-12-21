import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_MESSAGE_TYPES } from '@/common/message-types';
import { RecordingSessionManager } from '@/entrypoints/background/record-replay/recording/session-manager';
import { initContentMessageHandler } from '@/entrypoints/background/record-replay/recording/content-message-handler';
import type { Flow, Step } from '@/entrypoints/background/record-replay/types';

function createFlow(): Flow {
  return {
    id: 'flow-rec',
    name: 'Recording',
    version: 1,
    steps: [],
    nodes: [],
    edges: [],
    meta: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  };
}

function createStep(id: string): Step {
  return { id, type: 'click', target: { candidates: [] } } as unknown as Step;
}

describe('Recorder background session/tab filtering', () => {
  let session: RecordingSessionManager;
  let listener: (message: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean;

  beforeEach(async () => {
    session = new RecordingSessionManager();
    listener = undefined as unknown as typeof listener;
    (
      globalThis.chrome.runtime.onMessage.addListener as ReturnType<typeof vi.fn>
    ).mockImplementation((fn: typeof listener) => {
      listener = fn;
    });
    initContentMessageHandler(session);
  });

  function send(payload: Record<string, unknown>, tabId: number) {
    const sendResponse = vi.fn();
    const result = listener(
      { type: TOOL_MESSAGE_TYPES.RR_RECORDER_EVENT, payload },
      { tab: { id: tabId } },
      sendResponse,
    );
    return { result, sendResponse };
  }

  it('accepts steps with the matching session id from a session tab', async () => {
    const flow = createFlow();
    await session.startSession(flow, 42);
    const sessionId = session.getSession().sessionId;

    const { sendResponse } = send({ kind: 'steps', steps: [createStep('s1')], sessionId }, 42);

    expect(flow.nodes?.length).toBe(1);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  it('rejects a mismatched session id', async () => {
    const flow = createFlow();
    await session.startSession(flow, 42);

    const { sendResponse } = send(
      { kind: 'steps', steps: [createStep('s1')], sessionId: 'sess_wrong' },
      42,
    );

    expect(flow.nodes?.length).toBe(0);
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ ignored: true, reason: 'session_mismatch' }),
    );
  });

  it('rejects a sender tab outside the active recording tabs', async () => {
    const flow = createFlow();
    await session.startSession(flow, 42);
    const sessionId = session.getSession().sessionId;

    const { sendResponse } = send({ kind: 'steps', steps: [createStep('s1')], sessionId }, 99);

    expect(flow.nodes?.length).toBe(0);
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ ignored: true, reason: 'tab_not_in_session' }),
    );
  });

  it('rejects payloads without a session id', async () => {
    const flow = createFlow();
    await session.startSession(flow, 42);

    const { sendResponse } = send({ kind: 'steps', steps: [createStep('s1')] }, 42);

    expect(flow.nodes?.length).toBe(0);
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ ignored: true, reason: 'session_mismatch' }),
    );
  });
});
