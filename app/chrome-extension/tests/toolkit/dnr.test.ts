import { describe, expect, it } from 'vitest';
import { makeNetworkProfile, makeHeaderOp, makeRedirectOp, makeUaGroup } from 'chromabridge-shared';
import {
  buildProfileDnrRules,
  buildUaDnrRules,
  claimedHeaderNames,
  NETWORK_RULE_ID_BASE,
  UA_RULE_ID_BASE,
} from '@/common/toolkit/network-rules';

function profile(overrides: Record<string, unknown> = {}) {
  return makeNetworkProfile({
    name: 'p',
    request: [makeHeaderOp({ name: 'X-Test', value: '1' })],
    response: [makeHeaderOp({ name: 'X-Resp', value: '2' })],
    redirects: [
      makeRedirectOp({ pattern: '^https://old.test/(.*)', replacement: 'https://new.test/\\1' }),
    ],
    ...overrides,
  });
}

describe('network rule builder', () => {
  it('builds request, response and redirect rules with reserved ids', () => {
    const rules = buildProfileDnrRules(profile(), NETWORK_RULE_ID_BASE);
    expect(rules).toHaveLength(3);
    expect(rules.map((rule) => rule.id)).toEqual([
      NETWORK_RULE_ID_BASE,
      NETWORK_RULE_ID_BASE + 1,
      NETWORK_RULE_ID_BASE + 2,
    ]);
    expect(rules.every((rule) => rule.priority === 100)).toBe(true);
    const actionTypes = rules.map((rule) => rule.action.type);
    expect(actionTypes).toEqual(['modifyHeaders', 'modifyHeaders', 'redirect']);
  });

  it('excludes loopback by default and includes it on request', () => {
    const rules = buildProfileDnrRules(profile(), NETWORK_RULE_ID_BASE);
    for (const rule of rules) {
      expect(rule.condition.excludedRequestDomains).toContain('localhost');
      expect(rule.condition.excludedRequestDomains).toContain('127.0.0.1');
    }
    const open = buildProfileDnrRules(profile({ includeLocalhost: true }), NETWORK_RULE_ID_BASE);
    expect(open[0].condition.excludedRequestDomains).toBeUndefined();
  });

  it('drops invalid header names, duplicates and invalid redirects', () => {
    const rules = buildProfileDnrRules(
      profile({
        request: [
          makeHeaderOp({ name: 'Bad Header', value: 'x' }),
          makeHeaderOp({ name: 'X-Dup', value: '1' }),
          makeHeaderOp({ name: 'x-dup', value: '2' }),
          makeHeaderOp({ name: 'X-Remove', value: '', operation: 'remove' }),
        ],
        response: [],
        redirects: [makeRedirectOp({ pattern: '[', replacement: 'x' })],
      }),
      NETWORK_RULE_ID_BASE,
    );
    expect(rules).toHaveLength(1);
    expect(rules[0].action.requestHeaders).toEqual([
      { header: 'X-Dup', operation: 'set', value: '1' },
      { header: 'X-Remove', operation: 'remove' },
    ]);
  });

  it('skips disabled profiles', () => {
    expect(buildProfileDnrRules(profile({ enabled: false }), NETWORK_RULE_ID_BASE)).toEqual([]);
  });

  it('splits header ops for the per-rule fallback', () => {
    const rules = buildProfileDnrRules(
      profile({
        request: [
          makeHeaderOp({ name: 'X-Req', value: 'yes' }),
          makeHeaderOp({ name: 'X-Bad', value: 'b', operation: 'append' }),
        ],
        response: [],
        redirects: [],
      }),
      NETWORK_RULE_ID_BASE,
      { splitHeaders: true },
    );
    expect(rules).toHaveLength(2);
    expect(rules.map((rule) => rule.action.requestHeaders?.length)).toEqual([1, 1]);
    expect(rules.map((rule) => rule.id)).toEqual([NETWORK_RULE_ID_BASE, NETWORK_RULE_ID_BASE + 1]);
    // A rejected append only drops its own rule; the valid set rule remains.
    expect(rules[0].action.requestHeaders?.[0]).toMatchObject({ header: 'X-Req' });
    expect(rules[1].action.requestHeaders?.[0]).toMatchObject({
      header: 'X-Bad',
      operation: 'append',
    });
  });
});

