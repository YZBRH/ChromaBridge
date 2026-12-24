import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import {
  FileHandler,
  assertSafeDownloadUrl,
  createGuardedAgent,
  isPathInside,
  isPrivateOrReservedAddress,
  nodeHttpsRequest,
  sanitizeFileName,
} from './file-handler';
import type { DownloadResponse } from './file-handler';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'chrome-mcp-files-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function modeOf(target: string): number {
  return fs.statSync(target).mode & 0o777;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('sanitizeFileName', () => {
  test('uses the fallback and keeps only the basename', () => {
    expect(sanitizeFileName(undefined, 'fallback.bin')).toBe('fallback.bin');
    expect(sanitizeFileName('report.pdf', 'fallback.bin')).toBe('report.pdf');
    expect(sanitizeFileName('nested/dir/report.pdf', 'fallback.bin')).toBe('report.pdf');
  });

  test('rejects traversal, absolute paths and NUL bytes', () => {
    for (const bad of [
      '..',
      '../secret',
      '../../etc/passwd',
      'dir/../../secret',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'file\0.txt',
      '   ',
    ]) {
      expect(() => sanitizeFileName(bad, 'fallback.bin')).toThrow();
    }
  });
});

describe('temp file writes', () => {
  test('fileName traversal, absolute paths and NUL are rejected end-to-end', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const base64Data = Buffer.from('payload').toString('base64');

    for (const fileName of ['../../escape.txt', '/tmp/escape.txt', 'bad\0name.txt']) {
      const result = await handler.handleFileRequest({
        action: 'prepareFile',
        base64Data,
        fileName,
      });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/fileName/);
    }

    expect(fs.existsSync(path.join(path.dirname(root), 'escape.txt'))).toBe(false);
  });

  test('writes land in a 0700 per-request directory with 0600 file mode', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });

    const result = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('hello').toString('base64'),
      fileName: 'hello.txt',
    });

    expect(result.success).toBe(true);
    expect(isPathInside(root, result.filePath)).toBe(true);
    expect(path.basename(result.filePath)).toBe('hello.txt');
    expect(modeOf(result.filePath)).toBe(0o600);
    expect(modeOf(path.dirname(result.filePath))).toBe(0o700);
    expect(modeOf(root)).toBe(0o700);
  });

  test('cleanup only removes files under the uploads root (prefix-safe)', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const handler = new FileHandler({ rootDir: root });

    const prepared = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('x').toString('base64'),
      fileName: 'a.bin',
    });
    expect(prepared.success).toBe(true);

    const sibling = `${root}-evil`;
    fs.mkdirSync(sibling, { recursive: true });
    const siblingFile = path.join(sibling, 'keep.txt');
    fs.writeFileSync(siblingFile, 'keep');

    const denied = await handler.handleFileRequest({
      action: 'cleanupFile',
      filePath: siblingFile,
    });
    expect(denied.success).toBe(false);
    expect(fs.existsSync(siblingFile)).toBe(true);

    const cleaned = await handler.handleFileRequest({
      action: 'cleanupFile',
      filePath: prepared.filePath,
    });
    expect(cleaned.success).toBe(true);
    expect(fs.existsSync(prepared.filePath)).toBe(false);
  });
});

