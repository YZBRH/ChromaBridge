/**
 * Web toolkit settings shared by the extension UI, background modules and
 * MCP tools: network header/redirect profiles, persistent UA groups, proxy
 * routing rules, WebRTC and technology detection.
 */

export type HeaderOperationKind = 'set' | 'append' | 'remove';

export interface ToolkitHeaderOp {
  id: string;
  enabled: boolean;
  name: string;
  value: string;
  operation: HeaderOperationKind;
}

export interface ToolkitRedirectOp {
  id: string;
  enabled: boolean;
  /** JavaScript/RE2 regex matched against the full request URL. */
  pattern: string;
  /** Replacement with \1..\9 backreferences (DNR regexSubstitution). */
  replacement: string;
}

export interface NetworkRuleProfile {
  id: string;
  name: string;
  enabled: boolean;
  request: ToolkitHeaderOp[];
  response: ToolkitHeaderOp[];
  redirects: ToolkitRedirectOp[];
  /** DNR urlFilter syntax, e.g. `||example.com^`. Empty = all URLs. */
  urlFilter: string;
  excludeDomains: string[];
  /** Empty = the default set of resource types. */
  resourceTypes: string[];
  /** Shared site-group ids this profile applies to. Empty = all sites. */
  groupIds: string[];
  /** When false (default) localhost/127.0.0.1 are excluded to keep the MCP bridge reachable. */
  includeLocalhost: boolean;
}

export interface NetworkRuleSettings {
  enabled: boolean;
  activeProfileId: string | null;
  profiles: NetworkRuleProfile[];
}

export interface UaGroup {
  id: string;
  name: string;
  enabled: boolean;
  /** Domains or IPs (one entry per line in the UI); subdomains match. */
  targets: string[];
  /** UA applied to this group. Empty = inherit `globalUa`. */
  ua: string;
}

export interface UaSettings {
  enabled: boolean;
  /** Fallback UA for hosts that do not match an enabled group. */
  globalUa: string;
  groups: UaGroup[];
  /** Also override navigator.* inside the page, not just request headers. */
  patchNavigator: boolean;
}

export type ProxyType = 'http' | 'https' | 'socks4' | 'socks5';
export type ProxyPoolStrategy = 'manual' | 'round-robin' | 'random';

export interface ProxyPoolMember {
  id: string;
  /** Full proxy URL, e.g. socks5://user:pass@host:1080. */
  url: string;
  latencyMs?: number;
  alive?: boolean;
  checkedAt?: number;
}

export type ProxyChainHopSource = 'server' | 'pool' | 'chain';

/**
 * A chain hop references an existing egress definition (a proxy server, a
 * proxy pool's active member, or another chain). Chains never store host/port
 * or credentials themselves; those live on the referenced source.
 *
 * `type/host/port/username/password` are kept only for migrating settings that
 * predate this model; the normalizer turns them into a server profile.
 */
export interface ProxyChainHop {
  id: string;
  source?: ProxyChainHopSource;
  targetId?: string;
  /** @deprecated legacy inline hop, migrated on load. */
  type?: ProxyType;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
}

/** Ordered hops; traffic connects to hop 1 and tunnels through each hop in turn. */
export interface ProxyChain {
  id: string;
  name: string;
  enabled: boolean;
  hops: ProxyChainHop[];
}

export interface ProxyPool {
  id: string;
  name: string;
  strategy: ProxyPoolStrategy;
  /** Seconds between automatic switches. */
  rotateSeconds: number;
  activeMemberId: string | null;
  lastRotateAt: number;
  members: ProxyPoolMember[];
  fofaKey: string;
  fofaQuery: string;
  fofaCountry: string;
  /** Next FOFA result page to request, so repeated pulls do not return the same 100. */
  fofaPage?: number;
}

export interface ProxyProfile {
  id: string;
  name: string;
  type: ProxyType;
  host: string;
  port: number;
  username: string;
  password: string;
  color: string;
}

export type ProxyEgressKind = 'server' | 'chain' | 'pool';

