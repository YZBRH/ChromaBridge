export enum NATIVE_MESSAGE_TYPE {
  START = 'start',
  STARTED = 'started',
  STOP = 'stop',
  STOPPED = 'stopped',
  PING = 'ping',
  PONG = 'pong',
  ERROR = 'error',
}

export const NATIVE_SERVER_PORT = 12307;

/** Reported by MCP initialize (keep in sync with package.json). */
export const PRODUCT_VERSION = '1.0.2';

/**
 * Optional local-only display version injected by esbuild `define` in
 * scripts/build-standalone.mjs (e.g. `1.0.2(33dedef)`). It is deliberately
 * undeclared at runtime for official builds, so every access is guarded with
 * `typeof` and never throws a ReferenceError.
 */
declare const __CHROMABRIDGE_BUILD_VERSION__: string | undefined;

/** Trim a compiled-in display version and fall back to PRODUCT_VERSION. */
export function resolveDisplayVersion(buildVersion: string | undefined): string {
  const trimmed = typeof buildVersion === 'string' ? buildVersion.trim() : '';
  return trimmed || PRODUCT_VERSION;
}

/** Version shown to MCP clients; official builds report PRODUCT_VERSION alone. */
export const PRODUCT_DISPLAY_VERSION = resolveDisplayVersion(
  typeof __CHROMABRIDGE_BUILD_VERSION__ === 'string' ? __CHROMABRIDGE_BUILD_VERSION__ : undefined,
);

/**
 * Concise MCP server instructions shared by the HTTP hub and the stdio proxy.
 * Kept terse because clients prepend this to every session.
 */
export const MCP_SERVER_INSTRUCTIONS = [
  'ChromaBridge controls Chrome through MCP tools.',
  '',
  "Routing: every browser tool accepts instanceId ('background' = default managed instance, 'user' = newest user browser); omit it to use the default managed instance (see chrome_list_instances). Call chrome_background_browser status/start (private by default); start count:1-8, retainProfile keeps a profile, and the returned instanceId/UUID targets parallel instances (temporary profiles are removed on stop). Pass tabId explicitly in silent runs; windowId selects a tab when tabId is omitted; frameId targets an iframe.",
  '',
  "Interaction: operations are silent by default; takeover:true activates/focuses, background:true forbids focus. Prefer chrome_read_page for accessible structure and refs (filter:'interactive' for controls), then chrome_computer for mouse/keyboard. Fill forms in one chrome_fill_form call with fields:[{label|ref,value}] or fillJson:{label:value}; probe/dryRun inspect widget kinds before writing. chrome_page_audit action:a11y|snapshot|diff|frames|collect (frames lists iframe reachability; collect extracts node fields). chrome_screenshot devices:[preset] captures responsive layouts.",
  '',
  "Screenshots: for any page/element screenshot or image capture use chrome_screenshot (returns an image block; pass savePng:true only when the user wants a file saved on disk). Do NOT generate screenshots via page JS canvas/blob/data-URL downloads (e.g. toDataURL, blob downloads) or click page \"save image\" controls unless the user explicitly asks to test/use the page's own download flow. Use chrome_computer action:'screenshot' only inside an existing computer interaction loop; it does not save files. If chrome_screenshot is unavailable in the current tool profile/policy, report that instead of falling back to page JS downloads.",
  '',
  'Results: compact JSON; oversized text becomes {truncated,totalBytes,preview}. Request full/limit/offset or narrow with select/omit field paths (dots; [] for lists); unmatched select paths report available names. chrome_network_capture covers start/stop, HAR export/import, WebSocket frames, initiator stacks and optional analyze_ws; chrome_batch runs one tool across up to 8 instances.',
  '',
  'JS debugging: chrome_debugger_breakpoint/control/inspect/script/save_script use CDP Debugger; renderer tools fast-fail while a tab is paused until resume/step/stop.',
  '',
  'Profiles minimal|core|full control tool exposure (--tool-profile or CHROME_MCP_TOOL_PROFILE). Security policy may hide tools and force read-only.',
  '',
  'Reliability: on failure retry once with an explicit tabId and narrower scope; do not switch to another browser driver blindly. Full guide: docs/AGENT_GUIDE.md.',
].join('\n');

