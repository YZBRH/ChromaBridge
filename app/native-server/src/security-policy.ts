import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Raw security policy configuration. Every field is optional so that callers
 * can supply partial overrides on top of values read from the config file.
 */
export interface SecurityPolicyConfig {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
  readOnly?: boolean;
  allowedTools?: string[];
  disabledTools?: string[];
}

/**
 * Normalized policy consumed by the rest of the bridge.
 *
 * Precedence note: array fields are *replaced*, never merged. If an override
 * (or the config file) supplies `allowedOrigins`, that array becomes the whole
 * list; entries from lower-precedence sources are discarded.
 */
export interface SecurityPolicy {
  enabled: boolean;
  readOnly: boolean;
  originRules: {
    allowed: string[];
    blocked: string[];
  };
  allowedTools: string[];
  disabledTools: string[];
  /**
   * Absolute path of the config file that was successfully loaded, or null when
   * no usable file was found (missing, unreadable, or invalid JSON).
   */
  source: string | null;
}

export interface LoadSecurityPolicyOptions {
  configPath?: string;
  homeDir?: string;
  log?: (message: string) => void;
}

/**
 * Tools that are considered side-effect free and therefore remain callable when
 * the policy runs in read-only mode. `chrome_background_browser` is
 * intentionally excluded: its `status` action is handled separately by the
 * integration layer, while start/stop are state-changing.
 *
 * Deliberately conservative: tools that can save files (`chrome_print_pdf`),
 * attach debuggers or capture network traffic (`chrome_network_capture`),
 * start/stop traces (`performance_*`), execute code, or mutate browser state
 * are NOT listed. `chrome_screenshot` is listed because `savePng` defaults to
 * false and returns an image block; the integration layer rejects explicit
 * `savePng:true` and defaults it to false in read-only mode, so no download
 * occurs. Mixed read/write tools whose safe actions are enumerated in
 * `READ_ONLY_ACTIONS` (for example `chrome_storage` list/get/export or
 * `chrome_cookies` get) are gated at the action level by the integration layer.
 * Operators can still opt in explicitly via `allowedTools`.
 */
export const READ_ONLY_SAFE_TOOLS: ReadonlySet<string> = new Set<string>([
  'get_windows_and_tabs',
  'chrome_list_instances',
  'chrome_read_page',
  // Read-only unless savePng:true; savePng defaults to false and explicit true
  // is rejected by the integration layer in read-only mode.
  'chrome_screenshot',
  'chrome_get_web_content',
  'chrome_console',
  'chrome_get_css_styles',
  'chrome_wait_for',
  // Verified pure reads: chrome.history.search / chrome.bookmarks.search only.
  'chrome_history',
  'chrome_bookmark_search',
]);

export interface ToolAccessResult {
  allowed: boolean;
  reason?: string;
}

export interface UrlAccessResult {
  allowed: boolean;
  reason?: string;
}

export interface SecurityPolicySummary {
  enabled: boolean;
  readOnly: boolean;
  source: string | null;
  allowedOrigins: string[];
  blockedOrigins: string[];
  allowedTools: string[];
  disabledTools: string[];
}

const DEFAULT_CONFIG_RELATIVE_PATH = path.join('.config', 'chrome-mcp-plus', 'config.json');
const HTTP_SCHEMES = new Set(['http:', 'https:']);

function defaultConfigPath(options: LoadSecurityPolicyOptions): string {
  if (options.configPath) return options.configPath;
  const home = options.homeDir ?? os.homedir();
  return path.join(home, DEFAULT_CONFIG_RELATIVE_PATH);
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed.length > 0) result.push(trimmed);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface FileSecurityConfig {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
  readOnly?: boolean;
  allowedTools?: string[];
  disabledTools?: string[];
}

interface FileLoadResult {
  config: FileSecurityConfig;
  source: string | null;
}

