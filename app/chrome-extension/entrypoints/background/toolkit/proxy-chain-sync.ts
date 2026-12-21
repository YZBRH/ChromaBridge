import { NATIVE_HOST, STORAGE_KEYS } from '@/common/constants';
import { parseProxyUrl } from 'chromabridge-shared';
import type { ProxySettings } from 'chromabridge-shared';
import { getPairingToken } from '../native-host';
import { fetchInternal, HubIdentityError } from './hub-identity';

/** Relay id used for authenticated SOCKS profiles (Chrome cannot send SOCKS auth). */
export const PROFILE_RELAY_PREFIX = '__cmp_profile__:';

export function profileRelayId(profileId: string): string {
  return `${PROFILE_RELAY_PREFIX}${profileId}`;
}

export const POOL_RELAY_PREFIX = '__cmp_poolrelay__:';

export function poolMemberRelayId(poolId: string, memberId: string): string {
  return `${POOL_RELAY_PREFIX}${poolId}:${memberId}`;
}

export function profileNeedsRelay(profile: { type: string; username?: string }): boolean {
  return (
    (profile.type === 'socks4' || profile.type === 'socks5') && !!String(profile.username || '')
  );
}

export interface RelayCredential {
  username: string;
  password: string;
}

/** Bound for the in-memory relay credential cache (the hub caps relays at 60). */
const MAX_RELAY_CREDENTIALS = 128;
const RELAY_HOST = '127.0.0.1';
const relayCredentials = new Map<string, RelayCredential>();

function clearRelayCredentials(): void {
  relayCredentials.clear();
}

/**
 * Replace the cached relay credentials with the ones returned by the latest
 * sync. Entries are keyed by the exact loopback relay `host:port` so an auth
 * challenge can only be answered for a relay we actually opened. Missing or
 * malformed credentials fail closed (empty cache).
 */
function replaceRelayCredentials(ports: Map<string, number>, rawCredentials: unknown): void {
  const next = new Map<string, RelayCredential>();
  if (
    rawCredentials &&
    typeof rawCredentials === 'object' &&
    !Array.isArray(rawCredentials) &&
    next.size < MAX_RELAY_CREDENTIALS
  ) {
    const credentials = rawCredentials as Record<string, unknown>;
    for (const [id, port] of ports) {
      if (next.size >= MAX_RELAY_CREDENTIALS) break;
      const entry = credentials[id];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const { username, password } = entry as { username?: unknown; password?: unknown };
      if (typeof username !== 'string' || !username) continue;
      if (typeof password !== 'string' || !password) continue;
      next.set(`${RELAY_HOST}:${port}`, { username, password });
    }
  }
  relayCredentials.clear();
  for (const [key, credential] of next) relayCredentials.set(key, credential);
}

/**
 * Look up the credential for an exact loopback relay `127.0.0.1:<port>`.
 * Returns null for every other host/port (and when credentials are absent).
 */
export function getRelayCredential(
  host: string | undefined,
  port: number | undefined,
): RelayCredential | null {
  if (!host || host.toLowerCase() !== RELAY_HOST) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port >= 65536) {
    return null;
  }
  const credential = relayCredentials.get(`${RELAY_HOST}:${port}`);
  return credential ? { ...credential } : null;
}

/** Release every loopback relay (proxy disabled/paused). */
export async function releaseChainRelays(): Promise<void> {
  lastSyncHadChains = false;
  try {
    await postChains([]);
  } finally {
    clearRelayCredentials();
  }
}

export interface ChainPortResult {
  ports: Map<string, number>;
  note: string;
}

/**
 * Ask the running bridge to open one loopback proxy per enabled chain and
 * return the local ports. Chrome can only use one proxy hop, so chains only
 * work while the bridge is running.
 */
let lastSyncHadChains = false;

type ResolvedHop = {
  type: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
};

