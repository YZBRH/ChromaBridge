import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  CallToolResult,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import bridgeHostInstance from '../bridge-host';
import {
  isValidIanaTimezone,
  isValidStealthLocale,
  isValidStealthUserAgent,
  type BackgroundBrowserStatus,
} from '../background-browser';
import { MAX_BACKGROUND_INSTANCES } from '../background-browser-manager';
export { MCP_SERVER_INSTRUCTIONS } from '../constant';
import {
  NativeMessageType,
  RECORD_REPLAY_FLOW_RUN_OPTION_DEFAULTS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  isToolInProfile,
  parseChromeBatchArgs,
  resolveToolProfile,
  runChromeBatch,
  sortToolsAlphabetically,
  type ChromeBatchCallOutcome,
  type ChromeBatchDispatch,
  type ChromeBatchRequest,
  type ToolProfile,
} from 'chromabridge-shared';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  checkToolAllowed,
  checkUrlAllowed,
  loadSecurityPolicy,
  originRuleCoversMatchPattern,
  originRuleIntersectsMatchPattern,
  summarizePolicy,
  type SecurityPolicy,
  type SecurityPolicyConfig,
} from '../security-policy';
import { projectJsonValue, projectionSideText } from './result-projection';

// ==================== Runtime policy (configured at bridge startup) ====================

let securityPolicy: SecurityPolicy = loadSecurityPolicy({});
let toolProfile: ToolProfile = resolveToolProfile(process.env.CHROME_MCP_TOOL_PROFILE);

export interface ConfigureToolsOptions {
  security?: Partial<SecurityPolicyConfig>;
  securityConfigPath?: string;
  toolProfile?: unknown;
  log?: (message: string) => void;
}

/** Apply CLI/environment policy once the bridge knows it is the hub. */
export function configureTools(options: ConfigureToolsOptions = {}): void {
  securityPolicy = loadSecurityPolicy(options.security ?? {}, {
    configPath: options.securityConfigPath,
    log: options.log,
  });
  toolProfile = resolveToolProfile(options.toolProfile ?? process.env.CHROME_MCP_TOOL_PROFILE);
}

export function getToolsRuntimeInfo(): {
  profile: ToolProfile;
  security: ReturnType<typeof summarizePolicy>;
} {
  return {
    profile: toolProfile,
    security: summarizePolicy(securityPolicy),
  };
}

/** Tools whose URL arguments must satisfy the origin policy. */
const URL_ARGUMENTS: Record<string, string[]> = {
  [TOOL_NAMES.BROWSER.NAVIGATE]: ['url'],
  [TOOL_NAMES.BROWSER.WEB_FETCHER]: ['url'],
  [TOOL_NAMES.BROWSER.NETWORK_REQUEST]: ['url'],
  [TOOL_NAMES.BROWSER.NETWORK_CAPTURE]: ['url', 'fileUrl'],
  [TOOL_NAMES.BROWSER.WINDOW]: ['url'],
  [TOOL_NAMES.BROWSER.FILE_UPLOAD]: ['fileUrl'],
  [TOOL_NAMES.BROWSER.ELEMENT_MARKERS]: ['url', 'marker.url'],
  [TOOL_NAMES.BROWSER.USER_SCRIPTS]: ['script.matchValue'],
  [TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT]: ['url', 'xhrUrl'],
  [TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT]: ['url'],
  [TOOL_NAMES.BROWSER.DEBUGGER_SAVE_SCRIPT]: ['url'],
  // Defensive entries for shipped-but-unlisted legacy tools. They are rejected
  // before dispatch, but keeping their URL arguments mapped ensures no future
  // re-listing accidentally bypasses origin checks.
  [TOOL_NAMES.BROWSER.NETWORK_CAPTURE_START]: ['url'],
  [TOOL_NAMES.BROWSER.NETWORK_CAPTURE_STOP]: [],
  [TOOL_NAMES.BROWSER.NETWORK_DEBUGGER_START]: ['url'],
  [TOOL_NAMES.BROWSER.NETWORK_DEBUGGER_STOP]: [],
  [TOOL_NAMES.BROWSER.INJECT_SCRIPT]: ['url'],
  [TOOL_NAMES.BROWSER.SEND_COMMAND_TO_INJECT_SCRIPT]: [],
  [TOOL_NAMES.BROWSER.GET_INTERACTIVE_ELEMENTS]: [],
  [TOOL_NAMES.RECORD_REPLAY.FLOW_RUN]: [],
  [TOOL_NAMES.RECORD_REPLAY.LIST_PUBLISHED]: [],
};

/**
 * Tools that can bypass configured origin rules: header rules can rewrite or
 * redirect requests, and the proxy routes traffic through arbitrary hosts.
 * Their mutating actions are denied while an allow/block list is active.
 */
const POLICY_SENSITIVE_WRITE_TOOLS: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.BROWSER.HTTP_RULES,
  TOOL_NAMES.BROWSER.PROXY,
]);

/**
 * Tools whose schema declares the `select`/`omit` field-path filters. Only
 * these names get their args interpreted as projection; other tools (and flow
 * variables) may legitimately use those argument names for something else.
 */
const PROJECTION_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.BROWSER.READ_PAGE,
  TOOL_NAMES.BROWSER.WEB_FETCHER,
  TOOL_NAMES.BROWSER.CONSOLE,
  TOOL_NAMES.BROWSER.NETWORK_CAPTURE,
  TOOL_NAMES.BROWSER.NETWORK_REQUEST,
  TOOL_NAMES.BROWSER.PAGE_AUDIT,
  TOOL_NAMES.BROWSER.DETECT_TECH,
  TOOL_NAMES.BROWSER.STORAGE,
]);

/** Read-only mode: action allow-lists for mixed read/write tools. */
const READ_ONLY_ACTIONS: Record<string, ReadonlySet<string>> = {
  [TOOL_NAMES.BROWSER.HTTP_RULES]: new Set(['list']),
  [TOOL_NAMES.BROWSER.USER_AGENT]: new Set(['get', 'list_presets']),
  [TOOL_NAMES.BROWSER.DETECT_TECH]: new Set(['get', 'detect', 'settings_get']),
  [TOOL_NAMES.BROWSER.PROXY]: new Set(['status']),
  [TOOL_NAMES.BROWSER.WEBRTC]: new Set(['status']),
  [TOOL_NAMES.BROWSER.WEB_EDITOR]: new Set(['status']),
  [TOOL_NAMES.BROWSER.ELEMENT_MARKER]: new Set(['status']),
  [TOOL_NAMES.BROWSER.ELEMENT_MARKERS]: new Set(['list', 'get']),
  [TOOL_NAMES.BROWSER.USER_SCRIPTS]: new Set(['status', 'list', 'get', 'export']),
  [TOOL_NAMES.BROWSER.STORAGE]: new Set(['list', 'get', 'export']),
  [TOOL_NAMES.BROWSER.COOKIES]: new Set(['get']),
  // Page audit actions only read the page (a11y/report/DOM/frames/collect) or
  // session snapshots; all of them stay read-only. `focus` dispatches
  // focus/blur handlers on the page, so it is treated as a write action.
  [TOOL_NAMES.BROWSER.PAGE_AUDIT]: new Set([
    'a11y',
    'report',
    'snapshot',
    'diff',
    'frames',
    'collect',
  ]),
  // Exporting the last stopped capture only serializes stored state and does
  // not touch the browser, but it can emit a large HAR payload (and stages a
  // file in some workflows). It stays action-restricted and is denied by
  // default in read-only mode unless the operator opts in via allowedTools.
  [TOOL_NAMES.BROWSER.NETWORK_CAPTURE]: new Set(['export_har']),
  // Debugger tools attach the CDP debugger, so like network capture they are
  // denied by default in read-only mode (opt in via allowedTools) and only
  // their inspection/list actions remain callable.
  [TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT]: new Set(['list']),
  [TOOL_NAMES.BROWSER.DEBUGGER_CONTROL]: new Set(['status']),
  [TOOL_NAMES.BROWSER.DEBUGGER_INSPECT]: new Set(['frames', 'scopes', 'scope_props']),
  [TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT]: new Set(['list', 'search', 'get']),
};

/**
 * Mixed tools that have a safe action list but are still hidden/denied in
 * read-only mode by default because even their safe action can write or stage
 * artifacts. Operators can enable them explicitly via `allowedTools`.
 */
const READ_ONLY_DENY_BY_DEFAULT: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.BROWSER.NETWORK_CAPTURE,
  TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT,
  TOOL_NAMES.BROWSER.DEBUGGER_CONTROL,
  TOOL_NAMES.BROWSER.DEBUGGER_INSPECT,
  TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT,
]);

/** Tool names actually registered in the shared MCP schema. */
const REGISTERED_TOOL_NAMES: ReadonlySet<string> = new Set(TOOL_SCHEMAS.map((tool) => tool.name));

const DYNAMIC_FLOW_PREFIX = 'flow.';

/** Dynamic recorded-flow tools are exposed as `flow.<slug>`. */
function isDynamicFlowToolName(name: string): boolean {
  if (typeof name !== 'string' || !name.startsWith(DYNAMIC_FLOW_PREFIX)) return false;
  const slug = name.slice(DYNAMIC_FLOW_PREFIX.length);
  return slug.length > 0 && slug === slug.trim() && !/\s/.test(slug);
}

/**
 * Whether a tool name is a known callable name: either registered in
 * TOOL_SCHEMAS or a dynamic `flow.<slug>` tool. Shipped-but-unlisted legacy
 * extension tools are intentionally rejected so profile/origin/
 * disabledTools policy cannot be bypassed by calling them directly.
 */
function isKnownToolName(name: string): boolean {
  return REGISTERED_TOOL_NAMES.has(name) || isDynamicFlowToolName(name);
}