function readConfigFile(
  configPath: string,
  log: ((message: string) => void) | undefined,
): FileLoadResult {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'ENOENT') {
      log?.(`security-policy: cannot read ${configPath}: ${String(error)}`);
    }
    return { config: {}, source: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    log?.(`security-policy: invalid JSON in ${configPath}: ${String(error)}`);
    return { config: {}, source: null };
  }

  if (!isRecord(parsed)) {
    log?.(`security-policy: config root in ${configPath} is not an object; ignoring`);
    return { config: {}, source: null };
  }

  const security = parsed.security;
  if (!isRecord(security)) {
    return { config: {}, source: configPath };
  }

  const config: FileSecurityConfig = {};
  const allowedOrigins = sanitizeStringArray(security.allowedOrigins);
  if (allowedOrigins) config.allowedOrigins = allowedOrigins;
  const blockedOrigins = sanitizeStringArray(security.blockedOrigins);
  if (blockedOrigins) config.blockedOrigins = blockedOrigins;
  if (typeof security.readOnly === 'boolean') config.readOnly = security.readOnly;
  const allowedTools = sanitizeStringArray(security.allowedTools);
  if (allowedTools) config.allowedTools = allowedTools;
  const disabledTools = sanitizeStringArray(security.disabledTools);
  if (disabledTools) config.disabledTools = disabledTools;

  return { config, source: configPath };
}

/**
 * Load and normalize the security policy.
 *
 * File shape:
 *   { "security": { "allowedOrigins": [...], "blockedOrigins": [...],
 *                   "readOnly": true, "allowedTools": [...],
 *                   "disabledTools": [...] } }
 *
 * Missing or invalid files fall back to defaults without throwing. An explicit
 * override always wins over the file value; arrays replace rather than merge.
 */
export function loadSecurityPolicy(
  overrides: Partial<SecurityPolicyConfig>,
  options: LoadSecurityPolicyOptions = {},
): SecurityPolicy {
  const configPath = defaultConfigPath(options);
  const file = readConfigFile(configPath, options.log);

  const pickArray = (
    overrideValue: string[] | undefined,
    fileValue: string[] | undefined,
  ): string[] => {
    if (overrideValue !== undefined) return [...overrideValue];
    if (fileValue !== undefined) return [...fileValue];
    return [];
  };

  const allowedOrigins = pickArray(overrides.allowedOrigins, file.config.allowedOrigins);
  const blockedOrigins = pickArray(overrides.blockedOrigins, file.config.blockedOrigins);
  const allowedTools = pickArray(overrides.allowedTools, file.config.allowedTools);
  const disabledTools = pickArray(overrides.disabledTools, file.config.disabledTools);

  const readOnly =
    overrides.readOnly !== undefined ? overrides.readOnly : (file.config.readOnly ?? false);

  const enabled =
    allowedOrigins.length > 0 || blockedOrigins.length > 0 || readOnly || disabledTools.length > 0;

  return {
    enabled,
    readOnly,
    originRules: {
      allowed: allowedOrigins,
      blocked: blockedOrigins,
    },
    allowedTools,
    disabledTools,
    source: file.source,
  };
}

function toolMatchesPattern(pattern: string, toolName: string): boolean {
  if (pattern === toolName) return true;
  if (pattern.endsWith('*')) {
    return toolName.startsWith(pattern.slice(0, -1));
  }
  return false;
}

/**
 * Decide whether a tool may be invoked under the given policy.
 *
 * Order of evaluation:
 *   1. `disabledTools` always denies (exact match or trailing-`*` wildcard).
 *   2. Otherwise, when `readOnly` is set, only tools in READ_ONLY_SAFE_TOOLS or
 *      explicitly listed in `allowedTools` are permitted.
 *   3. Otherwise the tool is allowed.
 */