export interface ProxyRule {
  id: string;
  name: string;
  enabled: boolean;
  /** Domains, IPs, `*`/`?` wildcards or IPv4 CIDR ranges. */
  targets: string[];
  action: 'direct' | 'proxy';
  /** Which kind of egress action=proxy uses; null = the default egress. */
  targetKind: ProxyEgressKind | null;
  /** Id of the selected server/chain/pool when targetKind is set. */
  targetId: string | null;
  /** Legacy single-server field kept in sync for older readers. */
  profileId: string | null;
}

export interface ProxySettings {
  enabled: boolean;
  /** Default proxy server used by rules with profileId=null. */
  activeProfileId: string | null;
  profiles: ProxyProfile[];
  /** Ordered routing rules; a rule with targets ["*"] acts as the default. */
  rules: ProxyRule[];
  /** Named rotating pools; activePoolId enables one for null-profile rules. */
  pools: ProxyPool[];
  chains: ProxyChain[];
  activePoolId: string | null;
  /** Endpoint used by the "test exit IP" action. */
  testUrl: string;
  /** Timeout for proxy tests (exit IP / pool member checks). */
  testTimeoutMs: number;
}

export type WebRtcPolicy = 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp';

export interface WebRtcSettings {
  enabled: boolean;
  policy: WebRtcPolicy;
  /** Hide RTCPeerConnection / getUserMedia in pages. */
  blockSupport: boolean;
  /** Override navigator.mediaDevices.enumerateDevices to return [] on matching pages. */
  blockEnumeration: boolean;
  /** Hide RTCIceCandidate / RTCDataChannel / RTCConfiguration / RTCSessionDescription. */
  blockAdditional: boolean;
}

export interface TechSettings {
  enabled: boolean;
  disabledHosts: string[];
}

export interface TechDetection {
  name: string;
  confidence: number;
  version?: string;
  categories: string[];
  description?: string;
  website?: string;
  icon?: string;
}

export interface TechSnapshot {
  tabId: number;
  url: string;
  time: number;
  detections: TechDetection[];
}

export interface WebToolkitSettings {
  version: 1;
  /** Master switch: temporarily disable every module without losing settings. */
  core: { pauseAll: boolean };
  network: NetworkRuleSettings;
  ua: UaSettings;
  proxy: ProxySettings;
  webrtc: WebRtcSettings;
  tech: TechSettings;
}

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

export const TOOLKIT_RESOURCE_TYPES = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'other',
] as const;

export const LOCAL_HOSTS = ['localhost', '127.0.0.1'] as const;

const MAX_HEADERS = 50;
const MAX_REDIRECTS = 50;
const MAX_DOMAINS = 100;
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Normalize a proxy server host to a bare hostname/IP. Schemes, userinfo and
 * paths are stripped; whitespace and unbracketed colon (an ambiguous `host:port`
 * or IPv6 literal) are rejected so a malformed host can never be dialed.
 */
export function normalizeProxyHost(value: unknown): string {
  let raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  raw = raw.replace(/^[^@/]*@/, '');
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end <= 0) return '';
    const host = raw.slice(1, end);
    return host.includes(':') && /^[0-9a-f:]+$/.test(host) ? host : '';
  }
  raw = raw.split('/')[0].split('?')[0].split('#')[0];
  // A bare colon is ambiguous (host:port or an unbracketed IPv6 literal).
  if (!raw || raw.includes(':') || /\s/.test(raw)) return '';
  if (!/^[a-z0-9._-]+$/.test(raw)) return '';
  if (raw.includes('..') || raw.startsWith('.') || raw.endsWith('.')) return '';
  return raw;
}

export function normalizeToolkitHost(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '');
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    const host = end > 0 ? raw.slice(1, end) : '';
    return /^[0-9a-f:.]+$/i.test(host) && host.includes(':') ? host : '';
  }
  if (raw.includes(':') && raw.split(':').length >= 3 && /^[0-9a-f:]+$/i.test(raw)) {
    return raw;
  }
  const host = raw.split('/')[0].split(':')[0].replace(/^\*\./, '');
  return /^[a-z0-9.-]+$/.test(host) && !host.includes('..') ? host : '';
}

const MAX_TARGETS = 500;

function isCidr(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(value);
}

/**
 * Normalize one rule target: a host, an IP, a `*`/`?` wildcard, or an IPv4
 * CIDR block. Schemes, paths, ports and userinfo are stripped.
 */
