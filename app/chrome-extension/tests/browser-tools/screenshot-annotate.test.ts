// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cdp = vi.hoisted(() => ({
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  withSession: vi.fn(async <T>(_tabId: number, _owner: string, fn: () => Promise<T>) => fn()),
  hasOwner: vi.fn(() => false),
  sendCommand: vi.fn(async (_tabId: number, _method: string, _params?: any) => ({})),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdp }));

const imageMocks = vi.hoisted(() => ({
  createImageBitmapFromBase64: vi.fn(async () => ({
    width: 560,
    height: 420,
    close: vi.fn(),
  })),
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 560, height: 420, close: vi.fn() })),
  cropAndResizeImage: vi.fn(async () => ({ canvas: true })),
  canvasToDataURL: vi.fn(() => 'data:image/png;base64,QUJD'),
  stitchImages: vi.fn(),
  compressBase64Image: vi.fn(async () => ({
    base64: 'Q09NUC1JTUc=',
    mimeType: 'image/jpeg',
    width: 560,
    height: 420,
  })),
  resizeAndEncodeImage: vi.fn(async (_b: string, _m: string, w: number, h: number) => ({
    base64: 'UkVT',
    mimeType: 'image/png',
    width: w,
    height: h,
  })),
  readImageDimensions: vi.fn(() => ({ width: 560, height: 420, format: 'png' })),
}));

vi.mock('../../utils/image-utils', () => imageMocks);

import {
  collectAnnotationCandidates,
  drawAnnotationOverlay,
  screenshotTool,
  type AnnotationItem,
} from '../../entrypoints/background/tools/browser/screenshot';

const COLLECTION = {
  items: [
    {
      n: 1,
      tag: 'button',
      role: 'button',
      name: 'Submit',
      selectorPath: 'button',
      rect: { x: 10, y: 10, w: 100, h: 30 },
    },
    {
      n: 2,
      tag: 'input',
      role: 'textbox',
      name: 'Email',
      selectorPath: 'input',
      rect: { x: 10, y: 60, w: 200, h: 24 },
    },
  ],
  total: 2,
  truncated: false,
  scanned: 2,
  viewportWidth: 800,
  viewportHeight: 600,
  devicePixelRatio: 1,
};

const downloads = { download: vi.fn(async () => 7), search: vi.fn(async () => []) };

const fakeCtx = {
  drawImage: vi.fn(),
  strokeRect: vi.fn(),
  fillRect: vi.fn(),
  fillText: vi.fn(),
  measureText: vi.fn(() => ({ width: 10 })),
  font: '',
  textBaseline: '',
  lineWidth: 1,
  strokeStyle: '',
  fillStyle: '',
};

class FakeOffscreenCanvas {
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext() {
    return fakeCtx;
  }
  async convertToBlob() {
    return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  }
}

function installChromeMock() {
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn(async () => ({})),
      captureVisibleTab: vi.fn(async () => {
        throw new Error('visible boom');
      }),
      update: vi.fn(),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    scripting: {
      executeScript: vi.fn(async (opts: any) => {
        if (opts?.func === collectAnnotationCandidates) return [{ result: COLLECTION }];
        return [];
      }),
    },
    downloads,
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
}

function sendCommand() {
  cdp.sendCommand.mockImplementation(async (_tabId: number, method: string) => {
    if (method === 'Page.getLayoutMetrics') {
      return {
        cssLayoutViewport: { clientWidth: 800, clientHeight: 600, pageX: 0, pageY: 0 },
        cssContentSize: { width: 1600, height: 2400 },
      };
    }
    if (method === 'Page.captureScreenshot') return { data: 'QUJD' };
    if (method === 'Runtime.evaluate') return { result: { value: 1 } };
    return {};
  });
}

function captureParams(): any[] {
  return cdp.sendCommand.mock.calls
    .filter(([, method]) => method === 'Page.captureScreenshot')
    .map(([, , params]) => params);
}

function run(args: Record<string, unknown> = {}) {
  return screenshotTool.execute({
    name: 'shot',
    tabId: 5,
    storeBase64: true,
    savePng: false,
    ...args,
  } as any);
}