/** Mirror the security-policy wildcard rule for tool names. */
function matchesToolPattern(pattern: string, toolName: string): boolean {
  if (pattern === toolName) return true;
  if (pattern.endsWith('*')) return toolName.startsWith(pattern.slice(0, -1));
  return false;
}

function isToolDisabledByPolicy(toolName: string): boolean {
  return securityPolicy.disabledTools.some((pattern) => matchesToolPattern(pattern, toolName));
}

/** Admission check for a chrome_batch child: profile + disabled-tool rules. */
function isBatchChildAllowed(toolName: string): boolean {
  return isToolInProfile(toolName, toolProfile) && !isToolDisabledByPolicy(toolName);
}

/**
 * Read-only mode must not let a caller trigger file downloads. Normalize
 * chrome_screenshot savePng so omitted values become false; an explicit
 * savePng:true is preserved so preflight can reject it with a clear error.
 * Returns the original object when no change is required.
 */
function applyReadOnlyArgPolicy(name: string, args: Record<string, any>): Record<string, any> {
  if (!securityPolicy.readOnly) return args;
  if (name === TOOL_NAMES.BROWSER.SCREENSHOT) {
    // savePng:true is the only file-writing path; leave it intact for preflight
    // denial. Omitted/non-false values normalize to false so no download occurs.
    if (args.savePng === true || args.savePng === false) return args;
    return { ...args, savePng: false };
  }
  return args;
}

/**
 * Restrict a mixed read/write tool's advertised action enum to the actions
 * that remain callable in read-only mode. Call-time checks are unchanged.
 */
function restrictActionsForReadOnly(tool: Tool): Tool {
  if (tool.name === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER) {
    return restrictActionEnum(tool, ['status']);
  }
  const allowed = READ_ONLY_ACTIONS[tool.name];
  if (!allowed) return tool;
  return restrictActionEnum(tool, Array.from(allowed));
}

function restrictActionEnum(tool: Tool, allowed: string[]): Tool {
  const schema: any = tool.inputSchema;
  const action = schema?.properties?.action;
  if (!action) return tool;
  const allowedSet = new Set(allowed);
  const existing = Array.isArray(action.enum) ? action.enum : [];
  const enumValues = existing.filter((value: unknown) => allowedSet.has(String(value)));
  const advertised = enumValues.length > 0 ? enumValues : allowed;
  const nextAction: Record<string, unknown> = { ...action, enum: advertised };
  if (typeof nextAction.default === 'string' && !allowedSet.has(nextAction.default)) {
    nextAction.default = advertised[0];
  }
  return {
    ...tool,
    inputSchema: {
      ...schema,
      properties: { ...schema.properties, action: nextAction },
    },
  } as Tool;
}

/**
 * Drop tools the current security policy would always deny, so clients do not
 * load uncallable tools. In read-only mode, mixed tools keep only their safe
 * actions advertised. Call-time checks stay authoritative.
 */
export function filterToolsByPolicy(tools: Tool[]): Tool[] {
  return tools
    .filter((tool) => {
      if (!isKnownToolName(tool.name)) return false;
      if (isToolDisabledByPolicy(tool.name)) return false;
      if (!securityPolicy.readOnly) return true;
      if (tool.name === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER) return true;
      // chrome_batch delegates its safety decision to the child call; it stays
      // visible so read-only batches of read-only tools keep working.
      if (tool.name === TOOL_NAMES.BROWSER.BATCH) return true;
      if (READ_ONLY_ACTIONS[tool.name]) {
        if (READ_ONLY_DENY_BY_DEFAULT.has(tool.name)) {
          return checkToolAllowed(tool.name, securityPolicy).allowed;
        }
        return true;
      }
      return checkToolAllowed(tool.name, securityPolicy).allowed;
    })
    .map((tool) => (securityPolicy.readOnly ? restrictActionsForReadOnly(tool) : tool));
}

