// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clickTool } from '../../entrypoints/background/tools/browser/interaction';

interface SentMessage {
  action: string;
  [key: string]: any;
}

const state: {
  messages: SentMessage[];
  options: Array<{ action: string; options: any }>;
  labelResponse: any;
  clickResponse: any;
} = {
  messages: [],
  options: [],
  labelResponse: { success: true, ref: 'ref_9', label: 'Save', role: 'button', matchCount: 2 },
  clickResponse: {
    success: true,
    message: 'Element clicked successfully',
    elementInfo: { tagName: 'BUTTON', clickMethod: 'ref' },
    navigationOccurred: false,
    strategy: 'events',
  },
};

function body(result: any): any {
  return JSON.parse(result.content[0].text as string);
}

function errorText(result: any): string {
  return (result.content[0] as any).text as string;
}

beforeEach(() => {
  state.messages = [];
  state.options = [];
  state.labelResponse = {
    success: true,
    ref: 'ref_9',
    label: 'Save',
    role: 'button',
    matchCount: 2,
  };
  state.clickResponse = {
    success: true,
    message: 'Element clicked successfully',
    elementInfo: { tagName: 'BUTTON', clickMethod: 'ref' },
    navigationOccurred: false,
    strategy: 'events',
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
      sendMessage: vi.fn(async (_tabId: number, message: SentMessage, options?: any) => {
        if (String(message.action).endsWith('_ping')) return { status: 'pong' };
        state.messages.push(message);
        state.options.push({ action: message.action, options });
        if (message.action === 'findRefByLabel') return state.labelResponse;
        if (message.action === 'clickElement') return state.clickResponse;
        return {};
      }),
    },
    scripting: { executeScript: vi.fn(async () => []) },
  };
});

function sent(action: string): SentMessage | undefined {
  return state.messages.find((message) => message.action === action);
}

describe('chrome_click_element label lookup', () => {
  it('resolves a label to a ref and forwards strategy', async () => {
    const result = await clickTool.execute({
      label: 'Save',
      selector: '#ignored',
      role: ['button', 'link'],
      nth: 1,
      caseInsensitive: true,
      strategy: 'native',
      tabId: 1,
    });

    const lookup = sent('findRefByLabel');
    expect(state.options.find((entry) => entry.action === 'findRefByLabel')?.options).toMatchObject(
      { frameId: 0 },
    );
    expect(lookup).toMatchObject({
      label: 'Save',
      role: ['button', 'link'],
      nth: 1,
      caseInsensitive: true,
    });

    const click = sent('clickElement');
    expect(click).toMatchObject({ ref: 'ref_9', strategy: 'native' });
    expect(click?.selector).toBeUndefined();

    const payload = body(result);
    expect(payload.success).toBe(true);
    expect(payload.clickMethod).toBe('label');
    expect(payload.strategy).toBe('events');
    expect(payload.label).toBe('Save');
    expect(payload.role).toBe('button');
    expect(payload.matchedCount).toBe(2);
  });

  it('returns label-lookup candidates when nothing matches', async () => {
    state.labelResponse = {
      success: false,
      message: 'No element matched label "Nope"',
      matchCount: 0,
      candidates: [],
    };

    const result = await clickTool.execute({ label: 'Nope', tabId: 1 });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Label lookup failed');
    expect(errorText(result)).toContain('No element matched label');
    expect(sent('clickElement')).toBeUndefined();
  });

  it('rejects label combined with coordinates', async () => {
    const result = await clickTool.execute({
      label: 'Save',
      coordinates: { x: 1, y: 2 },
      tabId: 1,
    });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('label cannot be combined with coordinates');
    expect(state.messages).toHaveLength(0);
  });

  it('requires at least one target', async () => {
    const result = await clickTool.execute({ tabId: 1 });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Provide label, ref, selector or coordinates');
  });

  it('defaults manual clicks to the events strategy', async () => {
    state.clickResponse.strategy = 'events';
    await clickTool.execute({ selector: '#go', tabId: 1 });

    expect(sent('clickElement')).toMatchObject({ selector: '#go', strategy: 'events' });
  });
});
