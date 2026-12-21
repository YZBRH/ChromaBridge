/**
 * Hub identity verification used by the stdio proxy.
 *
 * The port is re-checked immediately before every MCP client connect/reconnect:
 * a process that replaced the hub may occupy the same port without knowing the
 * pairing token. The proxy must exit non-zero in that case (so the MCP client
 * can relaunch and bind its own hub) and must never send the bearer token to
 * the unverified replacement.
 */

/** Short liveness ping: the SDK's 60s default would hide a dead hub. */
export const STDIO_PING_TIMEOUT_MS = 1500;

export interface HubIdentityOptions {
  /** Injected in tests; defaults to process.exit. */
  exit?: (code: number) => void;
  /** Injected in tests; defaults to a stderr write. */
  onFailure?: (message: string) => void;
}

/**
 * Check the hub identity once and exit non-zero when it cannot be proven.
 * Returns true when verified, never returns false (it exits instead).
 */
export async function assertHubVerified(
  verifyHub: () => Promise<boolean> | boolean,
  options: HubIdentityOptions = {},
): Promise<boolean> {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const onFailure =
    options.onFailure ??
    ((message: string) => {
      try {
        process.stderr.write(message);
      } catch {
        // stderr is gone; exiting is still the only safe action.
      }
    });

  let verified = false;
  try {
    verified = await verifyHub();
  } catch {
    verified = false;
  }
  if (verified) return true;

  onFailure(
    '[bridge] Hub identity check failed: the process on the bridge port could not prove ' +
      'the current pairing token. Exiting so the MCP client can relaunch and bind a new hub.\n',
  );
  exit(1);
  return false;
}
