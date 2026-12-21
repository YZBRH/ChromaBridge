// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES } from 'chromabridge-shared';

const mocks = vi.hoisted(() => ({
  handleCallTool: vi.fn(),
}));

vi.mock('@/entrypoints/background/tools', () => ({
  handleCallTool: mocks.handleCallTool,
}));

import { screenshotHandler } from '@/entrypoints/background/record-replay/actions/handlers/screenshot';
import { screenshotNode } from '@/entrypoints/background/record-replay/nodes/download-screenshot-attr-event-frame-loop';

const metadataOnly = {
  content: [
    { type: 'image', data: 'SU1BR0U=', mimeType: 'image/png' },
    {
      type: 'text',
      text: JSON.stringify({
        success: true,
        mimeType: 'image/png',
        width: 10,
        height: 10,
        base64Bytes: 5,
      }),
    },
  ],
  isError: false,
};

const legacyTextOnly = {
  content: [{ type: 'text', text: JSON.stringify({ success: true, base64Data: 'TEVHQUNZ' }) }],
  isError: false,
};

function actionCtx() {
  return { tabId: 5, vars: {} as Record<string, any> } as any;
}

function action(saveAs: string) {
  return { type: 'screenshot', id: 'shot', params: { saveAs } } as any;
}

beforeEach(() => {
  mocks.handleCallTool.mockReset();
});

describe('record-replay screenshot consumers', () => {
  it('action handler reads the image block and still saves to ctx.vars', async () => {
    mocks.handleCallTool.mockResolvedValue(metadataOnly);
    const ctx = actionCtx();

    const result = await screenshotHandler.run!(ctx, action('captured'));

    expect(ctx.vars.captured).toBe('SU1BR0U=');
    expect(result).toMatchObject({ status: 'success', output: { base64Data: 'SU1BR0U=' } });
    expect(mocks.handleCallTool).toHaveBeenCalledWith(
      expect.objectContaining({
        name: TOOL_NAMES.BROWSER.SCREENSHOT,
        args: expect.objectContaining({ savePng: false }),
      }),
    );
  });

  it('action handler falls back to text base64 for legacy tool results', async () => {
    mocks.handleCallTool.mockResolvedValue(legacyTextOnly);
    const ctx = actionCtx();

    const result = await screenshotHandler.run!(ctx, action('legacy'));

    expect(ctx.vars.legacy).toBe('TEVHQUNZ');
    expect(result).toMatchObject({ status: 'success', output: { base64Data: 'TEVHQUNZ' } });
  });

  it('legacy screenshot node reads the image block and still saves to ctx.vars', async () => {
    mocks.handleCallTool.mockResolvedValue(metadataOnly);
    const ctx = { vars: {} as Record<string, any> } as any;

    await screenshotNode.run(ctx, { saveAs: 'nodeShot' } as any);

    expect(ctx.vars.nodeShot).toBe('SU1BR0U=');
    expect(mocks.handleCallTool).toHaveBeenCalledWith(
      expect.objectContaining({
        name: TOOL_NAMES.BROWSER.SCREENSHOT,
        args: expect.objectContaining({ savePng: false }),
      }),
    );
  });

  it('legacy screenshot node keeps the text fallback', async () => {
    mocks.handleCallTool.mockResolvedValue(legacyTextOnly);
    const ctx = { vars: {} as Record<string, any> } as any;

    await screenshotNode.run(ctx, { saveAs: 'legacyNodeShot' } as any);

    expect(ctx.vars.legacyNodeShot).toBe('TEVHQUNZ');
  });
});
