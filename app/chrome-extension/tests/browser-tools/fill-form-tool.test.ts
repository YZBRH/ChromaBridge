// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fillFormTool } from '../../entrypoints/background/tools/browser/interaction';

interface BatchCall {
  action: string;
  mode?: string;
  stopOnError?: boolean;
  targets?: any[];
  advance?: any;
}

const state: {
  batchCalls: BatchCall[];
  fillCalls: any[];
  batchResponse: any;
  elementResponse: any;
} = {
  batchCalls: [],
  fillCalls: [],
  batchResponse: { ok: true, mode: 'fill', results: [] },
  elementResponse: {
    success: true,
    message: 'Element filled successfully',
    elementInfo: { tagName: 'INPUT' },
  },
};

function body(result: any): any {
  return JSON.parse(result.content[0].text as string);
}

beforeEach(() => {
  state.batchCalls = [];
  state.fillCalls = [];
  state.batchResponse = { ok: true, mode: 'fill', results: [] };
  state.elementResponse = {
    success: true,
    message: 'Element filled successfully',
    elementInfo: { tagName: 'INPUT' },
  };

  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 9,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn(async () => [{ id: 1, windowId: 9, active: true, url: 'https://example.com/' }]),
      sendMessage: vi.fn(async (_tabId: number, message: any) => {
        if (String(message.action).endsWith('_ping')) return { status: 'pong' };
        if (message.action === 'fillFormBatch') {
          state.batchCalls.push(message);
          return state.batchResponse;
        }
        if (message.action === 'fillElement') {
          state.fillCalls.push(message);
          return state.elementResponse;
        }
        return {};
      }),
    },
    scripting: { executeScript: vi.fn(async () => []) },
  };
});

describe('chrome_fill_form batch path', () => {
  it('sends fields as one fillFormBatch request and aggregates per-field results', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'fill',
      results: [
        {
          index: 0,
          target: 'label "Email"',
          action: 'fill',
          success: true,
          widget: 'text',
          driver: 'native-setter',
          message: 'Filled text input',
        },
        {
          index: 1,
          target: 'label "Agree"',
          action: 'check',
          success: false,
          widget: 'checkbox',
          driver: 'native-click',
          error: 'Element is not visible',
        },
      ],
    };

    const result = await fillFormTool.execute({
      fields: [
        { label: 'Email', value: 'a@b.c' },
        { label: 'Agree', value: true },
      ],
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload).toMatchObject({ success: false, filled: 1, failed: 1 });
    expect(payload.results).toHaveLength(2);
    expect(payload.results[0]).toMatchObject({
      index: 0,
      target: 'label "Email"',
      widget: 'text',
      driver: 'native-setter',
      success: true,
    });
    expect(state.batchCalls).toHaveLength(1);
    expect(state.batchCalls[0]).toMatchObject({
      action: 'fillFormBatch',
      mode: 'fill',
      targets: [
        { kind: 'field', index: 0, label: 'Email', value: 'a@b.c' },
        { kind: 'field', index: 1, label: 'Agree', value: true },
      ],
    });
    expect(state.fillCalls).toHaveLength(0);
  });

  it('maps fillJson keys to fillJson targets, including duplicate suffixes', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'fill',
      results: [
        {
          index: 0,
          target: 'fillJson "Name#2"',
          action: 'fill',
          success: true,
          widget: 'text',
          driver: 'native-setter',
        },
      ],
    };

    await fillFormTool.execute({
      fillJson: { 'Name#2': 'second' },
      tabId: 1,
    });

    expect(state.batchCalls[0].targets).toEqual([
      { kind: 'fillJson', index: 0, key: 'Name#2', value: 'second' },
    ]);
  });

  it('passes probe and dryRun modes through and reports zero filled for read-only modes', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'probe',
      results: [
        {
          index: 0,
          target: 'selector "#email"',
          action: 'fill',
          success: true,
          widget: 'text',
          driver: 'native-setter',
          planned: true,
        },
      ],
    };

    const probe = await fillFormTool.execute({
      fields: [{ selector: '#email', value: 'x' }],
      probe: true,
      tabId: 1,
    });
    expect(state.batchCalls[0].mode).toBe('probe');
    expect(body(probe)).toMatchObject({ success: true, filled: 0, failed: 0 });

    state.batchCalls = [];
    state.batchResponse = { ok: true, mode: 'dryRun', results: [] };
    const dryRun = await fillFormTool.execute({
      fields: [{ selector: '#email', value: 'x' }],
      dryRun: true,
      tabId: 1,
    });
    expect(state.batchCalls[0].mode).toBe('dryRun');
    expect(body(dryRun)).toMatchObject({ success: true, filled: 0, failed: 0 });
  });

  it('forwards stopOnError, advance and upload actions', async () => {
    state.batchResponse = { ok: true, mode: 'fill', results: [] };

    const result = await fillFormTool.execute({
      fields: [{ selector: '#file', value: '/tmp/a.txt', action: 'upload' }],
      advance: { label: 'Next' },
      stopOnError: true,
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    expect(state.batchCalls[0]).toMatchObject({
      stopOnError: true,
      advance: { label: 'Next' },
      targets: [
        { kind: 'field', index: 0, selector: '#file', value: '/tmp/a.txt', action: 'upload' },
      ],
    });
  });

  it('passes through tags and ARIA slider driver results', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'fill',
      results: [
        {
          index: 0,
          target: 'selector "#tags"',
          action: 'fill',
          success: true,
          widget: 'tags',
          driver: 'tags-enter',
          value: 'React',
        },
        {
          index: 1,
          target: 'selector "#slider"',
          action: 'fill',
          success: true,
          widget: 'slider',
          driver: 'aria-slider',
          value: 50,
        },
      ],
    };

    const result = await fillFormTool.execute({
      fields: [
        { selector: '#tags', value: 'React' },
        { selector: '#slider', value: 50 },
      ],
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload).toMatchObject({ success: true, filled: 2, failed: 0 });
    expect(payload.results.map((item: any) => item.driver)).toEqual(['tags-enter', 'aria-slider']);
  });

  it('returns a tool error when the page helper fails to start', async () => {
    state.batchResponse = { ok: false, error: 'helper exploded' };

    const result = await fillFormTool.execute({
      fields: [{ selector: '#email', value: 'x' }],
      tabId: 1,
    });

    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('helper exploded');
  });

  it('rejects calls with no targets at all', async () => {
    const result = await fillFormTool.execute({ tabId: 1 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/elements must be a non-empty array/);
  });
});