function denied(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function getArgPath(args: Record<string, any>, path: string): unknown {
  let current: any = args;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

function deniedUrl(raw: string): string {
  return `Blocked by security policy: ${checkUrlAllowed(raw, securityPolicy).reason ?? 'URL not allowed'}`;
}

function hasOriginRules(): boolean {
  return (
    securityPolicy.originRules.allowed.length > 0 || securityPolicy.originRules.blocked.length > 0
  );
}

/** Split a rule field into individual patterns (newline/comma separated). */
function splitRuleValues(value: string): string[] {
  return String(value ?? '')
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** True for an include/exclude rule written as `/regex/flags`. */
function isRegexRule(value: string): boolean {
  return /^\/.+\/[a-z]*$/i.test(value);
}

function wildcardPatternOf(value: string): { scheme: string; base: string; path: string } | null {
  const match = /^([a-zA-Z*][a-zA-Z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(value);
  if (!match) return null;
  return {
    scheme: match[1].toLowerCase(),
    base: match[2].toLowerCase(),
    path: match[3] || '/',
  };
}

/** Concrete path used to probe an origin rule when the pattern has wildcards. */
function probePathFor(pathPattern: string): string {
  return pathPattern.replace(/\*/g, '') || '/';
}

/**
 * Chrome match patterns are evaluated case-insensitively against the full
 * href (including query/fragment), while origin rules match pathnames.
 * Literal query/fragment text cannot be verified; a wildcard followed by more
 * literal text could also cross into the query/fragment and skip pathname
 * checks. Reject both shapes while origin rules are active.
 */
function unverifiableMatchPathReason(pathPattern: string): string | null {
  if (pathPattern.includes('?') || pathPattern.includes('#')) {
    return 'a query or fragment component';
  }
  const firstWildcard = pathPattern.indexOf('*');
  if (firstWildcard !== -1 && pathPattern.slice(firstWildcard + 1).replace(/\*/g, '')) {
    return 'a wildcard before literal text that may match query/fragment content';
  }
  return null;
}

/**
 * Validate a concrete host match pattern (or @connect host) against the origin
 * policy. The probe covers scheme/host errors; the coverage and overlap checks
 * make sure wildcard paths cannot smuggle in disallowed or blocked paths.
 */
function checkConcreteHost(
  host: string,
  schemes: string[],
  pathPattern: string,
  label: string,
): string | null {
  const probePath = probePathFor(pathPattern);
  for (const candidateScheme of schemes) {
    const candidate = `${candidateScheme}://${host}${probePath}`;
    const result = checkUrlAllowed(candidate, securityPolicy);
    if (!result.allowed) {
      return `Blocked by security policy: ${label} targets a disallowed origin (${candidate}): ${
        result.reason ?? 'URL not allowed'
      }`;
    }
    const blockedBy = securityPolicy.originRules.blocked.find((rule) =>
      originRuleIntersectsMatchPattern(rule, {
        scheme: candidateScheme,
        host,
        pathPattern,
      }),
    );
    if (blockedBy !== undefined) {
      return `Blocked by security policy: ${label} overlaps blocked origin rule "${blockedBy}"`;
    }
    const allowed = securityPolicy.originRules.allowed;
    if (
      allowed.length > 0 &&
      !allowed.some((rule) =>
        originRuleCoversMatchPattern(rule, {
          scheme: candidateScheme,
          host,
          pathPattern,
        }),
      )
    ) {
      return (
        `Blocked by security policy: ${label} cannot be verified: no allowed origin ` +
        `rule covers every URL matched by ${host}${pathPattern}`
      );
    }
  }
  return null;
}

/**
 * Validate a `*.example.com` host wildcard against the origin policy.
 *
 * A representative subdomain must be allowed, every blocked rule that can match
 * a subdomain of the base must not exist, and (when an allow list is active)
 * at least one rule must cover the entire subtree for each scheme and path.
 *
 * The apex is probed as well: userscript runtime matching treats
 * `*.example.com` as apex + subdomains, so an allow rule that only covers the
 * subtree (`*://*.example.com/*`) must not authorise a pattern that can also
 * run on the bare apex.
 */
function checkHostWildcard(
  baseHost: string,
  schemes: string[],
  pathPattern: string,
  label: string,
): string | null {
  const base = baseHost.toLowerCase();
  if (!base || base.includes('*')) {
    return `Blocked by security policy: ${label} uses a host wildcard that cannot be verified against configured origin rules`;
  }
  const blockedBy = securityPolicy.originRules.blocked.find((rule) =>
    schemes.some((scheme) =>
      originRuleIntersectsMatchPattern(rule, {
        scheme,
        host: base,
        pathPattern,
        hostWildcard: true,
      }),
    ),
  );
  if (blockedBy !== undefined) {
    return `Blocked by security policy: ${label} covers blocked origin rule "${blockedBy}" (subdomains of ${base})`;
  }
  const probePath = probePathFor(pathPattern);
  const probeHosts = [`cmp-probe.${base}`, base];
  for (const candidateScheme of schemes) {
    for (const probeHost of probeHosts) {
      const candidate = `${candidateScheme}://${probeHost}${probePath}`;
      const result = checkUrlAllowed(candidate, securityPolicy);
      if (!result.allowed) {
        return `Blocked by security policy: ${label} targets a disallowed origin (${candidate}): ${
          result.reason ?? 'URL not allowed'
        }`;
      }
    }
  }
  const allowed = securityPolicy.originRules.allowed;
  if (allowed.length > 0) {
    for (const candidateScheme of schemes) {
      const apexCovered = allowed.some((rule) =>
        originRuleCoversMatchPattern(rule, {
          scheme: candidateScheme,
          host: base,
          pathPattern,
          hostWildcard: false,
        }),
      );
      if (!apexCovered) {
        return (
          `Blocked by security policy: ${label} (${baseHost}) cannot be verified: no allowed origin ` +
          `rule covers every ${candidateScheme} URL on the apex host`
        );
      }
      const subtreeCovered = allowed.some((rule) =>
        originRuleCoversMatchPattern(rule, {
          scheme: candidateScheme,
          host: base,
          pathPattern,
          hostWildcard: true,
        }),
      );
      if (!subtreeCovered) {
        return (
          `Blocked by security policy: ${label} (${baseHost}) cannot be verified: no allowed origin ` +
          `rule covers every ${candidateScheme} URL matching the wildcard`
        );
      }
    }
  }
  return null;
}

/**
 * Check a userscript @match / @include pattern against the origin policy.
 * Wildcard hosts cannot be verified against an allow/block list, so they are
 * denied while rules are active instead of acting as a bypass.
 */
function checkMatchPattern(pattern: string): string | null {
  if (!hasOriginRules()) return null;
  const value = pattern.trim();
  if (!value) return null;
  const label = `match pattern "${pattern}"`;
  if (value === '<all_urls>') {
    return `Blocked by security policy: wildcard match pattern "${pattern}" cannot be verified against configured origin rules`;
  }
  // A regex cannot be statically checked; fail closed while rules are active.
  if (isRegexRule(value)) {
    return `Blocked by security policy: regex rule "${pattern}" cannot be verified against configured origin rules`;
  }
  const parsed = wildcardPatternOf(value);
  if (!parsed) {
    // Globs and malformed patterns cannot be reasoned about; fail closed.
    return `Blocked by security policy: rule "${pattern}" cannot be verified against configured origin rules`;
  }
  const { scheme, base: hostPattern, path: pathPattern } = parsed;
  const pathRisk = unverifiableMatchPathReason(pathPattern);
  if (pathRisk) {
    return `Blocked by security policy: match pattern "${pattern}" contains ${pathRisk} and cannot be verified against configured origin rules`;
  }
  if (scheme !== '*' && scheme !== 'http' && scheme !== 'https') {
    const result = checkUrlAllowed(value, securityPolicy);
    if (!result.allowed) {
      return `Blocked by security policy: match pattern "${pattern}" uses a disallowed scheme: ${
        result.reason ?? 'URL not allowed'
      }`;
    }
    return null;
  }
  if (!hostPattern) {
    return `Blocked by security policy: match pattern "${pattern}" has no host and cannot be verified`;
  }
  // Chrome match patterns carry no port, while origin rules can pin one. A
  // port in the host would be dropped from real matching (or compared against
  // a bare-host blocked rule), so reject it instead of checking a URL that
  // does not represent what the pattern actually matches.
  if (hostPattern.includes(':')) {
    return `Blocked by security policy: match pattern "${pattern}" pins a port, which Chrome match patterns do not support and cannot be verified against configured origin rules`;
  }
  if (hostPattern === '*') {
    return `Blocked by security policy: wildcard match pattern "${pattern}" cannot be verified against configured origin rules`;
  }
  if (hostPattern.includes('*')) {
    if (!hostPattern.startsWith('*.')) {
      return `Blocked by security policy: wildcard match pattern "${pattern}" cannot be verified against configured origin rules`;
    }
    const base = hostPattern.slice(2);
    const schemes = scheme === '*' ? ['http', 'https'] : [scheme];
    return checkHostWildcard(base, schemes, pathPattern, label);
  }
  const schemes = scheme === '*' ? ['http', 'https'] : [scheme];
  return checkConcreteHost(hostPattern, schemes, pathPattern, label);
}

/**
 * Validate a userscript @connect host rule against the origin policy. @connect
 * carries no scheme/path, so both http and https targets are checked.
 */
function checkConnectRule(connect: string): string | null {
  if (!hasOriginRules()) return null;
  const raw = String(connect ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  if (raw === 'self') return null;
  const label = `@connect ${connect}`;
  if (raw === '*' || raw === 'all') {
    return `Blocked by security policy: ${label} is a wildcard that cannot be verified against configured origin rules`;
  }
  const withoutScheme = raw.replace(/^[a-z]+:\/\//, '');
  const host = withoutScheme.split('/')[0];
  if (!host) return null;
  // @connect host rules have no port component. Comparing a port-bearing host
  // against bare-host origin rules would let a blocked origin be reached on
  // another port, so reject it while origin rules are active.
  if (host.includes(':')) {
    return `Blocked by security policy: ${label} pins a port, which @connect host rules do not support and cannot be verified against configured origin rules`;
  }
  if (host.startsWith('*.')) {
    return checkHostWildcard(host.slice(2), ['http', 'https'], '/*', label);
  }
  if (host.includes('*')) {
    return `Blocked by security policy: ${label} cannot be verified against configured origin rules`;
  }
  return checkConcreteHost(host, ['http', 'https'], '/*', label);
}

/** Validate a @require/@resource URL against the origin policy. */
function checkDependencyUrl(raw: unknown, label: string): string | null {
  if (!hasOriginRules()) return null;
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;
  if (/^\/\/[a-z0-9]/i.test(value)) value = `https:${value}`;
  const result = checkUrlAllowed(value, securityPolicy);
  if (result.allowed) return null;
  return `Blocked by security policy: ${label} ${value}: ${result.reason ?? 'URL not allowed'}`;
}

function checkUserScriptMatchValue(matchType: string, matchValue: string): string | null {
  if (!hasOriginRules()) return null;
  const value = String(matchValue ?? '').trim();
  if (matchType === 'regex') {
    return `Blocked by security policy: regex match "${value}" cannot be verified against configured origin rules`;
  }
  if (!value) return null;
  if (matchType === 'pattern') {
    // matchValue may hold several newline/comma separated patterns; every one
    // must satisfy the policy (the extension splits the same way).
    for (const pattern of splitRuleValues(value)) {
      const denial = checkMatchPattern(pattern);
      if (denial) return denial;
    }
    return null;
  }
  if (matchType !== 'contains') return null;
  // Check every line of a multi-value `contains` condition; URL-shaped pieces
  // are subject to the origin policy.
  for (const piece of splitRuleValues(value)) {
    let candidate = '';
    if (/^https?:\/\//i.test(piece)) candidate = piece;
    else if (/^\/\/[a-z0-9]/i.test(piece)) candidate = `https:${piece}`;
    else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(piece))
      candidate = `https://${piece}`;
    if (!candidate) continue;
    const result = checkUrlAllowed(candidate, securityPolicy);
    if (result.allowed) continue;
    return `Blocked by security policy: contains match "${piece}" targets a disallowed origin: ${
      result.reason ?? 'URL not allowed'
    }`;
  }
  return null;
}

/** Extract URL-shaped metadata from imported .user.js text. */
function checkUserScriptImportText(text: string): string | null {
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const match =
      /^\s*(?:\/\/|\*)\s*@(match|include|exclude|exclude-match|require|resource|connect)\s+(.+?)\s*$/i.exec(
        line,
      );
    if (!match) continue;
    const kind = match[1].toLowerCase();
    let value = match[2].trim();
    if (!value) continue;
    if (kind === 'resource') {
      // Resource syntax is "@resource name URL"; a bare URL is also accepted.
      const parts = value.split(/\s+/);
      value = parts[parts.length - 1];
      if (!value) continue;
      const denial = checkDependencyUrl(value, '@resource');
      if (denial) return denial;
      continue;
    }
    if (kind === 'require') {
      const denial = checkDependencyUrl(value, '@require');
      if (denial) return denial;
      continue;
    }
    if (kind === 'connect') {
      // A single directive may list several hosts.
      for (const host of value.split(/[\s,]+/).filter(Boolean)) {
        const denial = checkConnectRule(host);
        if (denial) return denial;
      }
      continue;
    }
    // @match/@include/@exclude/@exclude-match: a regex cannot be checked
    // statically, so it fails closed while origin rules are active.
    for (const rule of splitRuleValues(value)) {
      const denial = checkMatchPattern(rule);
      if (denial) return denial;
    }
  }
  return null;
}

function checkElementMarkersUrls(args: Record<string, any>): string | null {
  for (const key of ['url', 'marker.url']) {
    const raw = getArgPath(args, key);
    if (typeof raw !== 'string' || !raw.trim()) continue;
    if (!checkUrlAllowed(raw.trim(), securityPolicy).allowed) return deniedUrl(raw.trim());
  }
  return null;
}

function checkUserScriptsUrls(args: Record<string, any>): string | null {
  const script = getArgPath(args, 'script');
  if (script && typeof script === 'object') {
    const entry = script as Record<string, any>;
    const matchType = typeof entry.matchType === 'string' ? entry.matchType : '';
    const matchValue = typeof entry.matchValue === 'string' ? entry.matchValue : '';
    const denial = checkUserScriptMatchValue(matchType, matchValue);
    if (denial) return denial;

    // Full metadata is preserved on save, so every rule that can cause code to
    // run (or fetch a dependency) must satisfy the origin policy too.
    const ruleFields: Array<[string, string]> = [
      ['includes', '@include'],
      ['excludes', '@exclude'],
      ['excludeMatches', '@exclude-match'],
    ];
    for (const [field, label] of ruleFields) {
      const rules = entry[field];
      if (!Array.isArray(rules)) continue;
      for (const raw of rules) {
        if (typeof raw !== 'string') continue;
        for (const rule of splitRuleValues(raw)) {
          const ruleDenial = checkMatchPattern(rule);
          if (ruleDenial) return ruleDenial.replace(/match pattern/, label);
        }
      }
    }
    if (Array.isArray(entry.requires)) {
      for (const raw of entry.requires) {
        const depDenial = checkDependencyUrl(raw, '@require');
        if (depDenial) return depDenial;
      }
    }
    if (Array.isArray(entry.resources)) {
      for (const resource of entry.resources) {
        if (!resource || typeof resource !== 'object') continue;
        if (typeof (resource as any).url !== 'string') continue;
        const depDenial = checkDependencyUrl((resource as any).url, '@resource');
        if (depDenial) return depDenial;
      }
    }
    if (Array.isArray(entry.connects)) {
      for (const raw of entry.connects) {
        if (typeof raw !== 'string') continue;
        for (const host of raw.split(/[\s,]+/).filter(Boolean)) {
          const connectDenial = checkConnectRule(host);
          if (connectDenial) return connectDenial;
        }
      }
    }
  }
  const texts: string[] = [];
  if (typeof args.text === 'string') texts.push(args.text);
  if (Array.isArray(args.files)) {
    for (const file of args.files) if (typeof file === 'string') texts.push(file);
  }
  for (const text of texts) {
    const denial = checkUserScriptImportText(text);
    if (denial) return denial;
  }
  return null;
}

/**
 * Check the multipart descriptor accepted by chrome_network_request.
 *
 * The content script fetches `fileUrl` values and asks the native bridge to
 * read `filePath` values. Both are policy-relevant: URLs must match the origin
 * rules, and local paths are rejected entirely while a policy is active (the
 * bridge still enforces its own upload-directory allowlist as a backstop).
 */
function checkFormDataPolicy(args: Record<string, any>): string | null {
  const formData = args.formData;
  if (!formData || typeof formData !== 'object') return null;

  const checkFileUrl = (raw: unknown): string | null => {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const result = checkUrlAllowed(raw.trim(), securityPolicy);
    return result.allowed
      ? null
      : `Blocked by security policy: formData file URL ${raw.trim()}: ${result.reason ?? 'URL not allowed'}`;
  };

  const checkFilePath = (raw: unknown): string | null => {
    if (!securityPolicy.enabled) return null;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    return (
      'Blocked by security policy: formData filePath attachments are not allowed while a ' +
      'security policy is active. Use base64Data or fileUrl, or stage the file under the ' +
      'bridge uploads directory (CHROME_MCP_UPLOAD_DIRS) and pass it as base64.'
    );
  };

  if (Array.isArray(formData)) {
    for (const item of formData) {
      if (!Array.isArray(item) || item.length < 2) continue;
      const spec = String(item[1] ?? '');
      if (/^(https?:\/\/|url:)/i.test(spec)) {
        const denial = checkFileUrl(spec.replace(/^url:/i, ''));
        if (denial) return denial;
      } else if (/^file:/i.test(spec)) {
        const denial = checkFilePath(spec);
        if (denial) return denial;
      }
    }
    return null;
  }

  const files = Array.isArray((formData as any).files) ? (formData as any).files : [];
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const urlDenial = checkFileUrl((file as any).fileUrl);
    if (urlDenial) return urlDenial;
    const pathDenial = checkFilePath((file as any).filePath);
    if (pathDenial) return pathDenial;
  }
  return null;
}

/**
 * Source-targeting debugger parameters that have no concrete URL to check.
 * While origin rules are active they fail closed: a regex/substring filter or
 * an opaque scriptId could read or breakpoint a disallowed origin's script.
 */
function checkDebuggerSourcePolicy(name: string, args: Record<string, any>): string | null {
  if (!hasOriginRules()) return null;
  if (name === TOOL_NAMES.BROWSER.DEBUGGER_BREAKPOINT) {
    if (typeof args.urlRegex === 'string' && args.urlRegex.trim()) {
      return (
        'Blocked by security policy: breakpoint urlRegex cannot be verified against ' +
        'configured origin rules; use a concrete allowed url instead'
      );
    }
    const type = typeof args.type === 'string' ? args.type.trim().toLowerCase() : '';
    if (type === 'script') {
      return (
        'Blocked by security policy: type=script breakpoints target scripts by scriptId/text ' +
        'without a verifiable URL while origin rules are active; use a url breakpoint instead'
      );
    }
    return null;
  }
  if (
    name === TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT ||
    name === TOOL_NAMES.BROWSER.DEBUGGER_SAVE_SCRIPT
  ) {
    const scriptId = typeof args.scriptId === 'string' ? args.scriptId.trim() : '';
    if (scriptId) {
      return (
        'Blocked by security policy: scriptId cannot be mapped to an allowed origin while ' +
        'origin rules are active; select the script by an allowed url instead'
      );
    }
    if (
      name === TOOL_NAMES.BROWSER.DEBUGGER_SCRIPT &&
      typeof args.urlContains === 'string' &&
      args.urlContains.trim()
    ) {
      return (
        'Blocked by security policy: urlContains filter cannot be verified against configured ' +
        'origin rules; pass an allowed url instead'
      );
    }
    return null;
  }
  return null;
}

/** Enforce the origin policy on URL arguments before anything reaches Chrome. */
function checkToolUrls(name: string, args: Record<string, any>): string | null {
  const sourceDenial = checkDebuggerSourcePolicy(name, args);
  if (sourceDenial) return sourceDenial;
  if (name === TOOL_NAMES.BROWSER.ELEMENT_MARKERS) return checkElementMarkersUrls(args);
  if (name === TOOL_NAMES.BROWSER.USER_SCRIPTS) return checkUserScriptsUrls(args);
  if (name === TOOL_NAMES.BROWSER.NETWORK_REQUEST) {
    const formDataDenied = checkFormDataPolicy(args);
    if (formDataDenied) return formDataDenied;
  }
  const keys = URL_ARGUMENTS[name];
  if (!keys) return null;
  for (const key of keys) {
    const raw = getArgPath(args, key);
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const candidate = raw.trim();
    // History navigation is not a URL.
    if (name === TOOL_NAMES.BROWSER.NAVIGATE && (candidate === 'back' || candidate === 'forward')) {
      continue;
    }
    const result = checkUrlAllowed(candidate, securityPolicy);
    if (!result.allowed) {
      return `Blocked by security policy: ${result.reason ?? 'URL not allowed'}`;
    }
  }
  return null;
}

/** Default cap for the *aggregate* text of one result (bytes). 0 disables the cap. */
const DEFAULT_MAX_RESULT_BYTES = 524288;

/** One content block of a tool result (text, image, resource, ...). */
type CallerResultContent = NonNullable<CallToolResult['content']>[number];

function maxResultBytes(): number {
  const raw = process.env.CHROME_MCP_MAX_RESULT_BYTES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_RESULT_BYTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_MAX_RESULT_BYTES;
  return Math.floor(parsed);
}

/**
 * Bounded default for the total base64 payload of image content blocks in one
 * result. Images stay structured (never flattened into JSON text), but a
 * result cannot return unbounded inline imagery. Override with
 * CHROME_MCP_MAX_IMAGE_TOTAL_BYTES (bytes; 0 disables the total cap) and/or
 * CHROME_MCP_MAX_IMAGE_BYTES (per-image cap; 0/unset disables it).
 * CHROME_MCP_CAP_IMAGE_BLOCKS=0/false is honored as a legacy opt-out that
 * disables both image caps.
 */
const DEFAULT_MAX_IMAGE_TOTAL_BYTES = 4 * 1024 * 1024;

function imageCapsDisabled(): boolean {
  const raw = process.env.CHROME_MCP_CAP_IMAGE_BLOCKS;
  if (raw === undefined) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === '0' || normalized === 'false';
}

function maxImageTotalBytes(): number {
  const totalRaw = process.env.CHROME_MCP_MAX_IMAGE_TOTAL_BYTES;
  if (totalRaw !== undefined && totalRaw.trim() !== '') {
    const parsed = Number(totalRaw);
    if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_MAX_IMAGE_TOTAL_BYTES;
    return Math.floor(parsed);
  }
  // Backward-compatible alias: CHROME_MCP_MAX_IMAGE_BYTES also bounds the
  // total payload when no dedicated total limit is configured.
  const legacyRaw = process.env.CHROME_MCP_MAX_IMAGE_BYTES;
  if (legacyRaw !== undefined && legacyRaw.trim() !== '') {
    const parsed = Number(legacyRaw);
    if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_MAX_IMAGE_TOTAL_BYTES;
    return Math.floor(parsed);
  }
  return DEFAULT_MAX_IMAGE_TOTAL_BYTES;
}

function maxImageBytes(): number {
  const raw = process.env.CHROME_MCP_MAX_IMAGE_BYTES;
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
}

/** UTF-8 byte length of a text block. */
function textBytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function prettyResultsEnabled(): boolean {
  const raw = process.env.CHROME_MCP_PRETTY_RESULTS;
  if (raw === undefined) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/**
 * Replace one oversized text block with a valid compact JSON envelope whose
 * serialized size stays within `budget`. Returns null when the text already
 * fits (or the cap is disabled). If not even the minimal envelope fits, returns
 * an empty string so the aggregate budget can always be satisfied.
 */
export function enforceTextBudget(text: string, budget: number): string | null {
  if (budget <= 0) return null;
  const totalBytes = textBytes(text);
  if (totalBytes <= budget) return null;

  // Find the largest preview (by characters) that still fits the budget.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = JSON.stringify({
      truncated: true,
      totalBytes,
      preview: text.slice(0, mid),
    });
    if (textBytes(candidate) <= budget) lo = mid;
    else hi = mid - 1;
  }
  let result = JSON.stringify({ truncated: true, totalBytes, preview: text.slice(0, lo) });
  if (textBytes(result) > budget) {
    // Budget too small for any preview; emit the smallest valid envelope.
    result = JSON.stringify({ truncated: true, totalBytes, preview: '' });
    // Even the empty envelope can exceed a tiny budget; dropping the block is
    // the only way to guarantee the aggregate stays bounded.
    if (textBytes(result) > budget) return '';
  }
  return result;
}

/**
 * Enforce the result budget across *all* text content blocks, not per block.
 *
 * Individual blocks can each fit under the cap while their sum is far over it
 * (e.g. a tool returning several large JSON sections). We repeatedly replace
 * the largest block with a bounded preview envelope until the aggregate fits.
 * Non-text blocks (images/resources) are left untouched unless the caller opted
 * into image capping.
 */
function budgetTextBlocks(
  content: CallerResultContent[],
  budget: number,
): { content: CallerResultContent[]; changed: boolean } {
  if (budget <= 0) return { content, changed: false };

  const sizes = content.map((item) =>
    item && item.type === 'text' && typeof (item as any).text === 'string'
      ? textBytes((item as any).text)
      : 0,
  );
  let total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= budget) return { content, changed: false };

  const next = content.slice();
  // Largest first: blocks that matter most are replaced with previews while
  // smaller blocks can remain verbatim, and we stop as soon as we fit.
  const order = sizes
    .map((size, index) => ({ size, index }))
    .filter((entry) => entry.size > 0)
    .sort((a, b) => b.size - a.size);

  for (const entry of order) {
    if (total <= budget) break;
    const item = next[entry.index] as any;
    const otherBytes = total - entry.size;
    const remaining = budget - otherBytes;
    const replacement = enforceTextBudget(item.text, Math.max(0, remaining)) ?? '';
    next[entry.index] = { ...item, text: replacement };
    total = total - entry.size + textBytes(replacement);
  }

  return { content: next, changed: true };
}

/**
 * Replace an over-budget image with a compact text placeholder that preserves
 * its metadata (mime type, original base64 byte length, reason). Base64 is
 * never sliced: a truncated base64 string is a corrupted image and cannot be
 * decoded by the client.
 */
function imagePlaceholderBlock(
  item: CallerResultContent,
  reason: string,
  extra: Record<string, unknown> = {},
): CallerResultContent {
  const data = typeof (item as any).data === 'string' ? (item as any).data : '';
  const meta: Record<string, unknown> = {
    placeholder: 'image',
    omitted: true,
    reason,
    mimeType: typeof (item as any).mimeType === 'string' ? (item as any).mimeType : undefined,
    bytes: textBytes(data),
    ...extra,
  };
  return { type: 'text', text: JSON.stringify(meta), _meta: meta } as CallerResultContent;
}

/**
 * Apply `select`/`omit` to the first JSON text block of a successful result.
 * Returns null when the result must stay untouched. The projected payload stays
 * plain JSON; diagnostics go to a separate `[projection] …` text block.
 */
function projectFirstJsonBlock(
  content: CallerResultContent[],
  callArgs: Record<string, any>,
  pretty: boolean,
): { content: CallerResultContent[]; changed: boolean } | null {
  if (callArgs.select === undefined && callArgs.omit === undefined) return null;

  for (let index = 0; index < content.length; index += 1) {
    const item: any = content[index];
    if (!item || item.type !== 'text' || typeof item.text !== 'string') continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(item.text);
    } catch {
      continue;
    }
    // The first parseable JSON block is the projection target. A scalar root
    // (string/number/bool/null) cannot be field-projected, so stop here.
    if (typeof parsed !== 'object' || parsed === null) return null;
    const root = parsed;

    const projection = projectJsonValue(root, {
      select: callArgs.select,
      omit: callArgs.omit,
    });
    const next = content.slice();
    if (projection.applied) {
      next[index] = {
        ...item,
        text: JSON.stringify(projection.value, null, pretty ? 2 : undefined),
      };
    }
    const side = projectionSideText(projection.report, root);
    if (side) next.push({ type: 'text', text: side });
    if (!projection.applied && !side) return null;
    return { content: next, changed: true };
  }
  return null;
}

/** Apply field projection and cap oversized results. */
export function sanitizeResult(
  name: string,
  result: CallToolResult,
  callArgs?: Record<string, any>,
): CallToolResult {
  if (!Array.isArray(result.content)) return result;
  const pretty = prettyResultsEnabled();
  let changed = false;
  let content: CallerResultContent[] = result.content;

  // Pass 0: field-path projection (before budgeting).
  if (callArgs && !result.isError && PROJECTION_TOOL_NAMES.has(name)) {
    const projected = projectFirstJsonBlock(content, callArgs, pretty);
    if (projected) {
      content = projected.content;
      changed = true;
    }
  }

  // Pass 2: enforce the budget over the *aggregate* text of the result.
  const budgeted = budgetTextBlocks(content, maxResultBytes());
  if (budgeted.changed) {
    content = budgeted.content;
    changed = true;
  }

  // Pass 3: bounded total image payload. Images stay structured as image
  // content blocks, but over-budget blocks are replaced with metadata
  // placeholders (never sliced base64, which would corrupt them).
  if (!imageCapsDisabled()) {
    const perImageCap = maxImageBytes();
    const totalCap = maxImageTotalBytes();
    let usedImageBytes = 0;
    content = content.map((item) => {
      if (!item || item.type !== 'image' || typeof (item as any).data !== 'string') return item;
      const bytes = textBytes((item as any).data);
      if (perImageCap > 0 && bytes > perImageCap) {
        changed = true;
        return imagePlaceholderBlock(item, 'exceeds-per-image-cap', {
          originalBytes: bytes,
          maxBytes: perImageCap,
        });
      }
      if (totalCap > 0 && usedImageBytes + bytes > totalCap) {
        changed = true;
        return imagePlaceholderBlock(item, 'exceeds-total-image-budget', {
          originalBytes: bytes,
          totalBudgetBytes: totalCap,
          remainingBudgetBytes: Math.max(0, totalCap - usedImageBytes),
        });
      }
      usedImageBytes += bytes;
      return item;
    });
  }

  return changed ? { ...result, content } : result;
}

/** Omitted actions resolve to the schema default before allow-list checks. */
function resolveToolAction(name: string, args: Record<string, any>): string {
  const raw = args?.action;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  const schema: any = TOOL_SCHEMAS.find((tool) => tool.name === name)?.inputSchema;
  const fallback = schema?.properties?.action?.default;
  return typeof fallback === 'string' ? fallback : '';
}

/**
 * While origin rules are configured, tools that can rewrite or proxy traffic
 * are only allowed in their read-only actions: otherwise they could reach
 * hosts the allow/block list forbids.
 */
function checkPolicySensitiveTool(name: string, args: Record<string, any>): string | null {
  if (!hasOriginRules() || !POLICY_SENSITIVE_WRITE_TOOLS.has(name)) return null;
  const readOnlyActions = READ_ONLY_ACTIONS[name] ?? new Set<string>();
  const action = resolveToolAction(name, args);
  if (readOnlyActions.has(action)) return null;
  const allowedActions =
    Array.from(readOnlyActions)
      .map((item) => `action=${item}`)
      .join(', ') || 'read-only actions';
  return (
    `Blocked by security policy: ${name} action "${action || '(none)'}" can bypass configured ` +
    `origin rules. Only ${allowedActions} are allowed while allow/block rules are active.`
  );
}

/**
 * Profile, disabled-tools and known-name admission checks shared by preflight
 * and dispatch (defense in depth).
 */
function admissionDenial(name: string): CallToolResult | null {
  if (!isToolInProfile(name, toolProfile)) {
    return denied(
      `Tool "${name}" is not exposed by the active tool profile "${toolProfile}". ` +
        'Start the bridge with a wider --tool-profile (minimal|core|full) or set CHROME_MCP_TOOL_PROFILE=full.',
    );
  }
  if (isToolDisabledByPolicy(name)) {
    return denied(`Blocked by security policy: Tool "${name}" is disabled by the active policy.`);
  }
  if (!isKnownToolName(name)) {
    return denied(
      `Blocked by security policy: Tool "${name}" is not an exposed tool. ` +
        'Only registered MCP tools and dynamic flow.<slug> tools may be called.',
    );
  }
  return null;
}

/**
 * Policy checks that run before any extension round-trip. Exported for tests.
 * Returns a denial result, or null when the call may proceed.
 */
export function preflightToolCall(name: string, args: any): CallToolResult | null {
  const admission = admissionDenial(name);
  if (admission) return admission;

  const toolArgs = args && typeof args === 'object' ? args : {};

  // Screenshot's explicit savePng:true is preserved by the arg policy so it is
  // rejected here (direct preflight and handleToolCall alike).
  if (
    securityPolicy.readOnly &&
    name === TOOL_NAMES.BROWSER.SCREENSHOT &&
    (toolArgs as any).savePng === true
  ) {
    return denied(
      'Blocked by security policy: read-only mode forbids savePng:true for chrome_screenshot (saving files to disk); omit savePng or set savePng:false.',
    );
  }

  if (name === TOOL_NAMES.BROWSER.BATCH) {
    const parsed = parseChromeBatchArgs(toolArgs, { isToolAllowed: isBatchChildAllowed });
    if (!parsed.ok) {
      return denied(`Blocked by security policy: ${parsed.error}`);
    }
    // The batch is only as safe as its child. Reuse the normal preflight so
    // read-only actions, URL/origin rules, disabled tools and policy-sensitive
    // tools are all enforced exactly as for a direct call.
    const childArgs = applyReadOnlyArgPolicy(parsed.request.tool, parsed.request.args);
    return preflightToolCall(parsed.request.tool, childArgs);
  }

  if (name === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER) {
    const action = String((toolArgs as any).action || 'status');
    if (securityPolicy.readOnly && action !== 'status') {
      return denied(
        'Blocked by security policy: read-only mode only allows action=status for chrome_background_browser.',
      );
    }
    return null;
  }

  // Header rules and proxy configuration can bypass origin rules; deny their
  // mutating actions whenever an allow/block list is active.
  const policySensitiveDenied = checkPolicySensitiveTool(name, toolArgs as Record<string, any>);
  if (policySensitiveDenied) return denied(policySensitiveDenied);

  const readOnlyActions = READ_ONLY_ACTIONS[name];
  // Apply action restrictions whenever read-only mode is on, even when the
  // tool is explicitly allowed via allowedTools. The allow-list only permits
  // the tool; it must not widen which actions are safe.
  if (securityPolicy.readOnly && readOnlyActions) {
    const access = READ_ONLY_DENY_BY_DEFAULT.has(name)
      ? checkToolAllowed(name, securityPolicy)
      : checkToolAllowed(name, { ...securityPolicy, readOnly: false });
    if (!access.allowed) {
      return denied(`Blocked by security policy: ${access.reason ?? 'tool not allowed'}`);
    }
    const action = resolveToolAction(name, toolArgs as Record<string, any>);
    if (!readOnlyActions.has(action)) {
      return denied(
        `Blocked by security policy: read-only mode only allows ${Array.from(readOnlyActions)
          .map((item) => `action=${item}`)
          .join(', ')} for ${name} (received action="${action || '(none)'}").`,
      );
    }
    const { instanceId: _ignored, ...readArgs } = toolArgs as Record<string, any>;
    const readUrlDenied = checkToolUrls(name, readArgs);
    return readUrlDenied ? denied(readUrlDenied) : null;
  }

  const access = checkToolAllowed(name, securityPolicy);
  if (!access.allowed) {
    return denied(`Blocked by security policy: ${access.reason ?? 'tool not allowed'}`);
  }

  const { instanceId: _ignored, ...urlArgs } = toolArgs as Record<string, any>;
  const urlDenied = checkToolUrls(name, urlArgs);
  if (urlDenied) return denied(urlDenied);
  return null;
}

const INSTANCE_ID_PARAM = {
  type: 'string',
  description: 'Browser instanceId; see chrome_list_instances. Default: background.',
};

/** Every browser tool accepts an optional instanceId; the bridge strips and routes it. */
function withInstanceParam(tool: Tool): Tool {
  if (
    tool.name === TOOL_NAMES.BROWSER.LIST_INSTANCES ||
    tool.name === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER ||
    // chrome_batch routes by `targets`, not by a single instanceId.
    tool.name === TOOL_NAMES.BROWSER.BATCH
  ) {
    return tool;
  }
  const schema: any = tool.inputSchema ?? { type: 'object', properties: {} };
  return {
    ...tool,
    inputSchema: {
      ...schema,
      properties: { ...(schema.properties || {}), instanceId: INSTANCE_ID_PARAM },
    },
  } as Tool;
}

/** Dynamic flow tools are capped so a large flow library cannot bloat tools/list. */
export const DYNAMIC_FLOW_LIMITS = {
  maxTools: 20,
  /** Hard cap on the serialized dynamic-flow portion of tools/list. */
  maxTotalBytes: 12 * 1024,
  maxVariablesPerFlow: 8,
  maxSlugLength: 64,
  maxVariableKeyLength: 64,
  maxDescription: 160,
  maxVariableLabel: 80,
  maxEnumItems: 10,
  maxEnumValueLength: 32,
  maxDefaultLength: 128,
} as const;

/** Build dynamic flow tools from `rr_list_published_flows` items. Exported for tests. */
export function buildDynamicFlowTools(items: any[]): Tool[] {
  const tools: Tool[] = [];
  let totalBytes = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.slug !== 'string') continue;
    if (tools.length >= DYNAMIC_FLOW_LIMITS.maxTools) break;

    const slug = item.slug.trim().slice(0, DYNAMIC_FLOW_LIMITS.maxSlugLength);
    if (!slug) continue;
    const name = `flow.${slug}`;
    const rawDescription =
      (item.meta && item.meta.tool && item.meta.tool.description) ||
      item.description ||
      'Recorded flow';
    const description = String(rawDescription).slice(0, DYNAMIC_FLOW_LIMITS.maxDescription);

    const properties: Record<string, any> = {};
    const required: string[] = [];
    const variables = Array.isArray(item.variables) ? item.variables : [];
    for (const v of variables) {
      if (!v || typeof v !== 'object' || typeof v.key !== 'string') continue;
      if (Object.keys(properties).length >= DYNAMIC_FLOW_LIMITS.maxVariablesPerFlow) break;
      const key = v.key.trim().slice(0, DYNAMIC_FLOW_LIMITS.maxVariableKeyLength);
      if (!key || properties[key]) continue;
      const desc = String(v.label || key).slice(0, DYNAMIC_FLOW_LIMITS.maxVariableLabel) || key;
      const typ = (v.type || 'string').toLowerCase();
      const prop: any = { description: desc };
      if (typ === 'boolean') prop.type = 'boolean';
      else if (typ === 'number') prop.type = 'number';
      else if (typ === 'enum') {
        prop.type = 'string';
        if (v.rules && Array.isArray(v.rules.enum)) {
          prop.enum = v.rules.enum
            .slice(0, DYNAMIC_FLOW_LIMITS.maxEnumItems)
            .map((value: unknown) =>
              String(value).slice(0, DYNAMIC_FLOW_LIMITS.maxEnumValueLength),
            );
        }
      } else if (typ === 'array') {
        // default array of strings; can extend with itemType later
        prop.type = 'array';
        prop.items = { type: 'string' };
      } else {
        prop.type = 'string';
      }
      if (v.default !== undefined) {
        const def = v.default;
        if (typeof def === 'string')
          prop.default = def.slice(0, DYNAMIC_FLOW_LIMITS.maxDefaultLength);
        else if (typeof def === 'number' || typeof def === 'boolean') prop.default = def;
        else {
          try {
            prop.default = JSON.stringify(def).slice(0, DYNAMIC_FLOW_LIMITS.maxDefaultLength);
          } catch {
            // ignore unserializable defaults
          }
        }
      }
      if (v.rules && v.rules.required) required.push(key);
      properties[key] = prop;
    }
    // Run options for record_replay_flow_run, shared with the generic schema.
    for (const [name, option] of Object.entries(RECORD_REPLAY_FLOW_RUN_OPTION_DEFAULTS)) {
      properties[name] = { ...option };
    }

    const tool = {
      name,
      description,
      inputSchema: {
        type: 'object',
        properties,
        ...(required.length > 0 ? { required } : {}),
      },
    } as Tool;
    const toolBytes = Buffer.byteLength(JSON.stringify(tool), 'utf8');
    if (totalBytes + toolBytes > DYNAMIC_FLOW_LIMITS.maxTotalBytes) break;
    totalBytes += toolBytes;
    tools.push(tool);
  }
  return tools;
}

