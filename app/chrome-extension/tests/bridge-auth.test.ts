// @vitest-environment node
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createClientProof,
  isPairTokenFormatValid,
  normalizePairToken,
  randomNonce,
  verifyHubProof,
  verifyServerProof,
} from '../entrypoints/background/bridge-auth';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SERVER_NONCE = '11111111111111111111111111111111';
const CLIENT_NONCE = '22222222222222222222222222222222';

function nodeHmac(label: string): string {
  return createHmac('sha256', TOKEN)
    .update(`${label}\n${SERVER_NONCE}\n${CLIENT_NONCE}`)
    .digest('hex');
}

describe('extension bridge-auth', () => {
  it('normalizes pairing code input', () => {
    expect(normalizePairToken('  A1B2-C3D4 E5F6 ')).toBe('a1b2c3d4e5f6');
    expect(isPairTokenFormatValid(TOKEN)).toBe(true);
    expect(isPairTokenFormatValid('too-short')).toBe(false);
  });

  it('produces the same client proof as the Node bridge', async () => {
    const proof = await createClientProof(TOKEN, SERVER_NONCE, CLIENT_NONCE);
    expect(proof).toBe(nodeHmac('chrome-mcp-plus-client'));
  });

  it('accepts a valid server proof and rejects a tampered one', async () => {
    const valid = nodeHmac('chrome-mcp-plus-server');
    await expect(verifyServerProof(TOKEN, SERVER_NONCE, CLIENT_NONCE, valid)).resolves.toBe(true);
    const tampered = `${valid.slice(0, -2)}00`;
    await expect(verifyServerProof(TOKEN, SERVER_NONCE, CLIENT_NONCE, tampered)).resolves.toBe(
      false,
    );
    await expect(verifyServerProof(TOKEN, SERVER_NONCE, CLIENT_NONCE, 'zz')).resolves.toBe(false);
  });

  it('generates 32-hex-character nonces', () => {
    expect(randomNonce()).toMatch(/^[0-9a-f]{32}$/);
    expect(randomNonce()).not.toBe(randomNonce());
  });

  it('verifies the hub /ping proof and rejects wrong tokens/nonces', async () => {
    const nonce = '33333333333333333333333333333333';
    const proof = createHmac('sha256', TOKEN).update(`chrome-mcp-plus-hub\n${nonce}`).digest('hex');

    await expect(verifyHubProof(TOKEN, nonce, proof)).resolves.toBe(true);
    await expect(verifyHubProof('ffffffffffffffffffffffffffffffff', nonce, proof)).resolves.toBe(
      false,
    );
    await expect(verifyHubProof(TOKEN, `${nonce}ff`, proof)).resolves.toBe(false);
    await expect(verifyHubProof(TOKEN, nonce, 'zz')).resolves.toBe(false);
    await expect(verifyHubProof(TOKEN, 'short', proof)).resolves.toBe(false);
  });
});
