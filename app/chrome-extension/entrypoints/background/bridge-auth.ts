/**
 * Browser-side pairing-token helpers (Web Crypto).
 *
 * Mirrors app/native-server/src/bridge-auth.ts. The token never leaves the
 * extension in plaintext: only HMAC proofs bound to a per-connection nonce are
 * sent, and the extension verifies the bridge's proof before flushing queued
 * messages.
 */
import {
  BRIDGE_AUTH_CLIENT_LABEL,
  BRIDGE_AUTH_HUB_LABEL,
  BRIDGE_AUTH_SERVER_LABEL,
} from 'chromabridge-shared';

const encoder = new TextEncoder();

export function normalizePairToken(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]/g, '');
}

export function isPairTokenFormatValid(raw: string): boolean {
  return /^[0-9a-f]{32,}$/.test(normalizePairToken(raw));
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string) {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function importHmacKey(token: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(normalizePairToken(token)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  );
}

export async function createClientProof(
  token: string,
  serverNonce: string,
  clientNonce: string,
): Promise<string> {
  const key = await importHmacKey(token, ['sign']);
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${BRIDGE_AUTH_CLIENT_LABEL}\n${serverNonce}\n${clientNonce}`),
  );
  return bytesToHex(new Uint8Array(signature));
}

/** Constant-time verification performed by Web Crypto. */
export async function verifyServerProof(
  token: string,
  serverNonce: string,
  clientNonce: string,
  proofHex: string,
): Promise<boolean> {
  const signature = hexToBytes(String(proofHex ?? ''));
  if (!signature || signature.length === 0) return false;
  try {
    const key = await importHmacKey(token, ['verify']);
    return await crypto.subtle.verify(
      'HMAC',
      key,
      signature,
      encoder.encode(`${BRIDGE_AUTH_SERVER_LABEL}\n${serverNonce}\n${clientNonce}`),
    );
  } catch {
    return false;
  }
}

/**
 * Verify the proof a running hub returns from GET /ping.
 *
 * The hub proves knowledge of the pairing token without sending it; the fresh
 * nonce makes an old proof useless. Call this before sending the bearer token
 * to a loopback HTTP endpoint: a process squatting on the port cannot produce
 * this proof and must never receive the token.
 */
export async function verifyHubProof(
  token: string,
  nonce: string,
  proofHex: string,
): Promise<boolean> {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{16,}$/i.test(nonce)) return false;
  const signature = hexToBytes(String(proofHex ?? ''));
  if (!signature || signature.length === 0) return false;
  try {
    const key = await importHmacKey(token, ['verify']);
    return await crypto.subtle.verify(
      'HMAC',
      key,
      signature,
      encoder.encode(`${BRIDGE_AUTH_HUB_LABEL}\n${nonce}`),
    );
  } catch {
    return false;
  }
}
