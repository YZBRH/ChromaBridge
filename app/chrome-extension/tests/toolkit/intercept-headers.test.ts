import { describe, expect, it } from 'vitest';
import {
  headersFromParams,
  requestBodyBase64,
  syncContentLength,
} from '@/entrypoints/background/toolkit/intercept';

describe('intercept header normalisation', () => {
  it('reads the CDP request header object map', () => {
    expect(
      headersFromParams({
        'content-type': 'text/plain',
        Cookie: 'sid=abc',
        'X-Custom': 'yes',
      }),
    ).toEqual([
      { name: 'content-type', value: 'text/plain' },
      { name: 'Cookie', value: 'sid=abc' },
      { name: 'X-Custom', value: 'yes' },
    ]);
  });

  it('keeps the CDP response header array shape', () => {
    expect(
      headersFromParams([
        { name: 'content-type', value: 'application/json' },
        { name: 'x-secret', value: 's3cr3t' },
      ]),
    ).toEqual([
      { name: 'content-type', value: 'application/json' },
      { name: 'x-secret', value: 's3cr3t' },
    ]);
  });

  it('ignores missing and malformed values', () => {
    expect(headersFromParams(undefined)).toEqual([]);
    expect(headersFromParams(null)).toEqual([]);
    expect(headersFromParams([{ name: 'X', value: 1 }, null, {}])).toEqual([]);
    expect(headersFromParams({ 'X-Empty': '' })).toEqual([{ name: 'X-Empty', value: '' }]);
  });

  it('prefers lossless postDataEntries over a lossy postData string', () => {
    expect(
      requestBodyBase64({
        postData: 'ABCD',
        postDataEntries: [
          { bytes: Buffer.from([0x41, 0x42, 0xff, 0x43, 0x44]).toString('base64') },
        ],
      }),
    ).toBe(Buffer.from([0x41, 0x42, 0xff, 0x43, 0x44]).toString('base64'));
    expect(requestBodyBase64({ postData: 'hello' })).toBe(Buffer.from('hello').toString('base64'));
    expect(requestBodyBase64({})).toBeUndefined();
  });

  it('updates an existing Content-Length when the body changes', () => {
    expect(
      syncContentLength(
        [
          { name: 'Content-Type', value: 'text/plain' },
          { name: 'content-length', value: '3' },
        ],
        '你好',
      )[1],
    ).toEqual({ name: 'content-length', value: '6' });
    expect(syncContentLength([{ name: 'X-Test', value: '1' }], 'abc')).toEqual([
      { name: 'X-Test', value: '1' },
    ]);
  });
});

import { normalizeInterceptPattern } from '@/entrypoints/background/toolkit/intercept';

describe('intercept pattern normalization', () => {
  it('treats bare values as contains and anchors mid-URL wildcards', () => {
    expect(normalizeInterceptPattern('/api/star')).toBe('*/api/star*');
    expect(normalizeInterceptPattern('/api/*')).toBe('*/api/*');
    expect(normalizeInterceptPattern('*api*')).toBe('*api*');
    expect(normalizeInterceptPattern('http://h/api/*')).toBe('http://h/api/*');
    expect(normalizeInterceptPattern('')).toBe('*');
  });
});