describe('network rules scoped by shared site groups', () => {
  it('applies globally when no site group is selected', () => {
    const rules = buildProfileDnrRules(
      profile({
        request: [makeHeaderOp({ name: 'X-Test', value: '1' })],
        response: [],
        redirects: [],
      }),
      NETWORK_RULE_ID_BASE,
    );
    expect(rules).toHaveLength(1);
    expect(rules[0].condition.requestDomains).toBeUndefined();
    expect(rules[0].condition.regexFilter).toBeUndefined();
  });

  it('reduces plain and wildcard domains into one scoped condition', () => {
    const rules = buildProfileDnrRules(
      profile({
        request: [makeHeaderOp({ name: 'X-Test', value: '1' })],
        response: [],
        redirects: [],
        groupIds: ['g1'],
      }),
      NETWORK_RULE_ID_BASE,
      {
        groups: [
          makeUaGroup({ id: 'g1', name: '公司', targets: ['a.test', '*.corp.test'], ua: '' }),
        ],
      },
    );
    expect(rules).toHaveLength(1);
    expect(rules[0].condition.requestDomains).toEqual(['a.test', 'corp.test']);
  });

  it('produces no header rules when the selected group is disabled or empty', () => {
    const base = profile({
      request: [makeHeaderOp({ name: 'X-Test', value: '1' })],
      groupIds: ['g1'],
    });
    expect(
      buildProfileDnrRules(base, NETWORK_RULE_ID_BASE, {
        groups: [makeUaGroup({ id: 'g1', name: 'off', targets: ['a.test'], enabled: false })],
      }),
    ).toEqual([]);
    expect(
      buildProfileDnrRules(base, NETWORK_RULE_ID_BASE, {
        groups: [makeUaGroup({ id: 'g1', name: 'empty', targets: [] })],
      }),
    ).toEqual([]);
  });

  it('scopes redirects by plain domains when a group is selected', () => {
    const rules = buildProfileDnrRules(profile({ groupIds: ['g1'] }), NETWORK_RULE_ID_BASE, {
      groups: [makeUaGroup({ id: 'g1', name: 'corp', targets: ['a.test'] })],
    });
    const redirect = rules.find((rule) => rule.action.type === 'redirect');
    expect(redirect?.condition.requestDomains).toEqual(['a.test']);
  });

  it('reduces wildcard/IP groups to redirect requestDomains', () => {
    const rules = buildProfileDnrRules(profile({ groupIds: ['g1'] }), NETWORK_RULE_ID_BASE, {
      groups: [makeUaGroup({ id: 'g1', name: 'corp', targets: ['*.corp.test', '10.1.2.3'] })],
    });
    const redirect = rules.find((rule) => rule.action.type === 'redirect');
    expect(redirect?.condition.requestDomains).toEqual(['corp.test', '10.1.2.3']);
  });

  it('matches IPv6 group targets with bracketed URL hosts', () => {
    const rules = buildProfileDnrRules(
      profile({ groupIds: ['g1'], request: [makeHeaderOp({ name: 'X-Test', value: '1' })] }),
      NETWORK_RULE_ID_BASE,
      { groups: [makeUaGroup({ id: 'g1', name: 'v6', targets: ['2001:db8::1'] })] },
    );
    expect(rules[0].condition.regexFilter).toContain('\\[2001:db8::1\\]');
  });

  it('treats a selected * group as global for redirects and keeps urlFilter on headers', () => {
    const rules = buildProfileDnrRules(
      profile({
        groupIds: ['g1'],
        urlFilter: '||api.test^',
        request: [makeHeaderOp({ name: 'X-Test', value: '1' })],
      }),
      NETWORK_RULE_ID_BASE,
      { groups: [makeUaGroup({ id: 'g1', name: 'all', targets: ['*'] })] },
    );
    const header = rules.find((rule) => rule.action.type === 'modifyHeaders');
    const redirect = rules.find((rule) => rule.action.type === 'redirect');
    expect(header?.condition.urlFilter).toBe('||api.test^');
    expect(redirect?.condition.requestDomains).toBeUndefined();
  });
});

