import { describe, expect, test } from '@jest/globals';
import { assertHubVerified, STDIO_PING_TIMEOUT_MS } from './hub-identity';

describe('stdio hub identity verification', () => {
  test('liveness ping uses a short timeout instead of the SDK default', () => {
    expect(STDIO_PING_TIMEOUT_MS).toBe(1500);
  });

  test('a verified hub does not exit', async () => {
    const exits: number[] = [];
    const logs: string[] = [];
    const result = await assertHubVerified(async () => true, {
      exit: (code) => exits.push(code),
      onFailure: (message) => logs.push(message),
    });
    expect(result).toBe(true);
    expect(exits).toEqual([]);
    expect(logs).toEqual([]);
  });

  test('a failed proof exits non-zero before any token-bearing connection', async () => {
    const exits: number[] = [];
    const logs: string[] = [];
    const result = await assertHubVerified(async () => false, {
      exit: (code) => exits.push(code),
      onFailure: (message) => logs.push(message),
    });
    expect(result).toBe(false);
    expect(exits).toEqual([1]);
    expect(logs.join('')).toMatch(/Hub identity check failed/i);
  });

  test('a verifier exception is treated as an unverified hub', async () => {
    const exits: number[] = [];
    await assertHubVerified(
      async () => {
        throw new Error('connection refused');
      },
      { exit: (code) => exits.push(code), onFailure: () => undefined },
    );
    expect(exits).toEqual([1]);
  });
});
