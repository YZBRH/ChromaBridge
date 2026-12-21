import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHROME_BATCH_LIMITS,
  parseChromeBatchArgs,
  type ChromeBatchRequest,
} from 'chromabridge-shared';
import {
  batchTool,
  createLocalBatchDispatcher,
  executeChromeBatchRequest,
} from '../../entrypoints/background/tools/browser/batch';

function body(result: any): any {
  const text = textOf(result);
  return JSON.parse(String(text));
}

function textOf(result: any): string {
  return String(result?.content?.find((item: any) => item?.type === 'text')?.text ?? '');
}

function baseRequest(overrides: Partial<ChromeBatchRequest> = {}): ChromeBatchRequest {
  return {
    targets: ['a', 'b'],
    tool: 'chrome_read_page',
    args: {},
    concurrency: 2,
    timeoutMs: 1000,
    continueOnError: true,
    ...overrides,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  // restoreMocks resets the global chrome mocks between tests; install the
  // storage identity surface this tool reads.
  const chromeMock = (globalThis as any).chrome;
  chromeMock.storage.local.get = vi.fn().mockResolvedValue({});
  chromeMock.storage.local.set = vi.fn().mockResolvedValue(undefined);
  chromeMock.runtime.getPlatformInfo = vi.fn().mockResolvedValue({ os: 'linux', arch: 'x64' });
});

describe('chrome_batch background tool validation', () => {
  it('rejects recursion, bridge-level tools and invalid limits', async () => {
    const recursion = await batchTool.execute({ targets: ['a'], tool: 'chrome_batch' });
    expect(recursion.isError).toBe(true);
    expect(textOf(recursion)).toMatch(/recursion/i);

    const bridgeOnly = await batchTool.execute({
      targets: ['a'],
      tool: 'chrome_list_instances',
    });
    expect(textOf(bridgeOnly)).toMatch(/bridge-level/i);

    const tooMany = await batchTool.execute({
      targets: Array.from({ length: CHROME_BATCH_LIMITS.maxTargets + 1 }, (_, i) => `i${i}`),
      tool: 'chrome_read_page',
    });
    expect(textOf(tooMany)).toMatch(/at most 8/i);

    for (const concurrency of [0, 5, 2.5]) {
      const denied = await batchTool.execute({
        targets: ['a'],
        tool: 'chrome_read_page',
        concurrency,
      });
      expect(textOf(denied)).toMatch(/concurrency/i);
    }

    const badTimeout = await batchTool.execute({
      targets: ['a'],
      tool: 'chrome_read_page',
      timeoutMs: CHROME_BATCH_LIMITS.maxTimeoutMs + 1,
    });
    expect(textOf(badTimeout)).toMatch(/timeoutMs/i);
  });

  it('parses defaults and accepts alias targets', () => {
    const parsed = parseChromeBatchArgs({
      targets: ['background', 'user', 'active'],
      tool: 'chrome_read_page',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.request.concurrency).toBe(CHROME_BATCH_LIMITS.defaultConcurrency);
    expect(parsed.request.timeoutMs).toBe(CHROME_BATCH_LIMITS.defaultTimeoutMs);
    expect(parsed.request.continueOnError).toBe(true);
  });
});

describe('chrome_batch background tool aggregation', () => {
  it('preserves target order while running in parallel', async () => {
    const result = await executeChromeBatchRequest(
      baseRequest({ targets: ['a', 'b', 'c'] }),
      async (target) => {
        await delay(target === 'a' ? 20 : target === 'b' ? 10 : 1);
        return { ok: true, result: { target } };
      },
    );
    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 3, ok: 3, error: 0, timeout: 0 });
    expect(payload.results.map((entry: any) => entry.instanceId)).toEqual(['a', 'b', 'c']);
    expect(payload.results.map((entry: any) => entry.result.target)).toEqual(['a', 'b', 'c']);
  });

  it('times out one target without failing the others', async () => {
    const result = await executeChromeBatchRequest(
      baseRequest({ targets: ['slow', 'fast'], timeoutMs: 25 }),
      async (target) => {
        if (target === 'slow') return new Promise(() => {});
        return { ok: true, result: { target } };
      },
    );
    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 2, ok: 1, error: 0, timeout: 1 });
    expect(payload.results[0]).toMatchObject({ instanceId: 'slow', status: 'timeout' });
    expect(payload.results[1]).toMatchObject({ instanceId: 'fast', status: 'ok' });
  });

  it('reports one error without failing the batch', async () => {
    const result = await executeChromeBatchRequest(
      baseRequest({ targets: ['bad', 'good'] }),
      async (target) => {
        if (target === 'bad') return { ok: false, error: 'boom' };
        return { ok: true, result: { target } };
      },
    );
    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload.summary).toEqual({ total: 2, ok: 1, error: 1, timeout: 0 });
    expect(payload.results[0]).toMatchObject({ instanceId: 'bad', status: 'error' });
    expect(payload.results[0].error).toMatch(/boom/);
  });
});

describe('chrome_batch local dispatcher', () => {
  it('rejects targets that do not belong to this instance', async () => {
    const dispatch = await createLocalBatchDispatcher();
    const outcome = await dispatch('some-other-browser', 'chrome_read_page', {}, 1000);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/not this browser instance/i);
  });
});