describe('persistent UA rules', () => {
  const ua = {
    enabled: true,
    globalUa:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    groups: [],
    patchNavigator: true,
  };

  it('sets User-Agent and client hints', () => {
    const rules = buildUaDnrRules(ua, new Set(), UA_RULE_ID_BASE);
    expect(rules).toHaveLength(1);
    const headers = rules[0].action.requestHeaders || [];
    const names = headers.map((header) => header.header);
    expect(names).toContain('User-Agent');
    expect(names).toContain('sec-ch-ua');
    expect(names).toContain('sec-ch-ua-platform');
    expect(rules[0].priority).toBe(5);
    // Legacy UA DNR rules exclude loopback like the network profile path.
    expect(rules[0].condition.excludedRequestDomains).toEqual(['localhost', '127.0.0.1']);
  });

  it('only lets enabled header ops claim client-hint names', () => {
    const rules = buildProfileDnrRules(
      profile({
        request: [
          makeHeaderOp({
            name: 'User-Agent',
            value:
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          }),
          makeHeaderOp({ name: 'sec-ch-ua', value: 'stale', enabled: false }),
        ],
        response: [],
        redirects: [],
      }),
      NETWORK_RULE_ID_BASE,
    );
    const headers = rules[0].action.requestHeaders || [];
    // The disabled sec-ch-ua op must not suppress the generated hint.
    expect(headers.find((header) => header.header === 'sec-ch-ua')?.value).toContain('Chromium');
  });

  it('does not override a UA header claimed by the active network profile', () => {
    const claimed = claimedHeaderNames(
      profile({ request: [makeHeaderOp({ name: 'User-Agent', value: 'x' })] }),
    );
    expect(buildUaDnrRules(ua, claimed, UA_RULE_ID_BASE)).toEqual([]);
  });

  it('ignores headers claimed by a disabled network profile', () => {
    const disabled = profile({ request: [makeHeaderOp({ name: 'User-Agent', value: 'x' })] });
    disabled.enabled = false;
    expect(claimedHeaderNames(disabled).size).toBe(0);
    expect(buildUaDnrRules(ua, claimedHeaderNames(disabled), UA_RULE_ID_BASE)).toHaveLength(1);
  });

  it('emits group rules scoped to requestDomains', () => {
    const rules = buildUaDnrRules(
      {
        ...ua,
        globalUa: '',
        groups: [makeUaGroup({ name: 'a', targets: ['a.test'], ua: ua.globalUa })],
      },
      new Set(),
      UA_RULE_ID_BASE,
    );
    expect(rules).toHaveLength(1);
    expect(rules[0].condition.requestDomains).toEqual(['a.test']);
    expect(rules[0].priority).toBe(90);
  });

  it('uses a host regex for wildcard and IP group targets', () => {
    const rules = buildUaDnrRules(
      {
        ...ua,
        globalUa: '',
        groups: [
          makeUaGroup({
            name: 'w',
            targets: ['*.corp.test', '10.1.2.3', '2001:db8::1'],
            ua: ua.globalUa,
          }),
        ],
      },
      new Set(),
      UA_RULE_ID_BASE,
    );
    expect(rules).toHaveLength(2);
    const domainRule = rules.find((rule) => rule.condition.requestDomains);
    const patternRule = rules.find((rule) => rule.condition.regexFilter);
    expect(domainRule?.condition.requestDomains).toEqual(['corp.test']);
    expect(patternRule?.condition.regexFilter).toContain('10\\.1\\.2\\.3');
    expect(patternRule?.condition.regexFilter).toContain('\\[2001:db8::1\\]');
  });

  it('lets an earlier group inherit the global UA instead of yielding to a later group', () => {
    const rules = buildUaDnrRules(
      {
        ...ua,
        groups: [
          makeUaGroup({ name: 'inherit', targets: ['a.test'], ua: '' }),
          makeUaGroup({ name: 'later', targets: ['a.test'], ua: 'LaterUA/1.0' }),
        ],
      },
      new Set(),
      UA_RULE_ID_BASE,
    );
    expect(rules).toHaveLength(3);
    const inherited = rules.find((rule) => rule.priority === 90);
    expect(inherited?.condition.requestDomains).toEqual(['a.test']);
    expect(inherited?.action.requestHeaders?.[0]).toMatchObject({
      header: 'User-Agent',
      value: ua.globalUa,
    });
  });
});
