import type { WebToolkitSettings } from 'chromabridge-shared';
import { nextProxyPoolMemberId, parseProxyUrl } from 'chromabridge-shared';
import { relayFetch } from './proxy-chain-sync';
import { withProxyConfigLock } from './proxy';

export interface FofaFetchInput {
  key: string;
  query: string;
  country: string;
  /** First page to request (1-based); later pulls advance so FOFA returns new rows. */
  page?: number;
  pages?: number;
  /** Existing member URLs; already-known proxies are skipped. */
  exclude?: string[];
}

export type ProxyTestFailureKind =
  /** The proxy path was exercised and really failed. */
  | 'proxy'
  /** The test request failed at the network layer. */
  | 'network'
  /** The proxy control plane could not run the test (not the member's fault). */
  | 'control'
  /** Testing is not possible for this member (e.g. authenticated SOCKS). */
  | 'skipped'
  /** The member URL itself is unusable. */
  | 'invalid';

export interface ProxyTestResult {
  ok: boolean;
  latencyMs: number;
  ip?: string;
  error?: string;
  /** Chrome cannot test authenticated SOCKS directly; leave alive state unchanged. */
  skipped?: boolean;
  /** Why the result failed; control/skipped must not mark a member dead. */
  kind?: ProxyTestFailureKind;
  /** True when the proxy API/config could not be used to run the test. */
  controlPlane?: boolean;
}

/**
 * Only a test that actually exercised the proxy path may mark a member dead.
 * Control-plane failures and skipped tests leave the previous alive state.
 */
export function isRealProxyFailure(result: ProxyTestResult): boolean {
  if (result.ok === true || result.skipped === true || result.controlPlane === true) return false;
  // Backward compatibility: an unclassified failure used to mean a real one.
  return result.kind === undefined || result.kind === 'proxy' || result.kind === 'network';
}

/** Pools that are actually used: the active pool plus any pool referenced by a rule. */
function rotatingPoolIds(settings: WebToolkitSettings): Set<string> {
  const ids = new Set<string>();
  if (settings.proxy.activePoolId) ids.add(settings.proxy.activePoolId);
  for (const rule of settings.proxy.rules) {
    if (rule.enabled && rule.action === 'proxy' && rule.targetKind === 'pool' && rule.targetId) {
      ids.add(rule.targetId);
    }
  }
  return ids;
}

export const PROXY_POOL_ALARM = 'cmp-proxy-pool-rotate';

/** Chrome clamps shorter alarm periods; 30 s is the most precise we can ask for. */
const MIN_ALARM_PERIOD_MINUTES = 0.5;

export interface ProxyPoolRotationPlan {
  /** True when at least one in-use pool can actually rotate on a timer. */
  alarm: boolean;
  /** Alarm period in minutes; 0 when no alarm should exist. */
  periodInMinutes: number;
}

/**
 * Decide whether the periodic rotation alarm is needed at all.
 *
 * An unconditional 30 s alarm keeps the MV3 service worker waking forever and
 * re-initialises the whole toolkit even when every pool is manual/empty or the
 * proxy module is disabled. Only an in-use pool that can actually rotate
 * (runtime strategy, at least two members, positive interval, proxy enabled
 * and not paused) justifies a timer.
 */
export function proxyPoolRotationPlan(settings: WebToolkitSettings): ProxyPoolRotationPlan {
  if (!settings.proxy.enabled || settings.core.pauseAll) {
    return { alarm: false, periodInMinutes: 0 };
  }
  const ids = rotatingPoolIds(settings);
  let fastestSeconds = Number.POSITIVE_INFINITY;
  for (const pool of settings.proxy.pools) {
    if (!ids.has(pool.id)) continue;
    if (pool.strategy === 'manual') continue;
    if (pool.members.length < 2) continue;
    const rotateSeconds = Number(pool.rotateSeconds);
    if (!Number.isFinite(rotateSeconds) || rotateSeconds <= 0) continue;
    fastestSeconds = Math.min(fastestSeconds, rotateSeconds);
  }
  if (!Number.isFinite(fastestSeconds)) return { alarm: false, periodInMinutes: 0 };
  return {
    alarm: true,
    periodInMinutes: Math.max(MIN_ALARM_PERIOD_MINUTES, Math.min(fastestSeconds / 60, 24 * 60)),
  };
}

