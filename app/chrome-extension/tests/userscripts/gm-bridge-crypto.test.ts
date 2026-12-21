// @vitest-environment node
import { createHmac, randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { createGmBridgeCrypto } from 'chromabridge-shared';

const crypto = createGmBridgeCrypto();

describe('GM bridge HMAC-SHA-256', () => {
  it('matches the platform HMAC for short, block-boundary and long inputs', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 127, 128, 1000, 100_000]) {
      const key = randomBytes(length === 0 ? 1 : 32);
      const data = randomBytes(length);
      const actual = Buffer.from(crypto.hmac(new Uint8Array(key), new Uint8Array(data))).toString(
        'hex',
      );
      const expected = createHmac('sha256', key).update(data).digest('hex');
      expect(actual).toBe(expected);
    }
  });
});

describe('GM bridge frame sealing', () => {
  it('round-trips JSON payloads and rejects tampering, reordering and wrong keys', () => {
    const enc = crypto.deriveSubkey(crypto.randomBytes(32), 'enc');
    const mac = crypto.deriveSubkey(crypto.randomBytes(32), 'mac');
    const payload = { t: 'res', id: 7, value: { text: 'cookie=secret', n: 42 } };
    const frame = crypto.seal(enc, mac, 's2c', 1, payload);

    expect(crypto.open(enc, mac, 's2c', 1, frame)).toEqual(payload);
    // Ciphertext is not the plaintext.
    expect(JSON.stringify(frame)).not.toContain('cookie=secret');

    // Wrong sequence (replay/reorder) is rejected before decryption.
    expect(() => crypto.open(enc, mac, 's2c', 2, frame)).toThrow(/out of order/);
    // Wrong direction is rejected (reflection).
    expect(() => crypto.open(enc, mac, 'c2s', 1, frame)).toThrow(/authentication failed/);
    // Tampered ciphertext/tag is rejected.
    const tamperedCipher = { ...frame, c: crypto.b64(crypto.unb64(frame.c).map((b) => b ^ 1)) };
    expect(() => crypto.open(enc, mac, 's2c', 1, tamperedCipher)).toThrow(/authentication/);
    // Wrong key cannot open it.
    expect(() =>
      crypto.open(
        crypto.deriveSubkey(crypto.randomBytes(32), 'enc'),
        crypto.deriveSubkey(crypto.randomBytes(32), 'mac'),
        's2c',
        1,
        frame,
      ),
    ).toThrow(/authentication/);
  });

  it('binds the handshake key to token, challenge and instance', () => {
    const challenge = crypto.b64(crypto.randomBytes(24));
    const base = crypto.deriveAuthKey('token-a', challenge, 'instance-1');
    expect(crypto.deriveAuthKey('token-b', challenge, 'instance-1')).not.toEqual(base);
    expect(crypto.deriveAuthKey('token-a', challenge, 'instance-2')).not.toEqual(base);
    expect(crypto.deriveAuthKey('token-a', `${challenge}x`, 'instance-1')).not.toEqual(base);
  });
});