export function checkToolAllowed(toolName: string, policy: SecurityPolicy): ToolAccessResult {
  const disabledBy = policy.disabledTools.find((pattern) => toolMatchesPattern(pattern, toolName));
  if (disabledBy !== undefined) {
    return {
      allowed: false,
      reason: `Tool "${toolName}" is disabled by policy rule "${disabledBy}"`,
    };
  }

  if (!policy.readOnly) {
    return { allowed: true };
  }

  if (READ_ONLY_SAFE_TOOLS.has(toolName)) {
    return { allowed: true };
  }

  if (policy.allowedTools.includes(toolName)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Tool "${toolName}" is not allowed in read-only mode (not in the read-only safe set or allowedTools)`,
  };
}

interface ParsedOriginRule {
  /** 'http', 'https', '*' (scheme wildcard), or another explicit scheme. */
  scheme: string;
  /** Hostname pattern, possibly '*.example.com' or '*'. */
  hostPattern: string;
  /** Path glob including the leading slash, or '' when the rule covers all paths. */
  pathPattern: string;
  /** True when the rule was written as a bare host (no scheme, no path). */
  bareHost: boolean;
}

function parseOriginRule(rawRule: string): ParsedOriginRule | null {
  const rule = rawRule.trim();
  if (rule.length === 0) return null;

  let scheme = '*';
  let remainder = rule;
  let bareHost = false;

  if (rule.startsWith('*://')) {
    scheme = '*';
    remainder = rule.slice(4);
  } else {
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(rule);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      remainder = rule.slice(schemeMatch[0].length);
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rule)) {
      // Rules like "file:///..." or "about:blank" are parsed as a scheme plus
      // opaque content; they never match http(s) URLs, which is intentional.
      const colon = rule.indexOf(':');
      scheme = rule.slice(0, colon).toLowerCase();
      remainder = rule.slice(colon + 1);
    } else {
      // Bare host syntax, e.g. "*.example.com".
      bareHost = true;
    }
  }

  const slashIndex = remainder.indexOf('/');
  let hostPattern: string;
  let pathPattern: string;
  if (slashIndex === -1) {
    hostPattern = remainder;
    pathPattern = '';
  } else {
    hostPattern = remainder.slice(0, slashIndex);
    pathPattern = remainder.slice(slashIndex);
  }

  if (hostPattern.length === 0) return null;

  return { scheme, hostPattern: hostPattern.toLowerCase(), pathPattern, bareHost };
}

function hostMatches(hostPattern: string, url: URL): boolean {
  if (hostPattern === '*') return true;

  const hostname = url.hostname.toLowerCase();
  const hostWithPort = url.host.toLowerCase();

  if (hostPattern.startsWith('*.')) {
    const base = hostPattern.slice(2);
    if (base.length === 0) return false;
    // "*.example.com" matches subdomains only (not the apex itself).
    return hostname.endsWith(`.${base}`);
  }

  if (hostPattern.includes(':')) {
    // Rule author pinned a port such as "example.com:8443".
    return hostWithPort === hostPattern;
  }

  return hostname === hostPattern;
}

/** Host part of an origin rule pattern, with any `:port` removed. */
function stripHostPort(hostPattern: string): string {
  if (hostPattern.startsWith('[')) {
    const end = hostPattern.indexOf(']');
    return end === -1 ? hostPattern : hostPattern.slice(0, end + 1);
  }
  const colon = hostPattern.indexOf(':');
  return colon === -1 ? hostPattern : hostPattern.slice(0, colon);
}

function hostPatternHasPort(hostPattern: string): boolean {
  if (hostPattern.startsWith('[')) {
    const end = hostPattern.indexOf(']');
    return end !== -1 && hostPattern.slice(end + 1).startsWith(':');
  }
  return hostPattern.includes(':');
}

function hostPatternCoversExactHost(hostPattern: string, host: string): boolean {
  if (hostPattern === '*') return true;
  // A userscript host without a port matches every port, so a port-pinned
  // allow rule cannot cover the whole pattern.
  if (hostPatternHasPort(hostPattern)) return false;
  if (hostPattern === host) return true;
  if (!hostPattern.startsWith('*.')) return false;
  const base = hostPattern.slice(2);
  return base.length > 0 && !base.includes('*') && host.endsWith(`.${base}`);
}

function hostPatternCoversSubtree(hostPattern: string, baseHost: string): boolean {
  if (hostPattern === '*') return true;
  if (hostPatternHasPort(hostPattern)) return false;
  if (!hostPattern.startsWith('*.')) return false;
  const ruleBase = hostPattern.slice(2);
  if (!ruleBase || ruleBase.includes('*')) return false;
  return ruleBase === baseHost || baseHost.endsWith(`.${ruleBase}`);
}

/**
 * True when a rule's host pattern can match the concrete host on any port.
 * A no-port match pattern covers every port, so a rule pinned to example:8443
 * still intersects it.
 */
function hostPatternIntersectsExactHost(hostPattern: string, host: string): boolean {
  if (hostPattern === '*') return true;
  const hostOnly = stripHostPort(hostPattern);
  if (hostOnly === '*') return true;
  if (hostPatternHasPort(hostPattern)) {
    if (hostOnly.startsWith('*.')) {
      const base = hostOnly.slice(2);
      if (!base || base.includes('*')) return true;
      return host.endsWith(`.${base}`);
    }
    if (hostOnly.includes('*')) return true;
    return hostOnly === host;
  }
  if (hostPattern === host) return true;
  if (hostPattern.startsWith('*.')) {
    const base = hostPattern.slice(2);
    if (!base || base.includes('*')) return true;
    return host.endsWith(`.${base}`);
  }
  if (hostPattern.includes('*')) return true;
  return false;
}

/**
 * True when an origin rule's host pattern covers every subdomain of
 * `baseHost` (for example `*` or `*.example.com`). Exact hosts, port-pinned
 * rules and partial wildcards do not cover the whole subtree and therefore
 * cannot validate a userscript `*.example.com` rule against an allow list.
 */
export function originRuleCoversHostWildcard(rule: string, baseHost: string): boolean {
  const parsed = parseOriginRule(rule);
  if (!parsed) return false;
  return hostPatternCoversSubtree(parsed.hostPattern, baseHost.toLowerCase());
}

/** A concrete (scheme, host, path) shape derived from a userscript pattern. */
export interface OriginMatchPattern {
  /** Concrete scheme being checked (`http` or `https`). */
  scheme: string;
  /** Exact host, or the base host for a `*.host` wildcard pattern. */
  host: string;
  /** Path glob starting with `/`; `*` matches any characters. */
  pathPattern: string;
  /** True when the pattern covers subdomains of `host` (plus the apex). */
  hostWildcard?: boolean;
}

function isUniversalPathPattern(pattern: string): boolean {
  return pattern === '' || pattern === '/*' || pattern === '*';
}

function singleWildcardParts(pattern: string): [string, string] | null {
  const first = pattern.indexOf('*');
  if (first === -1 || pattern.indexOf('*', first + 1) !== -1) return null;
  return [pattern.slice(0, first), pattern.slice(first + 1)];
}

/** True when every path matched by `matchPattern` also matches `rulePattern`. */
function pathPatternCovers(rulePattern: string, matchPattern: string): boolean {
  const rule = rulePattern.toLowerCase();
  const match = matchPattern.toLowerCase();
  if (isUniversalPathPattern(rule)) return true;
  if (!match.includes('*')) return pathMatches(rule, match);
  if (rule === match) return true;
  const ruleParts = singleWildcardParts(rule);
  const matchParts = singleWildcardParts(match);
  if (!ruleParts || !matchParts) return false;
  return matchParts[0].startsWith(ruleParts[0]) && matchParts[1].endsWith(ruleParts[1]);
}

/**
 * Conservative overlap test for two path globs. When either side has a complex
 * multi-star glob we report overlap so a blocked rule is never silently skipped.
 */
function pathPatternsOverlap(a: string, b: string): boolean {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (isUniversalPathPattern(left) || isUniversalPathPattern(right)) return true;
  const aHasWildcard = left.includes('*');
  const bHasWildcard = right.includes('*');
  if (!aHasWildcard && !bHasWildcard) return left === right;
  if (!aHasWildcard) return pathMatches(right, left);
  if (!bHasWildcard) return pathMatches(left, right);
  const aParts = singleWildcardParts(left);
  const bParts = singleWildcardParts(right);
  if (!aParts || !bParts) return true;
  const prefixCompatible = aParts[0].startsWith(bParts[0]) || bParts[0].startsWith(aParts[0]);
  const suffixCompatible = aParts[1].endsWith(bParts[1]) || bParts[1].endsWith(aParts[1]);
  return prefixCompatible && suffixCompatible;
}

function rulePathPattern(parsed: ParsedOriginRule): string {
  return parsed.bareHost ? '' : parsed.pathPattern;
}

/**
 * True when an origin rule covers every URL described by a match pattern:
 * scheme, host/subtree and the full path glob must all be covered.
 */
export function originRuleCoversMatchPattern(rule: string, pattern: OriginMatchPattern): boolean {
  const parsed = parseOriginRule(rule);
  if (!parsed) return false;
  const scheme = pattern.scheme.toLowerCase();
  if (parsed.scheme !== '*' && parsed.scheme !== scheme) return false;

  const host = pattern.host.toLowerCase();
  if (pattern.hostWildcard) {
    if (!hostPatternCoversSubtree(parsed.hostPattern, host)) return false;
  } else if (!hostPatternCoversExactHost(parsed.hostPattern, host)) {
    return false;
  }
  return pathPatternCovers(rulePathPattern(parsed), pattern.pathPattern);
}

/**
 * True when an origin rule could match some URL described by a match pattern.
 * Used to fail closed when a blocked rule may overlap the pattern's paths.
 */
export function originRuleIntersectsMatchPattern(
  rule: string,
  pattern: OriginMatchPattern,
): boolean {
  const parsed = parseOriginRule(rule);
  if (!parsed) return false;
  const scheme = pattern.scheme.toLowerCase();
  if (parsed.scheme !== '*' && parsed.scheme !== scheme) return false;

  const host = pattern.host.toLowerCase();
  const hostOverlaps = pattern.hostWildcard
    ? originRuleIntersectsHostWildcard(rule, host)
    : hostPatternIntersectsExactHost(parsed.hostPattern, host);
  if (!hostOverlaps) return false;
  return pathPatternsOverlap(rulePathPattern(parsed), pattern.pathPattern);
}

/**
 * True when an origin rule can match some subdomain (or apex) of `baseHost`.
 * Suffix relations decide wildcard overlap; only partially-wildcarded hosts
 * fall back to fail-closed.
 */
export function originRuleIntersectsHostWildcard(rule: string, baseHost: string): boolean {
  const parsed = parseOriginRule(rule);
  if (!parsed) return false;
  const base = baseHost.toLowerCase();
  const hostOnly = stripHostPort(parsed.hostPattern);
  if (hostOnly === '*') return true;

  if (hostOnly.startsWith('*.')) {
    const ruleBase = hostOnly.slice(2);
    if (!ruleBase || ruleBase.includes('*')) return true;
    return ruleBase === base || ruleBase.endsWith(`.${base}`) || base.endsWith(`.${ruleBase}`);
  }
  // A wildcard we cannot reduce to a suffix relation (e.g. *bad*) is treated
  // as intersecting so a blocked rule is never silently ignored.
  if (hostOnly.includes('*')) return true;
  return hostOnly === base || hostOnly.endsWith(`.${base}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pathMatches(pathPattern: string, pathname: string): boolean {
  if (pathPattern.length === 0) return true;
  const pattern = pathPattern.toLowerCase();
  const path = pathname.toLowerCase();
  if (!pattern.includes('*')) return path === pattern;
  const source = pattern.split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${source}$`).test(path);
}

function ruleMatchesUrl(rule: string, url: URL): boolean {
  const parsed = parseOriginRule(rule);
  if (!parsed) return false;

  const urlScheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (parsed.scheme !== '*' && parsed.scheme !== urlScheme) return false;

  if (!hostMatches(parsed.hostPattern, url)) return false;

  // A bare-host rule (e.g. "*.example.com") applies to every path.
  if (parsed.bareHost) return true;
  return pathMatches(parsed.pathPattern, url.pathname);
}

/**
 * Decide whether a URL may be navigated to / fetched under the given policy.
 *
 * Rules:
 *   - No allow/block rules at all: every URL is permitted.
 *   - With any rule configured: only http(s) URLs are considered, so about:,
 *     chrome:, file:, javascript:, data:, blob: etc. are denied.
 *   - Blocked rules win over allowed rules.
 *   - An empty allowed list means "anything that is not blocked".
 */
export function checkUrlAllowed(rawUrl: string, policy: SecurityPolicy): UrlAccessResult {
  const { allowed, blocked } = policy.originRules;

  if (allowed.length === 0 && blocked.length === 0) {
    return { allowed: true };
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `Invalid URL: ${JSON.stringify(rawUrl)}` };
  }

  if (!HTTP_SCHEMES.has(url.protocol)) {
    return {
      allowed: false,
      reason: `URL scheme "${url.protocol}" is not allowed when origin rules are configured (only http/https are permitted)`,
    };
  }

  const blockedBy = blocked.find((rule) => ruleMatchesUrl(rule, url));
  if (blockedBy !== undefined) {
    return { allowed: false, reason: `URL blocked by policy rule "${blockedBy}"` };
  }

  if (allowed.length > 0) {
    const allowedBy = allowed.find((rule) => ruleMatchesUrl(rule, url));
    if (allowedBy === undefined) {
      return {
        allowed: false,
        reason: `URL does not match any allowed origin rule (checked ${allowed.length} rule(s))`,
      };
    }
  }

  return { allowed: true };
}

/**
 * Produce a JSON-safe summary suitable for logging or diagnostics.
 */
export function summarizePolicy(policy: SecurityPolicy): SecurityPolicySummary {
  return {
    enabled: policy.enabled,
    readOnly: policy.readOnly,
    source: policy.source,
    allowedOrigins: [...policy.originRules.allowed],
    blockedOrigins: [...policy.originRules.blocked],
    allowedTools: [...policy.allowedTools],
    disabledTools: [...policy.disabledTools],
  };
}
