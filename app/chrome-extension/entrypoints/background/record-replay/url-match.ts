/**
 * url-match.ts — pure URL/domain matching helpers for V2 triggers and bindings.
 *
 * Security notes:
 * - Domain matching must be exact-host or dot-boundary; `includes()` lets
 *   `evil-example.com` satisfy `example.com`.
 * - URL matching compares origin + pathname (+ optional query prefix), not a raw
 *   string prefix; `https://example.com.evil.test` must not satisfy
 *   `https://example.com`.
 */

export interface UrlMatchRuleLike {
  kind: 'url' | 'domain' | 'path';
  value: string;
}

export function normalizeDomain(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');
}

export function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  const host = String(hostname || '').toLowerCase();
  const normalized = normalizeDomain(domain);
  if (!host || !normalized) return false;
  return host === normalized || host.endsWith(`.${normalized}`);
}

function normalizePathPrefix(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Match a URL against one rule.
 *
 * `url` rules require the same origin and a pathname prefix (plus a query
 * prefix when the rule carries a query), so credentials/hosts cannot be
 * smuggled in as a string prefix.
 */
export function matchesUrlRule(urlString: string, rule: UrlMatchRuleLike): boolean {
  try {
    const url = new URL(urlString);
    const rawValue = String(rule.value || '').trim();
    if (!rawValue) return false;

    if (rule.kind === 'domain') {
      return hostnameMatchesDomain(url.hostname, rawValue);
    }

    if (rule.kind === 'path') {
      const prefix = normalizePathPrefix(rawValue);
      return !!prefix && url.pathname.startsWith(prefix);
    }

    if (rule.kind === 'url') {
      let target: URL;
      try {
        target = new URL(rawValue);
      } catch {
        return false;
      }
      if (target.origin !== url.origin) return false;
      if (!url.pathname.startsWith(target.pathname)) return false;
      if (target.search && !url.search.startsWith(target.search)) return false;
      return true;
    }
  } catch {
    // Invalid URL or rule
  }
  return false;
}

export function matchesAnyUrlRule(urlString: string, rules: UrlMatchRuleLike[]): boolean {
  for (const rule of rules || []) {
    if (matchesUrlRule(urlString, rule)) return true;
  }
  return false;
}