function imageBlock(res: any) {
  return res.content.find((item: any) => item.type === 'image');
}

function textPayload(res: any) {
  return JSON.parse(res.content.find((item: any) => item.type === 'text').text);
}

beforeEach(() => {
  vi.clearAllMocks();
  installChromeMock();
  sendCommand();
  (globalThis as any).OffscreenCanvas = FakeOffscreenCanvas;
  (globalThis as any).createImageBitmap = vi.fn();
});

afterEach(() => {
  delete (globalThis as any).OffscreenCanvas;
  delete (globalThis as any).createImageBitmap;
});

describe('chrome_screenshot annotate', () => {
  it('leaves the response unchanged when annotate is not requested', async () => {
    const res = await run({ annotate: false });

    expect(res.isError).toBe(false);
    expect(imageBlock(res).data).toBe('QUJD');
    const payload = textPayload(res);
    expect(payload.annotated).toBeUndefined();
    expect(payload.annotations).toBeUndefined();
    const annotationCalls = (globalThis as any).chrome.scripting.executeScript.mock.calls.filter(
      ([opts]: any[]) => opts?.func === collectAnnotationCandidates,
    );
    expect(annotationCalls).toHaveLength(0);
  });

  it('draws numbered boxes and returns a bounded legend', async () => {
    const res = await run({ annotate: true });

    expect(res.isError).toBe(false);
    expect(imageBlock(res)).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(imageBlock(res).data).toBe('AQID');
    const payload = textPayload(res);
    expect(payload.annotated).toBe(true);
    expect(payload.annotations).toMatchObject({ count: 2, truncated: false, total: 2 });
    expect(payload.annotations.items).toHaveLength(2);
    expect(payload.annotations.items[0]).toMatchObject({ n: 1, tag: 'button', name: 'Submit' });

    const annotationCall = (globalThis as any).chrome.scripting.executeScript.mock.calls.find(
      ([opts]: any[]) => opts?.func === collectAnnotationCandidates,
    );
    expect(annotationCall[0].args[0]).toMatchObject({ limit: 40 });
    expect(fakeCtx.strokeRect).toHaveBeenCalled();
    expect(fakeCtx.fillText).toHaveBeenCalledWith('1', expect.any(Number), expect.any(Number));
  });

  it('saves the annotated image under an _annotated filename', async () => {
    const res = await run({ annotate: true, savePng: true });

    expect(textPayload(res).fileSaved).toBe(true);
    const [call] = downloads.download.mock.calls[0] as any[];
    expect(call.url).toMatch(/^data:image\/png;base64,AQID$/);
    expect(call.filename).toMatch(/^shot_annotated_.*\.png$/);
  });

  it('ignores fullPage and records a warning', async () => {
    const res = await run({ annotate: true, fullPage: true });

    expect(res.isError).toBe(false);
    expect(textPayload(res).annotations.warning).toMatch(/fullPage was ignored/i);
    expect(captureParams()[0].captureBeyondViewport).toBe(false);
  });

  it('rejects annotate with a selector', async () => {
    const res = await run({ annotate: true, selector: '#target' });

    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/annotate requires a viewport capture/i);
  });

  it('falls back to the unannotated image when the canvas API is unavailable', async () => {
    delete (globalThis as any).OffscreenCanvas;

    const res = await run({ annotate: true });

    expect(res.isError).toBe(false);
    expect(imageBlock(res).data).toBe('QUJD');
    const payload = textPayload(res);
    expect(payload.annotated).toBe(false);
    expect(payload.annotations.count).toBe(2);
    expect(payload.annotations.reason).toMatch(/OffscreenCanvas unavailable/i);
  });

  it('rejects annotate with device batches', async () => {
    const res = await run({ annotate: true, devices: ['iphone-14'] });

    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/not supported with devices/i);
  });
});