describe('chrome_fill_form legacy elements path', () => {
  it('still uses one fillElement call per element and keeps the old result shape', async () => {
    const result = await fillFormTool.execute({
      elements: [
        { ref: 'ref_a', value: 'a' },
        { selector: '#b', value: 'b' },
      ],
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    const payload = body(result);
    expect(payload).toMatchObject({ success: true, filled: 2, failed: 0 });
    expect(payload.results[0]).toMatchObject({
      index: 0,
      success: true,
      ref: 'ref_a',
      message: 'Element filled successfully',
      elementInfo: { tagName: 'INPUT' },
    });
    expect(payload.results[1]).toMatchObject({
      index: 1,
      success: true,
      selector: '#b',
    });
    expect(state.fillCalls).toHaveLength(2);
    expect(state.batchCalls).toHaveLength(0);
  });

  it('honours stopOnError on the legacy path', async () => {
    state.elementResponse = { error: 'boom' };

    const result = await fillFormTool.execute({
      elements: [
        { ref: 'ref_a', value: 'a' },
        { ref: 'ref_b', value: 'b' },
      ],
      stopOnError: true,
      tabId: 1,
    });

    const payload = body(result);
    expect(payload.success).toBe(false);
    expect(payload.failed).toBe(1);
    expect(payload.results).toHaveLength(1);
    expect(state.fillCalls).toHaveLength(1);
  });

  it('runs legacy elements before batch fields and keeps indices sequential', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'fill',
      results: [
        {
          index: 1,
          target: 'label "Email"',
          action: 'fill',
          success: true,
          widget: 'text',
          driver: 'native-setter',
        },
      ],
    };

    const result = await fillFormTool.execute({
      elements: [{ ref: 'ref_a', value: 'a' }],
      fields: [{ label: 'Email', value: 'a@b.c' }],
      tabId: 1,
    });

    const payload = body(result);
    expect(payload.results.map((item: any) => item.index)).toEqual([0, 1]);
    expect(state.fillCalls).toHaveLength(1);
    expect(state.batchCalls[0].targets).toEqual([
      { kind: 'field', index: 1, label: 'Email', value: 'a@b.c' },
    ]);
  });

  it('probes elements through the batch helper instead of filling them', async () => {
    state.batchResponse = {
      ok: true,
      mode: 'probe',
      results: [
        {
          index: 0,
          target: 'ref "ref_a"',
          action: 'fill',
          success: true,
          widget: 'text',
          driver: 'native-setter',
          planned: true,
        },
      ],
    };

    const result = await fillFormTool.execute({
      elements: [{ ref: 'ref_a', value: 'a' }],
      probe: true,
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    expect(state.fillCalls).toHaveLength(0);
    expect(state.batchCalls[0].targets).toEqual([
      { kind: 'element', index: 0, ref: 'ref_a', value: 'a' },
    ]);
  });
});