/** Flow tool lists change rarely; avoid a full extension round-trip per tools/list. */
let flowToolsCache: { at: number; tools: Tool[] } | null = null;
/** Set after a failed/timed-out probe; blocks further probes for the cooldown. */
let flowToolsFailedAt: number | null = null;
/** Single-flight probe shared by concurrent tools/list callers. */
let flowToolsInFlight: Promise<Tool[]> | null = null;
const FLOW_TOOLS_TTL_MS = 5000;
/**
 * tools/list is a hot path: a paired-but-unresponsive extension must not stall
 * it. Dynamic flows are an optional feature, so the listing probe gets a short
 * budget and falls back to the last good cache. The full 5 s+ default stays on
 * the actual flow invocation paths.
 */
export const FLOW_TOOLS_LIST_TIMEOUT_MS = 1200;
/**
 * After a failed or timed-out probe, don't probe again for this long: repeated
 * tools/list calls against an unresponsive extension must not each pay the
 * listing budget. Serving the last good cache (possibly empty) is preferable.
 */
export const FLOW_TOOLS_FAILURE_COOLDOWN_MS = 10000;

/** Enforce the listing budget even if the bridge host fails to honour its own timeout. */
function withFlowToolsListTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** Exported for tests: drop the module-level cache between cases. */
export function __resetFlowToolsCacheForTest(): void {
  flowToolsCache = null;
  flowToolsFailedAt = null;
  flowToolsInFlight = null;
}

