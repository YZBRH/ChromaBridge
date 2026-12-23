/**
 * Image processing utility functions
 */

/** Split a data URL into MIME type and base64 payload. */
export function splitDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return { mimeType: 'application/octet-stream', base64: dataUrl };
  return { mimeType: match[1], base64: match[2] };
}

/** Decode a base64 payload to bytes without going through a data URL/fetch. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Create an ImageBitmap directly from a base64 payload (no data URL round-trip). */
export async function createImageBitmapFromBase64(
  base64: string,
  mimeType = 'image/png',
): Promise<ImageBitmap> {
  const bytes = base64ToBytes(base64);
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return await createImageBitmap(new Blob([buffer], { type: mimeType }));
}

/** Encode an ImageBitmap/canvas to a base64 payload (without the data URL prefix). */
async function canvasToBase64(
  canvas: OffscreenCanvas,
  format: string,
  quality?: number,
): Promise<string> {
  const blob = await canvas.convertToBlob({
    type: format,
    quality: format === 'image/jpeg' ? quality : undefined,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Chunked conversion avoids call stack limits on very large images.
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export interface ImageDimensions {
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp' | 'unknown';
}

/**
 * Read image dimensions straight from the encoded header.
 *
 * This replaces decoding the whole bitmap just to learn its width/height,
 * which used to cost 40-100 ms per screenshot.
 */
export function readImageDimensions(
  dataUrlOrBase64: string,
  mimeHint?: string,
): ImageDimensions | null {
  let base64 = dataUrlOrBase64;
  let _mimeType = mimeHint || '';
  if (base64.startsWith('data:')) {
    const split = splitDataUrl(base64);
    base64 = split.base64;
    _mimeType = split.mimeType;
  }
  // 512 KB of base64 is ~384 KB of bytes, enough for any JPEG SOF header.
  const headerBase64 = base64.slice(0, Math.min(base64.length, 512 * 1024));
  const headerLen = headerBase64.length - (headerBase64.length % 4);
  if (headerLen <= 0) return null;
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(headerBase64.slice(0, headerLen));
  } catch {
    return null;
  }
  if (bytes.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, then IHDR width/height at offsets 16/20.
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes.length >= 24
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    if (width > 0 && height > 0) return { width, height, format: 'png' };
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height, format: 'webp' };
    }
  }

  // JPEG: walk markers until a Start Of Frame segment.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (segmentLength < 2) break;
      // SOF0/1/2/3/5/6/7/9/10/11/13/14/15: C0-CF except C4 (DHT), C8 (JPG), CC (DAC).
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        if (width > 0 && height > 0) return { width, height, format: 'jpeg' };
        break;
      }
      offset += 2 + segmentLength;
    }
  }

  return null;
}

/**
 * Resize/decode-once helper: decode the source image, draw it into the target
 * canvas, and encode the result exactly once.
 */
export async function resizeAndEncodeImage(
  sourceBase64: string,
  sourceMimeType: string,
  targetWidth: number,
  targetHeight: number,
  outputFormat: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png',
  quality?: number,
): Promise<{ base64: string; width: number; height: number; mimeType: string }> {
  const bitmap = await createImageBitmapFromBase64(sourceBase64, sourceMimeType);
  const width = Math.max(1, Math.round(targetWidth));
  const height = Math.max(1, Math.round(targetHeight));
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to get canvas context');
    ctx.drawImage(bitmap, 0, 0, width, height);
    return {
      base64: await canvasToBase64(canvas, outputFormat, quality),
      width,
      height,
      mimeType: outputFormat,
    };
  } finally {
    (bitmap as { close?: () => void }).close?.();
  }
}

/**
 * Create ImageBitmap from data URL (for OffscreenCanvas)
 * @param dataUrl Image data URL
 * @returns Created ImageBitmap object
 */
export async function createImageBitmapFromUrl(dataUrl: string): Promise<ImageBitmap> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  return await createImageBitmap(blob);
}

/**
 * One piece of a stitched screenshot. Pass an already-decoded bitmap when the
 * caller wants to release the (large) base64 string as soon as each part is
 * captured; otherwise a data URL is accepted and decoded here.
 */
export interface StitchImagePart {
  dataUrl?: string;
  bitmap?: ImageBitmap;
  y: number;
}

/**
 * Stitch multiple image parts onto a single canvas. Owns and closes every
 * bitmap it consumes (whether supplied or decoded here).
 * @param parts Array of image parts, each containing a dataUrl or bitmap and y coordinate
 * @param totalWidthPx Total width (pixels)
 * @param totalHeightPx Total height (pixels)
 * @returns Stitched canvas
 */
export async function stitchImages(
  parts: StitchImagePart[],
  totalWidthPx: number,
  totalHeightPx: number,
): Promise<OffscreenCanvas> {
  const canvas = new OffscreenCanvas(totalWidthPx, totalHeightPx);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Unable to get canvas context');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (const part of parts) {
    let img: ImageBitmap | undefined;
    try {
      img =
        part.bitmap ?? (part.dataUrl ? await createImageBitmapFromUrl(part.dataUrl) : undefined);
      if (!img) throw new Error('stitch part has neither a bitmap nor a dataUrl');
      const sx = 0;
      const sy = 0;
      const sWidth = img.width;
      let sHeight = img.height;
      const dy = part.y;

      if (dy + sHeight > totalHeightPx) {
        sHeight = totalHeightPx - dy;
      }

      if (sHeight <= 0) continue;

      ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, dy, sWidth, sHeight);
    } catch (error) {
      console.error(`Error stitching image part at y=${part.y}:`, error);
    } finally {
      img?.close?.();
    }
  }
  return canvas;
}