export function normalizeRuleTarget(value: unknown, keepPort = false): string {
  let raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(raw);
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  raw = raw.split('#')[0];
  if (hadScheme) {
    raw = raw.split('?')[0];
  } else {
    // A bare target may use `?` as a host wildcard (e.g. api-?.test); only
    // treat it as a query separator when it is followed by a query pair.
    const query = raw.indexOf('?');
    if (query >= 0 && /[=&]/.test(raw.slice(query + 1))) raw = raw.slice(0, query);
  }
  raw = raw.replace(/^[^@/]*@/, '');
  if (isCidr(raw)) {
    const [ip, bitsText] = raw.split('/');
    const bits = Number(bitsText);
    return bits <= 32 && ip.split('.').every((part) => Number(part) <= 255) ? `${ip}/${bits}` : '';
  }
  raw = raw.split('/')[0];
  const bareIpv6 = raw.includes(':') && raw.split(':').length >= 3;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end > 0) raw = raw.slice(1, end);
  } else if (!bareIpv6 && !raw.includes('*') && !raw.includes('?')) {
    if (!keepPort) raw = raw.split(':')[0];
  } else if (!bareIpv6 && !keepPort) {
    raw = raw.replace(/:\d+$/, '');
  }
  raw = raw.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!raw || raw.length > 253 || raw.includes('..')) return '';
  return /^[a-z0-9.*?_\-:]+$/.test(raw) ? raw : '';
}

export function normalizeRuleTargets(
  value: unknown,
  max = MAX_TARGETS,
  keepPort = false,
): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, max)) {
    const target = normalizeRuleTarget(item, keepPort);
    if (target && !out.includes(target)) out.push(target);
  }
  return out;
}

/** True when a target is a plain host/IP and can use DNR `requestDomains`. */
export function isPlainRuleTarget(target: string): boolean {
  return !target.includes('*') && !target.includes('?') && !target.includes('/');
}

function ipv4InCidr(host: string, cidr: string): boolean {
  const [network, bitsText] = cidr.split('/');
  const bits = Number(bitsText);
  const toLong = (ip: string) => {
    const parts = ip.split('.').map(Number);
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    )
      return NaN;
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
  };
  const hostLong = toLong(host);
  const networkLong = toLong(network);
  if (Number.isNaN(hostLong) || Number.isNaN(networkLong)) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (hostLong & mask) === (networkLong & mask);
}

function isIpLiteral(value: string): boolean {
  return (
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) || (value.includes(':') && /^[0-9a-f:]+$/i.test(value))
  );
}

/** Match a hostname against one rule target (exact, subdomain, wildcard or CIDR). */
export function hostMatchesTarget(host: string, target: string): boolean {
  let value = host.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end > 0) value = value.slice(1, end);
  }
  if (!value || !target) return false;
  if (isCidr(target)) return ipv4InCidr(value, target);
  if (target.startsWith('*.') && value === target.slice(2)) return true;
  if (target.includes('*') || target.includes('?')) {
    const pattern = target
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    try {
      return new RegExp(`^${pattern}$`).test(value);
    } catch {
      return false;
    }
  }
  if (isIpLiteral(target)) return value === target;
  return value === target || value.endsWith(`.${target}`);
}

export function hostMatchesTargets(host: string, targets: readonly string[]): boolean {
  return targets.some((target) => hostMatchesTarget(host, target));
}

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME_RE.test(name) && name.length <= 256;
}