export interface ProxyAlarmApi {
  get(name: string): Promise<{ periodInMinutes?: number } | undefined>;
  create(name: string, info: { periodInMinutes: number }): Promise<void> | void;
  clear(name: string): Promise<boolean> | boolean;
}

export interface ProxyAlarmSyncResult extends ProxyPoolRotationPlan {
  /** True when this call created, replaced or removed the alarm. */
  changed: boolean;
}

/**
 * Create the rotation alarm only while a rotatable in-use pool exists, and
 * clear it as soon as the user disables the proxy module or switches every
 * pool to manual. Re-evaluated on every toolkit apply, so settings changes
 * take effect immediately.
 */
export async function syncProxyPoolAlarm(
  settings: WebToolkitSettings,
  api: ProxyAlarmApi = chrome.alarms as unknown as ProxyAlarmApi,
): Promise<ProxyAlarmSyncResult> {
  const plan = proxyPoolRotationPlan(settings);
  let existing: { periodInMinutes?: number } | undefined;
  try {
    existing = await api.get(PROXY_POOL_ALARM);
  } catch {
    existing = undefined;
  }

  if (!plan.alarm) {
    if (existing) {
      await api.clear(PROXY_POOL_ALARM);
      return { ...plan, changed: true };
    }
    return { ...plan, changed: false };
  }

  const currentPeriod = Number(existing?.periodInMinutes);
  if (
    existing &&
    Number.isFinite(currentPeriod) &&
    Math.abs(currentPeriod - plan.periodInMinutes) < 1e-6
  ) {
    return { ...plan, changed: false };
  }

  // Recreate so a changed rotation interval takes effect. create() replaces an
  // existing alarm with the same name, but clearing first keeps the lifecycle
  // observable (and testable) as an explicit replace.
  if (existing) await api.clear(PROXY_POOL_ALARM);
  await api.create(PROXY_POOL_ALARM, { periodInMinutes: plan.periodInMinutes });
  return { ...plan, changed: true };
}

/** Advance every in-use pool when its rotation interval has elapsed. */
export function rotateActivePoolIfDue(
  settings: WebToolkitSettings,
  now = Date.now(),
  randomValue = Math.random(),
): boolean {
  if (!settings.proxy.enabled || settings.core.pauseAll) return false;
  const ids = rotatingPoolIds(settings);
  let rotated = false;
  for (const pool of settings.proxy.pools) {
    if (!ids.has(pool.id)) continue;
    if (pool.strategy === 'manual' || pool.members.length < 2) continue;
    if (now - pool.lastRotateAt < pool.rotateSeconds * 1000) continue;
    const next = nextProxyPoolMemberId(pool, randomValue);
    if (!next || next === pool.activeMemberId) continue;
    pool.activeMemberId = next;
    pool.lastRotateAt = now;
    rotated = true;
  }
  return rotated;
}

const DEFAULT_FOFA_QUERY = 'protocol="socks5"';

/**
 * Remove every `country=".."` condition, including the boolean operator that
 * joined it, so `&&`/`||`/parenthesized variants never leave a malformed query.
 */
