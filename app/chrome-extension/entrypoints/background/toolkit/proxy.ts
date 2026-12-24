import {
  parseProxyUrl,
  type ProxyProfile,
  type ProxySettings,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import { getToolkitSettings } from './settings';
import {
  fetchChainPorts,
  getRelayCredential,
  poolMemberRelayId,
  releaseChainRelays,
  profileNeedsRelay,
  profileRelayId,
} from './proxy-chain-sync';

export interface ProxyStatus {
  available: boolean;
  levelOfControl: string;
  mode: string;
  enabled: boolean;
  activeProfileId: string | null;
  activeProfileName: string;
  activePoolId: string | null;
  activePoolName: string;
  poolMember: string;
  ruleCount: number;
  /** Chain ids whose local relay is currently available. */
  chainRelayIds: string[];
  note: string;
}

const POOL_SERVER_PREFIX = '__cmp_pool__:';
const CHAIN_SERVER_PREFIX = '__cmp_chain__:';
const BLOCKED_SERVER_KEY = '__cmp_blocked__';
/** Unbound loopback port: fails immediately (RST) so a broken egress never leaks. */
const BLOCKED_SERVER = 'PROXY 127.0.0.1:1';
const BLOCKED_PROXY_SERVER: chrome.proxy.ProxyServer = {
  scheme: 'http',
  host: '127.0.0.1',
  port: 1,
};
/** First chain sync after startup must force an empty registration. */
let chainSyncInitialized = false;

function isValidProxyHost(host: string): boolean {
  if (!host || /\s/.test(host) || host.includes('://') || host.includes('/')) return false;
  if (host.includes(':')) return /^[0-9a-f:]+$/i.test(host);
  return /^[a-z0-9._-]+$/i.test(host);
}

function profileServerUsable(
  profile: { host?: string; port?: number } | undefined | null,
): boolean {
  if (!profile) return false;
  const port = Number(profile.port);
  return (
    isValidProxyHost(String(profile.host || '')) &&
    Number.isInteger(port) &&
    port > 0 &&
    port < 65536
  );
}

/** Local relay ports assigned by the bridge for chain targets. */
const chainPorts = new Map<string, number>();
let chainNote = '';
const INDICATOR_ID = 'cmp-tk-proxy-indicator';
const INDICATOR_FILE = 'content-scripts/toolkit-proxy-indicator.js';

async function applyProxyIndicator(enabled: boolean): Promise<void> {
  let registered: chrome.scripting.RegisteredContentScript[] = [];
  try {
    registered = await chrome.scripting.getRegisteredContentScripts({ ids: [INDICATOR_ID] });
  } catch {
    registered = [];
  }
  if (!enabled) {
    if (registered.length) {
      await chrome.scripting
        .unregisterContentScripts({ ids: [INDICATOR_ID] })
        .catch(() => undefined);
    }
    return;
  }
  if (registered.length) return;
  try {
    await chrome.scripting.registerContentScripts([
      {
        id: INDICATOR_ID,
        matches: ['http://*/*', 'https://*/*'],
        js: [INDICATOR_FILE],
        runAt: 'document_idle',
        allFrames: false,
        persistAcrossSessions: true,
      },
    ]);
  } catch {
    // The banner is informational; proxying still works without it.
  }
}

export function setChainPorts(ports: Map<string, number>): void {
  chainPorts.clear();
  for (const [id, port] of ports) chainPorts.set(id, port);
}

function poolMemberServerKey(poolId: string): string {
  return `${POOL_SERVER_PREFIX}${poolId}`;
}

function activePool(settings: ProxySettings) {
  return settings.pools.find((pool) => pool.id === settings.activePoolId);
}

function poolMember(settings: ProxySettings, poolId: string | null) {
  const pool = settings.pools.find((item) => item.id === poolId);
  if (!pool) return undefined;
  const member = pool.members.find((item) => item.id === pool.activeMemberId) ?? pool.members[0];
  if (!member) return undefined;
  const parsed = parseProxyUrl(member.url);
  return parsed ? { pool, member, parsed } : undefined;
}

function activePoolMember(settings: ProxySettings) {
  const pool = activePool(settings);
  if (!pool) return undefined;
  const member = pool.members.find((item) => item.id === pool.activeMemberId) ?? pool.members[0];
  if (!member) return undefined;
  const parsed = parseProxyUrl(member.url);
  return parsed ? { pool, member, parsed } : undefined;
}

function profileRelayPort(profile: ProxyProfile): number | undefined {
  return chainPorts.get(profileRelayId(profile.id));
}

function poolRelayPort(poolId: string, memberId: string): number | undefined {
  return chainPorts.get(poolMemberRelayId(poolId, memberId));
}

interface EgressResolution {
  key: string;
  broken: boolean;
}

function ruleEgress(
  settings: ProxySettings,
  rule: ProxySettings['rules'][number],
): EgressResolution {
  if (rule.action !== 'proxy') return { key: '', broken: false };
  // Legacy rules only carried profileId; treat it as an explicit server.
  if (!rule.targetKind && rule.profileId) {
    const profile = settings.profiles.find((item) => item.id === rule.profileId);
    if (!profile || !profileServerUsable(profile)) return { key: '', broken: true };
    if (profileNeedsRelay(profile) && !profileRelayPort(profile)) {
      return { key: '', broken: true };
    }
    return { key: profile.id, broken: false };
  }
  if (rule.targetKind === 'server') {
    const id = rule.targetId || rule.profileId;
    const profile = settings.profiles.find((item) => item.id === id);
    if (!profile || !profileServerUsable(profile)) return { key: '', broken: true };
    if (profileNeedsRelay(profile) && !profileRelayPort(profile)) {
      return { key: '', broken: true };
    }
    return { key: profile.id, broken: false };
  }
  if (rule.targetKind === 'chain') {
    const id = rule.targetId || '';
    const chain = settings.chains.find((item) => item.id === id);
    if (!chain || !chain.enabled || !chainPorts.has(id)) {
      return { key: '', broken: true };
    }
    return { key: `${CHAIN_SERVER_PREFIX}${id}`, broken: false };
  }
  if (rule.targetKind === 'pool') {
    const id = rule.targetId || '';
    const member = poolMember(settings, id);
    if (!member || !profileServerUsable(member.parsed)) return { key: '', broken: true };
    if (profileNeedsRelay(member.parsed) && !poolRelayPort(id, member.member.id)) {
      return { key: '', broken: true };
    }
    return { key: poolMemberServerKey(id), broken: false };
  }
  // No explicit target: use the default egress (active pool, else default server).
  const pool = activePoolMember(settings);
  if (pool) {
    if (!profileServerUsable(pool.parsed)) return { key: '', broken: true };
    if (profileNeedsRelay(pool.parsed) && !poolRelayPort(pool.pool.id, pool.member.id)) {
      return { key: '', broken: true };
    }
    return { key: poolMemberServerKey(pool.pool.id), broken: false };
  }
  // A selected pool with no usable member is a broken egress: do not silently
  // fall back to the default server (a different egress than the user chose).
  if (settings.activePoolId) return { key: '', broken: true };
  const activeProfile = settings.profiles.find((item) => item.id === settings.activeProfileId);
  if (!activeProfile || !profileServerUsable(activeProfile)) return { key: '', broken: true };
  if (profileNeedsRelay(activeProfile) && !profileRelayPort(activeProfile)) {
    return { key: '', broken: true };
  }
  return { key: activeProfile.id, broken: false };
}

/**
 * Rules that can still match something: once an enabled `*` direct rule is
 * reached, every later rule is shadowed for every host (PAC first-match wins).
 */
function reachableRules(settings: ProxySettings): ProxySettings['rules'] {
  const reachable: ProxySettings['rules'] = [];
  for (const rule of settings.rules) {
    if (!rule.enabled || !rule.targets.length) continue;
    reachable.push(rule);
    // Any `*` rule swallows every host, so nothing after it can fire.
    if (rule.targets.includes('*')) break;
  }
  return reachable;
}

/** Enabled rules whose proxy egress cannot be resolved. */
export function proxyEgressIssues(settings: ProxySettings): string[] {
  return reachableRules(settings)
    .filter((rule) => rule.action === 'proxy')
    .filter((rule) => ruleEgress(settings, rule).broken)
    .map((rule) => rule.name || '未命名规则');
}

function hasEffectiveProxy(settings: ProxySettings): boolean {
  const enabled = settings.rules.filter((rule) => rule.enabled && rule.targets.length);
  if (enabled.length) {
    return reachableRules(settings).some(
      (rule) => rule.action === 'proxy' && !ruleEgress(settings, rule).broken,
    );
  }
  const activePoolMemberEntry = activePoolMember(settings);
  if (activePoolMemberEntry) {
    return (
      profileServerUsable(activePoolMemberEntry.parsed) &&
      (!profileNeedsRelay(activePoolMemberEntry.parsed) ||
        !!poolRelayPort(activePoolMemberEntry.pool.id, activePoolMemberEntry.member.id))
    );
  }
  // A selected pool without a usable member is a broken egress, not a reason
  // to fall back to the active default server.
  if (settings.activePoolId) return false;
  const active = settings.profiles.find((item) => item.id === settings.activeProfileId);
  if (!active || !profileServerUsable(active)) return false;
  return !profileNeedsRelay(active) || !!profileRelayPort(active);
}

function schemeOfType(type: string): chrome.proxy.ProxyServer['scheme'] {
  if (type === 'https') return 'https';
  if (type === 'socks4') return 'socks4';
  if (type === 'socks5') return 'socks5';
  return 'http';
}

function pacSchemeOfType(type: string): string {
  if (type === 'https') return 'HTTPS';
  if (type === 'socks4') return 'SOCKS';
  if (type === 'socks5') return 'SOCKS5';
  return 'PROXY';
}

function pacSchemeOf(profile: ProxyProfile): string {
  if (profile.type === 'https') return 'HTTPS';
  if (profile.type === 'socks4') return 'SOCKS';
  if (profile.type === 'socks5') return 'SOCKS5';
  return 'PROXY';
}

function canControl(levelOfControl: string): boolean {
  return (
    levelOfControl === 'controllable_by_this_extension' ||
    levelOfControl === 'controlled_by_this_extension'
  );
}

/**
 * Generate the PAC script for rule-based routing. Rules are evaluated in order
 * (first match wins) by hostname; `localhost`/loopback always bypass so the MCP
 * bridge on 127.0.0.1 stays reachable even with a catch-all proxy rule.
 */
function pacHostPort(host: string, port: number): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]:${port}` : `${host}:${port}`;
}

export function buildProxyPac(settings: ProxySettings): string {
  const servers: Record<string, string> = {};
  for (const profile of settings.profiles) {
    if (!profileServerUsable(profile)) continue;
    const relayPort = profileNeedsRelay(profile) ? profileRelayPort(profile) : undefined;
    if (profileNeedsRelay(profile)) {
      // Chrome cannot authenticate to SOCKS; use the bridge's local relay.
      if (relayPort) servers[profile.id] = `PROXY 127.0.0.1:${relayPort}`;
      continue;
    }
    servers[profile.id] = `${pacSchemeOf(profile)} ${pacHostPort(profile.host, profile.port)}`;
  }
  for (const pool of settings.pools) {
    const member = poolMember(settings, pool.id);
    if (!member) continue;
    if (profileNeedsRelay(member.parsed)) {
      const relayPort = poolRelayPort(pool.id, member.member.id);
      if (relayPort) servers[poolMemberServerKey(pool.id)] = `PROXY 127.0.0.1:${relayPort}`;
      continue;
    }
    servers[poolMemberServerKey(pool.id)] =
      `${pacSchemeOfType(member.parsed.type)} ${pacHostPort(member.parsed.host, member.parsed.port)}`;
  }
  for (const [chainId, port] of chainPorts) {
    servers[`${CHAIN_SERVER_PREFIX}${chainId}`] = `PROXY 127.0.0.1:${port}`;
  }
  servers[BLOCKED_SERVER_KEY] = BLOCKED_SERVER;
  const defaultMember = activePoolMember(settings);
  const defaultKey = defaultMember
    ? poolMemberServerKey(defaultMember.pool.id)
    : settings.activePoolId
      ? '' // selected pool with no usable member: fail closed, no fallback
      : settings.activeProfileId || '';
  const rules = settings.rules
    .filter((rule) => rule.enabled && rule.targets.length)
    .map((rule) => ({
      t: rule.targets,
      a: rule.action,
      s:
        rule.action !== 'proxy'
          ? ''
          : (() => {
              const resolved = ruleEgress(settings, {
                ...rule,
                profileId: rule.profileId,
              } as ProxySettings['rules'][number]);
              return resolved.broken ? BLOCKED_SERVER_KEY : resolved.key || defaultKey;
            })(),
    }));
  return `// chrome mcp plus generated PAC