function resolveChainHops(
  proxy: ProxySettings,
  chainId: string,
  visited: Set<string>,
  depth = 0,
): ResolvedHop[] | null {
  if (depth > 10 || visited.has(chainId)) return null;
  const chain = proxy.chains.find((item) => item.id === chainId);
  if (!chain || !chain.enabled) return null;
  const nextVisited = new Set(visited).add(chainId);
  const out: ResolvedHop[] = [];
  for (const hop of chain.hops) {
    if (out.length > 10) return null;
    if (hop.source === 'server') {
      const profile = proxy.profiles.find((item) => item.id === hop.targetId);
      if (!profile || !profile.host || !profile.port) return null;
      out.push({
        type: profile.type,
        host: profile.host,
        port: profile.port,
        username: profile.username || undefined,
        password: profile.password || undefined,
      });
      continue;
    }
    if (hop.source === 'pool') {
      const pool = proxy.pools.find((item) => item.id === hop.targetId);
      const member =
        pool?.members.find((item) => item.id === pool.activeMemberId) ?? pool?.members[0];
      const parsed = member ? parseProxyUrl(member.url) : null;
      if (!parsed) return null;
      out.push({
        type: parsed.type,
        host: parsed.host,
        port: parsed.port,
        username: parsed.username || undefined,
        password: parsed.password || undefined,
      });
      continue;
    }
    if (hop.source === 'chain') {
      if (!hop.targetId) return null;
      const nested = resolveChainHops(proxy, hop.targetId, nextVisited, depth + 1);
      if (!nested) return null;
      out.push(...nested);
      continue;
    }
    // Legacy inline hop (normalizer migrates these, but keep a defensive path).
    if (!hop.host || !hop.port) return null;
    out.push({
      type: hop.type || 'http',
      host: hop.host,
      port: hop.port,
      username: hop.username || undefined,
      password: hop.password || undefined,
    });
  }
  return out.length && out.length <= 10 ? out : null;
}

export async function fetchChainPorts(
  proxy: ProxySettings,
  force = false,
): Promise<ChainPortResult> {
  const chains: Array<{ id: string; hops: ResolvedHop[] }> = [];
  const broken: string[] = [];
  for (const chain of proxy.chains) {
    if (!chain.enabled || !chain.hops.length) continue;
    const hops = resolveChainHops(proxy, chain.id, new Set());
    if (!hops) {
      broken.push(chain.name || chain.id);
      continue;
    }
    chains.push({ id: chain.id, hops });
  }
  // Chrome's proxy API never offers SOCKS user/pass auth, so authenticated
  // SOCKS servers are tunnelled through a one-hop bridge relay (HTTP proxy).
  for (const pool of proxy.pools) {
    for (const member of pool.members) {
      const parsed = parseProxyUrl(member.url);
      if (!parsed || !profileNeedsRelay(parsed)) continue;
      chains.push({
        id: poolMemberRelayId(pool.id, member.id),
        hops: [
          {
            type: parsed.type,
            host: parsed.host,
            port: parsed.port,
            username: parsed.username || undefined,
            password: parsed.password || undefined,
          },
        ],
      });
    }
  }
  for (const profile of proxy.profiles) {
    if (!profileNeedsRelay(profile) || !profile.host || !profile.port) continue;
    chains.push({
      id: profileRelayId(profile.id),
      hops: [
        {
          type: profile.type,
          host: profile.host,
          port: profile.port,
          username: profile.username || undefined,
          password: profile.password || undefined,
        },
      ],
    });
  }
  const brokenNote = broken.length
    ? `代理链「${broken.slice(0, 3).join('、')}」的节点不可用或存在循环引用，已熔断。`
    : '';
  if (!chains.length) {
    if (!force && !lastSyncHadChains) {
      clearRelayCredentials();
      return { ports: new Map(), note: brokenNote };
    }
    lastSyncHadChains = false;
    // Release previously created loopback relays (awaited so the caller's
    // config lock covers the teardown before the next apply).
    await postChains([]);
    return { ports: new Map(), note: brokenNote };
  }
  lastSyncHadChains = true;
  const token = await getPairingToken();
  if (!token) {
    clearRelayCredentials();
    return {
      ports: new Map(),
      note: [
        '链式代理需要先完成转发器配对；未配对时引用它的规则会熔断阻断，不会退回直连。',
        brokenNote,
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
  let port: number = NATIVE_HOST.DEFAULT_PORT;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.NATIVE_SERVER_PORT);
    const value = Number(stored[STORAGE_KEYS.NATIVE_SERVER_PORT]);
    if (Number.isInteger(value) && value > 0 && value < 65536) port = value;
  } catch {
    // Keep the default port.
  }
  const result = await postChains(chains, port, token);
  return {
    ports: result.ports,
    note: [result.note, brokenNote].filter(Boolean).join(' '),
  };
}

/** Fetch a FOFA API URL through the bridge so dead proxy rules cannot block it. */
export async function relayFetch(url: string): Promise<{ status: number; body: string } | null> {
  const token = await getPairingToken();
  if (!token) return null;
  let port: number = NATIVE_HOST.DEFAULT_PORT;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.NATIVE_SERVER_PORT);
    const value = Number(stored[STORAGE_KEYS.NATIVE_SERVER_PORT]);
    if (Number.isInteger(value) && value > 0 && value < 65536) port = value;
  } catch {
    // Keep the default port.
  }
  try {
    const response = await fetchInternal(
      port,
      token,
      '/internal/relay-fetch',
      { url },
      { requestTimeoutMs: 20_000 },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      status?: number;
      body?: string;
    };
    if (!response.ok || payload.success !== true || typeof payload.body !== 'string') return null;
    return { status: Number(payload.status) || 0, body: payload.body };
  } catch (error) {
    if (error instanceof HubIdentityError) {
      // Never send the pairing token to a peer that cannot prove hub identity.
      console.warn('[ProxyChainSync] Hub identity verification failed; relay fetch blocked');
    }
    return null;
  }
}

