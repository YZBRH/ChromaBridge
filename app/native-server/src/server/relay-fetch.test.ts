import { describe, expect, test } from '@jest/globals';
import {
  isAllowedRelayUrl,
  isRedirectStatus,
  readCappedBody,
  resolveRelayRedirect,
} from './relay-fetch';

function streamed(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

describe('relay URL allowlist', () => {
  test('accepts http(s) fofa.info only', () => {
    expect(isAllowedRelayUrl(new URL('https://fofa.info/api/v1/search/all'))).toBe(true);
    expect(isAllowedRelayUrl(new URL('http://fofa.info/'))).toBe(true);
    expect(isAllowedRelayUrl(new URL('https://sub.fofa.info/'))).toBe(false);
    expect(isAllowedRelayUrl(new URL('https://fofa.info.evil.test/'))).toBe(false);
    expect(isAllowedRelayUrl(new URL('https://fofa.info@evil.test/'))).toBe(false);
    expect(isAllowedRelayUrl(new URL('ftp://fofa.info/'))).toBe(false);
  });
});

describe('relay redirect validation', () => {
  test('resolves relative redirects against the current URL', () => {
    expect(resolveRelayRedirect(new URL('https://fofa.info/api/v1'), '/api/v2')?.toString()).toBe(
      'https://fofa.info/api/v2',
    );
  });

  test('resolved external redirects fail the allowlist', () => {
    const next = resolveRelayRedirect(new URL('https://fofa.info/'), 'https://evil.test/');
    expect(next).not.toBeNull();
    expect(next && isAllowedRelayUrl(next)).toBe(false);
  });

  test('malformed locations are rejected', () => {
    expect(resolveRelayRedirect(new URL('https://fofa.info/'), 'http://[::1')).toBeNull();
  });

  test('recognizes redirect statuses only', () => {
    for (const status of [301, 302, 303, 307, 308]) expect(isRedirectStatus(status)).toBe(true);
    for (const status of [200, 204, 400, 500]) expect(isRedirectStatus(status)).toBe(false);
  });
});

describe('capped body read', () => {
  test('returns the full body when it fits', async () => {
    const response = new Response(streamed([Buffer.from('hello '), Buffer.from('fofa')]));
    await expect(readCappedBody(response, 100)).resolves.toBe('hello fofa');
  });

  test('stops at the cap instead of buffering then slicing', async () => {
    const response = new Response(streamed([Buffer.alloc(10, 0x61), Buffer.alloc(10, 0x62)]));
    const body = await readCappedBody(response, 7);
    expect(body).toBe('aaaaaaa');
    expect(Buffer.byteLength(body)).toBe(7);
  });

  test('cancels an endless stream once the cap is reached', async () => {
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(1024).fill(0x61));
      },
    });
    const body = await readCappedBody(new Response(endless), 2048);
    expect(Buffer.byteLength(body)).toBe(2048);
    expect(pulls).toBeLessThan(10);
  });
});