var __servers = ${JSON.stringify(servers)};
var __rules = ${JSON.stringify(rules)};
function __inCidr(host, cidr) {
  var parts = cidr.split('/'), bits = parseInt(parts[1], 10);
  function toLong(ip) {
    var p = ip.split('.');
    if (p.length !== 4) return -1;
    for (var i = 0; i < 4; i++) { if (!/^\\d+$/.test(p[i]) || +p[i] > 255) return -1; }
    return ((+p[0] << 24) >>> 0) + (+p[1] << 16) + (+p[2] << 8) + (+p[3]);
  }
  var h = toLong(host), n = toLong(parts[0]);
  if (h < 0 || n < 0) return false;
  var mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
  return (h & mask) === (n & mask);
}
function __wild(host, pattern) {
  var h = 0, p = 0, star = -1, mark = 0;
  while (h < host.length) {
    if (p < pattern.length && (pattern.charAt(p) === host.charAt(h) || pattern.charAt(p) === '?')) { h++; p++; }
    else if (p < pattern.length && pattern.charAt(p) === '*') { star = p++; mark = h; }
    else if (star !== -1) { p = star + 1; h = ++mark; }
    else return false;
  }
  while (p < pattern.length && pattern.charAt(p) === '*') p++;
  return p === pattern.length;
}
function __match(host, url, target) {
  var wantPort = '';
  var colon = target.lastIndexOf(':');
  if (colon > 0 && target.indexOf('/') === -1 && target.indexOf(']') === -1 && target.indexOf(':') === colon) {
    var tail = target.slice(colon + 1);
    if (/^\\d+$/.test(tail)) {
      wantPort = tail;
      target = target.slice(0, colon);
    }
  }
  if (wantPort) {
    var authority = String(url).replace(/^[a-z]+:\\/\\//, '').split(/[\\/?#]/)[0];
    var pm = /:(\\d+)$/.exec(authority);
    var actual = pm ? pm[1] : (/^https:/i.test(String(url)) ? '443' : '80');
    if (actual !== wantPort) return false;
  }
  if (target.indexOf('/') !== -1) return __inCidr(host, target);
  // *.example.com matches the apex too, matching hostMatchesTarget.
  if (target.indexOf('*.') === 0 && host === target.slice(2)) return true;
  if (target.indexOf('*') !== -1 || target.indexOf('?') !== -1) return __wild(host, target);
  return host === target || host.slice(-(target.length + 1)) === '.' + target;
}
function FindProxyForURL(url, host) {
  host = String(host || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return 'DIRECT';
  for (var i = 0; i < __rules.length; i++) {
    var rule = __rules[i];
    for (var j = 0; j < rule.t.length; j++) {
      if (!__match(host, url, rule.t[j])) continue;
      if (rule.a !== 'proxy') return 'DIRECT';
      var server = rule.s ? __servers[rule.s] : null;
      return server || 'DIRECT';
    }
  }
  return 'DIRECT';
}
`;
}

async function setProxyMode(value: chrome.proxy.ProxyConfig): Promise<void> {
  await chrome.proxy.settings.set({ value, scope: 'regular' });
}

export async function proxyStatus(): Promise<ProxyStatus> {
  const settings = getToolkitSettings();
  const active = settings.proxy.profiles.find(
    (profile) => profile.id === settings.proxy.activeProfileId,
  );
  const pool = activePool(settings.proxy);
  const poolMember = activePoolMember(settings.proxy);
  let levelOfControl = 'unknown';
  let mode: chrome.proxy.ProxyConfig = { mode: 'system' };
  try {
    const value = await chrome.proxy.settings.get({});
    levelOfControl = value.levelOfControl;
    if (value.value) mode = value.value;
  } catch {
    // chrome.proxy unavailable (unlikely with the proxy permission).
  }
  return {
    available: typeof chrome.proxy !== 'undefined',
    levelOfControl,
    mode: String(mode.mode || 'system'),
    // Effective state: a paused toolkit does not apply any proxy config.
    enabled: settings.proxy.enabled && !settings.core.pauseAll,
    activeProfileId: active?.id ?? null,
    activeProfileName: active?.name ?? '',
    activePoolId: pool?.id ?? null,
    activePoolName: pool?.name ?? '',
    poolMember: poolMember
      ? `${poolMember.parsed.type}://${poolMember.parsed.host}:${poolMember.parsed.port}`
      : '',
    ruleCount: settings.proxy.rules.filter((rule) => rule.enabled && rule.targets.length).length,
    chainRelayIds: [...chainPorts.keys()],
    note: [
      canControl(levelOfControl)
        ? ''
        : `代理设置${settings.proxy.enabled ? '已启用但' : ''}由其他扩展或系统策略控制，当前切换可能不生效。`,
      settings.proxy.enabled && !settings.core.pauseAll
        ? (() => {
            const active = settings.proxy.profiles.find(
              (profile) => profile.id === settings.proxy.activeProfileId,
            );
            const activePoolEntry = activePoolMember(settings.proxy);
            if (
              activePoolEntry &&
              profileNeedsRelay(activePoolEntry.parsed) &&
              !poolRelayPort(activePoolEntry.pool.id, activePoolEntry.member.id)
            ) {
              return '当前代理池成员使用 SOCKS 用户名/密码；正在通过转发器中继，未连接转发器时已熔断。';
            }
            if (active && profileNeedsRelay(active) && !profileRelayPort(active)) {
              return '当前默认服务器使用 SOCKS 用户名/密码；Chrome 不支持 SOCKS 认证，正在通过转发器中继，未连接转发器时已熔断。';
            }
            const issues = proxyEgressIssues(settings.proxy);
            return issues.length
              ? `规则「${issues.slice(0, 3).join('、')}」${issues.length > 3 ? ' 等' : ''}的代理目标不可用，这些请求已被阻断（直连熔断），不会泄露真实 IP。`
              : '';
          })()
        : '',
      chainNote,
    ]
      .filter(Boolean)
      .join(' '),
  };
}

