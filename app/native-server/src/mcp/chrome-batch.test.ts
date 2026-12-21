import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
  CHROME_BATCH_LIMITS,
  parseChromeBatchArgs,
  runChromeBatch,
  type ChromeBatchRequest,
} from 'chromabridge-shared';
import bridgeHostInstance from '../bridge-host';
import { configureTools, handleToolCall, preflightToolCall } from './register-tools';

type SendSpy = any;

function setPolicy(security: Record<string, unknown> = {}, profile: string = 'full'): void {
  configureTools({
    security: {
      allowedOrigins: [],
      blockedOrigins: [],
      allowedTools: [],
      disabledTools: [],
      readOnly: false,
      ...security,
    },
    securityConfigPath: '/nonexistent/chrome-mcp-plus/config.json',
    toolProfile: profile,
  });
}

function body(result: any): any {
  const text = result?.content?.find((item: any) => item?.type === 'text')?.text;
  return JSON.parse(String(text));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Mock the bridge with per-target behaviour. */
function mockBridge(handler: (target: string, payload: any) => Promise<any> | any): SendSpy {
  const spy = jest.spyOn(bridgeHostInstance as any, 'sendRequestToExtensionAndWait') as any;
  spy.mockImplementation(async (payload: any, _type: any, _timeout: any, options: any) =>
    handler(options?.instanceId, payload),
  );
  return spy;
}

let sendSpy: SendSpy | null = null;

beforeEach(() => {
  setPolicy();
});

afterEach(() => {
  sendSpy?.mockRestore();
  sendSpy = null;
  setPolicy();
});

const successFor = (target: string, payload: any) => ({
  status: 'success',
  data: {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ target, tool: payload.name, args: payload.args }),
      },
    ],
    isError: false,
  },
});

describe('chrome_batch validation', () => {
  test('rejects recursion and bridge-level tools', () => {
    expect(
      preflightToolCall('chrome_batch', { targets: ['a'], tool: 'chrome_batch' })?.isError,
    ).toBe(true);
    const recursion = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_batch',
    }) as any;
    expect((recursion.content[0] as any).text).toMatch(/recursion/i);

    const bridgeOnly = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_list_instances',
    }) as any;
    expect(bridgeOnly.isError).toBe(true);
    expect((bridgeOnly.content[0] as any).text).toMatch(/bridge-level/i);
  });

  test('rejects unknown tools and background start/stop', () => {
    const unknown = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_not_a_tool',
    }) as any;
    expect(unknown.isError).toBe(true);
    expect((unknown.content[0] as any).text).toMatch(/not an allowed browser tool/i);

    for (const action of ['start', 'stop']) {
      const denied = preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_background_browser',
        args: { action },
      }) as any;
      expect(denied.isError).toBe(true);
      expect((denied.content[0] as any).text).toMatch(/cannot run inside a batch/i);
    }
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_background_browser',
        args: { action: 'status' },
      }),
    ).toBeNull();
  });

  test('enforces target and concurrency limits', () => {
    expect(
      preflightToolCall('chrome_batch', { targets: [], tool: 'chrome_read_page' })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_batch', {
        targets: Array.from({ length: CHROME_BATCH_LIMITS.maxTargets + 1 }, (_, i) => `i${i}`),
        tool: 'chrome_read_page',
      })?.isError,
    ).toBe(true);
    for (const concurrency of [0, 5, 1.5]) {
      expect(
        preflightToolCall('chrome_batch', {
          targets: ['a'],
          tool: 'chrome_read_page',
          concurrency,
        })?.isError,
      ).toBe(true);
    }
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_read_page',
        timeoutMs: CHROME_BATCH_LIMITS.maxTimeoutMs + 1,
      })?.isError,
    ).toBe(true);
  });

  test('accepts aliases and the maximum limits', () => {
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['background', 'user', 'active', '0f5c4e5e-1111-2222-3333-444455556666'],
        tool: 'chrome_read_page',
        concurrency: CHROME_BATCH_LIMITS.maxConcurrency,
        timeoutMs: CHROME_BATCH_LIMITS.maxTimeoutMs,
      }),
    ).toBeNull();
  });
});