export function isValidRedirectPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 2048) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export function newToolkitId(prefix: string): string {
  try {
    return `${prefix}${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }
}

export function makeHeaderOp(partial: Partial<ToolkitHeaderOp> = {}): ToolkitHeaderOp {
  return {
    id: partial.id || newToolkitId('h_'),
    enabled: partial.enabled !== false,
    name: String(partial.name ?? '').trim(),
    value: String(partial.value ?? ''),
    operation:
      partial.operation === 'append' || partial.operation === 'remove' ? partial.operation : 'set',
  };
}

export function makeRedirectOp(partial: Partial<ToolkitRedirectOp> = {}): ToolkitRedirectOp {
  return {
    id: partial.id || newToolkitId('r_'),
    enabled: partial.enabled !== false,
    pattern: String(partial.pattern ?? ''),
    replacement: String(partial.replacement ?? ''),
  };
}

export function makeNetworkProfile(partial: Partial<NetworkRuleProfile> = {}): NetworkRuleProfile {
  return {
    id: partial.id || newToolkitId('np_'),
    name: String(partial.name || '默认配置').slice(0, 80),
    enabled: partial.enabled !== false,
    request: (partial.request ?? []).filter(Boolean).slice(0, MAX_HEADERS).map(makeHeaderOp),
    response: (partial.response ?? []).filter(Boolean).slice(0, MAX_HEADERS).map(makeHeaderOp),
    redirects: (partial.redirects ?? [])
      .filter(Boolean)
      .slice(0, MAX_REDIRECTS)
      .map(makeRedirectOp),
    urlFilter: String(partial.urlFilter ?? '').slice(0, 512),
    excludeDomains: (partial.excludeDomains ?? [])
      .map(normalizeToolkitHost)
      .filter(Boolean)
      .slice(0, MAX_DOMAINS),
    resourceTypes: (partial.resourceTypes ?? []).filter((type) =>
      (TOOLKIT_RESOURCE_TYPES as readonly string[]).includes(type),
    ),
    groupIds: Array.from(
      new Set((partial.groupIds ?? []).map((id) => String(id)).filter(Boolean)),
    ).slice(0, 50),
    includeLocalhost: partial.includeLocalhost === true,
  };
}

export function makeProxyProfile(partial: Partial<ProxyProfile> = {}): ProxyProfile {
  const port = Number(partial.port);
  const type =
    partial.type === 'https' || partial.type === 'socks4' || partial.type === 'socks5'
      ? partial.type
      : 'http';
  // An omitted host keeps the historical loopback default; an explicitly
  // invalid host becomes '' so the proxy layer fails closed instead of dialing
  // a half-parsed value.
  const rawHost = String(partial.host ?? '').trim();
  const host = rawHost ? normalizeProxyHost(rawHost) : '127.0.0.1';
  return {
    id: partial.id || newToolkitId('pp_'),
    name: String(partial.name || '本地代理').slice(0, 80),
    type,
    host,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 8080,
    username: String(partial.username ?? '').slice(0, 200),
    password: String(partial.password ?? '').slice(0, 500),
    color: String(partial.color ?? '#22d3ee').slice(0, 32),
  };
}

export function makeUaGroup(partial: Partial<UaGroup> = {}): UaGroup {
  return {
    id: partial.id || newToolkitId('ug_'),
    name: String(partial.name || '新分组').slice(0, 80),
    enabled: partial.enabled !== false,
    targets: normalizeRuleTargets(partial.targets),
    ua: String(partial.ua ?? '')
      .trim()
      .slice(0, 1024),
  };
}

export function makeProxyRule(partial: Partial<ProxyRule> = {}): ProxyRule {
  const kind: ProxyEgressKind | null =
    partial.targetKind === 'server' ||
    partial.targetKind === 'chain' ||
    partial.targetKind === 'pool'
      ? partial.targetKind
      : null;
  const targetId =
    typeof partial.targetId === 'string' && partial.targetId ? partial.targetId : null;
  const legacyProfile =
    typeof partial.profileId === 'string' && partial.profileId ? partial.profileId : null;
  return {
    id: partial.id || newToolkitId('pr_'),
    name: String(partial.name || '新规则').slice(0, 80),
    enabled: partial.enabled !== false,
    targets: normalizeRuleTargets(partial.targets, undefined, true),
    action: partial.action === 'proxy' ? 'proxy' : 'direct',
    targetKind: kind,
    targetId: kind ? targetId : null,
    profileId: kind === 'server' ? targetId : legacyProfile,
  };
}

export function makeProxyChainHop(partial: Partial<ProxyChainHop> = {}): ProxyChainHop {
  const source: ProxyChainHopSource | undefined =
    partial.source === 'server' || partial.source === 'pool' || partial.source === 'chain'
      ? partial.source
      : undefined;
  const targetId =
    source && typeof partial.targetId === 'string' && partial.targetId
      ? partial.targetId
      : undefined;
  if (source) return { id: partial.id || newToolkitId('ph_'), source, targetId };
  // Legacy inline hop (migrated by normalizeWebToolkitSettings).
  const type: ProxyType =
    partial.type === 'https' || partial.type === 'socks4' || partial.type === 'socks5'
      ? partial.type
      : 'http';
  const port = Number(partial.port);
  return {
    id: partial.id || newToolkitId('ph_'),
    type,
    host: String(partial.host ?? '')
      .trim()
      .slice(0, 255),
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 8080,
    username: String(partial.username ?? '').slice(0, 200),
    password: String(partial.password ?? '').slice(0, 500),
  };
}

export function makeProxyChain(partial: Partial<ProxyChain> = {}): ProxyChain {
  return {
    id: partial.id || newToolkitId('chain_'),
    name: String(partial.name || '代理链').slice(0, 80),
    enabled: partial.enabled !== false,
    hops: (partial.hops ?? [])
      .filter((hop) => !!hop && typeof hop === 'object')
      .slice(0, 10)
      .map((hop) => makeProxyChainHop(hop)),
  };
}

export interface ParsedProxyUrl {
  type: ProxyType;
  host: string;
  port: number;
  username: string;
  password: string;
}

/** Parse `scheme://user:pass@host:port`; a missing scheme defaults to http. */
export function parseProxyUrl(value: unknown): ParsedProxyUrl | null {
  let raw = String(value ?? '').trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  try {
    const parsed = new URL(raw);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    const type: ProxyType =
      scheme === 'https' || scheme === 'socks4' || scheme === 'socks5' ? scheme : 'http';
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const port = Number(parsed.port);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    let username = '';
    let password = '';
    try {
      username = decodeURIComponent(parsed.username);
      password = decodeURIComponent(parsed.password);
    } catch {
      username = parsed.username;
      password = parsed.password;
    }
    return { type, host, port, username, password };
  } catch {
    return null;
  }
}

function formatProxyUrl(parsed: ParsedProxyUrl): string {
  const auth =
    parsed.username || parsed.password
      ? `${encodeURIComponent(parsed.username)}${
          parsed.password ? `:${encodeURIComponent(parsed.password)}` : ''
        }@`
      : '';
  const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
  return `${parsed.type}://${auth}${host}:${parsed.port}`;
}

export function makeProxyPoolMember(partial: Partial<ProxyPoolMember> = {}): ProxyPoolMember {
  const parsed = parseProxyUrl(partial.url);
  return {
    id: partial.id || newToolkitId('pm_'),
    url: parsed ? formatProxyUrl(parsed) : String(partial.url ?? '').slice(0, 2048),
    latencyMs:
      Number.isFinite(Number(partial.latencyMs)) && Number(partial.latencyMs) >= 0
        ? Number(partial.latencyMs)
        : undefined,
    alive: partial.alive === true ? true : partial.alive === false ? false : undefined,
    checkedAt: Number.isFinite(Number(partial.checkedAt)) ? Number(partial.checkedAt) : undefined,
  };
}

export function makeProxyPool(partial: Partial<ProxyPool> = {}): ProxyPool {
  const members = (partial.members ?? []).filter(Boolean).slice(0, 500).map(makeProxyPoolMember);
  const strategy: ProxyPoolStrategy =
    partial.strategy === 'round-robin' || partial.strategy === 'random'
      ? partial.strategy
      : 'manual';
  const active = String(partial.activeMemberId ?? '');
  const rotate = Number(partial.rotateSeconds);
  return {
    id: partial.id || newToolkitId('pool_'),
    name: String(partial.name || '新代理池').slice(0, 80),
    strategy,
    rotateSeconds:
      Number.isFinite(rotate) && rotate >= 30 ? Math.min(86_400, Math.round(rotate)) : 60,
    activeMemberId: members.some((member) => member.id === active)
      ? active
      : (members[0]?.id ?? null),
    lastRotateAt: Number.isFinite(Number(partial.lastRotateAt)) ? Number(partial.lastRotateAt) : 0,
    members,
    fofaKey: String(partial.fofaKey ?? '').slice(0, 200),
    fofaQuery: String(partial.fofaQuery ?? '').slice(0, 512),
    fofaCountry: String(partial.fofaCountry ?? '').slice(0, 8),
    fofaPage:
      Number.isInteger(Number(partial.fofaPage)) && Number(partial.fofaPage) >= 1
        ? Math.min(1000, Number(partial.fofaPage))
        : 1,
  };
}

/** Round-robin/random next member; manual keeps the current one. */
export function nextProxyPoolMemberId(pool: ProxyPool, randomValue = Math.random()): string | null {
  if (!pool.members.length) return null;
  if (pool.strategy === 'manual') return pool.activeMemberId ?? pool.members[0].id;
  // Prefer members that are not known-dead; one dead node should not burn a
  // whole rotation interval. Fall back to all members when nothing is alive.
  const alive = pool.members.filter((member) => member.alive !== false);
  const candidates = alive.length ? alive : pool.members;
  if (candidates.length === 1) return candidates[0].id;
  const index = candidates.findIndex((member) => member.id === pool.activeMemberId);
  if (pool.strategy === 'random') {
    const others = candidates.filter((member) => member.id !== pool.activeMemberId);
    if (!others.length) return candidates[0].id;
    const pick = Math.min(others.length - 1, Math.floor(randomValue * others.length));
    return others[pick].id;
  }
  return candidates[(index + 1) % candidates.length].id;
}

export function proxyPoolDue(pool: ProxyPool, now = Date.now()): boolean {
  if (pool.strategy === 'manual' || pool.members.length < 2) return false;
  return now - pool.lastRotateAt >= pool.rotateSeconds * 1000;
}

export function defaultWebToolkitSettings(): WebToolkitSettings {
  const profile = makeNetworkProfile({ name: '默认配置' });
  const proxy = makeProxyProfile();
  return {
    version: 1,
    core: { pauseAll: false },
    network: { enabled: false, activeProfileId: profile.id, profiles: [profile] },
    ua: {
      enabled: false,
      globalUa: DEFAULT_UA,
      groups: [],
      patchNavigator: true,
    },
    proxy: {
      enabled: false,
      activeProfileId: proxy.id,
      profiles: [proxy],
      rules: [makeProxyRule({ name: '默认', targets: ['*'], action: 'direct' })],
      pools: [],
      chains: [],
      activePoolId: null,
      testUrl: 'https://api.ipify.org?format=json',
      testTimeoutMs: 4000,
    },
    webrtc: {
      enabled: false,
      policy: 'disable_non_proxied_udp',
      blockSupport: true,
      blockEnumeration: false,
      blockAdditional: false,
    },
    tech: { enabled: true, disabledHosts: [] },
  };
}

function stringList(value: unknown, max: number, normalize = false): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, max)) {
    const text = normalize ? normalizeToolkitHost(item) : String(item ?? '').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/** Sanitize settings loaded from storage or supplied by an MCP client. */
export function normalizeWebToolkitSettings(input: unknown): WebToolkitSettings {
  const base = defaultWebToolkitSettings();
  if (!input || typeof input !== 'object') return base;
  const raw = input as Record<string, any>;
  const coreRaw = raw.core && typeof raw.core === 'object' ? raw.core : {};
  base.core = { pauseAll: coreRaw.pauseAll === true };

  const networkRaw = raw.network && typeof raw.network === 'object' ? raw.network : {};
  const loadedProfiles: NetworkRuleProfile[] = Array.isArray(networkRaw.profiles)
    ? networkRaw.profiles
        .filter((item: unknown) => !!item && typeof item === 'object')
        .slice(0, 50)
        .map((profile: Partial<NetworkRuleProfile>) => makeNetworkProfile(profile))
    : [];
  // An empty/invalid list falls back to the default profile, so the active id
  // must be chosen from the same fallback list.
  const profiles = loadedProfiles.length ? loadedProfiles : base.network.profiles;
  const activeId = String(networkRaw.activeProfileId ?? '');
  base.network = {
    enabled: networkRaw.enabled === true,
    activeProfileId: profiles.some((p) => p.id === activeId) ? activeId : (profiles[0]?.id ?? null),
    profiles,
  };

  const uaRaw = raw.ua && typeof raw.ua === 'object' ? raw.ua : {};
  const uaGroups: UaGroup[] = Array.isArray(uaRaw.groups)
    ? uaRaw.groups
        .filter((item: unknown) => !!item && typeof item === 'object')
        .slice(0, 50)
        .map((group: Partial<UaGroup>) => makeUaGroup(group))
    : [];
  if (!Array.isArray(uaRaw.groups) && uaRaw.perSite && typeof uaRaw.perSite === 'object') {
    // Migrate the old host -> UA map into groups that share one UA value.
    const byUa = new Map<string, string[]>();
    for (const [host, value] of Object.entries(uaRaw.perSite as Record<string, unknown>)) {
      const key = normalizeToolkitHost(host);
      const ua = String(value ?? '')
        .trim()
        .slice(0, 1024);
      if (!key || !ua) continue;
      const hosts = byUa.get(ua) ?? [];
      if (!hosts.includes(key)) hosts.push(key);
      byUa.set(ua, hosts);
    }
    let index = 0;
    for (const [ua, hosts] of byUa) {
      index += 1;
      uaGroups.push(
        makeUaGroup({
          name: hosts.length === 1 ? hosts[0] : `旧版按站点规则 ${index}`,
          targets: hosts,
          ua,
        }),
      );
    }
  }
  base.ua = {
    enabled: uaRaw.enabled === true,
    globalUa: String(uaRaw.globalUa || DEFAULT_UA)
      .trim()
      .slice(0, 1024),
    groups: uaGroups,
    patchNavigator: uaRaw.patchNavigator !== false,
  };

  const proxyRaw = raw.proxy && typeof raw.proxy === 'object' ? raw.proxy : {};
  const proxyProfiles: ProxyProfile[] = Array.isArray(proxyRaw.profiles)
    ? proxyRaw.profiles
        .slice(0, 30)
        .filter((item: unknown) => !!item && typeof item === 'object')
        .map((profile: Partial<ProxyProfile>) => makeProxyProfile(profile))
    : base.proxy.profiles;
  const proxyActive = String(proxyRaw.activeProfileId ?? '');
  const serverProfiles = proxyProfiles.length ? proxyProfiles : base.proxy.profiles;
  const activeProxyId = serverProfiles.some((p) => p.id === proxyActive)
    ? proxyActive
    : (serverProfiles[0]?.id ?? null);
  let proxyEnabled = proxyRaw.enabled === true;
  const hasRulesArray = Array.isArray(proxyRaw.rules);
  let proxyRules: ProxyRule[] = hasRulesArray
    ? proxyRaw.rules
        .filter((item: unknown) => !!item && typeof item === 'object')
        .slice(0, 100)
        .map((rule: Partial<ProxyRule>) => makeProxyRule(rule))
    : [];
  if (!hasRulesArray) {
    // Migrate the old mode + include/exclude model into ordered rules.
    const legacyMode = String(proxyRaw.mode ?? 'system');
    const include = normalizeRuleTargets(proxyRaw.include);
    const exclude = normalizeRuleTargets(proxyRaw.exclude);
    // Loopback is always direct now, so only custom bypass entries need a rule.
    const bypass = normalizeRuleTargets(proxyRaw.bypassList).filter(
      (target) => target !== 'localhost' && target !== '127.0.0.1',
    );
    let fallbackAction: 'direct' | 'proxy' = 'direct';
    if (legacyMode === 'patterns') {
      const direct = [...exclude];
      for (const target of bypass) if (!direct.includes(target)) direct.push(target);
      if (direct.length) {
        proxyRules.push(makeProxyRule({ name: '直连列表', targets: direct, action: 'direct' }));
      }
      if (include.length) {
        proxyRules.push(
          makeProxyRule({
            name: '代理列表',
            targets: include,
            action: 'proxy',
            profileId: activeProxyId,
          }),
        );
      }
    } else if (legacyMode === 'fixed') {
      fallbackAction = 'proxy';
      if (bypass.length) {
        proxyRules.push(makeProxyRule({ name: '旧版直连列表', targets: bypass, action: 'direct' }));
      }
    } else if (legacyMode !== 'direct') {
      // Old "system" and PAC modes have no equivalent; leave the module off.
      proxyEnabled = false;
    }
    proxyRules.push(
      makeProxyRule({
        name: '默认',
        targets: ['*'],
        action: fallbackAction,
        profileId: fallbackAction === 'proxy' ? activeProxyId : null,
      }),
    );
  } else if ('defaultAction' in proxyRaw) {
    // Migrate the intermediate model where the fallback lived outside rules.
    const fallbackAction = proxyRaw.defaultAction === 'proxy' ? 'proxy' : 'direct';
    if (!proxyRules.some((rule) => rule.targets.includes('*'))) {
      proxyRules.push(
        makeProxyRule({
          name: '默认',
          targets: ['*'],
          action: fallbackAction,
          profileId: fallbackAction === 'proxy' ? activeProxyId : null,
        }),
      );
    }
  }
  const proxyPools: ProxyPool[] = Array.isArray(proxyRaw.pools)
    ? proxyRaw.pools
        .filter((item: unknown) => !!item && typeof item === 'object')
        .slice(0, 20)
        .map((pool: Partial<ProxyPool>) => makeProxyPool(pool))
    : [];
  const proxyChains: ProxyChain[] = Array.isArray(proxyRaw.chains)
    ? proxyRaw.chains
        .filter((item: unknown) => !!item && typeof item === 'object')
        .slice(0, 20)
        .map((chain: Partial<ProxyChain>) => makeProxyChain(chain))
    : [];
  // Migrate legacy inline chain hops into proxy-server profiles and turn the
  // hops into references. Chains no longer own host/port/credentials.
  for (const chain of proxyChains) {
    chain.hops = chain.hops.map((hop) => {
      if (hop.source) return hop;
      if (!hop.host) return hop;
      const type = hop.type || 'http';
      const host = String(hop.host).trim();
      const port = Number(hop.port) || 8080;
      const username = String(hop.username || '');
      const password = String(hop.password || '');
      let profile = serverProfiles.find(
        (item) =>
          item.type === type &&
          item.host === host &&
          item.port === port &&
          item.username === username &&
          item.password === password,
      );
      if (!profile) {
        profile = makeProxyProfile({
          name: `${host}:${port}`,
          type,
          host,
          port,
          username,
          password,
        });
        serverProfiles.push(profile);
      }
      return makeProxyChainHop({ id: hop.id, source: 'server', targetId: profile.id });
    });
  }
  proxyRules = proxyRules.map((rule) => {
    let kind = rule.targetKind;
    let targetId = rule.targetId;
    // Keep dangling server/chain/pool references instead of silently falling
    // back to DIRECT: the proxy layer fails these rules closed (blocked) so a
    // deleted target cannot leak traffic outside the proxy.
    // Migration: legacy rules only carried profileId.
    if (!kind && rule.profileId && serverProfiles.some((p) => p.id === rule.profileId)) {
      kind = 'server';
      targetId = rule.profileId;
    }
    return {
      ...rule,
      targetKind: kind,
      targetId: kind ? targetId : null,
      profileId: kind === 'server' ? targetId : null,
    };
  });
  const activePool = String(proxyRaw.activePoolId ?? '');
  const testTimeout = Number(proxyRaw.testTimeoutMs);
  base.proxy = {
    enabled: proxyEnabled,
    activeProfileId: activeProxyId,
    profiles: serverProfiles,
    rules: proxyRules,
    pools: proxyPools,
    chains: proxyChains,
    activePoolId: proxyPools.some((pool) => pool.id === activePool) ? activePool : null,
    testUrl: String(proxyRaw.testUrl || base.proxy.testUrl).slice(0, 2048),
    testTimeoutMs:
      Number.isFinite(testTimeout) && testTimeout >= 500
        ? Math.min(60_000, Math.round(testTimeout))
        : base.proxy.testTimeoutMs,
  };

  const webrtcRaw = raw.webrtc && typeof raw.webrtc === 'object' ? raw.webrtc : {};
  base.webrtc = {
    enabled: webrtcRaw.enabled === true,
    policy:
      webrtcRaw.policy === 'default' || webrtcRaw.policy === 'default_public_interface_only'
        ? webrtcRaw.policy
        : 'disable_non_proxied_udp',
    blockSupport: webrtcRaw.blockSupport !== false,
    blockEnumeration: webrtcRaw.blockEnumeration === true,
    blockAdditional: webrtcRaw.blockAdditional === true,
  };

  const techRaw = raw.tech && typeof raw.tech === 'object' ? raw.tech : {};
  base.tech = {
    enabled: techRaw.enabled === undefined ? true : techRaw.enabled === true,
    disabledHosts: stringList(techRaw.disabledHosts, 200, true),
  };
  return base;
}

/** Host used as the key for per-site settings ('' for non-http pages). */
export function toolkitHostOf(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}