let proxyOpChain: Promise<unknown> = Promise.resolve();

/** Serialize proxy config writes: applyProxy and pool tests share one switch. */
export function withProxyConfigLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = proxyOpChain.then(fn, fn);
  proxyOpChain = run.catch(() => undefined);
  return run;
}

export function applyProxy(settings: WebToolkitSettings): Promise<ProxyStatus> {
  return withProxyConfigLock(() => applyProxyUnlocked(settings));
}

async function applyProxyUnlocked(settings: WebToolkitSettings): Promise<ProxyStatus> {
  const proxy = settings.proxy;
  try {
    const current = await chrome.proxy.settings.get({});
    if (!canControl(current.levelOfControl)) {
      return proxyStatus();
    }
  } catch {
    return proxyStatus();
  }

  if (!proxy.enabled || settings.core.pauseAll) {
    chainNote = '';
    // Await inside the config lock so a later apply cannot race an in-flight
    // native relay teardown (stale listeners would keep forwarding traffic).
    await releaseChainRelays();
    chainSyncInitialized = true;
    setChainPorts(new Map());
    void applyProxyIndicator(false);
    await setProxyMode({ mode: 'system' });
    return proxyStatus();
  }
  // The first sync after startup always posts, even with no chains, so stale
  // relay listeners on the native side are released.
  const chainSync = await fetchChainPorts(proxy, !chainSyncInitialized);
  chainSyncInitialized = true;
  chainNote = chainSync.note;
  setChainPorts(chainSync.ports);

  const ruleCount = proxy.rules.filter((rule) => rule.enabled && rule.targets.length).length;
  void applyProxyIndicator(hasEffectiveProxy(proxy));
  if (ruleCount > 0) {
    await setProxyMode({
      mode: 'pac_script',
      pacScript: { data: buildProxyPac(proxy) },
    });
  } else {
    const pool = activePoolMember(proxy);
    const active = proxy.profiles.find((profile) => profile.id === proxy.activeProfileId);
    let single: chrome.proxy.ProxyServer | null = null;
    if (pool) {
      if (!profileServerUsable(pool.parsed)) {
        single = BLOCKED_PROXY_SERVER;
      } else if (profileNeedsRelay(pool.parsed)) {
        const relay = poolRelayPort(pool.pool.id, pool.member.id);
        single = relay ? { scheme: 'http', host: '127.0.0.1', port: relay } : BLOCKED_PROXY_SERVER;
      } else {
        single = {
          scheme: schemeOfType(pool.parsed.type),
          host: pool.parsed.host,
          port: pool.parsed.port,
        };
      }
    } else if (proxy.activePoolId) {
      // A pool is selected but no member is usable: fail closed instead of
      // silently proxying through the default server (which may be a different
      // egress the user did not select).
      single = BLOCKED_PROXY_SERVER;
    } else if (active) {
      if (!profileServerUsable(active)) {
        single = BLOCKED_PROXY_SERVER;
      } else if (profileNeedsRelay(active)) {
        const relay = profileRelayPort(active);
        single = relay ? { scheme: 'http', host: '127.0.0.1', port: relay } : BLOCKED_PROXY_SERVER;
      } else {
        single = {
          scheme: schemeOfType(active.type),
          host: active.host,
          port: active.port,
        };
      }
    }
    if (single) {
      // Without rules, the active default egress proxies everything (same as
      // the active pool) so enabling the proxy has a visible effect. An
      // unusable configured egress is routed to the blocked port instead.
      await setProxyMode({
        mode: 'fixed_servers',
        rules: {
          singleProxy: single,
          bypassList: ['localhost', '127.0.0.1', '::1'],
        },
      });
    } else {
      // Enabled but no server/pool selected: nothing to route through.
      await setProxyMode({ mode: 'direct' });
    }
  }
  return proxyStatus();
}