/**
 * Crop image (from dataURL) to specified rectangle and resize
 * @param originalDataUrl Original image data URL
 * @param cropRectPx Crop rectangle (physical pixels)
 * @param dpr Device pixel ratio
 * @param targetWidthOpt Optional target output width (CSS pixels)
 * @param targetHeightOpt Optional target output height (CSS pixels)
 * @returns Cropped canvas
 */
export async function cropAndResizeImage(
  originalDataUrl: string,
  cropRectPx: { x: number; y: number; width: number; height: number },
  dpr: number = 1,
  targetWidthOpt?: number,
  targetHeightOpt?: number,
): Promise<OffscreenCanvas> {
  const img = await createImageBitmapFromUrl(originalDataUrl);

  let sx = cropRectPx.x;
  let sy = cropRectPx.y;
  let sWidth = cropRectPx.width;
  let sHeight = cropRectPx.height;

  // Ensure crop area is within image boundaries
  if (sx < 0) {
    sWidth += sx;
    sx = 0;
  }
  if (sy < 0) {
    sHeight += sy;
    sy = 0;
  }
  if (sx + sWidth > img.width) {
    sWidth = img.width - sx;
  }
  if (sy + sHeight > img.height) {
    sHeight = img.height - sy;
  }

  if (sWidth <= 0 || sHeight <= 0) {
    throw new Error(
      'Invalid calculated crop size (<=0). Element may not be visible or fully captured.',
    );
  }

  const finalCanvasWidthPx = targetWidthOpt ? targetWidthOpt * dpr : sWidth;
  const finalCanvasHeightPx = targetHeightOpt ? targetHeightOpt * dpr : sHeight;

  const canvas = new OffscreenCanvas(finalCanvasWidthPx, finalCanvasHeightPx);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Unable to get canvas context');
  }

  ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, finalCanvasWidthPx, finalCanvasHeightPx);

  return canvas;
}

/**
 * Convert canvas to data URL
 * @param canvas Canvas
 * @param format Image format
 * @param quality JPEG quality (0-1)
 * @returns Data URL
 */
export async function canvasToDataURL(
  canvas: OffscreenCanvas,
  format: string = 'image/png',
  quality?: number,
): Promise<string> {
  const blob = await canvas.convertToBlob({
    type: format,
    quality: format === 'image/jpeg' ? quality : undefined,
  });

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Compress a base64 image without the data URL/fetch round-trip. Decodes once,
 * scales, and encodes once.
 */
export async function compressBase64Image(
  sourceBase64: string,
  sourceMimeType: string,
  options: { scale?: number; quality?: number; format?: 'image/jpeg' | 'image/webp' },
): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
  const { scale = 1.0, quality = 0.8, format = 'image/jpeg' } = options;
  const dims = readImageDimensions(sourceBase64, sourceMimeType);
  if (!dims) throw new Error('Unable to read source image dimensions');
  const result = await resizeAndEncodeImage(
    sourceBase64,
    sourceMimeType,
    dims.width * scale,
    dims.height * scale,
    format,
    quality,
  );
  return {
    base64: result.base64,
    mimeType: result.mimeType,
    width: result.width,
    height: result.height,
  };
}

/**
 * Compresses an image by scaling it and converting it to a target format with a specific quality.
 * This is the most effective way to reduce image data size for transport or storage.
 *
 * @param {string} imageDataUrl - The original image data URL (e.g., from captureVisibleTab).
 * @param {object} options - Compression options.
 * @param {number} [options.scale=1.0] - The scaling factor for dimensions (e.g., 0.7 for 70%).
 * @param {number} [options.quality=0.8] - The quality for lossy formats like JPEG (0.0 to 1.0).
 * @param {string} [options.format='image/jpeg'] - The target image format.
 * @returns {Promise<{dataUrl: string, mimeType: string}>} A promise that resolves to the compressed image data URL and its MIME type.
 */
export async function compressImage(
  imageDataUrl: string,
  options: { scale?: number; quality?: number; format?: 'image/jpeg' | 'image/webp' },
): Promise<{ dataUrl: string; mimeType: string; width: number; height: number }> {
  const { scale = 1.0, quality = 0.8, format = 'image/jpeg' } = options;

  // 1. Create an ImageBitmap from the original data URL for efficient drawing.
  const imageBitmap = await createImageBitmapFromUrl(imageDataUrl);

  // 2. Calculate the new dimensions based on the scale factor.
  const newWidth = Math.round(imageBitmap.width * scale);
  const newHeight = Math.round(imageBitmap.height * scale);

  // 3. Use OffscreenCanvas for performance, as it doesn't need to be in the DOM.
  const canvas = new OffscreenCanvas(newWidth, newHeight);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Failed to get 2D context from OffscreenCanvas');
  }

  // 4. Draw the original image onto the smaller canvas, effectively resizing it.
  ctx.drawImage(imageBitmap, 0, 0, newWidth, newHeight);

  // 5. Export the canvas content to the target format with the specified quality.
  // This is the step that performs the data compression.
  const compressedDataUrl = await canvas.convertToBlob({ type: format, quality: quality });

  // A helper to convert blob to data URL since OffscreenCanvas.toDataURL is not standard yet
  // on all execution contexts (like service workers).
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.readAsDataURL(compressedDataUrl);
  });

  return { dataUrl, mimeType: format, width: newWidth, height: newHeight };
}
