import {
  isPlainRuleTarget,
  isValidHeaderName,
  isValidRedirectPattern,
  LOCAL_HOSTS,
  TOOLKIT_RESOURCE_TYPES,
  type NetworkRuleProfile,
  type ToolkitHeaderOp,
  type UaGroup,
  type UaSettings,
} from 'chromabridge-shared';

/** Dynamic DNR rule id ranges owned by the web toolkit. */
export const NETWORK_RULE_ID_BASE = 100_000;
export const UA_RULE_ID_BASE = 110_000;
export const TOOLKIT_RULE_ID_END = 120_000;

const DEFAULT_RESOURCE_TYPES = [
  ...TOOLKIT_RESOURCE_TYPES,
] as chrome.declarativeNetRequest.ResourceType[];
const MAX_HEADER_VALUE = 8192;

/** Lower-cased names of the enabled, non-empty header ops in a list. */
function enabledHeaderNames(ops: ToolkitHeaderOp[]): Set<string> {
  const names = new Set<string>();
  for (const op of ops) {
    if (!op.enabled) continue;
    const name = op.name.trim().toLowerCase();
    if (name) names.add(name);
  }
  return names;
}

function cleanHeaderOps(ops: ToolkitHeaderOp[]): chrome.declarativeNetRequest.ModifyHeaderInfo[] {
  const seen = new Set<string>();
  const out: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [];
  for (const op of ops) {
    if (!op.enabled) continue;
    const name = op.name.trim();
    if (!name || !isValidHeaderName(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (op.operation === 'remove') {
      out.push({
        header: name,
        operation: 'remove',
      } as chrome.declarativeNetRequest.ModifyHeaderInfo);
      continue;
    }
    if (op.value.length > MAX_HEADER_VALUE) continue;
    out.push({
      header: name,
      operation: op.operation as chrome.declarativeNetRequest.HeaderOperation,
      value: op.value,
    });
  }
  return out;
}

function resourceTypesFor(
  profile: NetworkRuleProfile,
): chrome.declarativeNetRequest.ResourceType[] {
  if (!profile.resourceTypes.length) return DEFAULT_RESOURCE_TYPES;
  return profile.resourceTypes.filter((type) =>
    (TOOLKIT_RESOURCE_TYPES as readonly string[]).includes(type),
  ) as chrome.declarativeNetRequest.ResourceType[];
}

function excludedDomainsFor(profile: NetworkRuleProfile): string[] {
  const excluded = [...profile.excludeDomains];
  if (!profile.includeLocalhost) {
    for (const host of LOCAL_HOSTS) if (!excluded.includes(host)) excluded.push(host);
  }
  return excluded;
}

function conditionFor(profile: NetworkRuleProfile): chrome.declarativeNetRequest.RuleCondition {
  const condition: chrome.declarativeNetRequest.RuleCondition = {
    resourceTypes: resourceTypesFor(profile),
  };
  const urlFilter = profile.urlFilter.trim();
  if (urlFilter) condition.urlFilter = urlFilter;
  const excluded = excludedDomainsFor(profile);
  if (excluded.length) condition.excludedRequestDomains = excluded;
  return condition;
}

interface ProfileScope {
  /** No group selected means global scope. */
  selected: boolean;
  /** A selected group contains `*`, so the profile applies to every site. */
  global: boolean;
  conditions: chrome.declarativeNetRequest.RuleCondition[];
  /** Domains usable for redirect rule scoping (wildcards are reduced to their base domain). */
  domains: string[];
}

/** Resolve the profile's shared site groups into DNR conditions. */
function profileScope(profile: NetworkRuleProfile, groups: UaGroup[] = []): ProfileScope {
  if (!profile.groupIds.length) {
    return { selected: false, global: false, conditions: [conditionFor(profile)], domains: [] };
  }
  const selectedGroups = groups.filter(
    (group) => profile.groupIds.includes(group.id) && group.enabled,
  );
  const domains: string[] = [];
  const patterns: string[] = [];
  let global = false;
  for (const group of selectedGroups) {
    for (const target of group.targets) {
      if (target === '*') {
        global = true;
        continue;
      }
      if (target.includes('/')) continue; // CIDR cannot be expressed in DNR
      if (target.includes(':')) {
        // IPv6 host; keep it in the regex branch below.
        patterns.push(target);
        continue;
      }
      if (target.startsWith('*.')) {
        const domain = target.slice(2);
        if (domain && !domains.includes(domain)) domains.push(domain);
        continue;
      }
      if (isPlainRuleTarget(target)) {
        if (!domains.includes(target)) domains.push(target);
      } else if (!patterns.includes(target)) {
        patterns.push(target);
      }
    }
  }
  const conditions: chrome.declarativeNetRequest.RuleCondition[] = [];
  if (global) {
    conditions.push(conditionFor(profile));
  } else if (domains.length) {
    conditions.push({ ...conditionFor(profile), requestDomains: [...domains] });
  }
  if (patterns.length && !global) {
    const condition: chrome.declarativeNetRequest.RuleCondition = {
      resourceTypes: resourceTypesFor(profile),
      regexFilter: `^https?://(?:[^/]*@)?(?:${patterns.map(targetRegexSource).join('|')})(?::\\d+)?(?:/|$)`,
      isUrlFilterCaseSensitive: false,
    };
    const excluded = excludedDomainsFor(profile);
    if (excluded.length) condition.excludedRequestDomains = excluded;
    conditions.push(condition);
  }
  return { selected: true, global, conditions, domains };
}

/**
 * Turn one active profile into DNR dynamic rules. Header and redirect rules use
 * priority 100 so an explicit user profile wins over GM_webRequest session rules
 * (priority 2-3); localhost is excluded by default to protect the MCP bridge.
 */
export function buildProfileDnrRules(
  profile: NetworkRuleProfile,
  startId: number,
  options: { splitHeaders?: boolean; groups?: UaGroup[] } = {},
): chrome.declarativeNetRequest.Rule[] {
  if (!profile.enabled) return [];
  const scope = profileScope(profile, options.groups);
  if (scope.selected && !scope.conditions.length) return [];
  const rules: chrome.declarativeNetRequest.Rule[] = [];
  let nextId = startId;
  const request = cleanHeaderOps(profile.request);
  // When the profile sets User-Agent, also set matching client hints so the
  // wire fingerprint does not contradict the navigator override.
  const uaSet = profile.request.find(
    (op) =>
      op.enabled &&
      op.name.trim().toLowerCase() === 'user-agent' &&
      op.operation === 'set' &&
      op.value,
  );
  if (uaSet) {
    const claimed = enabledHeaderNames(profile.request);
    for (const op of uaHeaderOps(uaSet.value, claimed)) {
      if (op.header.toLowerCase() === 'user-agent') continue;
      request.push(op);
    }
  } else if (
    profile.request.some(
      (op) =>
        op.enabled && op.name.trim().toLowerCase() === 'user-agent' && op.operation === 'remove',
    )
  ) {
    const claimed = enabledHeaderNames(profile.request);
    for (const header of EXTENDED_CLIENT_HINTS) {
      if (!claimed.has(header))
        request.push({
          header,
          operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation,
        });
    }
  }
  const response = cleanHeaderOps(profile.response);
  const pushHeaderRules = (
    ops: chrome.declarativeNetRequest.ModifyHeaderInfo[],
    kind: 'request' | 'response',
  ) => {
    if (!ops.length) return;
    for (const condition of scope.conditions) {
      if (!options.splitHeaders) {
        rules.push({
          id: nextId++,
          priority: 100,
          action: {
            type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
            ...(kind === 'request' ? { requestHeaders: ops } : { responseHeaders: ops }),
          },
          condition,
        });
        continue;
      }
      // One bad op (e.g. append on a non-multi-value header) must not disable
      // the other header edits, so the fallback path emits one rule per op.
      for (const op of ops) {
        rules.push({
          id: nextId++,
          priority: 100,
          action: {
            type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
            ...(kind === 'request' ? { requestHeaders: [op] } : { responseHeaders: [op] }),
          },
          condition,
        });
      }
    }
  };
  pushHeaderRules(request, 'request');
  pushHeaderRules(response, 'response');
  const redirectExcludedDomains = excludedDomainsFor(profile);
  for (const redirect of profile.redirects) {
    if (!redirect.enabled || !isValidRedirectPattern(redirect.pattern)) continue;
    // A redirect rule already uses regexFilter for its own pattern, so the
    // shared site-group scope can only be expressed with plain requestDomains.
    if (scope.selected && !scope.global && !scope.domains.length) continue;
    rules.push({
      id: nextId++,
      priority: 100,
      action: {
        type: 'redirect' as chrome.declarativeNetRequest.RuleActionType,
        redirect: { regexSubstitution: redirect.replacement },
      },
      condition: {
        regexFilter: redirect.pattern,
        isUrlFilterCaseSensitive: false,
        resourceTypes: resourceTypesFor(profile),
        ...(scope.selected && !scope.global ? { requestDomains: scope.domains } : {}),
        ...(redirectExcludedDomains.length
          ? { excludedRequestDomains: redirectExcludedDomains }
          : {}),
      },
    });
  }
  return rules;
}

function uaClientHints(ua: string): Record<string, string> | null {
  const match = /Chrom(?:e|ium)\/(\d+)/i.exec(ua);
  if (!match) return null;
  const major = match[1];
  const platform = /Windows/i.test(ua)
    ? '"Windows"'
    : /Macintosh/i.test(ua)
      ? '"macOS"'
      : /Android/i.test(ua)
        ? '"Android"'
        : /iPhone|iPad/i.test(ua)
          ? '"iOS"'
          : '"Linux"';
  const mobile = /Mobile|Android|iPhone|iPad/i.test(ua) ? '?1' : '?0';
  return {
    'sec-ch-ua': `"Not_A Brand";v="99", "Chromium";v="${major}", "Google Chrome";v="${major}"`,
    'sec-ch-ua-mobile': mobile,
    'sec-ch-ua-platform': platform,
  };
}

const EXTENDED_CLIENT_HINTS = [
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-ch-ua-full-version-list',
  'sec-ch-ua-platform-version',
  'sec-ch-ua-arch',
  'sec-ch-ua-bitness',
  'sec-ch-ua-model',
  'sec-ch-ua-wow64',
];

function uaHeaderOps(
  ua: string,
  claimed: Set<string>,
): chrome.declarativeNetRequest.ModifyHeaderInfo[] {
  const ops: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [];
  const set = (header: string, value: string) => {
    if (claimed.has(header.toLowerCase())) return;
    ops.push({
      header,
      operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
      value,
    });
  };
  set('User-Agent', ua);
  const hints = uaClientHints(ua);
  if (hints) {
    for (const [header, value] of Object.entries(hints)) set(header, value);
    for (const header of EXTENDED_CLIENT_HINTS.slice(3)) {
      if (!claimed.has(header))
        ops.push({ header, operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation });
    }
  } else {
    for (const header of EXTENDED_CLIENT_HINTS) {
      if (!claimed.has(header))
        ops.push({ header, operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation });
    }
  }
  return ops;
}

/** Request headers claimed by the active network profile (UA must not override them). */
export function claimedHeaderNames(profile: NetworkRuleProfile | undefined): Set<string> {
  const claimed = new Set<string>();
  if (!profile || !profile.enabled) return claimed;
  // A group-scoped profile only overrides the wire header on selected hosts;
  // keeping the global UA rules lets other hosts keep their UA. Network rules
  // use priority 100, so the scoped header still wins where it applies.
  if (profile.groupIds.length) return claimed;
  for (const name of enabledHeaderNames(profile.request)) claimed.add(name);
  return claimed;
}

/** Persistent UA rules: a global fallback plus one rule set per enabled group. */
export function buildUaDnrRules(
  ua: UaSettings,
  claimed: Set<string>,
  startId: number,
): chrome.declarativeNetRequest.Rule[] {
  if (!ua.enabled) return [];
  const rules: chrome.declarativeNetRequest.Rule[] = [];
  let nextId = startId;
  const pushRule = (
    value: string,
    priority: number,
    condition: chrome.declarativeNetRequest.RuleCondition,
  ) => {
    if (!value || claimed.has('user-agent')) return;
    rules.push({
      id: nextId++,
      priority,
      action: {
        type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
        requestHeaders: uaHeaderOps(value, claimed),
      },
      // Loopback is excluded like the network profile path so the MCP bridge
      // and local tooling keep their native UA.
      condition: { ...condition, excludedRequestDomains: [...LOCAL_HOSTS] },
    });
  };

  if (ua.globalUa)
    pushRule(ua.globalUa, 5, { urlFilter: '*', resourceTypes: DEFAULT_RESOURCE_TYPES });

  ua.groups.forEach((group, index) => {
    if (!group.enabled || !group.targets.length) return;
    // An empty group UA inherits the global one, but still takes precedence
    // over later groups (first matching group wins).
    const value = group.ua || ua.globalUa;
    if (!value) return;
    // Earlier groups win; stay above the global rule (priority 5) but below
    // the network profile (priority 100) so explicit header edits still win.
    const priority = Math.max(20, 90 - index);
    const domains: string[] = [];
    const patterns: string[] = [];
    for (const target of group.targets) {
      if (target.includes('/')) continue; // CIDR cannot be expressed in DNR
      if (target.includes(':')) {
        patterns.push(target); // IPv6 must use the bracketed host regex.
      } else if (target.startsWith('*.')) {
        const domain = target.slice(2);
        if (domain && !domains.includes(domain)) domains.push(domain);
      } else if (isPlainRuleTarget(target) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(target)) {
        domains.push(target);
      } else {
        patterns.push(target);
      }
    }
    if (domains.length) {
      pushRule(value, priority, {
        requestDomains: domains,
        resourceTypes: DEFAULT_RESOURCE_TYPES,
      });
    }
    if (patterns.length) {
      const hosts = patterns.map(targetRegexSource).join('|');
      pushRule(value, priority, {
        regexFilter: `^https?://(?:[^/]*@)?(?:${hosts})(?::\\d+)?(?:/|$)`,
        isUrlFilterCaseSensitive: false,
        resourceTypes: DEFAULT_RESOURCE_TYPES,
      });
    }
  });
  return rules;
}

function targetRegexSource(target: string): string {
  if (target.includes(':') && !target.includes('*') && !target.includes('?')) {
    // IPv6 literals appear bracketed in URLs, e.g. http://[2001:db8::1]/.
    return `\\[${target.replace(/[.+^${}()|[\]\\]/g, '\\$&')}\\]`;
  }
  return target
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
}