describe('uploads root hardening', () => {
  test('a pre-created symlink at the uploads root is rejected', () => {
    const base = makeTempDir();
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    const root = path.join(base, 'uploads');
    fs.symlinkSync(outside, root, 'dir');

    expect(() => new FileHandler({ rootDir: root })).toThrow(/symbolic link/);
  });

  test('a non-directory uploads root is rejected', () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    fs.writeFileSync(root, 'not a directory');
    expect(() => new FileHandler({ rootDir: root })).toThrow(/not a directory/);
  });

  test('the uploads root is forced to mode 0700', () => {
    const root = path.join(makeTempDir(), 'uploads');
    fs.mkdirSync(root, { mode: 0o755 });
    fs.chmodSync(root, 0o755);

    new FileHandler({ rootDir: root });
    expect(modeOf(root)).toBe(0o700);
  });

  test('a symlinked file inside the root cannot escape the allowlist', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const outside = path.join(base, 'outside.txt');
    fs.writeFileSync(outside, 'top secret');

    const handler = new FileHandler({ rootDir: root });
    const link = path.join(root, 'link.txt');
    fs.symlinkSync(outside, link, 'file');

    const result = await handler.handleFileRequest({ action: 'readBase64File', filePath: link });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outside the allowed upload directories/);
    expect(result.base64Data).toBeUndefined();
  });

  test('a symlinked directory inside the root cannot escape the allowlist', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const outsideDir = path.join(base, 'outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top secret');

    const handler = new FileHandler({ rootDir: root });
    fs.symlinkSync(outsideDir, path.join(root, 'escape'), 'dir');

    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: path.join(root, 'escape', 'secret.txt'),
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outside the allowed upload directories/);
  });

  test('a root swapped for a symlink after startup is rejected on the next read', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const handler = new FileHandler({ rootDir: root });

    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    const secret = path.join(outside, 'secret.txt');
    fs.writeFileSync(secret, 'top secret');

    // Replace the validated root with a symlink to the attacker directory.
    fs.rmSync(root, { recursive: true, force: true });
    fs.symlinkSync(outside, root, 'dir');

    const result = await handler.handleFileRequest({ action: 'readBase64File', filePath: secret });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/symbolic link|outside the allowed upload directories/);
  });
});

describe('read allowlist', () => {
  test('reads outside the uploads directory are denied', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const handler = new FileHandler({ rootDir: root });

    const outside = path.join(base, 'outside.txt');
    fs.writeFileSync(outside, 'secret');
    try {
      const result = await handler.handleFileRequest({
        action: 'readBase64File',
        filePath: outside,
      });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/outside the allowed upload directories/);
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  test('allowlisted extra directories are readable', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const allowed = path.join(base, 'approved');
    fs.mkdirSync(allowed, { recursive: true });
    const file = path.join(allowed, 'input.txt');
    fs.writeFileSync(file, 'approved data');

    const handler = new FileHandler({ rootDir: root, allowedReadDirs: [allowed] });
    const result = await handler.handleFileRequest({ action: 'readBase64File', filePath: file });
    expect(result.success).toBe(true);
    expect(Buffer.from(result.base64Data, 'base64').toString()).toBe('approved data');
  });

  test('reads larger than maxBytes are rejected before base64 encoding', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const allowed = path.join(base, 'approved');
    fs.mkdirSync(allowed, { recursive: true });
    const file = path.join(allowed, 'large.txt');
    fs.writeFileSync(file, 'too large to read');
    const handler = new FileHandler({ rootDir: root, allowedReadDirs: [allowed] });

    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: file,
      maxBytes: 4,
    });
    expect(result.success).toBe(false);
    expect(result.base64Data).toBeUndefined();
    expect(result.error).toMatch(/over the 4 byte read limit/);
  });

  test('invalid maxBytes values are rejected', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const allowed = path.join(base, 'approved');
    fs.mkdirSync(allowed, { recursive: true });
    const file = path.join(allowed, 'small.txt');
    fs.writeFileSync(file, 'ok');
    const handler = new FileHandler({ rootDir: root, allowedReadDirs: [allowed] });

    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: file,
      maxBytes: 0,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/maxBytes must be a positive number/);
  });

  test('files prepared by the bridge can be read back and verified', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const prepared = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('round-trip').toString('base64'),
      fileName: 'round.txt',
    });
    expect(prepared.success).toBe(true);

    const read = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: prepared.filePath,
    });
    expect(read.success).toBe(true);
    expect(Buffer.from(read.base64Data, 'base64').toString()).toBe('round-trip');

    const verified = await handler.handleFileRequest({
      action: 'prepareFile',
      filePath: prepared.filePath,
    });
    expect(verified.success).toBe(true);
    expect(verified.size).toBe(10);
  });

  test('system paths are denied even when an allowlist would cover them', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root, allowedReadDirs: ['/proc'] });
    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: '/proc/self/cmdline',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/system paths/);
  });

  test('NUL bytes in read paths are rejected', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: 'x\0y',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/NUL/);
  });
});