function stripFofaCountryTerms(query: string): string {
  let out = query;
  for (let guard = 0; guard < 50; guard += 1) {
    const match = /\bcountry\s*=\s*(?:"[^"]*"|'[^']*')/i.exec(out);
    if (!match) break;
    const start = match.index;
    const end = start + match[0].length;
    const before = out.slice(0, start);
    const after = out.slice(end);
    const afterOp = /^\s*(?:&&|\|\|)\s*/.exec(after);
    if (afterOp) {
      // `a && country="US" && b` -> `a && b`
      out = before + after.slice(afterOp[0].length);
      continue;
    }
    const beforeOp = /\s*(?:&&|\|\|)\s*$/.exec(before);
    out = beforeOp ? before.slice(0, beforeOp.index) + after : before + after;
  }
  for (let guard = 0; guard < 20; guard += 1) {
    const next = out
      .replace(/\(\s*\)/g, '')
      .replace(/\(\s*(?:&&|\|\|)\s*/g, '(')
      .replace(/\s*(?:&&|\|\|)\s*\)/g, ')')
      .replace(/^\s*(?:&&|\|\|)\s*/, '')
      .replace(/\s*(?:&&|\|\|)\s*$/, '');
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function balancedFofaQuery(query: string): boolean {
  let depth = 0;
  for (const char of query) {
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * Compose the FOFA query: all existing country constraints are replaced (not
 * stacked), the country code must be a two-letter ISO code, and the result is
 * never left with dangling operators or unbalanced parentheses.
 */
export function fofaQuery(input: Pick<FofaFetchInput, 'query' | 'country'>): string {
  const base = String(input.query || '').trim() || DEFAULT_FOFA_QUERY;
  const rawCountry = String(input.country || '')
    .trim()
    .toUpperCase();
  // Invalid / partial country input is ignored rather than injected verbatim.
  const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : '';
  let stripped = stripFofaCountryTerms(base);
  if (
    !stripped ||
    !balancedFofaQuery(stripped) ||
    /^(?:&&|\|\|)/.test(stripped) ||
    /(?:&&|\|\|)$/.test(stripped)
  ) {
    stripped = DEFAULT_FOFA_QUERY;
  }
  if (!country) return stripped;
  // Parenthesize an OR expression so the country applies to every branch.
  return stripped.includes('||')
    ? `(${stripped}) && country="${country}"`
    : `${stripped} && country="${country}"`;
}

function base64Query(query: string): string {
  try {
    return btoa(unescape(encodeURIComponent(query)));
  } catch {
    return btoa(query);
  }
}

/**
 * Fetch public proxies from FOFA. The caller passes a start page that advances
 * between pulls, and already-known URLs are excluded so a failed first batch
 * does not block finding new proxies.
 */
export async function fetchFofaProxies(input: FofaFetchInput): Promise<{
  query: string;
  members: Array<{ url: string }>;
  nextPage: number;
}> {
  const key = String(input.key || '').trim();
  if (!key) throw new Error('请填写 FOFA API Key');
  const query = fofaQuery(input);
  const qbase64 = base64Query(query);
  const pages = Math.min(5, Math.max(1, Number(input.pages) || 3));
  const startPage = Math.min(1000, Math.max(1, Number(input.page) || 1));
  const exclude = new Set(
    (Array.isArray(input.exclude) ? input.exclude : []).map((url) => String(url || '').trim()),
  );
  const found = new Map<string, string>();
  let lastError = '';
  let nextPage = startPage;
  for (let offset = 0; offset < pages; offset += 1) {
    const page = startPage + offset;
    const url = new URL('https://fofa.info/api/v1/search/all');
    url.searchParams.set('key', key);
    url.searchParams.set('qbase64', qbase64);
    url.searchParams.set('fields', 'host,ip,port,protocol');
    url.searchParams.set('size', '100');
    url.searchParams.set('page', String(page));
    let payload: any;
    try {
      // Prefer the bridge's direct egress: the browser-wide proxy rules would
      // otherwise send the FOFA lookup through the possibly-dead proxy.
      const relayed = await relayFetch(url.toString());
      if (relayed) {
        payload = JSON.parse(relayed.body);
      } else {
        const response = await fetch(url.toString(), {
          cache: 'no-store',
          signal: AbortSignal.timeout(15_000),
        });
        payload = await response.json();
      }
    } catch (error: any) {
      lastError = String(error?.message || error);
      break;
    }
    if (payload?.error) {
      const message = String(payload.errmsg || 'FOFA 查询失败');
      lastError = /45012|请求速度过快/.test(message)
        ? 'FOFA 请求过于频繁（免费账号有限流），请稍等几十秒再拉取；本次未推进分页游标，重试仍从同一页开始。'
        : message;
      break;
    }
    const rows = Array.isArray(payload?.results) ? payload.results : [];
    nextPage = page + 1;
    if (!rows.length) break;
    for (const row of rows) {
      const values = Array.isArray(row) ? row : [];
      const host = String(values[0] ?? '');
      const ip = String(values[1] ?? '');
      const port = Number(values[2]);
      const protocol = String(values[3] ?? 'socks5').toLowerCase();
      const type =
        protocol === 'http' || protocol === 'https' || protocol === 'socks4' ? protocol : 'socks5';
      const targetHost =
        ip ||
        host
          .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
          .replace(/^[^@]*@/, '')
          .split('/')[0]
          .split(':')[0];
      if (!targetHost || !Number.isInteger(port) || port < 1 || port > 65535) continue;
      const memberUrl = `${type}://${targetHost}:${port}`;
      if (exclude.has(memberUrl)) continue;
      found.set(memberUrl, memberUrl);
      if (found.size >= 300) break;
    }
    if (found.size >= 300) break;
  }
  if (!found.size && lastError) throw new Error(lastError);
  // Every row on these pages was already known: return an empty batch but keep
  // the advanced cursor so the next pull moves past the duplicate pages.
  if (!found.size) return { query, members: [], nextPage };
  return { query, members: [...found.values()].map((url) => ({ url })), nextPage };
}

export function testProxyUrl(
  url: string,
  timeoutMs = 4000,
  testUrl = 'https://api.ipify.org?format=json',
): Promise<ProxyTestResult> {
  // Share the proxy-config lock with applyProxy so a concurrent settings save
  // cannot be overwritten by the test's restore step.
  return withProxyConfigLock(() => testProxyUrlOnce(url, timeoutMs, testUrl));
}

async function testProxyUrlOnce(
  url: string,
  timeoutMs: number,
  testUrl: string,
): Promise<ProxyTestResult> {
  const parsed = parseProxyUrl(url);
  if (!parsed) {
    return {
      ok: false,
      skipped: true,
      kind: 'invalid',
      latencyMs: 0,
      error: '代理地址无效',
    };
  }
  if ((parsed.type === 'socks4' || parsed.type === 'socks5') && parsed.username) {
    return {
      ok: false,
      skipped: true,
      kind: 'skipped',
      latencyMs: 0,
      error: '认证 SOCKS 经转发器中继生效，Chrome 无法直接测活；保留原测活状态。',
    };
  }
  if (!chrome.proxy?.settings) {
    return {
      ok: false,
      skipped: true,
      kind: 'control',
      controlPlane: true,
      latencyMs: 0,
      error: '代理 API 不可用',
    };
  }
  let previous: chrome.proxy.ProxyConfig | null = null;
  try {
    const current = await chrome.proxy.settings.get({});
    if (
      current.levelOfControl !== 'controllable_by_this_extension' &&
      current.levelOfControl !== 'controlled_by_this_extension'
    ) {
      return {
        ok: false,
        skipped: true,
        kind: 'control',
        controlPlane: true,
        latencyMs: 0,
        error: '代理设置不可控',
      };
    }
    previous = current.value;
  } catch (error: any) {
    return {
      ok: false,
      skipped: true,
      kind: 'control',
      controlPlane: true,
      latencyMs: 0,
      error: String(error?.message || error),
    };
  }
  const started = Date.now();
  let applied = false;
  try {
    await chrome.proxy.settings.set({
      value: {
        mode: 'fixed_servers',
        rules: {
          singleProxy: {
            scheme: parsed.type as chrome.proxy.ProxyServer['scheme'],
            host: parsed.host,
            port: parsed.port,
          },
          bypassList: ['localhost', '127.0.0.1', '::1'],
        },
      },
      scope: 'regular',
    });
    applied = true;
    const response = await fetch(testUrl, {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let ip = '';
    try {
      const data = JSON.parse(text);
      ip = String(data?.ip ?? data?.origin ?? data?.query ?? '');
    } catch {
      // Plain-text endpoints (ifconfig.me/ip, custom LAN echo) are valid too.
      ip = text.trim().split(/\s+/)[0] || '';
    }
    if (!response.ok || !ip) throw new Error(`HTTP ${response.status}`);
    return { ok: true, latencyMs: Date.now() - started, ip };
  } catch (error: any) {
    const message = String(error?.message || error);
    if (!applied) {
      // The test itself could not run (control-plane failure), so the member
      // must keep its previous alive state.
      return {
        ok: false,
        skipped: true,
        kind: 'control',
        controlPlane: true,
        latencyMs: Date.now() - started,
        error: message,
      };
    }
    // The proxy config was applied and the request still failed: a real
    // proxy/network failure that may mark the member dead.
    return {
      ok: false,
      kind: 'proxy',
      latencyMs: Date.now() - started,
      error: message,
    };
  } finally {
    if (previous) {
      await chrome.proxy.settings.set({ value: previous, scope: 'regular' }).catch(() => undefined);
    }
  }
}