export interface ProxyTestResult {
  ok: boolean;
  url: string;
  status?: number;
  ip?: string;
  body?: string;
  elapsedMs?: number;
  error?: string;
  /** Routing warning when the test URL does not go through the proxy. */
  routeNote?: string;
}

/** Mirror the PAC matcher, including `*.d` matching the apex (hostMatchesTarget semantics). */
function pacHostMatches(host: string, target: string, urlPort?: string): boolean {
  let wantPort = '';
  const colon = target.lastIndexOf(':');
  if (
    colon > 0 &&
    !target.includes('/') &&
    !target.includes(']') &&
    target.indexOf(':') === colon
  ) {
    const tail = target.slice(colon + 1);
    if (/^\d+$/.test(tail)) {
      wantPort = tail;
      target = target.slice(0, colon);
    }
  }
  if (wantPort && urlPort && wantPort !== urlPort) return false;
  if (target.includes('/')) {
    const [network, bitsRaw] = target.split('/');
    const bits = Number(bitsRaw);
    const toLong = (ip: string): number => {
      const parts = ip.split('.');
      if (parts.length !== 4) return -1;
      for (const part of parts) {
        if (!/^\d+$/.test(part) || Number(part) > 255) return -1;
      }
      return (
        ((Number(parts[0]) << 24) >>> 0) +
        (Number(parts[1]) << 16) +
        (Number(parts[2]) << 8) +
        Number(parts[3])
      );
    };
    const h = toLong(host);
    const n = toLong(network);
    if (h < 0 || n < 0 || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (h & mask) === (n & mask);
  }
  if (target.includes('*') || target.includes('?')) {
    // `*.example.com` matches the apex in addition to subdomains, matching
    // the shared hostMatchesTarget used elsewhere.
    if (target.startsWith('*.') && host === target.slice(2)) return true;
    let h = 0;
    let p = 0;
    let star = -1;
    let mark = 0;
    while (h < host.length) {
      if (p < target.length && (target[p] === host[h] || target[p] === '?')) {
        h += 1;
        p += 1;
      } else if (p < target.length && target[p] === '*') {
        star = p;
        p += 1;
        mark = h;
      } else if (star !== -1) {
        p = star + 1;
        mark += 1;
        h = mark;
      } else {
        return false;
      }
    }
    while (p < target.length && target[p] === '*') p += 1;
    return p === target.length;
  }
  return host === target || host.endsWith(`.${target}`);
}

/** Explain which egress the test URL would use, so a DIRECT result is not mistaken for proxying. */
function testRouteNote(settings: WebToolkitSettings, url: string): string {
  if (!settings.proxy.enabled || settings.core.pauseAll)
    return '代理当前未启用，测到的是直连出口。';
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return '测试地址是本地回环，代理规则始终直连它，测到的是直连出口。';
  }
  const enabledRules = reachableRules(settings.proxy);
  if (!enabledRules.length) {
    // No rules: a default server/pool proxies everything (fixed_servers).
    return activePoolMember(settings.proxy) || settings.proxy.activeProfileId
      ? ''
      : '代理已启用但没有可用的代理服务器或代理池，浏览器仍为直连，测到的是直连出口。';
  }
  let urlPort = '';
  try {
    const parsed = new URL(url);
    urlPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  } catch {
    urlPort = '';
  }
  const rule = enabledRules.find((item) =>
    item.targets.some((target) => pacHostMatches(host, target, urlPort)),
  );
  if (!rule) {
    return '测试地址未命中任何分流规则（默认直连），测到的是直连出口；请把测试端点加进代理规则。';
  }
  if (rule.action !== 'proxy') {
    return `测试地址命中直连规则「${rule.name || '未命名'}」，测到的是直连出口。`;
  }
  if (ruleEgress(settings.proxy, rule).broken) {
    return `测试地址命中的规则「${rule.name || '未命名'}」代理目标不可用，请求会被阻断。`;
  }
  return '';
}