describe('trace staging', () => {
  test('a trace staged under the uploads root can be analyzed', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const trace = JSON.stringify({ traceEvents: [{ name: 'RunTask', ts: 1000, dur: 60000 }] });

    // The performance tool stages traces with prepareFile + base64Data.
    const staged = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from(trace).toString('base64'),
      fileName: 'performance_trace_test.json',
    });
    expect(staged.success).toBe(true);
    expect(isPathInside(root, staged.filePath)).toBe(true);

    const analyzed = await handler.handleFileRequest({
      action: 'analyzeTrace',
      traceFilePath: staged.filePath,
    });
    expect(analyzed.success).toBe(true);
    expect(analyzed.summary).toBeTruthy();
  });

  test('analyzeTrace rejects files outside the allowlist with an actionable error', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const outside = path.join(base, 'trace.json');
    fs.writeFileSync(outside, JSON.stringify({ traceEvents: [] }));

    const result = await handler.handleFileRequest({
      action: 'analyzeTrace',
      traceFilePath: outside,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outside the allowed upload directories/);
    expect(result.error).toContain('CHROME_MCP_UPLOAD_DIRS');
  });

  test('readBase64File denial names CHROME_MCP_UPLOAD_DIRS and keeps blocking arbitrary files', async () => {
    const base = makeTempDir();
    const root = path.join(base, 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const outside = path.join(base, 'secret.txt');
    fs.writeFileSync(outside, 'secret');

    const result = await handler.handleFileRequest({
      action: 'readBase64File',
      filePath: outside,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('CHROME_MCP_UPLOAD_DIRS');
    expect(result.base64Data).toBeUndefined();
  });
});

describe('SSRF guards', () => {
  test('classifies loopback, private, link-local and metadata addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.10',
      '169.254.169.254',
      '100.100.100.200',
      '0.0.0.0',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
    ]) {
      expect(isPrivateOrReservedAddress(address)).toBe(true);
    }

    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700::1111']) {
      expect(isPrivateOrReservedAddress(address)).toBe(false);
    }
  });

  test('rejects http, localhost and private/reserved IP literals', async () => {
    for (const url of [
      'http://example.com/file',
      'https://localhost/file',
      'https://127.0.0.1/file',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/file',
      'https://172.16.0.1/file',
      'https://192.168.1.5/file',
      'https://[::1]/file',
    ]) {
      await expect(assertSafeDownloadUrl(url)).rejects.toThrow();
    }
    await expect(assertSafeDownloadUrl('https://8.8.8.8/file')).resolves.toBeInstanceOf(URL);
  });

  test('rejects IPv4-embedded transition ranges (compatible/NAT64/6to4/Teredo)', () => {
    for (const address of [
      '::127.0.0.1', // IPv4-compatible ::/96
      '::10.1.2.3',
      '::7f00:1',
      '::ffff:0:192.168.0.1', // IPv4-translated ::ffff:0:0/96
      '64:ff9b::192.168.0.1', // NAT64 well-known prefix
      '64:ff9b::a00:1',
      '64:ff9b:1::1', // NAT64 local-use prefix
      '2002:c0a8:0101::1', // 6to4 embedding 192.168.1.1
      '2002:7f00:0001::',
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    ]) {
      expect(isPrivateOrReservedAddress(address)).toBe(true);
    }

    // Transition prefixes are special-use even when the embedded IPv4 is
    // public, so the download guard rejects the whole range.
    expect(isPrivateOrReservedAddress('2002:0808:0808::')).toBe(true);
    expect(isPrivateOrReservedAddress('64:ff9b::8.8.8.8')).toBe(true);

    // Ordinary global IPv6 is unaffected.
    expect(isPrivateOrReservedAddress('2606:4700::1111')).toBe(false);
  });

  test('rejects transition addresses in download URLs', async () => {
    for (const url of [
      'https://[64:ff9b::808:808]/file',
      'https://[2002:0808:0808::1]/file',
      'https://[::127.0.0.1]/file',
    ]) {
      await expect(assertSafeDownloadUrl(url)).rejects.toThrow(/private\/reserved|not allowed/);
    }
  });

  test('rejects hostnames that resolve to a private address', async () => {
    await expect(
      assertSafeDownloadUrl('https://evil.test/file', async () => [
        { address: '10.0.0.1', family: 4 },
      ]),
    ).rejects.toThrow(/private\/reserved/);
  });

  test('prepareFile with an http or metadata URL never reaches the network', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });

    const http = await handler.handleFileRequest({
      action: 'prepareFile',
      fileUrl: 'http://127.0.0.1/secret',
    });
    expect(http.success).toBe(false);
    expect(http.error).toMatch(/Only https/);

    const metadata = await handler.handleFileRequest({
      action: 'prepareFile',
      fileUrl: 'https://169.254.169.254/latest/meta-data/iam/security-credentials/',
    });
    expect(metadata.success).toBe(false);
    expect(metadata.error).toMatch(/private\/reserved/);
  });
});