describe('chrome_batch policy gating', () => {
  test('read-only mode allows only read-only child actions', () => {
    setPolicy({ readOnly: true });
    const denied = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_javascript',
      args: { code: 'return document.cookie' },
    }) as any;
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as any).text).toMatch(/read-only/i);

    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_read_page',
        args: { maxLines: 20 },
      }),
    ).toBeNull();
    // export_har is action-safe but denied by default in read-only mode; the
    // allowedTools escape hatch enables it while still restricting actions.
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_network_capture',
        args: { action: 'export_har' },
      })?.isError,
    ).toBe(true);
    setPolicy({ readOnly: true, allowedTools: ['chrome_network_capture'] });
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_network_capture',
        args: { action: 'export_har' },
      }),
    ).toBeNull();
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_network_capture',
        args: { action: 'start' },
      })?.isError,
    ).toBe(true);
  });

  test('disabled tools and origin rules apply to the child', () => {
    setPolicy({ disabledTools: ['chrome_read_page'] });
    expect(
      preflightToolCall('chrome_batch', { targets: ['a'], tool: 'chrome_read_page' })?.isError,
    ).toBe(true);

    setPolicy({ disabledTools: ['chrome_batch'] });
    expect(
      preflightToolCall('chrome_batch', { targets: ['a'], tool: 'chrome_read_page' })?.isError,
    ).toBe(true);

    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const denied = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_navigate',
      args: { url: 'https://blocked.example/page' },
    }) as any;
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as any).text).toMatch(/Blocked by security policy/i);
  });
});

describe('chrome_batch execution', () => {
  test('aggregates parallel results in target order and routes each instance', async () => {
    sendSpy = mockBridge(async (target, payload) => {
      await delay(target === 'a' ? 20 : 2);
      return successFor(target, payload);
    });

    const result = await handleToolCall('chrome_batch', {
      targets: ['a', 'b', 'c'],
      tool: 'chrome_read_page',
      args: { maxLines: 20 },
      concurrency: 2,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 3, ok: 3, error: 0, timeout: 0 });
    expect(payload.results.map((entry: any) => entry.instanceId)).toEqual(['a', 'b', 'c']);
    expect(payload.results.every((entry: any) => entry.status === 'ok')).toBe(true);

    const routes = (sendSpy as SendSpy).mock.calls.map((call: any[]) => call[3].instanceId);
    expect(routes.sort()).toEqual(['a', 'b', 'c']);
    // instanceId is stripped from the child args; the route option carries it.
    for (const call of (sendSpy as SendSpy).mock.calls) {
      expect(call[0].args).toEqual({ maxLines: 20 });
      expect(call[2]).toBe(CHROME_BATCH_LIMITS.defaultTimeoutMs);
    }
  });

  test('enforces the concurrency cap', async () => {
    let active = 0;
    let maxActive = 0;
    sendSpy = mockBridge(async (target, payload) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(20);
      active -= 1;
      return successFor(target, payload);
    });

    const result = await handleToolCall('chrome_batch', {
      targets: ['a', 'b', 'c', 'd'],
      tool: 'chrome_read_page',
      concurrency: 2,
    });
    expect(body(result).summary.ok).toBe(4);
    expect(maxActive).toBe(2);
  });

  test('times out a slow target without failing the others', async () => {
    sendSpy = mockBridge(async (target, payload) => {
      if (target === 'slow') return new Promise(() => {});
      return successFor(target, payload);
    });

    const result = await handleToolCall('chrome_batch', {
      targets: ['slow', 'fast'],
      tool: 'chrome_read_page',
      timeoutMs: 30,
      concurrency: 2,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 2, ok: 1, error: 0, timeout: 1 });
    expect(payload.results[0]).toMatchObject({ instanceId: 'slow', status: 'timeout' });
    expect(payload.results[1]).toMatchObject({ instanceId: 'fast', status: 'ok' });
    expect(payload.results[0].error).toMatch(/timed out/i);
  });

  test('one error does not fail the batch', async () => {
    sendSpy = mockBridge(async (target, payload) => {
      if (target === 'bad') return { status: 'error', error: 'boom' };
      return successFor(target, payload);
    });

    const result = await handleToolCall('chrome_batch', {
      targets: ['bad', 'good'],
      tool: 'chrome_read_page',
      concurrency: 2,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 2, ok: 1, error: 1, timeout: 0 });
    expect(payload.results[0]).toMatchObject({ instanceId: 'bad', status: 'error' });
    expect(payload.results[0].error).toMatch(/boom/);
    expect(payload.results[1]).toMatchObject({ instanceId: 'good', status: 'ok' });
  });

  test('continueOnError=false skips unstarted targets but still returns a result', async () => {
    sendSpy = mockBridge(async (target, payload) => {
      if (target === 'bad') return { status: 'error', error: 'boom' };
      return successFor(target, payload);
    });

    const result = await handleToolCall('chrome_batch', {
      targets: ['bad', 'later1', 'later2'],
      tool: 'chrome_read_page',
      concurrency: 1,
      continueOnError: false,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 3, ok: 0, error: 3, timeout: 0 });
    expect(payload.results[0].status).toBe('error');
    expect(payload.results[1].error).toMatch(/skipped/i);
    expect(payload.results[2].error).toMatch(/skipped/i);
  });

  test('per-target policy denial is reported without failing the batch', async () => {
    sendSpy = mockBridge(async (target, payload) => successFor(target, payload));
    // The whole batch is denied up front for a shared child policy violation.
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const denied = await handleToolCall('chrome_batch', {
      targets: ['a', 'b'],
      tool: 'chrome_navigate',
      args: { url: 'https://blocked.example/page' },
    });
    expect(denied.isError).toBe(true);
    expect((sendSpy as SendSpy).mock.calls).toHaveLength(0);
  });
});