/** Exported for tests: inspect the negative-cooldown state. */
export function __getFlowToolsFailureStateForTest(): number | null {
  return flowToolsFailedAt;
}

export async function listDynamicFlowTools(): Promise<Tool[]> {
  const now = Date.now();
  if (flowToolsCache && now - flowToolsCache.at < FLOW_TOOLS_TTL_MS) {
    return flowToolsCache.tools;
  }
  // Negative cooldown: the last probe failed, so the extension is known to be
  // unresponsive. Return the last good list without probing again. This also
  // covers concurrent callers, none of which probe during the cooldown.
  if (flowToolsFailedAt !== null && now - flowToolsFailedAt < FLOW_TOOLS_FAILURE_COOLDOWN_MS) {
    return flowToolsCache?.tools ?? [];
  }
  // Single-flight: concurrent tools/list callers share one probe.
  if (flowToolsInFlight) {
    return flowToolsInFlight;
  }
  const probe = probeDynamicFlowTools().finally(() => {
    flowToolsInFlight = null;
  });
  flowToolsInFlight = probe;
  return probe;
}

async function probeDynamicFlowTools(): Promise<Tool[]> {
  try {
    const pending = bridgeHostInstance
      .sendRequestToExtensionAndWait(
        {},
        'rr_list_published_flows',
        FLOW_TOOLS_LIST_TIMEOUT_MS,
        // Listing tools must not spawn the background browser.
        { allowBackgroundLaunch: false },
      )
      // Swallow late rejections so a timed-out probe cannot surface as unhandled.
      .catch(() => null);
    const response = await withFlowToolsListTimeout(pending, FLOW_TOOLS_LIST_TIMEOUT_MS);
    // Only a successful items array may refresh the cache; a failed or partial
    // response must leave the last good value (or absence) untouched. An empty
    // items array is still a valid success and must not start the cooldown.
    if (response && response.status === 'success' && Array.isArray(response.items)) {
      const tools = buildDynamicFlowTools(response.items);
      flowToolsCache = { at: Date.now(), tools };
      flowToolsFailedAt = null;
      return tools;
    }
    flowToolsFailedAt = Date.now();
    return flowToolsCache?.tools ?? [];
  } catch {
    flowToolsFailedAt = Date.now();
    return flowToolsCache?.tools ?? [];
  }
}