export async function testProxy(settings: WebToolkitSettings): Promise<ProxyTestResult> {
  const url = settings.proxy.testUrl || 'https://api.ipify.org?format=json';
  const timeout = Math.min(60_000, Math.max(500, settings.proxy.testTimeoutMs || 4000));
  const started = Date.now();
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeout),
    });
    const body = (await response.text()).slice(0, 2000);
    let ip = '';
    try {
      const parsed = JSON.parse(body);
      ip = String(parsed?.ip ?? parsed?.origin ?? parsed?.query ?? '');
    } catch {
      ip = body.trim().split(/\s+/)[0] || '';
    }
    if (!ip && response.status >= 400) {
      return { ok: false, url, status: response.status, body, error: `HTTP ${response.status}` };
    }
    return {
      ok: response.ok,
      url,
      status: response.status,
      ip: ip || undefined,
      body,
      elapsedMs: Date.now() - started,
      routeNote: testRouteNote(settings, url),
    };
  } catch (error: any) {
    return {
      ok: false,
      url,
      error: String(error?.message || error),
      elapsedMs: Date.now() - started,
      routeNote: testRouteNote(settings, url),
    };
  }
}

let authRegistered = false;

interface ProxySettingSnapshot {
  levelOfControl: string;
  value: chrome.proxy.ProxyConfig;
}