interface FakeResponseOptions {
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: Buffer | string[] | null;
}

function fakeResponse(options: FakeResponseOptions = {}): DownloadResponse {
  const status = options.status ?? 200;
  let body: DownloadResponse['body'] = null;
  if (options.body !== null && options.body !== undefined) {
    body = Readable.from(
      Array.isArray(options.body) ? options.body : [options.body],
    ) as unknown as DownloadResponse['body'];
  }
  return {
    status,
    statusText: options.statusText ?? '',
    headers: {
      get: (name: string) => options.headers?.[name.toLowerCase()] ?? null,
    },
    body,
  };
}

function downloadHandler(rootDir: string, requestImpl: any, extra: Record<string, any> = {}) {
  return new FileHandler({ rootDir, requestImpl, ...extra });
}

async function prepareDownload(
  handler: FileHandler,
  fileUrl: string,
  fileName?: string,
): Promise<any> {
  return handler.handleFileRequest({ action: 'prepareFile', fileUrl, fileName });
}

describe('download transport', () => {
  test('the connection-time lookup guard blocks private/reserved DNS answers', async () => {
    const agent = createGuardedAgent();
    const lookup = (agent as any).options.lookup;
    await expect(
      new Promise((resolve, reject) => {
        lookup('localhost', {}, (error: Error | null, address: string) => {
          if (error) reject(error);
          else resolve(address);
        });
      }),
    ).rejects.toThrow(/Blocked private\/reserved address/);
  });

  test('the lookup guard returns all addresses when Node asks for all:true', async () => {
    // Node 22's autoSelectFamily calls the agent lookup with options.all=true.
    // Returning a single (address, family) pair there breaks net.connect with
    // ERR_INVALID_IP_ADDRESS before the guarded request can connect.
    const lookupImpl = (_hostname: string, _options: any, callback: any) => {
      callback(null, [{ address: '93.184.216.34', family: 4 }]);
    };
    const lookup = (createGuardedAgent(lookupImpl as any) as any).options.lookup;

    const all = await new Promise((resolve, reject) => {
      lookup('example.test', { all: true }, (error: Error | null, addresses: unknown) =>
        error ? reject(error) : resolve(addresses),
      );
    });
    expect(all).toEqual([{ address: '93.184.216.34', family: 4 }]);

    const single = await new Promise((resolve, reject) => {
      lookup('example.test', {}, (error: Error | null, address: string, family: number) =>
        error ? reject(error) : resolve({ address, family }),
      );
    });
    expect(single).toEqual({ address: '93.184.216.34', family: 4 });
  });

  test('native https requests reject instead of connecting to a blocked host', async () => {
    await expect(
      nodeHttpsRequest(new URL('https://localhost:9/secret'), {
        agent: createGuardedAgent(),
        timeoutMs: 2_000,
        headers: { accept: '*/*' },
      }),
    ).rejects.toThrow(/Blocked private\/reserved address/);
  });
});