/**
 * Build the tools/list payload for a profile: static tools plus (full profile
 * only) capped dynamic flow tools, with instanceId routing and policy pruning.
 * The loader is injectable so tests can exercise profile/dynamic behaviour
 * without a live extension.
 */
export async function collectToolsForList(
  profile: ToolProfile = toolProfile,
  loadDynamic: () => Promise<Tool[]> = listDynamicFlowTools,
): Promise<Tool[]> {
  // Dynamic flow tools are full-profile only; skip the extension round-trip
  // entirely for minimal/core.
  const dynamicTools = profile === 'full' ? await loadDynamic() : [];
  const tools = [
    ...TOOL_SCHEMAS.filter((tool) => isToolInProfile(tool.name, profile)).map(withInstanceParam),
    ...dynamicTools.filter((tool) => isToolInProfile(tool.name, profile)).map(withInstanceParam),
  ];
  // Deterministic ordering keeps client-side tool caches and diffs stable.
  return sortToolsAlphabetically(filterToolsByPolicy(tools));
}

export const setupTools = (server: Server) => {
  // List tools handler
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: await collectToolsForList(),
  }));

  // Call tool handler
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    handleToolCall(request.params.name, request.params.arguments || {}),
  );
};

export interface ToolDispatchOptions {
  /** Override the bridge round-trip timeout (used by chrome_batch). */
  timeoutMs?: number;
}