/**
 * True when the live browser proxy config is one this extension wrote. This
 * prevents an auth challenge raised by some other extension/system policy from
 * ever receiving our stored credentials.
 */
function proxyConfigIsOurs(
  config: chrome.proxy.ProxyConfig | undefined,
  settings: ProxySettings,
): boolean {
  if (!config) return false;
  if (config.mode === 'pac_script') {
    return String(config.pacScript?.data || '').includes('chrome mcp plus generated PAC');
  }
  if (config.mode !== 'fixed_servers') return false;
  const single = config.rules?.singleProxy;
  if (!single?.host || !single.port) return false;
  // The blocked egress we set for an unusable configured target.
  if (single.host === '127.0.0.1' && single.port === 1) return true;
  const member = activePoolMember(settings);
  const active = settings.profiles.find((profile) => profile.id === settings.activeProfileId);
  const sameServer = (entry: { host: string; port: number } | undefined): boolean =>
    !!entry && entry.host === single.host && entry.port === single.port;
  if (sameServer(member?.parsed) || sameServer(active)) return true;
  // A loopback relay port we opened for an authenticated SOCKS egress.
  if (single.host === '127.0.0.1') {
    for (const port of chainPorts.values()) if (port === single.port) return true;
  }
  return false;
}

/** Register proxy authentication once; credentials come from matching profiles. */
export function registerProxyAuth(): void {
  if (authRegistered) return;
  authRegistered = true;
  try {
    chrome.webRequest.onAuthRequired.addListener(
      (details, callback) => {
        void (async () => {
          try {
            if (!details.isProxy) {
              callback?.({});
              return;
            }
            const settings = getToolkitSettings();
            if (!settings.proxy.enabled || settings.core.pauseAll) {
              callback?.({});
              return;
            }
            let current: ProxySettingSnapshot;
            try {
              current = (await chrome.proxy.settings.get({})) as ProxySettingSnapshot;
            } catch {
              callback?.({});
              return;
            }
            // Only answer when our extension controls the config and the live
            // mode/egress is one we wrote.
            if (
              !canControl(current.levelOfControl) ||
              !proxyConfigIsOurs(current.value, settings.proxy)
            ) {
              callback?.({});
              return;
            }
            const challenger = details.challenger;
            // A challenge without a host cannot be safely matched to a stored
            // credential; never guess and leak credentials to it.
            if (!challenger?.host) {
              callback?.({});
              return;
            }
            const host = challenger.host.toLowerCase();
            // Loopback relay challenge: only answer for the exact relay
            // 127.0.0.1:<port> we recorded from the latest hub sync. Never
            // hand relay credentials to another host or port.
            const relayPort = Number(challenger.port);
            if (host === '127.0.0.1' && Number.isInteger(relayPort) && relayPort > 0) {
              const relayCredential = getRelayCredential(host, relayPort);
              if (relayCredential) {
                callback?.({
                  authCredentials: {
                    username: relayCredential.username,
                    password: relayCredential.password,
                  },
                });
                return;
              }
            }
            const portMatches = (port: number): boolean =>
              !challenger.port || Number(challenger.port) === port;
            const profile = settings.proxy.profiles.find(
              (item) =>
                !!(item.username || item.password) &&
                item.host.toLowerCase() === host &&
                portMatches(item.port),
            );
            if (profile) {
              callback?.({
                authCredentials: { username: profile.username, password: profile.password },
              });
              return;
            }
            const poolEntry = settings.proxy.pools
              .flatMap((pool) => pool.members)
              .map((member) => parseProxyUrl(member.url))
              .find(
                (parsed) =>
                  parsed !== null &&
                  !!(parsed.username || parsed.password) &&
                  parsed.host.toLowerCase() === host &&
                  portMatches(parsed.port),
              );
            if (poolEntry) {
              callback?.({
                authCredentials: { username: poolEntry.username, password: poolEntry.password },
              });
              return;
            }
            callback?.({});
          } catch {
            callback?.({});
          }
        })();
      },
      { urls: ['<all_urls>'] },
      ['asyncBlocking'],
    );
  } catch {
    authRegistered = false;
  }
}