describe('downloads (redirect / SSRF / byte cap)', () => {
  test('downloads an https file into a private request directory', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const requestImpl: any = jest.fn(async () => fakeResponse({ body: Buffer.from('hello') }));
    const handler = downloadHandler(root, requestImpl);

    const result = await prepareDownload(handler, 'https://8.8.8.8/file.bin', 'saved.bin');

    expect(result.success).toBe(true);
    expect(result.size).toBe(5);
    expect(path.basename(result.filePath)).toBe('saved.bin');
    expect(modeOf(result.filePath)).toBe(0o600);
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe('hello');
    expect(requestImpl.mock.calls[0][0].toString()).toBe('https://8.8.8.8/file.bin');
    expect(requestImpl).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        timeoutMs: 30_000,
        headers: expect.objectContaining({
          accept: '*/*',
          'accept-encoding': 'identity',
          'user-agent': 'chromabridge-bridge',
        }),
      }),
    );
  });

  test('follows a relative redirect and revalidates the new URL', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const requestImpl: any = jest.fn();
    requestImpl
      .mockResolvedValueOnce(fakeResponse({ status: 302, headers: { location: '/next.bin' } }))
      .mockResolvedValueOnce(fakeResponse({ body: Buffer.from('next') }));
    const handler = downloadHandler(root, requestImpl);

    const result = await prepareDownload(handler, 'https://8.8.8.8/first.bin', 'final.bin');

    expect(result.success).toBe(true);
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe('next');
    expect(requestImpl.mock.calls[1][0].toString()).toBe('https://8.8.8.8/next.bin');
  });

  test('rejects a redirect to a private address or plain http (SSRF)', async () => {
    const root = path.join(makeTempDir(), 'uploads');

    for (const location of ['https://127.0.0.1/secret', 'http://8.8.8.8/plain']) {
      const requestImpl = jest.fn(async () => fakeResponse({ status: 302, headers: { location } }));
      const result = await prepareDownload(
        downloadHandler(root, requestImpl),
        'https://8.8.8.8/start',
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/private\/reserved|Only https/);
      expect(requestImpl).toHaveBeenCalledTimes(1);
    }
  });

  test('rejects a redirect without Location and caps the hop count', async () => {
    const root = path.join(makeTempDir(), 'uploads');

    const noLocation = await prepareDownload(
      downloadHandler(
        root,
        jest.fn(async () => fakeResponse({ status: 302 })),
      ),
      'https://8.8.8.8/start',
    );
    expect(noLocation.success).toBe(false);
    expect(noLocation.error).toMatch(/did not include a Location/);

    const requestImpl = jest.fn(async () =>
      fakeResponse({ status: 302, headers: { location: '/loop' } }),
    );
    const looped = await prepareDownload(
      downloadHandler(root, requestImpl, { maxRedirects: 1 }),
      'https://8.8.8.8/start',
    );
    expect(looped.success).toBe(false);
    expect(looped.error).toMatch(/Too many redirects/);
    expect(requestImpl).toHaveBeenCalledTimes(2);
  });

  test('rejects non-2xx responses and URLs with embedded credentials', async () => {
    const root = path.join(makeTempDir(), 'uploads');

    const notFound = await prepareDownload(
      downloadHandler(
        root,
        jest.fn(async () => fakeResponse({ status: 404, statusText: 'Not Found' })),
      ),
      'https://8.8.8.8/missing.bin',
    );
    expect(notFound.success).toBe(false);
    expect(notFound.error).toMatch(/HTTP 404/);

    const credentials = await prepareDownload(
      downloadHandler(root, jest.fn()),
      'https://user:pass@8.8.8.8/file.bin',
    );
    expect(credentials.success).toBe(false);
    expect(credentials.error).toMatch(/credentials/);
  });

  test('enforces the byte cap from Content-Length', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const requestImpl = jest.fn(async () =>
      fakeResponse({ headers: { 'content-length': '11' }, body: Buffer.from('hello world') }),
    );
    const result = await prepareDownload(
      downloadHandler(root, requestImpl, { maxDownloadBytes: 10 }),
      'https://8.8.8.8/big.bin',
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds the 10 byte limit/);
  });

  test('enforces the byte cap on a streamed body without Content-Length', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const requestImpl = jest.fn(async () => fakeResponse({ body: ['123456', '78901'] }));
    const result = await prepareDownload(
      downloadHandler(root, requestImpl, { maxDownloadBytes: 10 }),
      'https://8.8.8.8/big.bin',
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds the 10 byte limit/);
  });

  test('rejects a truncated streamed body instead of saving partial data', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const requestImpl = jest.fn(async () => {
      const stream: any = Readable.from([Buffer.from('partial')]);
      stream.complete = false;
      return {
        status: 200,
        statusText: 'OK',
        headers: { get: () => null },
        body: stream,
      };
    });
    const result = await prepareDownload(
      downloadHandler(root, requestImpl),
      'https://8.8.8.8/truncated.bin',
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/interrupted before completion/);
  });

  test('accepts an empty body and derives a collision-safe name from the URL', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const empty = await prepareDownload(
      downloadHandler(
        root,
        jest.fn(async () => fakeResponse({ body: null })),
      ),
      'https://8.8.8.8/empty.bin',
      'empty.bin',
    );
    expect(empty.success).toBe(true);
    expect(empty.size).toBe(0);

    const derived = await prepareDownload(
      downloadHandler(
        root,
        jest.fn(async () => fakeResponse({ body: Buffer.from('x') })),
      ),
      'https://8.8.8.8/path/report.pdf',
    );
    expect(derived.success).toBe(true);
    expect(path.basename(derived.filePath)).toMatch(/^report-[0-9a-f]{8}\.pdf$/);
  });
});