describe('collectAnnotationCandidates', () => {
  function giveRect(el: Element, x: number, y: number, w: number, h: number) {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      x,
      y,
      left: x,
      top: y,
      width: w,
      height: h,
      right: x + w,
      bottom: y + h,
      toJSON: () => ({}),
    } as DOMRect);
  }

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('keeps visible interactive elements and drops hidden, disabled and offscreen ones', () => {
    const visible = document.createElement('button');
    visible.setAttribute('aria-label', 'Save changes');
    visible.textContent = 'Save';
    document.body.appendChild(visible);
    giveRect(visible, 10, 10, 100, 30);

    const link = document.createElement('a');
    link.setAttribute('href', '/docs');
    link.textContent = 'Docs';
    document.body.appendChild(link);
    giveRect(link, 20, 100, 60, 20);

    const hidden = document.createElement('button');
    hidden.style.display = 'none';
    hidden.textContent = 'Hidden';
    document.body.appendChild(hidden);
    giveRect(hidden, 10, 10, 50, 20);

    const disabled = document.createElement('button');
    disabled.setAttribute('disabled', '');
    disabled.textContent = 'Disabled';
    document.body.appendChild(disabled);
    giveRect(disabled, 10, 10, 50, 20);

    const offscreen = document.createElement('button');
    offscreen.textContent = 'Offscreen';
    document.body.appendChild(offscreen);
    giveRect(offscreen, -500, -500, 50, 20);

    const zero = document.createElement('button');
    zero.textContent = 'Zero';
    document.body.appendChild(zero);
    giveRect(zero, 10, 10, 0, 0);

    const input = document.createElement('input');
    input.setAttribute('placeholder', 'Email');
    document.body.appendChild(input);
    giveRect(input, 10, 200, 200, 24);

    const result = collectAnnotationCandidates({
      viewportWidth: 800,
      viewportHeight: 600,
      limit: 40,
    });

    expect(result.items.map((item) => item.tag)).toEqual(['button', 'a', 'input']);
    expect(result.items[0]).toMatchObject({
      n: 1,
      tag: 'button',
      role: 'button',
      name: 'Save changes',
    });
    expect(result.items[1]).toMatchObject({ tag: 'a', role: 'link', name: 'Docs' });
    expect(result.items[2]).toMatchObject({ role: 'textbox', name: 'Email' });
    expect(result.truncated).toBe(false);
    expect(result.total).toBe(3);
  });

  it('clamps rects to the viewport and numbers sequentially', () => {
    const partial = document.createElement('button');
    partial.textContent = 'Partial';
    document.body.appendChild(partial);
    giveRect(partial, -20, -10, 100, 40);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].rect).toEqual({ x: 0, y: 0, w: 80, h: 30 });
    expect(result.items[0].n).toBe(1);
  });

  it('bounds the number of returned items', () => {
    for (let i = 0; i < 3; i += 1) {
      const button = document.createElement('button');
      button.textContent = `B${i}`;
      document.body.appendChild(button);
      giveRect(button, 10, 10 + i * 40, 80, 20);
    }

    const result = collectAnnotationCandidates({
      viewportWidth: 800,
      viewportHeight: 600,
      limit: 2,
    });

    expect(result.items).toHaveLength(2);
    expect(result.total).toBe(3);
    expect(result.truncated).toBe(true);
    expect(result.items.map((item) => item.n)).toEqual([1, 2]);
  });

  it('caps names and selector paths', () => {
    const button = document.createElement('button');
    button.textContent = 'x'.repeat(200);
    button.className = 'a'.repeat(100);
    document.body.appendChild(button);
    giveRect(button, 10, 10, 80, 20);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name.length).toBeLessThanOrEqual(80);
    expect(result.items[0].selectorPath.length).toBeLessThanOrEqual(160);
  });

  it('reads accessible names only and skips hidden descendants', () => {
    const button = document.createElement('button');
    const styled = document.createElement('span');
    styled.style.display = 'none';
    styled.textContent = 'SPOOFED-STYLE';
    const hiddenAttr = document.createElement('span');
    hiddenAttr.hidden = true;
    hiddenAttr.textContent = 'SPOOFED-HIDDEN';
    const ariaHidden = document.createElement('span');
    ariaHidden.setAttribute('aria-hidden', 'true');
    ariaHidden.textContent = 'SPOOFED-ARIA';
    const visible = document.createElement('span');
    visible.textContent = 'Ship   order';
    button.append(styled, hiddenAttr, ariaHidden, visible);
    document.body.appendChild(button);
    giveRect(button, 10, 10, 100, 30);
    giveRect(visible, 10, 10, 80, 20);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('Ship order');
  });

  it('skips opacity-zero, zero font-size and zero-area descendants in visible text', () => {
    const button = document.createElement('button');
    const transparent = document.createElement('span');
    transparent.style.opacity = '0';
    transparent.textContent = 'OPACITY';
    const noFont = document.createElement('span');
    noFont.style.fontSize = '0px';
    noFont.textContent = 'NOFONT';
    const zeroArea = document.createElement('span');
    zeroArea.textContent = 'ZEROAREA';
    const visible = document.createElement('span');
    visible.textContent = 'Keep';
    button.append(transparent, noFont, zeroArea, visible);
    document.body.appendChild(button);
    giveRect(button, 10, 10, 100, 30);
    giveRect(visible, 10, 10, 80, 20);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('Keep');
  });

  it('resolves aria-labelledby referenced text', () => {
    const label = document.createElement('span');
    label.id = 'lbl';
    label.textContent = 'Close   dialog';
    document.body.appendChild(label);
    const button = document.createElement('button');
    button.setAttribute('aria-labelledby', 'lbl');
    document.body.appendChild(button);
    giveRect(button, 10, 10, 100, 30);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('Close dialog');
  });

  it('ignores hidden nodes referenced by aria-labelledby', () => {
    const hiddenAttr = document.createElement('span');
    hiddenAttr.id = 'lbl-hidden';
    hiddenAttr.hidden = true;
    hiddenAttr.textContent = 'SPOOFED-HIDDEN';
    const ariaHidden = document.createElement('span');
    ariaHidden.id = 'lbl-aria';
    ariaHidden.setAttribute('aria-hidden', 'true');
    ariaHidden.textContent = 'SPOOFED-ARIA';
    const styleHidden = document.createElement('span');
    styleHidden.id = 'lbl-style';
    styleHidden.style.display = 'none';
    styleHidden.textContent = 'SPOOFED-STYLE';
    document.body.append(hiddenAttr, ariaHidden, styleHidden);
    const button = document.createElement('button');
    button.setAttribute('aria-labelledby', 'lbl-hidden lbl-aria lbl-style');
    button.textContent = 'Real name';
    document.body.appendChild(button);
    giveRect(button, 10, 10, 100, 30);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('Real name');
  });

  it('skips opacity-zero labelledby refs and keeps visible ones', () => {
    const transparent = document.createElement('span');
    transparent.id = 'lbl-transparent';
    transparent.style.opacity = '0';
    transparent.textContent = 'SPOOFED-OPACITY';
    const visible = document.createElement('span');
    visible.id = 'lbl-visible';
    visible.textContent = 'Close   dialog';
    document.body.append(transparent, visible);
    const button = document.createElement('button');
    button.setAttribute('aria-labelledby', 'lbl-transparent lbl-visible');
    document.body.appendChild(button);
    giveRect(button, 10, 10, 100, 30);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('Close dialog');
  });

  it('strips invisible and control characters from names but keeps selector ids', () => {
    const panel = document.createElement('div');
    panel.id = 'שלום';
    document.body.appendChild(panel);
    const button = document.createElement('button');
    button.setAttribute(
      'aria-label',
      '\uFEFFA\u202AB\u202EC\u200BD\u200CE\u200DF\u2066G\u2069H\u0007I\u0085J\u200BK',
    );
    panel.appendChild(button);
    giveRect(button, 10, 10, 100, 30);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    expect(result.items[0].name).toBe('ABCDEFGHIJK');
    // Replayable selector ids are never stripped.
    expect(result.items[0].selectorPath).toContain('שלום');
  });

  it('preserves the leaf when a deep selector path is truncated from the root', () => {
    let parent: HTMLElement = document.body;
    for (let i = 0; i < 30; i += 1) {
      const div = document.createElement('div');
      div.className = `layer-${i}-depth`;
      parent.appendChild(div);
      parent = div;
    }
    const button = document.createElement('button');
    button.textContent = 'Deep';
    parent.appendChild(button);
    giveRect(button, 10, 10, 80, 20);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    const path = result.items[0].selectorPath;
    expect(path.length).toBeLessThanOrEqual(160);
    expect(path.endsWith('button')).toBe(true);
  });

  it('keeps special characters in an id selector segment', () => {
    const panel = document.createElement('div');
    panel.id = 'panel a"b';
    document.body.appendChild(panel);
    const button = document.createElement('button');
    button.textContent = 'Go';
    panel.appendChild(button);
    giveRect(button, 10, 10, 80, 20);

    const result = collectAnnotationCandidates({ viewportWidth: 800, viewportHeight: 600 });
    // jsdom has no CSS.escape, so the bounded attribute-selector fallback is
    // used; real Chrome emits #panel\ a\"b. Both keep the characters intact
    // instead of stripping them to #panelab.
    expect(result.items[0].selectorPath).toMatch(/(#panel\\ a\\"b|\[id="panel a\\22 b"\])/);
  });
});