/** First text block of a result; used to surface child errors in a batch. */
function firstText(result: CallToolResult): string {
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = content.find(
    (item: any) => item && item.type === 'text' && typeof item.text === 'string',
  );
  return typeof (text as any)?.text === 'string' ? (text as any).text : 'tool call failed';
}

/** Compact per-instance background status used by both listing tools. */
function projectBackgroundStatus(
  status: BackgroundBrowserStatus,
  connected: Set<string>,
): Record<string, unknown> {
  const id = status.instanceId ?? '';
  return {
    id,
    alias: status.alias ?? '',
    instanceId: id,
    mode: status.mode,
    headless: status.headless,
    profileName: status.profileName,
    profileRetained: status.profileRetained === true,
    profileDir: status.profileDir,
    stealth: status.stealth === true,
    timezone: status.timezone ?? null,
    locale: status.locale ?? null,
    running: status.running,
    pid: status.pid,
    startedAt: status.startedAt,
    lastUsedAt: status.lastUsedAt,
    lastError: status.lastError,
    connected: connected.has(id),
  };
}

/** Validated chrome_background_browser start options. */
function parseBackgroundStartArgs(args: Record<string, any>): {
  count: number;
  options: {
    mode?: 'private' | 'regular';
    headless?: boolean;
    profile?: string;
    retainProfile?: boolean;
    stealth?: boolean;
    timezone?: string;
    locale?: string;
    userAgent?: string;
  };
} {
  const mode = args.mode;
  if (mode !== undefined && mode !== 'private' && mode !== 'regular') {
    throw new Error("mode must be 'private' or 'regular'");
  }
  const headless = args.headless;
  if (headless !== undefined && typeof headless !== 'boolean') {
    throw new Error('headless must be a boolean');
  }
  const profile = args.profile;
  if (profile !== undefined && typeof profile !== 'string') {
    throw new Error('profile must be a string');
  }
  const retainProfile = args.retainProfile;
  if (retainProfile !== undefined && typeof retainProfile !== 'boolean') {
    throw new Error('retainProfile must be a boolean');
  }
  const stealth = args.stealth;
  if (stealth !== undefined && typeof stealth !== 'boolean') {
    throw new Error('stealth must be a boolean');
  }
  const timezone = args.timezone;
  if (timezone !== undefined) {
    if (typeof timezone !== 'string' || !isValidIanaTimezone(timezone)) {
      throw new Error(
        'timezone must be a valid IANA timezone name (e.g. America/New_York; no leading dash)',
      );
    }
  }
  const locale = args.locale;
  if (locale !== undefined) {
    if (typeof locale !== 'string' || !isValidStealthLocale(locale)) {
      throw new Error('locale must be a valid BCP 47 language tag (e.g. en-US or zh-CN)');
    }
  }
  const userAgent = args.userAgent;
  if (userAgent !== undefined) {
    if (typeof userAgent !== 'string' || !isValidStealthUserAgent(userAgent)) {
      throw new Error(
        'userAgent must be printable ASCII text of at most 512 characters (not a flag)',
      );
    }
  }
  const rawCount = args.count;
  const count = rawCount === undefined ? 1 : rawCount;
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_BACKGROUND_INSTANCES
  ) {
    throw new Error(`count must be an integer between 1 and ${MAX_BACKGROUND_INSTANCES}`);
  }
  return {
    count,
    options: {
      mode: mode as 'private' | 'regular' | undefined,
      headless: headless as boolean | undefined,
      profile: profile as string | undefined,
      retainProfile: retainProfile as boolean | undefined,
      stealth: stealth as boolean | undefined,
      timezone: typeof timezone === 'string' ? timezone.trim() : undefined,
      locale: typeof locale === 'string' ? locale.trim() : undefined,
      userAgent: typeof userAgent === 'string' ? userAgent.trim() : undefined,
    },
  };
}

/** Build the chrome_background_browser response envelope. */
function backgroundResult(
  action: string,
  startedStatuses: BackgroundBrowserStatus[] | undefined,
  startedCount: number | undefined,
): CallToolResult {
  const instances = bridgeHostInstance.listInstances();
  const connected = new Set(instances.filter((i) => i.connected).map((i) => i.instanceId));
  const statuses = startedStatuses ?? bridgeHostInstance.backgroundBrowserStatuses();
  const primary = startedStatuses?.[0] ?? bridgeHostInstance.backgroundBrowserStatus();
  return sanitizeResult(TOOL_NAMES.BROWSER.BACKGROUND_BROWSER, {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            action,
            ...(startedCount !== undefined ? { started: startedCount } : {}),
            backgrounds: statuses.map((status) => projectBackgroundStatus(status, connected)),
            background: primary,
            instances,
            policy: getToolsRuntimeInfo(),
          },
          null,
          2,
        ),
      },
    ],
  });
}

/** Validated chrome_background_browser stop selector. */
function parseBackgroundStopArgs(args: Record<string, any>): { id?: string; all?: boolean } {
  const id = args.id;
  if (id !== undefined && (typeof id !== 'string' || !id.trim())) {
    throw new Error('id must be a non-empty instanceId string');
  }
  const all = args.all;
  if (all !== undefined && typeof all !== 'boolean') {
    throw new Error('all must be a boolean');
  }
  if (all === true && typeof id === 'string' && id.trim()) {
    throw new Error('use either all or id when stopping background instances, not both');
  }
  return { id: typeof id === 'string' ? id.trim() : undefined, all: all === true };
}

/**
 * Execute one tool call. The caller is responsible for the policy preflight and
 * the outer error envelope so chrome_batch can reuse this per target.
 */
const dispatchToolCall = async (
  name: string,
  args: any,
  options: ToolDispatchOptions = {},
): Promise<CallToolResult> => {
  // Defense in depth: dispatch must not reach an extension/built-in path for an
  // unlisted legacy tool name or a disabled tool even if a caller bypasses
  // preflight.
  const dispatchAdmission = admissionDenial(name);
  if (dispatchAdmission) return dispatchAdmission;

  const callTimeoutMs = options.timeoutMs ?? 120000;

  if (name === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER) {
    const action = String((args && typeof args === 'object' && (args as any).action) || 'status');
    if (action !== 'status' && action !== 'start' && action !== 'stop') {
      throw new Error("action must be 'status', 'start', or 'stop'");
    }
    const toolArgs = (args && typeof args === 'object' ? args : {}) as Record<string, any>;
    let startedCount: number | undefined;
    if (action === 'start') {
      const { count, options } = parseBackgroundStartArgs(toolArgs);
      const started = await bridgeHostInstance.startBackgroundBrowsers(count, options);
      startedCount = started.length;
      return backgroundResult(action, started, startedCount);
    }
    if (action === 'stop') {
      const selector = parseBackgroundStopArgs(toolArgs);
      await bridgeHostInstance.stopBackgroundBrowsers(selector);
    }
    return backgroundResult(action, undefined, startedCount);
  }

  if (name === TOOL_NAMES.BROWSER.LIST_INSTANCES) {
    const instances = bridgeHostInstance.listInstances();
    const background = bridgeHostInstance.backgroundBrowserStatus();
    const connected = new Set(instances.filter((i) => i.connected).map((i) => i.instanceId));
    const backgrounds = bridgeHostInstance
      .backgroundBrowserStatuses()
      .map((status) => projectBackgroundStatus(status, connected));
    return sanitizeResult(name, {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              count: instances.length,
              instances,
              background,
              backgrounds,
              policy: getToolsRuntimeInfo(),
            },
            null,
            2,
          ),
        },
      ],
    });
  }

  const rawArgs = args && typeof args === 'object' ? args : {};
  const { instanceId, ...toolArgs } = rawArgs as Record<string, any>;
  // Field-path projection is a native-side concern: keep it out of the args
  // sent to the extension and apply it to the returned payload instead.
  const projectionArgs = PROJECTION_TOOL_NAMES.has(name)
    ? { select: toolArgs.select, omit: toolArgs.omit }
    : undefined;
  if (projectionArgs) {
    delete toolArgs.select;
    delete toolArgs.omit;
  }
  const targetInstanceId =
    typeof instanceId === 'string' && instanceId.trim() ? instanceId.trim() : undefined;
  const routeOptions = targetInstanceId ? { instanceId: targetInstanceId } : {};

  // If calling a dynamic flow tool (name starts with flow.), proxy to common flow-run tool
  if (name && name.startsWith('flow.')) {
    // We need to resolve flow by slug to ID
    try {
      const resp = await bridgeHostInstance.sendRequestToExtensionAndWait(
        {},
        'rr_list_published_flows',
        20000,
        routeOptions,
      );
      const items = (resp && resp.items) || [];
      const slug = name.slice('flow.'.length);
      const match = items.find((it: any) => it.slug === slug);
      if (!match) throw new Error(`Flow not found for tool ${name}`);
      const flowArgs = { flowId: match.id, args: toolArgs };
      const proxyRes = await bridgeHostInstance.sendRequestToExtensionAndWait(
        { name: 'record_replay_flow_run', args: flowArgs },
        NativeMessageType.CALL_TOOL,
        callTimeoutMs,
        routeOptions,
      );
      if (proxyRes.status === 'success') return sanitizeResult(name, proxyRes.data);
      return {
        content: [{ type: 'text', text: `Error calling dynamic flow tool: ${proxyRes.error}` }],
        isError: true,
      };
    } catch (err: any) {
      return {
        content: [
          {
            type: 'text',
            text: `Error resolving dynamic flow tool: ${err?.message || String(err)}`,
          },
        ],
        isError: true,
      };
    }
  }
  // 发送请求到Chrome扩展并等待响应
  const policyArgs = applyReadOnlyArgPolicy(name, toolArgs);
  const response = await bridgeHostInstance.sendRequestToExtensionAndWait(
    {
      name,
      args: policyArgs,
    },
    NativeMessageType.CALL_TOOL,
    callTimeoutMs,
    routeOptions,
  );
  if (response.status === 'success') {
    return sanitizeResult(name, response.data, projectionArgs);
  } else {
    return {
      content: [
        {
          type: 'text',
          text: `Error calling tool: ${response.error}`,
        },
      ],
      isError: true,
    };
  }
};