describe('upload caps, cleanup scheduling and staged files', () => {
  test('rejects uploads over maxUploadBytes before writing', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root, maxUploadBytes: 4 });
    const result = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('12345').toString('base64'),
      fileName: 'big.txt',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exceeds the 4 byte limit/);
    const ok = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('1234').toString('base64'),
      fileName: 'ok.txt',
    });
    expect(ok.success).toBe(true);
  });

  test('stages HAR/trace files verbatim without redaction', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    const handler = new FileHandler({ rootDir: root });
    const har = JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            request: {
              url: 'https://example.test/api?token=supersecret',
              headers: [{ name: 'Authorization', value: 'Bearer super-secret-token' }],
            },
            response: { headers: [{ name: 'Set-Cookie', value: 'session=abc123secret' }] },
          },
        ],
      },
    });
    const staged = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from(har).toString('base64'),
      fileName: 'network-capture-tab1-2026.har',
    });
    expect(staged.success).toBe(true);
    expect(staged.redacted).toBeUndefined();
    const written = fs.readFileSync(staged.filePath, 'utf8');
    expect(written).toContain('super-secret-token');
    expect(written).toContain('supersecret');
    expect(written).toContain('abc123secret');
    expect(written).not.toContain('[REDACTED');
    expect(() => JSON.parse(written)).not.toThrow();

    const trace = JSON.stringify({
      traceEvents: [{ name: 'fetch', args: { authorization: 'Bearer trace-secret-token' } }],
    });
    const stagedTrace = await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from(trace).toString('base64'),
      fileName: 'performance_trace_test.json',
    });
    expect(stagedTrace.success).toBe(true);
    const traceText = fs.readFileSync(stagedTrace.filePath, 'utf8');
    expect(traceText).toContain('trace-secret-token');
  });

  test('cleanupOldFiles removes stale uploads and prepareFile triggers throttled cleanup', async () => {
    const root = path.join(makeTempDir(), 'uploads');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const handler = new FileHandler({ rootDir: root });
    const oldFile = path.join(root, 'old.bin');
    const freshFile = path.join(root, 'fresh.bin');
    fs.writeFileSync(oldFile, 'old');
    fs.writeFileSync(freshFile, 'fresh');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, twoHoursAgo, twoHoursAgo);

    await handler.handleFileRequest({
      action: 'prepareFile',
      base64Data: Buffer.from('new').toString('base64'),
      fileName: 'new.txt',
    });
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(freshFile)).toBe(true);
  });
});
