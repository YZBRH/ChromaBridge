/**
 * Hub identity verification for the bridge's loopback HTTP endpoints.
 *
 * The proxy-chain and relay-fetch endpoints authenticate with a bearer pairing
 * token. Before sending that token, prove that the process listening on the
 * stored port is the hub that knows the token: GET /ping with a fresh nonce and
 * verify the HMAC proof. A process squatting on the port (stale hub, another
 * local process, port reuse) cannot answer the proof, so the token is never
 * handed to it.
 */
import { randomNonce, verifyHubProof } from '../bridge-auth';

export const HUB_PING_TIMEOUT_MS = 2_000;
export const INTERNAL_REQUEST_TIMEOUT_MS = 5_000;

export type FetchLike = typeof fetch;

export interface HubFetchOptions {
  /** Liveness/identity probe timeout. */
  pingTimeoutMs?: number;
  /** Timeout for the authenticated request that follows verification. */
  requestTimeoutMs?: number;
  /** Injected in tests. */
  fetchImpl?: FetchLike;
}

/** Raised when the loopback peer failed to prove hub identity. */
export class HubIdentityError extends Error {
  constructor(port: number) {
    super(`Hub identity could not be verified on 127.0.0.1:${port}; withheld pairing token`);
    this.name = 'HubIdentityError';
  }
}

function normalizePort(port: number): number | null {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return port;
}

function hubOrigin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * Probe GET /ping with a fresh nonce and verify the hub's HMAC proof.
 * Any network error, malformed response, nonce mismatch or bad proof is false.
 */
export async function verifyHubIdentity(
  port: number,
  token: string,
  options: HubFetchOptions = {},
): Promise<boolean> {
  const normalizedPort = normalizePort(port);
  if (!normalizedPort || !token) return false;
  const fetchImpl = options.fetchImpl ?? fetch;
  const nonce = randomNonce();

  try {
    const response = await fetchImpl(`${hubOrigin(normalizedPort)}/ping?nonce=${nonce}`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(options.pingTimeoutMs ?? HUB_PING_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const payload = (await response.json().catch(() => null)) as {
      nonce?: unknown;
      proof?: unknown;
    } | null;
    if (!payload || payload.nonce !== nonce || typeof payload.proof !== 'string') return false;
    return await verifyHubProof(token, nonce, payload.proof);
  } catch {
    return false;
  }
}

/**
 * POST to an authenticated /internal/* endpoint, but only after the hub proves
 * identity. Throws {@link HubIdentityError} without sending any Authorization
 * header when the proof fails.
 */
export async function fetchInternal(
  port: number,
  token: string,
  path: string,
  body: unknown,
  options: HubFetchOptions = {},
): Promise<Response> {
  const normalizedPort = normalizePort(port);
  if (!normalizedPort) throw new HubIdentityError(port);
  if (!(await verifyHubIdentity(normalizedPort, token, options))) {
    throw new HubIdentityError(normalizedPort);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  return fetchImpl(`${hubOrigin(normalizedPort)}${path}`, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.requestTimeoutMs ?? INTERNAL_REQUEST_TIMEOUT_MS),
  });
}