async function postChains(
  chains: Array<{ id: string; hops: Array<Record<string, unknown>> }>,
  portOverride?: number,
  tokenOverride?: string,
): Promise<ChainPortResult> {
  let port = portOverride ?? NATIVE_HOST.DEFAULT_PORT;
  let token = tokenOverride;
  if (!token) {
    token = (await getPairingToken()) || '';
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEYS.NATIVE_SERVER_PORT);
      const value = Number(stored[STORAGE_KEYS.NATIVE_SERVER_PORT]);
      if (Number.isInteger(value) && value > 0 && value < 65536) port = value;
    } catch {
      // Keep the default port.
    }
  }
  if (!token) {
    clearRelayCredentials();
    return { ports: new Map(), note: '' };
  }
  try {
    const response = await fetchInternal(port, token, '/internal/proxy-chains', { chains });
    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      ports?: Record<string, number>;
      credentials?: Record<string, unknown> | null;
      error?: string;
    };
    if (!response.ok || payload.success === false) {
      clearRelayCredentials();
      return {
        ports: new Map(),
        note: `链式代理中继启动失败：${payload.error || `HTTP ${response.status}`}`,
      };
    }
    const ports = new Map<string, number>();
    for (const [id, value] of Object.entries(payload.ports || {})) {
      if (ports.size >= MAX_RELAY_CREDENTIALS) break;
      if (Number.isInteger(value) && value > 0 && value < 65536) ports.set(id, value);
    }
    replaceRelayCredentials(ports, payload.credentials);
    return { ports, note: '' };
  } catch (error: any) {
    clearRelayCredentials();
    if (error instanceof HubIdentityError) {
      return {
        ports: new Map(),
        note: '无法验证转发器身份（/ping 证明校验失败），已阻止发送配对令牌，链式代理暂不可用。',
      };
    }
    return {
      ports: new Map(),
      note: `无法连接转发器，链式代理暂不可用（${String(error?.message || error)}）。`,
    };
  }
}
