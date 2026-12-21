// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../entrypoints/background/native-host', () => ({
  callNativeFileOperation: vi.fn().mockResolvedValue({ success: false }),
}));

import { fileUploadTool } from '../entrypoints/background/tools/browser/file-upload';
import { networkRequestTool } from '../entrypoints/background/tools/browser/network-request';

function installChrome(): void {
  (globalThis as any).chrome = {
    runtime: { id: 'test-extension-id' },
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(null),
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([]) },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
}

let logged: unknown[] = [];
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  installChrome();
  logged = [];
  logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args);
  });
  errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args);
  });
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('tool logging redaction', () => {
  it('file-upload logs a shape, never paths or base64 payloads', async () => {
    await fileUploadTool.execute({
      selector: 'input[type=file]',
      filePath: '/home/secret/private/input.pdf',
      base64Data: 'QUJDREVGRw==SECRET_BASE64',
      fileName: 'input.pdf',
    });

    const text = JSON.stringify(logged);
    expect(text).not.toContain('/home/secret/private/input.pdf');
    expect(text).not.toContain('QUJDREVGRw==SECRET_BASE64');
    expect(text).toContain('"source":"path"');
  });

  it('network-request logs no URL query, header values, cookies or body', async () => {
    await networkRequestTool.execute({
      url: 'https://example.com/api?token=SECRET_QUERY_TOKEN',
      method: 'POST',
      headers: {
        Authorization: 'Bearer SECRET_AUTH_TOKEN',
        Cookie: 'sid=SECRET_COOKIE',
        'Content-Type': 'application/json',
      },
      body: '{"password":"SECRET_BODY"}',
    });

    const text = JSON.stringify(logged);
    for (const secret of [
      'SECRET_QUERY_TOKEN',
      'SECRET_AUTH_TOKEN',
      'SECRET_COOKIE',
      'SECRET_BODY',
      'password',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"headerCount":3');
    expect(text).toContain('https://example.com/api');
  });
});
