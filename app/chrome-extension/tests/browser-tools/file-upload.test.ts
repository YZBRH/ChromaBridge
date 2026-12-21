// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ callNativeFileOperation: vi.fn() }));
vi.mock('../../entrypoints/background/native-host', () => ({
  callNativeFileOperation: native.callNativeFileOperation,
}));
vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    withSession: vi.fn(async (_tabId: number, _tag: string, fn: () => Promise<void>) => fn()),
    sendCommand: vi.fn(async () => ({ result: { value: { count: 1 } } })),
  },
}));

import { fileUploadTool } from '../../entrypoints/background/tools/browser/file-upload';

beforeEach(() => {
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: 'https://example.com/', active: true })),
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com/', active: true }]),
      sendMessage: vi.fn(),
    },
  };
});

describe('chrome_upload_file local path errors', () => {
  it('tells the user about the bridge upload allowlist when a path is rejected', async () => {
    native.callNativeFileOperation.mockResolvedValue({
      success: false,
      error:
        'Failed to read file: File is outside the allowed upload directories: /home/user/secret.txt. ' +
        'Stage it under the uploads directory or set CHROME_MCP_UPLOAD_DIRS to an explicit directory.',
    });

    const result = await fileUploadTool.execute({
      selector: 'input[type=file]',
      filePath: '/home/user/secret.txt',
      tabId: 1,
    });

    expect(result.isError).toBe(true);
    const text = (result.content[0] as any).text as string;
    expect(text).toContain('CHROME_MCP_UPLOAD_DIRS');
    expect(text).toMatch(/bridge uploads directory/);
  });

  it('does not echo base64 payloads in the error path', async () => {
    native.callNativeFileOperation.mockResolvedValue({
      success: false,
      error: 'File is outside the allowed upload directories',
    });

    const result = await fileUploadTool.execute({
      selector: 'input[type=file]',
      filePath: '/home/user/secret.txt',
      tabId: 1,
    });

    const text = (result.content[0] as any).text as string;
    expect(text).not.toContain('base64,');
  });
});