/**
 * One batch target. Runs the normal preflight again (defense in depth), routes
 * through the same instanceId path as a direct call, and sanitizes the child
 * result with the child tool's own result policy.
 */
const nativeBatchDispatch: ChromeBatchDispatch = async (
  target,
  tool,
  childArgs,
  timeoutMs,
): Promise<ChromeBatchCallOutcome> => {
  const childPolicyArgs = applyReadOnlyArgPolicy(tool, { ...childArgs, instanceId: target });
  const childGate = preflightToolCall(tool, childPolicyArgs);
  if (childGate) {
    return { ok: false, error: firstText(childGate) };
  }
  try {
    const result = await dispatchToolCall(tool, childPolicyArgs, { timeoutMs });
    const sanitized = sanitizeResult(tool, result);
    if (sanitized?.isError) {
      return { ok: false, error: firstText(sanitized), result: sanitized };
    }
    return { ok: true, result: sanitized };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message, timeout: /timed out|timeout/i.test(message) };
  }
};

/** Run a validated batch against connected instances. Exported for tests. */
export const executeChromeBatch = async (request: ChromeBatchRequest) =>
  runChromeBatch(request, nativeBatchDispatch);

/** Hard cap on how many child image blocks are returned as structured content. */
const MAX_BATCH_IMAGE_BLOCKS = 16;

interface DetachedBatchImage {
  placeholder: Record<string, unknown>;
  block: Record<string, any>;
  instanceId: string;
  imageIndex: number;
  bytes: number;
}

function isRecordObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Aggregate chrome_batch child results without flattening image blocks into
 * JSON text. Text results stay inside one valid JSON summary; image blocks are
 * detached and appended as separate MCP image content items. The aggregate
 * budget (text + retained image bytes) is applied before serialization: images
 * that do not fit are represented by metadata-only placeholders inside the
 * JSON, never sliced base64.
 */
export function aggregateBatchResult(
  toolName: string,
  run: { summary: unknown; results: Array<Record<string, any>> },
): CallToolResult {
  const detached: DetachedBatchImage[] = [];
  const results = run.results.map((entry) => {
    const result = entry?.result;
    if (!isRecordObject(result) || !Array.isArray(result.content)) return entry;
    let imageIndex = 0;
    const content = result.content.map((item: any) => {
      if (item && item.type === 'image' && typeof item.data === 'string') {
        const bytes = textBytes(item.data);
        const currentIndex = imageIndex;
        imageIndex += 1;
        const placeholder: Record<string, unknown> = {
          type: 'image',
          placeholder: true,
          ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
          bytes,
          instanceId: entry.instanceId,
          imageIndex: currentIndex,
          included: false,
          omitted: true,
          reason: 'pending',
        };
        if (isRecordObject(item._meta)) placeholder._meta = item._meta;
        detached.push({
          placeholder,
          block: item,
          instanceId: String(entry.instanceId ?? ''),
          imageIndex: currentIndex,
          bytes,
        });
        return placeholder;
      }
      return item;
    });
    return { ...entry, result: { ...result, content } };
  });

  const decisions = detached.map(() => ({
    included: false,
    reason: 'batch-aggregate-budget-exceeded',
  }));
  const applyDecisions = (): void => {
    for (let index = 0; index < detached.length; index += 1) {
      const decision = decisions[index];
      const placeholder = detached[index].placeholder;
      placeholder.included = decision.included;
      placeholder.omitted = !decision.included;
      placeholder.reason = decision.reason;
    }
  };
  const payload = () => ({ success: true, tool: toolName, summary: run.summary, results });
  const serialize = (): string => {
    applyDecisions();
    return JSON.stringify(payload());
  };

  const perImageCap = imageCapsDisabled() ? 0 : maxImageBytes();
  const totalImageCap = imageCapsDisabled() ? 0 : maxImageTotalBytes();
  const textBudget = maxResultBytes();
  let keptBytes = 0;
  let keptCount = 0;

  for (let index = 0; index < detached.length; index += 1) {
    const image = detached[index];
    let rejectionReason: string | null = null;
    if (keptCount >= MAX_BATCH_IMAGE_BLOCKS) {
      rejectionReason = 'batch-image-count-limit';
    } else if (perImageCap > 0 && image.bytes > perImageCap) {
      rejectionReason = 'exceeds-per-image-cap';
    } else if (totalImageCap > 0 && keptBytes + image.bytes > totalImageCap) {
      rejectionReason = 'exceeds-total-image-budget';
    }
    if (rejectionReason) {
      decisions[index] = { included: false, reason: rejectionReason };
      applyDecisions();
      continue;
    }
    decisions[index] = { included: true, reason: 'separate-content-item' };
    applyDecisions();
    const estimatedJsonBytes = textBytes(JSON.stringify(payload()));
    if (textBudget > 0 && estimatedJsonBytes + keptBytes + image.bytes > textBudget) {
      decisions[index] = { included: false, reason: 'batch-aggregate-budget-exceeded' };
      applyDecisions();
      continue;
    }
    keptBytes += image.bytes;
    keptCount += 1;
  }

  // Placeholder reason strings make the final JSON slightly larger than the
  // optimistic estimate above. Recompute and drop retained images from the end
  // until the serialized aggregate fits (all images may be dropped when the
  // text JSON itself exceeds the budget; it then stays valid JSON).
  let finalJson = serialize();
  let finalJsonBytes = textBytes(finalJson);
  if (textBudget > 0) {
    for (let index = decisions.length - 1; index >= 0; index -= 1) {
      if (finalJsonBytes + keptBytes <= textBudget) break;
      if (!decisions[index].included) continue;
      decisions[index] = { included: false, reason: 'batch-aggregate-budget-exceeded' };
      keptBytes -= detached[index].bytes;
      finalJson = serialize();
      finalJsonBytes = textBytes(finalJson);
    }
  }

  const content: CallerResultContent[] = [{ type: 'text', text: finalJson }];
  for (let index = 0; index < detached.length; index += 1) {
    if (!decisions[index].included) continue;
    const image = detached[index];
    const existingMeta = isRecordObject(image.block._meta) ? image.block._meta : {};
    content.push({
      ...image.block,
      _meta: {
        ...existingMeta,
        batchInstanceId: image.instanceId,
        batchImageIndex: image.imageIndex,
      },
    } as unknown as CallerResultContent);
  }
  return { content, isError: false };
}

export const handleToolCall = async (name: string, args: any): Promise<CallToolResult> => {
  try {
    const effectiveArgs =
      args && typeof args === 'object' && !Array.isArray(args)
        ? applyReadOnlyArgPolicy(name, args as Record<string, any>)
        : args;
    const gate = preflightToolCall(name, effectiveArgs);
    if (gate) return gate;

    if (name === TOOL_NAMES.BROWSER.BATCH) {
      const parsed = parseChromeBatchArgs(effectiveArgs, { isToolAllowed: isBatchChildAllowed });
      if (!parsed.ok) {
        return denied(`Blocked by security policy: ${parsed.error}`);
      }
      const run = await executeChromeBatch(parsed.request);
      return sanitizeResult(
        name,
        aggregateBatchResult(
          parsed.request.tool,
          run as unknown as {
            summary: unknown;
            results: Array<Record<string, any>>;
          },
        ),
      );
    }

    return await dispatchToolCall(name, effectiveArgs);
  } catch (error: any) {
    return {
      content: [
        {
          type: 'text',
          text: `Error calling tool: ${error.message}`,
        },
      ],
      isError: true,
    };
  }
};