/**
 * Release extension id pinned by the manifest `key`. Shared by the WebSocket
 * origin allowlist and the HTTP CORS allowlist.
 */
export const RELEASE_EXTENSION_ID = 'cdkefhjjhbjddbbgginjcefgiamkkghp';

/** chrome-extension:// origins are checked against this id unless explicitly configured. */
export const CHROME_EXTENSION_ORIGIN_PREFIX = 'chrome-extension://';

// Timeout constants (in milliseconds)
export const TIMEOUTS = {
  DEFAULT_REQUEST_TIMEOUT: 15000,
  EXTENSION_REQUEST_TIMEOUT: 20000,
  PROCESS_DATA_TIMEOUT: 20000,
} as const;

// Server configuration
export const SERVER_CONFIG = {
  HOST: '127.0.0.1',
  /**
   * HTTP CORS allowlist. chrome-extension:// origins are matched exactly
   * against RELEASE_EXTENSION_ID plus configured dev ids (see
   * isCorsOriginAllowed), so this list only holds non-extension origins.
   */
  CORS_ORIGIN: ['http://127.0.0.1'] as const,
  LOGGER_ENABLED: false,
} as const;

// HTTP Status codes
export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INTERNAL_SERVER_ERROR: 500,
  GATEWAY_TIMEOUT: 504,
} as const;

// Error messages
export const ERROR_MESSAGES = {
  NATIVE_HOST_NOT_AVAILABLE: 'Native host connection not established.',
  SERVER_NOT_RUNNING: 'Server is not actively running.',
  REQUEST_TIMEOUT: 'Request to extension timed out.',
  INVALID_MCP_REQUEST: 'Invalid MCP request or session.',
  INVALID_PAIRING_TOKEN: 'Missing or invalid pairing token.',
  INVALID_SESSION_ID: 'Invalid or missing MCP session ID.',
  INTERNAL_SERVER_ERROR: 'Internal Server Error',
  MCP_SESSION_DELETION_ERROR: 'Internal server error during MCP session deletion.',
  MCP_REQUEST_PROCESSING_ERROR: 'Internal server error during MCP request processing.',
  INVALID_SSE_SESSION: 'Invalid or missing MCP session ID for SSE.',
} as const;

// ============================================================
// ChromaBridge Configuration
// ============================================================

/**
 * Environment variables for dynamically resolving the local MCP HTTP endpoint.
 * CHROME_MCP_PORT is the preferred source; MCP_HTTP_PORT is kept for backward compatibility.
 */
export const CHROME_MCP_PORT_ENV = 'CHROME_MCP_PORT';
export const MCP_HTTP_PORT_ENV = 'MCP_HTTP_PORT';

/**
 * Get the actual port the ChromaBridge bridge is listening on.
 * Priority: CHROME_MCP_PORT env > MCP_HTTP_PORT env > NATIVE_SERVER_PORT default
 */
export function getChromeMcpPort(): number {
  const raw = process.env[CHROME_MCP_PORT_ENV] || process.env[MCP_HTTP_PORT_ENV];
  const port = raw ? Number.parseInt(String(raw), 10) : NaN;
  return Number.isFinite(port) && port > 0 && port <= 65535 ? port : NATIVE_SERVER_PORT;
}

/**
 * Get the full URL to the local ChromaBridge HTTP endpoint.
 * This URL is used by Claude/Codex agents to connect to the MCP server.
 */
export function getChromeMcpUrl(): string {
  return `http://${SERVER_CONFIG.HOST}:${getChromeMcpPort()}/mcp`;
}