describe('drawAnnotationOverlay', () => {
  const items: AnnotationItem[] = COLLECTION.items;

  it('returns a PNG with the boxes drawn', async () => {
    const result = await drawAnnotationOverlay({
      base64: 'QUJD',
      mimeType: 'image/jpeg',
      width: 560,
      height: 420,
      cssWidth: 800,
      cssHeight: 600,
      items,
    });

    expect(result).toMatchObject({ annotated: true, mimeType: 'image/png', base64: 'AQID' });
    expect(imageMocks.createImageBitmapFromBase64).toHaveBeenCalledWith('QUJD', 'image/jpeg');
    expect(fakeCtx.strokeRect).toHaveBeenCalledTimes(6); // two passes + badge border per box
  });

  it('maps CSS rects to image pixels with asymmetric scale factors and clamps badges', async () => {
    const result = await drawAnnotationOverlay({
      base64: 'QUJD',
      mimeType: 'image/png',
      width: 800,
      height: 300,
      cssWidth: 400,
      cssHeight: 600,
      items: [
        {
          n: 1,
          tag: 'button',
          name: 'Go',
          selectorPath: 'button',
          rect: { x: 10, y: 10, w: 100, h: 30 },
        },
        {
          n: 2,
          tag: 'button',
          name: 'Edge',
          selectorPath: 'button',
          rect: { x: 395, y: 594, w: 100, h: 30 },
        },
      ],
    });

    expect(result).toMatchObject({ annotated: true, mimeType: 'image/png' });
    expect(fakeCtx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 800, 300);

    // sx = 800/400 = 2, sy = 300/600 = 0.5 => rect [20, 5, 200, 15].
    // fontSize clamps to 10, measureText width is 10, so badge is 16x13.
    expect(fakeCtx.strokeRect.mock.calls.slice(0, 3)).toEqual([
      [20, 5, 200, 15],
      [20, 5, 200, 15],
      [20, 5, 16, 13],
    ]);
    expect(fakeCtx.fillText).toHaveBeenNthCalledWith(1, '1', 23, 5.5);

    // Second rect maps to [790, 297, 200, 15]; the badge clamps to the
    // right/bottom image edge instead of overflowing 800x300.
    expect(fakeCtx.strokeRect.mock.calls.slice(3, 6)).toEqual([
      [790, 297, 200, 15],
      [790, 297, 200, 15],
      [784, 287, 16, 13],
    ]);
    expect(fakeCtx.fillText).toHaveBeenNthCalledWith(2, '2', 787, 287.5);
  });

  it('returns the original bytes and a reason when canvas is unavailable', async () => {
    delete (globalThis as any).OffscreenCanvas;

    const result = await drawAnnotationOverlay({
      base64: 'QUJD',
      mimeType: 'image/jpeg',
      width: 560,
      height: 420,
      cssWidth: 800,
      cssHeight: 600,
      items,
    });

    expect(result).toMatchObject({ annotated: false, base64: 'QUJD', mimeType: 'image/jpeg' });
    expect(result.reason).toMatch(/OffscreenCanvas unavailable/i);
  });
});