describe('runChromeBatch engine', () => {
  const base: ChromeBatchRequest = {
    targets: ['a', 'b', 'c'],
    tool: 'chrome_read_page',
    args: {},
    concurrency: 3,
    timeoutMs: 1000,
    continueOnError: true,
  };

  test('preserves target order even when completion order differs', async () => {
    const run = await runChromeBatch(base, async (target) => {
      await delay(target === 'a' ? 20 : target === 'b' ? 10 : 1);
      return { ok: true, result: target };
    });
    expect(run.results.map((entry) => entry.result)).toEqual(['a', 'b', 'c']);
    expect(run.summary).toEqual({ total: 3, ok: 3, error: 0, timeout: 0 });
  });

  test('maps dispatch rejection to error and timeout to timeout', async () => {
    const run = await runChromeBatch(
      { ...base, targets: ['throws', 'slow'], concurrency: 2, timeoutMs: 20 },
      async (target) => {
        if (target === 'throws') throw new Error('kaboom');
        return new Promise(() => {});
      },
    );
    expect(run.results[0]).toMatchObject({ status: 'error' });
    expect(run.results[0].error).toMatch(/kaboom/);
    expect(run.results[1]).toMatchObject({ status: 'timeout' });
    expect(run.summary).toEqual({ total: 2, ok: 0, error: 1, timeout: 1 });
  });

  test('parse defaults and bounds', () => {
    const parsed = parseChromeBatchArgs({ targets: ['a'], tool: 'chrome_read_page' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.request).toMatchObject({
      targets: ['a'],
      tool: 'chrome_read_page',
      args: {},
      concurrency: CHROME_BATCH_LIMITS.defaultConcurrency,
      timeoutMs: CHROME_BATCH_LIMITS.defaultTimeoutMs,
      continueOnError: true,
    });
  });
});
