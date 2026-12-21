/**
 * Pairing-token authentication for the extension WebSocket.
 *
 * Protocol (all frames are JSON, sent immediately after the socket opens):
 *   1. bridge -> extension  { type: 'bridge_auth_challenge', payload: { v, nonce } }
 *   2. extension -> bridge  { type: 'bridge_auth_response', payload: { clientNonce, proof } }
 *      proof = HMAC-SHA256(token, 'chrome-mcp-plus-client\n' + serverNonce + '\n' + clientNonce)
 *   3. bridge -> extension  { type: 'bridge_auth_ok', payload: { proof } }
 *      proof = HMAC-SHA256(token, 'chrome-mcp-plus-server\n' + serverNonce + '\n' + clientNonce)
 *
 * The challenge binds both proofs to this connection, so a captured proof
 * cannot be replayed. The extension verifies the server proof before it sends
 * any queued message, so a process squatting on the bridge port only ever sees
 * the client proof, which is useless without the token.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BRIDGE_AUTH_CLIENT_LABEL,
  BRIDGE_AUTH_HUB_LABEL,
  BRIDGE_AUTH_SERVER_LABEL,
} from 'chromabridge-shared';

export const CLIENT_PROOF_LABEL = BRIDGE_AUTH_CLIENT_LABEL;
export const SERVER_PROOF_LABEL = BRIDGE_AUTH_SERVER_LABEL;
export const AUTH_TIMEOUT_MS = 10_000;

/** Normalize user input: lowercase, drop spaces and display dashes. */
export function normalizeToken(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]/g, '');
}

/** A token is accepted when it has enough entropy (>= 16 bytes hex). */
export function isValidToken(raw: string): boolean {
  return /^[0-9a-f]{32,}$/.test(normalizeToken(raw));
}

export function generateNonce(): string {
  return randomBytes(16).toString('hex');
}

export function generateToken(): string {
  return randomBytes(16).toString('hex');
}

/** Group the token for display: xxxx-xxxx-.... */
export function formatTokenForDisplay(token: string): string {
  const normalized = normalizeToken(token);
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized;
}

/**
 * Short, non-reversible fingerprint of a token for logs. Derived with SHA-256
 * so hub-mode startup can identify which token is in use without printing the
 * secret; the full value requires --show-token.
 */
export function formatTokenFingerprint(token: string): string {
  const digest = createHash('sha256').update(normalizeToken(token), 'utf8').digest('hex');
  return `fp-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
}

function hmacHex(token: string, message: string): string {
  return createHmac('sha256', normalizeToken(token)).update(message).digest('hex');
}

export function createClientProof(token: string, serverNonce: string, clientNonce: string): string {
  return hmacHex(token, `${CLIENT_PROOF_LABEL}\n${serverNonce}\n${clientNonce}`);
}

export function createServerProof(token: string, serverNonce: string, clientNonce: string): string {
  return hmacHex(token, `${SERVER_PROOF_LABEL}\n${serverNonce}\n${clientNonce}`);
}

/** Proof a running hub returns from /ping so a second process can verify it. */
export function createHubProof(token: string, nonce: string): string {
  return hmacHex(token, `${BRIDGE_AUTH_HUB_LABEL}\n${nonce}`);
}

export function verifyHubProof(token: string, nonce: string, proof: string): boolean {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{16,}$/i.test(nonce)) return false;
  return safeEqualHex(createHubProof(token, nonce), proof);
}

/** Constant-time comparison of two hex strings of arbitrary length. */
export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function verifyClientProof(
  token: string,
  serverNonce: string,
  clientNonce: string,
  proof: string,
): boolean {
  if (typeof clientNonce !== 'string' || !/^[0-9a-f]{16,}$/i.test(clientNonce)) return false;
  return safeEqualHex(createClientProof(token, serverNonce, clientNonce), proof);
}
