/**
 * Decision helpers for the EADDRINUSE "another hub owns the port" path.
 *
 * A second bridge process can only reuse an existing hub when doing so cannot
 * silently drop configuration the caller supplied. The *-stdio* proxy is the
 * only mode where reuse is supported at all; policy/origin/background flags
 * belong to the hub process and cannot be adopted by a proxy.
 *
 * Kept pure so the reuse matrix can be tested without spawning a bridge.
 */

export interface HubReuseInput {
  /** Whether this process speaks MCP over stdio (the only reuse-capable mode). */
  stdio: boolean;
  /** Explicit --reuse-hub opt-in. */
  reuseHub: boolean;
  /** CLI/env policy, origin and background flags supplied to this invocation. */
  policyFlags: readonly string[];
}

export type HubReuseDecision =
  { reuse: true } | { reuse: false; kind: 'non-stdio' | 'policy'; flags: string[] };

/**
 * Decide whether the alive hub may be reused.
 *
 * - Hub mode (no --stdio) never reuses: printing "Running" and exiting 0 while
 *   another process owns the port made the caller believe it was serving.
 * - Stdio mode reuses by default only when no policy flags were supplied.
 * - Policy flags require an explicit --reuse-hub acknowledgement.
 */
export function decideHubReuse(input: HubReuseInput): HubReuseDecision {
  if (!input.stdio) {
    return { reuse: false, kind: 'non-stdio', flags: [] };
  }
  const flags = Array.from(new Set(input.policyFlags));
  if (input.reuseHub) {
    return { reuse: true };
  }
  if (flags.length > 0) {
    return { reuse: false, kind: 'policy', flags };
  }
  return { reuse: true };
}
