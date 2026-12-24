import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  compressImage,
  cropAndResizeImage,
  readImageDimensions,
  splitDataUrl,
} from '@/utils/image-utils';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpegHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08], 0);
  bytes.set([(height >> 8) & 0xff, height & 0xff], 7);
  bytes.set([(width >> 8) & 0xff, width & 0xff], 9);
  return bytes;
}

function webpVp8xHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function stubCanvasEnvironment(bitmap: { width: number; height: number; close: () => void }): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ blob: vi.fn().mockResolvedValue(new Blob(['x'])) }),
  );
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
  class FakeOffscreenCanvas {
    constructor(
      public width: number,
      public height: number,
    ) {}
    getContext() {
      return { drawImage: vi.fn() };
    }
    convertToBlob() {
      return Promise.resolve(new Blob(['img'], { type: 'image/jpeg' }));
    }
  }
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  class FakeFileReader {
    result: string | null = null;
    onloadend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() {
      this.result = 'data:image/jpeg;base64,aW1n';
      this.onloadend?.();
    }
  }
  vi.stubGlobal('FileReader', FakeFileReader);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('image-utils', () => {
  it('splits data URLs and falls back for raw base64', () => {
    expect(splitDataUrl('data:image/png;base64,AAAA')).toEqual({
      mimeType: 'image/png',
      base64: 'AAAA',
    });
    expect(splitDataUrl('AAAA')).toEqual({ mimeType: 'application/octet-stream', base64: 'AAAA' });
  });

  it('reads PNG, JPEG and WebP dimensions from header bytes', () => {
    expect(readImageDimensions(toBase64(pngHeader(800, 600)))).toEqual({
      width: 800,
      height: 600,
      format: 'png',
    });
    expect(readImageDimensions(`data:image/jpeg;base64,${toBase64(jpegHeader(320, 240))}`)).toEqual(
      { width: 320, height: 240, format: 'jpeg' },
    );
    expect(readImageDimensions(toBase64(webpVp8xHeader(1024, 768)))).toEqual({
      width: 1024,
      height: 768,
      format: 'webp',
    });
    expect(readImageDimensions('aGVsbG8=')).toBeNull();
  });

  it('closes the decoded bitmap after cropping', async () => {
    const close = vi.fn();
    stubCanvasEnvironment({ width: 100, height: 100, close });

    const canvas = await cropAndResizeImage('data:image/png;base64,AA==', {
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });

    expect(canvas.width).toBe(50);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('closes the decoded bitmap after compression', async () => {
    const close = vi.fn();
    stubCanvasEnvironment({ width: 200, height: 100, close });

    const result = await compressImage('data:image/png;base64,AA==', { scale: 0.5 });

    expect(result).toEqual({
      dataUrl: 'data:image/jpeg;base64,aW1n',
      mimeType: 'image/jpeg',
      width: 100,
      height: 50,
    });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
