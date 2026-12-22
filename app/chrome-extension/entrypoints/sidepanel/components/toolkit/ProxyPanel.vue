<script setup lang="ts">
import { computed, getCurrentInstance, reactive, ref } from 'vue';
import {
  makeProxyChain,
  makeProxyChainHop,
  makeProxyProfile,
  makeProxyRule,
  normalizeProxyHost,
  normalizeRuleTarget,
  normalizeRuleTargets,
  type ProxyChain,
  type ProxyChainHop,
  type ProxyProfile,
  type ProxyRule,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import { handleRovingKeydown } from '@/common/toolkit/roving';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';
import {
  liveSegment,
  localizeToolkitDataLabel,
  localizeToolkitMessage,
  useLiveText,
  type LiveSegment,
} from './toolkit-messages';
const { t } = useUiLocale();
const PROFILE_RELAY_PREFIX = '__cmp_profile__:';
function profileNeedsRelay(profile: { type: string; username?: string }): boolean {
  return (
    (profile.type === 'socks4' || profile.type === 'socks5') && !!String(profile.username || '')
  );
}
function profileRelayId(id: string): string {
  return `${PROFILE_RELAY_PREFIX}${id}`;
}
function poolRelayId(poolId: string, memberId: string): string {
  return `__cmp_poolrelay__:${poolId}:${memberId}`;
}
import ProxyPoolPanel from './ProxyPoolPanel.vue';
import './toolkit-ui.css';

const props = defineProps<{
  settings: WebToolkitSettings;
  status: ToolkitStatus | null;
  busy: boolean;
}>();
const emit = defineEmits<{ (event: 'save', text?: string): void }>();
const instance = getCurrentInstance();
interface SaveOutcome {
  ok: boolean;
  error?: string;
}

type SubView = 'servers' | 'chains' | 'pool' | 'rules';
const subview = ref<SubView>('servers');
const testing = ref(false);
const testResult = useLiveText();
const proxyError = useLiveText();
const editingId = ref('');
const editingRuleId = ref('');
const editingChainId = ref('');

const proxy = computed(() => props.settings.proxy);
const editingProfile = computed(
  () => proxy.value.profiles.find((item) => item.id === editingId.value) ?? proxy.value.profiles[0],
);
const activeProfile = computed(() =>
  proxy.value.profiles.find((item) => item.id === proxy.value.activeProfileId),
);
const enabledRuleCount = computed(() => {
  // Rules after an enabled catch-all can never match.
  let count = 0;
  for (const rule of proxy.value.rules) {
    if (!rule.enabled || !rule.targets.length) continue;
    count += 1;
    if (rule.targets.includes('*')) break;
  }
  return count;
});
const hasCatchAllRule = computed(() =>
  proxy.value.rules.some((rule) => rule.enabled && rule.targets.includes('*')),
);
const statusText = computed(() => {
  if (!proxy.value.enabled) return t('toolkitNetwork.proxy.statusDisabledSystem');
  const pool = proxy.value.pools.find((item) => item.id === proxy.value.activePoolId);
  const primary = proxy.value.profiles.find((item) => item.id === proxy.value.activeProfileId);
  const suffix = pool ? t('toolkitNetwork.proxy.statusPoolSuffix', { name: label(pool.name) }) : '';
  if (enabledRuleCount.value) {
    return t('toolkitNetwork.proxy.statusRules', {
      count: enabledRuleCount.value,
      suffix,
    });
  }
  if (pool) return t('toolkitNetwork.proxy.statusPoolAll', { name: label(pool.name) });
  if (primary) return t('toolkitNetwork.proxy.statusDefaultAll', { name: label(primary.name) });
  return t('toolkitNetwork.proxy.statusNoRulesDirect');
});
/** Chrome reports proxy modes as English enum values; translate before display. */
const proxyModeLabel = computed(() => {
  const mode = props.status?.proxy.mode;
  if (!mode) return '';
  if (mode === 'system') return t('toolkitNetwork.proxy.modeSystem');
  if (mode === 'direct') return t('toolkitNetwork.proxy.modeDirect');
  if (mode === 'fixed_servers') return t('toolkitNetwork.proxy.modeFixed');
  if (mode === 'pac_script') return t('toolkitNetwork.proxy.modePac');
  if (mode === 'auto_detect') return t('toolkitNetwork.proxy.modeAutoDetect');
  return mode;
});
const targetText = reactive<Record<string, string>>({});

function label(name: string | undefined): string {
  return localizeToolkitDataLabel(name || '', t);
}

function profileMetaText(item: ProxyProfile): string {
  const auth = item.username ? ` · ${t('toolkitNetwork.common.auth')}` : '';
  return `${item.type.toUpperCase()} · ${item.host}:${item.port}${auth}`;
}

function ruleActionText(rule: ProxyRule): string {
  return rule.action === 'direct'
    ? t('toolkitNetwork.proxy.actionDirect')
    : t('toolkitNetwork.proxy.actionProxyChip', { server: ruleServerLabel(rule) });
}

function clip(text: string, max = 48): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Lines the user typed that cannot be normalized into a rule target. */
function invalidTargetInputs(rule: ProxyRule): string[] {
  const text = targetsText(rule);
  if (!text.trim()) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !normalizeRuleTarget(line, true));
}

function targetInputHint(rule: ProxyRule): string {
  const invalid = invalidTargetInputs(rule);
  if (!invalid.length) return '';
  const preview = invalid
    .slice(0, 3)
    .map((line) => t('toolkitNetwork.proxy.invalidTargetSample', { line: clip(line) }))
    .join(t('toolkitNetwork.common.listSeparator'));
  return t('toolkitNetwork.proxy.invalidTargets', {
    count: invalid.length,
    preview,
    more: invalid.length > 3 ? t('toolkitNetwork.common.etcSuffix') : '',
  });
}

/** Rules that can actually match: stop at the first enabled catch-all. */
function effectiveRules(): ProxyRule[] {
  const rules: ProxyRule[] = [];
  for (const rule of proxy.value.rules) {
    if (!rule.enabled || !rule.targets.length) continue;
    rules.push(rule);
    if (rule.targets.includes('*')) break;
  }
  return rules;
}

/**
 * Chains the browser can actually reach through an enabled action=proxy rule,
 * including chains nested inside another reachable chain.
 */
function reachableChainIds(): Set<string> {
  const ids = new Set<string>();
  const queue: string[] = [];
  const push = (id?: string | null): void => {
    if (!id || ids.has(id)) return;
    ids.add(id);
    queue.push(id);
  };
  for (const rule of effectiveRules()) {
    if (rule.action === 'proxy' && rule.targetKind === 'chain') push(rule.targetId);
  }
  while (queue.length) {
    const chain = proxy.value.chains.find((item) => item.id === queue.shift());
    if (!chain?.enabled) continue;
    for (const hop of chain.hops) {
      if (hop.source === 'chain') push(hop.targetId);
    }
  }
  return ids;
}

function chainIssue(chain: ProxyChain): string {
  if (chain.hops.length < 2) return t('toolkitNetwork.proxy.chainNeedsTwo');
  for (const hop of chain.hops) {
    const source = hop.source || 'server';
    if (!hop.targetId) return t('toolkitNetwork.proxy.chainNoTarget');
    if (source === 'server' && !proxy.value.profiles.some((item) => item.id === hop.targetId)) {
      return t('toolkitNetwork.proxy.chainServerMissing');
    }
    if (source === 'pool') {
      const pool = proxy.value.pools.find((item) => item.id === hop.targetId);
      if (!pool) return t('toolkitNetwork.proxy.chainPoolMissing');
      if (!pool.members.length) {
        return t('toolkitNetwork.proxy.chainPoolEmpty', {
          name: label(pool.name) || t('toolkitNetwork.common.unnamed'),
        });
      }
    }
    if (source === 'chain') {
      if (hop.targetId === chain.id) return t('toolkitNetwork.proxy.chainSelfRef');
      if (!proxy.value.chains.some((item) => item.id === hop.targetId)) {
        return t('toolkitNetwork.proxy.chainMissing');
      }
    }
  }
  return '';
}

function isBareIpv6(value: string): boolean {
  return value.includes(':') && /^[0-9a-f:]+$/i.test(value);
}

function profileHostError(profile: ProxyProfile): string {
  const raw = String(profile.host || '').trim();
  if (!raw) return t('toolkitNetwork.proxy.hostRequired');
  if (!normalizeProxyHost(raw) && !isBareIpv6(raw)) {
    return t('toolkitNetwork.proxy.hostInvalid');
  }
  return '';
}

/** Strip schemes/paths/userinfo the same way the backend normalizer does. */
function normalizeHostField(profile: ProxyProfile): void {
  const normalized = normalizeProxyHost(profile.host);
  if (normalized) {
    profile.host = normalized.includes(':') ? `[${normalized}]` : normalized;
  } else if (isBareIpv6(String(profile.host || '').trim())) {
    // Backend stores IPv6 without brackets; re-bracket it before the next save.
    profile.host = `[${String(profile.host).trim()}]`;
  }
}

const proxyWarnings = computed<string[]>(() => {
  const reachable = reachableChainIds();
  const warnings: string[] = [];
  for (const chain of proxy.value.chains) {
    if (!chain.enabled || reachable.has(chain.id)) continue;
    const issue = chainIssue(chain);
    if (!issue) continue;
    warnings.push(
      t('toolkitNetwork.proxy.chainWarning', {
        name: label(chain.name) || t('toolkitNetwork.common.unnamed'),
        issue,
      }),
    );
  }
  return warnings;
});

const rulesEmptyHint = computed(() => {
  const hasPool = proxy.value.pools.some((item) => item.id === proxy.value.activePoolId);
  const hasProfile = proxy.value.profiles.some((item) => item.id === proxy.value.activeProfileId);
  const detail = hasPool
    ? t('toolkitNetwork.proxy.rulesEmptyPool')
    : hasProfile
      ? t('toolkitNetwork.proxy.rulesEmptyProfile')
      : t('toolkitNetwork.proxy.rulesEmptyDirect');
  return `${t('toolkitNetwork.proxy.rulesEmptyPrefix')}${detail}${t('toolkitNetwork.proxy.rulesEmptySuffix')}`;
});

function addProfile(): void {
  const next = makeProxyProfile({
    name: t('toolkitNetwork.proxy.newServerName', { index: proxy.value.profiles.length + 1 }),
  });
  proxy.value.profiles.push(next);
  if (!proxy.value.activeProfileId) proxy.value.activeProfileId = next.id;
  editingId.value = next.id;
  proxyError.clear();
}

async function removeProfile(profile: ProxyProfile): Promise<void> {
  if (proxy.value.profiles.length <= 1) {
    proxyError.set('toolkitNetwork.proxy.keepOneServer');
    return;
  }
  const fallback = proxy.value.profiles.find((item) => item.id !== profile.id);
  const activeNote =
    proxy.value.activeProfileId === profile.id
      ? fallback
        ? t('toolkitNetwork.proxy.removeActiveWithFallback', { name: label(fallback.name) })
        : t('toolkitNetwork.proxy.removeActiveNoFallback')
      : '';
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.proxy.removeServerConfirm', {
        name: label(profile.name),
        activeNote,
      }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  proxy.value.profiles = proxy.value.profiles.filter((item) => item.id !== profile.id);
  if (proxy.value.activeProfileId === profile.id) {
    proxy.value.activeProfileId = proxy.value.profiles[0]?.id ?? null;
  }
  if (editingId.value === profile.id) editingId.value = proxy.value.profiles[0]?.id ?? '';
  proxyError.clear();
}

function setDefault(profile: ProxyProfile): void {
  proxy.value.activeProfileId = profile.id;
}

function addRule(): void {
  const rule = makeProxyRule({
    name: t('toolkitNetwork.proxy.newRuleName', { index: proxy.value.rules.length + 1 }),
    action: 'proxy',
    targetKind: proxy.value.activeProfileId ? 'server' : null,
    targetId: proxy.value.activeProfileId,
  });
  // Keep a catch-all default rule at the bottom so new specific rules can match.
  const defaultIndex = proxy.value.rules.findIndex((item) => item.targets.includes('*'));
  if (defaultIndex >= 0) proxy.value.rules.splice(defaultIndex, 0, rule);
  else proxy.value.rules.push(rule);
  targetText[rule.id] = '';
  editingRuleId.value = rule.id;
  proxy.value.enabled = true;
}

function addDefaultRule(): void {
  const rule = makeProxyRule({
    name: t('toolkitNetwork.common.defaultRuleName'),
    targets: ['*'],
    action: 'direct',
  });
  proxy.value.rules.push(rule);
  targetText[rule.id] = '*';
  editingRuleId.value = rule.id;
}

function ruleEgressBroken(rule: ProxyRule): boolean {
  if (rule.action !== 'proxy') return false;
  if (rule.targetKind === 'server') {
    const id = rule.targetId || rule.profileId;
    const profile = proxy.value.profiles.find((item) => item.id === id);
    if (!profile) return true;
    if (!profileNeedsRelay(profile)) return false;
    if (!proxy.value.enabled || props.settings.core.pauseAll) return false;
    const ready = props.status?.proxy?.chainRelayIds;
    return Array.isArray(ready) ? !ready.includes(profileRelayId(profile.id)) : false;
  }
  if (rule.targetKind === 'chain') {
    const chain = proxy.value.chains.find((item) => item.id === rule.targetId);
    if (!chain || !chain.enabled) return true;
    // When the proxy is off/paused, rules are simply inactive, not broken; the
    // relay ports are intentionally cleared in that state.
    if (!proxy.value.enabled || props.settings.core.pauseAll) return false;
    const ready = props.status?.proxy?.chainRelayIds;
    return Array.isArray(ready) ? !ready.includes(chain.id) : false;
  }
  if (rule.targetKind === 'pool') {
    const pool = proxy.value.pools.find((item) => item.id === rule.targetId);
    if (!pool) return true;
    const member = pool.members.find((item) => item.id === pool.activeMemberId) ?? pool.members[0];
    if (!member) return true;
    let needsRelay = false;
    try {
      const parsed = new URL(member.url);
      needsRelay = /^socks/i.test(parsed.protocol) && !!decodeURIComponent(parsed.username || '');
    } catch {
      return true;
    }
    if (!needsRelay) return false;
    if (!proxy.value.enabled || props.settings.core.pauseAll) return false;
    const ready = props.status?.proxy?.chainRelayIds;
    return Array.isArray(ready) ? !ready.includes(poolRelayId(pool.id, member.id)) : false;
  }
  const activePool = proxy.value.pools.find((item) => item.id === proxy.value.activePoolId);
  return !(activePool && activePool.members.length) && !proxy.value.activeProfileId;
}

function ruleTargetCountLabel(rule: ProxyRule): string {
  return rule.targets.includes('*')
    ? t('toolkitNetwork.proxy.targetAllSites')
    : t('toolkitNetwork.proxy.targetCount', { count: rule.targets.length });
}

function toggleRule(rule: ProxyRule): void {
  editingRuleId.value = editingRuleId.value === rule.id ? '' : rule.id;
}

function ruleEgressValue(rule: ProxyRule): string {
  return rule.targetKind && rule.targetId ? `${rule.targetKind}:${rule.targetId}` : '';
}

function setRuleEgress(rule: ProxyRule, value: string): void {
  if (!value) {
    rule.targetKind = null;
    rule.targetId = null;
    rule.profileId = null;
    return;
  }
  const separator = value.indexOf(':');
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (kind !== 'server' && kind !== 'chain' && kind !== 'pool') return;
  rule.targetKind = kind;
  rule.targetId = id;
  rule.profileId = kind === 'server' ? id : null;
}

function ruleServerLabel(rule: ProxyRule): string {
  if (rule.targetKind === 'server' && rule.targetId) {
    return (
      label(proxy.value.profiles.find((item) => item.id === rule.targetId)?.name) ||
      t('toolkitNetwork.proxy.serverDeleted')
    );
  }
  if (rule.targetKind === 'chain' && rule.targetId) {
    return (
      label(proxy.value.chains.find((item) => item.id === rule.targetId)?.name) ||
      t('toolkitNetwork.proxy.chainDeleted')
    );
  }
  if (rule.targetKind === 'pool' && rule.targetId) {
    return (
      label(proxy.value.pools.find((item) => item.id === rule.targetId)?.name) ||
      t('toolkitNetwork.proxy.poolDeleted')
    );
  }
  const pool = proxy.value.pools.find((item) => item.id === proxy.value.activePoolId);
  if (pool) return t('toolkitNetwork.proxy.defaultPoolServer', { name: label(pool.name) });
  return activeProfile.value
    ? t('toolkitNetwork.proxy.defaultProfileServer', { name: label(activeProfile.value.name) })
    : t('toolkitNetwork.proxy.defaultProxy');
}

function addChain(): void {
  const chain = makeProxyChain({
    name: t('toolkitNetwork.proxy.newChainName', { index: proxy.value.chains.length + 1 }),
  });
  proxy.value.chains.push(chain);
  editingChainId.value = chain.id;
  proxy.value.enabled = true;
}

async function removeChain(id: string): Promise<void> {
  const chain = proxy.value.chains.find((item) => item.id === id);
  if (!chain) return;
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.proxy.removeChainConfirm', { name: label(chain.name) }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  proxy.value.chains = proxy.value.chains.filter((item) => item.id !== id);
  if (editingChainId.value === id) editingChainId.value = '';
}

function toggleChain(id: string): void {
  editingChainId.value = editingChainId.value === id ? '' : id;
}

function addChainHop(chainId: string): void {
  const chain = proxy.value.chains.find((item) => item.id === chainId);
  if (!chain || chain.hops.length >= 10) return;
  const server = proxy.value.profiles[0];
  const pool = proxy.value.pools[0];
  const other = proxy.value.chains.find((item) => item.id !== chainId);
  if (server) {
    chain.hops.push(makeProxyChainHop({ source: 'server', targetId: server.id }));
  } else if (pool) {
    chain.hops.push(makeProxyChainHop({ source: 'pool', targetId: pool.id }));
  } else if (other) {
    chain.hops.push(makeProxyChainHop({ source: 'chain', targetId: other.id }));
  } else {
    chain.hops.push(makeProxyChainHop({ source: 'server', targetId: '' }));
  }
}

function hopTargetOptions(chainId: string, source: string): Array<{ id: string; label: string }> {
  if (source === 'server') {
    return proxy.value.profiles.map((profile) => ({
      id: profile.id,
      label: t('toolkitNetwork.proxy.hopServerOption', {
        name: label(profile.name) || t('toolkitNetwork.common.unnamed'),
        type: profile.type,
        host: profile.host,
        port: profile.port,
      }),
    }));
  }
  if (source === 'pool') {
    return proxy.value.pools.map((pool) => ({
      id: pool.id,
      label: t('toolkitNetwork.proxy.hopPoolOption', {
        name: label(pool.name) || t('toolkitNetwork.common.unnamed'),
        count: pool.members.length,
      }),
    }));
  }
  return proxy.value.chains
    .filter((item) => item.id !== chainId)
    .map((item) => ({
      id: item.id,
      label: label(item.name) || t('toolkitNetwork.common.unnamedChain'),
    }));
}

function setHopSource(chainId: string, hop: ProxyChainHop, source: string): void {
  hop.source = source === 'pool' || source === 'chain' ? source : 'server';
  hop.targetId = hopTargetOptions(chainId, hop.source)[0]?.id || '';
}

function chainHasCycle(scope: Set<string>): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (id: string): boolean => {
    if (!scope.has(id)) return false;
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const chain = proxy.value.chains.find((item) => item.id === id);
    if (chain?.enabled) {
      for (const hop of chain.hops) {
        if (hop.source === 'chain' && hop.targetId && walk(hop.targetId)) return true;
      }
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return proxy.value.chains.some((chain) => scope.has(chain.id) && walk(chain.id));
}

function removeChainHop(chainId: string, hopId: string): void {
  const chain = proxy.value.chains.find((item) => item.id === chainId);
  if (!chain) return;
  chain.hops = chain.hops.filter((hop) => hop.id !== hopId);
}

function moveChainHop(chainId: string, index: number, delta: number): void {
  const chain = proxy.value.chains.find((item) => item.id === chainId);
  if (!chain) return;
  const next = index + delta;
  if (next < 0 || next >= chain.hops.length) return;
  const [hop] = chain.hops.splice(index, 1);
  chain.hops.splice(next, 0, hop);
}

function removeRule(rule: ProxyRule): void {
  proxy.value.rules = proxy.value.rules.filter((item) => item.id !== rule.id);
  delete targetText[rule.id];
  if (editingRuleId.value === rule.id) editingRuleId.value = '';
}

function moveRule(rule: ProxyRule, delta: number): void {
  const index = proxy.value.rules.findIndex((item) => item.id === rule.id);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= proxy.value.rules.length) return;
  const [item] = proxy.value.rules.splice(index, 1);
  proxy.value.rules.splice(next, 0, item);
}

function targetsText(rule: ProxyRule): string {
  return targetText[rule.id] ?? rule.targets.join('\n');
}

function updateTargets(rule: ProxyRule, event: Event): void {
  const text = (event.target as HTMLTextAreaElement).value;
  targetText[rule.id] = text;
  rule.targets = normalizeRuleTargets(text.split(/\r?\n/), undefined, true);
}

async function testExit(): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  testResult.set('toolkitNetwork.common.testing');
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'tk_proxy_test' });
    const result = reply?.result;
    if (!result) throw new Error(reply?.error || t('toolkitNetwork.proxy.testFailed'));
    const route = () =>
      result.routeNote
        ? t('toolkitNetwork.proxy.exitRouteNote', {
            note: localizeToolkitMessage(result.routeNote, t),
          })
        : '';
    if (result.ok) {
      testResult.set('toolkitNetwork.proxy.exitIpResult', {
        ip: () => result.ip || t('toolkitNetwork.proxy.exitIpUnknown'),
        elapsed: result.elapsedMs ?? '?',
        route,
      });
    } else {
      testResult.set('toolkitNetwork.proxy.testFailureResult', {
        reason: result.error || result.status || (() => t('toolkitNetwork.common.unknownError')),
        route,
      });
    }
  } catch (error: any) {
    testResult.setRaw(error?.message || error);
  } finally {
    testing.value = false;
  }
}

function validate(): LiveSegment | null {
  if (proxy.value.enabled && !proxy.value.profiles.length) {
    return liveSegment('toolkitNetwork.proxy.addServerFirst');
  }
  for (const profile of proxy.value.profiles) {
    const hostError = profileHostError(profile);
    if (hostError) {
      return liveSegment('toolkitNetwork.proxy.serverHostError', {
        name: () => label(profile.name) || t('toolkitNetwork.common.unnamed'),
        error: () => profileHostError(profile),
      });
    }
    if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) {
      return liveSegment('toolkitNetwork.proxy.serverPortError', {
        name: () => label(profile.name) || t('toolkitNetwork.common.unnamed'),
      });
    }
  }

  // An enabled rule whose input parses to zero targets silently does nothing.
  // Block the save with the offending line instead of letting it fall through
  // to the default egress (which can look like "became direct").
  for (const rule of proxy.value.rules) {
    if (!rule.enabled || rule.targets.length) continue;
    const invalid = invalidTargetInputs(rule);
    if (invalid.length) {
      return liveSegment('toolkitNetwork.proxy.ruleInvalidTargets', {
        name: () => label(rule.name) || t('toolkitNetwork.common.unnamedRule'),
        count: invalid.length,
        sample: clip(invalid[0]),
      });
    }
    return liveSegment('toolkitNetwork.proxy.ruleNoTargets', {
      name: () => label(rule.name) || t('toolkitNetwork.common.unnamedRule'),
    });
  }

  // Only chains actually reachable from an enabled action=proxy rule may block
  // a save. Other broken chains are surfaced as warnings by proxyWarnings.
  const reachableChains = reachableChainIds();
  for (const chain of proxy.value.chains) {
    const reachable = reachableChains.has(chain.id);
    if (!chain.enabled) {
      if (reachable) {
        return liveSegment('toolkitNetwork.proxy.chainDisabledReachable', {
          name: () => label(chain.name) || t('toolkitNetwork.common.unnamed'),
        });
      }
      continue;
    }
    if (!reachable) continue;
    const issue = chainIssue(chain);
    if (issue) {
      return liveSegment('toolkitNetwork.proxy.chainIssueSentence', {
        name: () => label(chain.name) || t('toolkitNetwork.common.unnamed'),
        issue: () => chainIssue(chain),
      });
    }
  }
  if (chainHasCycle(reachableChains)) {
    return liveSegment('toolkitNetwork.proxy.chainCycle');
  }
  return null;
}

async function save(text?: string): Promise<SaveOutcome> {
  const messageText = text ?? t('toolkitNetwork.proxy.settingsApplied');
  const validation = validate();
  if (validation) {
    proxyError.set(validation.key, validation.params);
    return { ok: false, error: proxyError.value };
  }
  proxyError.clear();
  for (const profile of proxy.value.profiles) {
    profile.name = (profile.name || t('toolkitNetwork.proxy.unnamedServer')).slice(0, 80);
    const normalizedHost = normalizeProxyHost(profile.host);
    if (normalizedHost) {
      profile.host = normalizedHost.includes(':') ? `[${normalizedHost}]` : normalizedHost;
    } else if (isBareIpv6(String(profile.host || '').trim())) {
      profile.host = `[${String(profile.host).trim()}]`;
    }
  }
  for (const rule of proxy.value.rules) {
    rule.name = (rule.name || t('toolkitNetwork.common.unnamedRule')).slice(0, 80);
    rule.targets = normalizeRuleTargets(rule.targets, undefined, true);
  }

  // ToolkitView owns the actual save/apply call. Call its listener directly so
  // pool actions can wait for the result and revert optimistic mutations on a
  // failure instead of flashing success early.
  const upstream = instance?.vnode.props?.onSave as ((value?: string) => unknown) | undefined;
  if (typeof upstream === 'function') {
    try {
      const result = await upstream(messageText);
      return result === false
        ? { ok: false, error: t('toolkitNetwork.proxy.saveOrApplyFailed') }
        : { ok: true };
    } catch (error: any) {
      proxyError.setRaw(error?.message || error || t('toolkitNetwork.common.saveFailed'));
      return { ok: false, error: proxyError.value };
    }
  }
  emit('save', messageText);
  return { ok: true };
}
</script>

<template>
  <div class="tk-form">
    <div class="tk-seg tk-seg-wide" @keydown="handleRovingKeydown">
      <button
        :class="{ active: subview === 'servers' }"
        :aria-pressed="subview === 'servers'"
        @click="subview = 'servers'"
      >
        {{ t('toolkitNetwork.proxy.tabServers') }}
      </button>
      <button
        :class="{ active: subview === 'chains' }"
        :aria-pressed="subview === 'chains'"
        @click="subview = 'chains'"
      >
        {{ t('toolkitNetwork.proxy.tabChains') }}
      </button>
      <button
        :class="{ active: subview === 'pool' }"
        :aria-pressed="subview === 'pool'"
        @click="subview = 'pool'"
      >
        {{ t('toolkitNetwork.proxy.tabPool') }}
      </button>
      <button
        :class="{ active: subview === 'rules' }"
        :aria-pressed="subview === 'rules'"
        @click="subview = 'rules'"
      >
        {{ t('toolkitNetwork.proxy.tabRules') }}
      </button>
    </div>

    <section class="tk-section">
      <div class="tk-row">
        <label class="tk-switch">
          <input v-model="proxy.enabled" type="checkbox" />
          {{ t('toolkitNetwork.proxy.enableProxy') }}
        </label>
        <span class="tk-hint">
          {{ statusText }}
          <template v-if="status?.proxy.mode">
            {{ t('toolkitNetwork.proxy.actualMode', { mode: proxyModeLabel }) }}
          </template>
          <template v-if="proxy.enabled && activeProfile">
            {{
              t('toolkitNetwork.proxy.defaultProfileSuffix', { name: label(activeProfile.name) })
            }}
          </template>
        </span>
      </div>
      <p v-if="proxyError" class="tk-warn" role="alert">{{ proxyError }}</p>
      <p v-if="proxyWarnings.length" class="tk-warn" role="status">
        {{ proxyWarnings.join(t('toolkitNetwork.common.semicolonSeparator')) }}
      </p>
      <p v-if="status?.proxy.note" class="tk-warn">
        {{ localizeToolkitMessage(status.proxy.note, t) }}
      </p>
    </section>

    <template v-if="subview === 'servers'">
      <section class="tk-section">
        <div class="tk-row">
          <h3>{{ t('toolkitNetwork.proxy.serversTitle') }}</h3>
          <button class="tk-btn small" type="button" @click="addProfile">
            {{ t('toolkitNetwork.proxy.newServer') }}
          </button>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.proxy.serversHint') }}</p>

        <div class="proxy-server-list">
          <div
            v-for="item in proxy.profiles"
            :key="item.id"
            class="proxy-server"
            :class="{ active: editingProfile?.id === item.id }"
          >
            <label class="proxy-server-pick">
              <input
                type="radio"
                name="proxy-server-edit"
                :checked="editingProfile?.id === item.id"
                :aria-label="t('toolkitNetwork.proxy.editServerAria', { name: label(item.name) })"
                @change="editingId = item.id"
              />
              <span class="proxy-server-main">
                <span class="proxy-server-name" :title="label(item.name)">{{
                  label(item.name)
                }}</span>
                <span class="proxy-server-meta" :title="profileMetaText(item)">{{
                  profileMetaText(item)
                }}</span>
              </span>
            </label>
            <div class="proxy-server-actions">
              <span v-if="proxy.activeProfileId === item.id" class="tk-chip">{{
                t('toolkitNetwork.proxy.defaultBadge')
              }}</span>
              <button v-else class="tk-btn small ghost" type="button" @click="setDefault(item)">
                {{ t('toolkitNetwork.proxy.setDefault') }}
              </button>
              <button
                class="tk-btn small ghost danger-text"
                type="button"
                @click="removeProfile(item)"
              >
                {{ t('toolkitNetwork.common.delete') }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section v-if="editingProfile" class="tk-section">
        <div class="tk-row">
          <h3>{{ t('toolkitNetwork.proxy.editServer') }}</h3>
          <span class="tk-hint">{{ label(editingProfile.name) }}</span>
        </div>
        <div class="tk-inline">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxy.nameLabel') }}</label>
            <input
              :value="label(editingProfile.name)"
              maxlength="80"
              @change="
                editingProfile.name = ($event.target as HTMLInputElement).value.trim().slice(0, 80)
              "
              :aria-label="t('toolkitNetwork.proxy.nameAria')"
            />
          </div>
          <div class="tk-field" style="max-width: 110px">
            <label>{{ t('toolkitNetwork.proxy.typeLabel') }}</label>
            <select v-model="editingProfile.type" :aria-label="t('toolkitNetwork.proxy.typeAria')">
              <option value="http">HTTP</option>
              <option value="https">HTTPS</option>
              <option value="socks4">SOCKS4</option>
              <option value="socks5">SOCKS5</option>
            </select>
          </div>
        </div>
        <div class="tk-inline">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxy.hostLabel') }}</label>
            <input
              v-model.trim="editingProfile.host"
              placeholder="127.0.0.1"
              :aria-label="t('toolkitNetwork.proxy.hostAria')"
              @blur="normalizeHostField(editingProfile)"
            />
          </div>
          <div class="tk-field" style="max-width: 110px">
            <label>{{ t('toolkitNetwork.proxy.portLabel') }}</label>
            <input
              v-model.number="editingProfile.port"
              type="number"
              min="1"
              max="65535"
              :aria-label="t('toolkitNetwork.proxy.portAria')"
            />
          </div>
        </div>
        <p v-if="profileHostError(editingProfile)" class="tk-hint danger-text" role="alert">
          {{ profileHostError(editingProfile) }}
        </p>
        <div class="tk-inline">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxy.usernameLabel') }}</label>
            <input
              v-model="editingProfile.username"
              autocomplete="off"
              :aria-label="t('toolkitNetwork.proxy.usernameAria')"
            />
          </div>
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxy.passwordLabel') }}</label>
            <input
              v-model="editingProfile.password"
              type="password"
              autocomplete="off"
              :aria-label="t('toolkitNetwork.proxy.passwordAria')"
            />
          </div>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.proxy.passwordHint') }}</p>
        <div class="tk-actions">
          <button
            class="tk-btn primary"
            type="button"
            :disabled="busy"
            @click="save(t('toolkitNetwork.proxy.serverSaved'))"
          >
            {{
              busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply')
            }}
          </button>
        </div>
      </section>
    </template>

    <template v-else-if="subview === 'chains'">
      <section class="tk-section">
        <div class="tk-row">
          <div>
            <h3 style="margin: 0">{{ t('toolkitNetwork.proxy.chainsTitle') }}</h3>
            <span class="tk-hint">{{ t('toolkitNetwork.proxy.chainsHint') }}</span>
          </div>
          <button class="tk-btn small" type="button" @click="addChain">
            {{ t('toolkitNetwork.proxy.newChain') }}
          </button>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.proxy.chainsHelp') }}</p>
        <div v-if="!proxy.chains.length" class="tk-empty-inline">
          {{ t('toolkitNetwork.proxy.chainsEmpty') }}
        </div>
        <div v-else class="proxy-server-list">
          <article v-for="chain in proxy.chains" :key="chain.id" class="proxy-server-card">
            <header class="proxy-server-head">
              <label class="tk-switch">
                <input
                  v-model="chain.enabled"
                  type="checkbox"
                  :aria-label="t('toolkitNetwork.proxy.chainEnabledAria')"
                />
                {{ t('toolkitNetwork.common.enable') }}
              </label>
              <div class="proxy-rule-summary">
                <span class="proxy-rule-summary-name" :title="label(chain.name)">{{
                  label(chain.name)
                }}</span>
                <span class="proxy-rule-meta">
                  <span class="tk-chip">{{
                    t('toolkitNetwork.proxy.chainHopCount', { count: chain.hops.length })
                  }}</span>
                </span>
              </div>
              <button
                class="tk-btn small ghost"
                type="button"
                :aria-expanded="editingChainId === chain.id"
                @click="toggleChain(chain.id)"
              >
                {{
                  editingChainId === chain.id
                    ? t('toolkitNetwork.common.collapse')
                    : t('toolkitNetwork.common.edit')
                }}
              </button>
              <button class="tk-btn small danger" type="button" @click="removeChain(chain.id)">
                {{ t('toolkitNetwork.common.delete') }}
              </button>
            </header>
            <div v-if="editingChainId === chain.id" class="proxy-rule-editor">
              <div class="tk-field">
                <label>{{ t('toolkitNetwork.proxy.nameLabel') }}</label>
                <input
                  :value="label(chain.name)"
                  maxlength="80"
                  @change="
                    chain.name = ($event.target as HTMLInputElement).value.trim().slice(0, 80)
                  "
                  :aria-label="t('toolkitNetwork.proxy.chainNameAria')"
                />
              </div>
              <div v-if="chain.hops.length" class="chain-hops">
                <div v-for="(hop, index) in chain.hops" :key="hop.id" class="chain-hop">
                  <span class="chain-hop-index">{{ index + 1 }}</span>
                  <select
                    :value="hop.source || 'server'"
                    :aria-label="t('toolkitNetwork.proxy.hopSourceAria')"
                    @change="
                      setHopSource(chain.id, hop, ($event.target as HTMLSelectElement).value)
                    "
                  >
                    <option value="server">{{ t('toolkitNetwork.proxy.hopSourceServer') }}</option>
                    <option value="pool">{{ t('toolkitNetwork.proxy.hopSourcePool') }}</option>
                    <option value="chain">{{ t('toolkitNetwork.proxy.hopSourceChain') }}</option>
                  </select>
                  <select
                    v-model="hop.targetId"
                    :aria-label="t('toolkitNetwork.proxy.hopTargetAria')"
                  >
                    <option value="">{{
                      t('toolkitNetwork.proxy.hopChooseTarget', {
                        target:
                          hop.source === 'pool'
                            ? t('toolkitNetwork.proxy.hopTargetPool')
                            : hop.source === 'chain'
                              ? t('toolkitNetwork.proxy.hopTargetChain')
                              : t('toolkitNetwork.proxy.hopTargetServer'),
                      })
                    }}</option>
                    <option
                      v-for="option in hopTargetOptions(chain.id, hop.source || 'server')"
                      :key="option.id"
                      :value="option.id"
                    >
                      {{ option.label }}
                    </option>
                  </select>
                  <div class="chain-hop-actions">
                    <button
                      class="tk-icon-btn"
                      type="button"
                      :title="t('toolkitNetwork.common.moveUp')"
                      :aria-label="t('toolkitNetwork.proxy.moveHopUpAria')"
                      :disabled="index === 0"
                      @click="moveChainHop(chain.id, index, -1)"
                    >
                      ↑
                    </button>
                    <button
                      class="tk-icon-btn"
                      type="button"
                      :title="t('toolkitNetwork.common.moveDown')"
                      :aria-label="t('toolkitNetwork.proxy.moveHopDownAria')"
                      :disabled="index === chain.hops.length - 1"
                      @click="moveChainHop(chain.id, index, 1)"
                    >
                      ↓
                    </button>
                    <button
                      class="tk-icon-btn"
                      type="button"
                      :aria-label="t('toolkitNetwork.proxy.removeHopAria')"
                      @click="removeChainHop(chain.id, hop.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </div>
              <p v-else class="tk-hint">{{ t('toolkitNetwork.proxy.noHops') }}</p>
              <div class="tk-actions" style="justify-content: flex-start">
                <button
                  class="tk-btn small"
                  type="button"
                  :disabled="chain.hops.length >= 10"
                  @click="addChainHop(chain.id)"
                >
                  {{ t('toolkitNetwork.proxy.addHop') }}
                </button>
              </div>
              <p class="tk-hint">{{ t('toolkitNetwork.proxy.hopsHelp') }}</p>
            </div>
          </article>
        </div>
      </section>

      <div class="tk-actions">
        <button
          class="tk-btn primary"
          type="button"
          :disabled="busy"
          @click="save(t('toolkitNetwork.proxy.chainSaved'))"
        >
          {{ busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply') }}
        </button>
      </div>
    </template>

    <ProxyPoolPanel
      v-else-if="subview === 'pool'"
      :settings="settings"
      :busy="busy"
      :save-settings="save"
    />

    <template v-else>
      <section class="tk-section">
        <div class="tk-row">
          <div>
            <h3 style="margin: 0">{{ t('toolkitNetwork.proxy.rulesTitle') }}</h3>
            <span class="tk-hint">{{
              t('toolkitNetwork.proxy.rulesSummary', { count: enabledRuleCount })
            }}</span>
          </div>
          <div class="proxy-rule-actions">
            <button
              v-if="!hasCatchAllRule"
              class="tk-btn small ghost"
              type="button"
              @click="addDefaultRule"
            >
              {{ t('toolkitNetwork.proxy.addDefaultRule') }}
            </button>
            <button class="tk-btn small" type="button" @click="addRule">
              {{ t('toolkitNetwork.proxy.newRule') }}
            </button>
          </div>
        </div>

        <p class="tk-hint">{{ t('toolkitNetwork.proxy.rulesHelp') }}</p>

        <p v-if="!proxy.rules.length" class="tk-hint proxy-rule-empty-hint">
          {{ rulesEmptyHint }}
        </p>

        <div class="proxy-rule-list">
          <article
            v-for="(rule, index) in proxy.rules"
            :key="rule.id"
            class="proxy-rule"
            :class="{ off: !rule.enabled, editing: editingRuleId === rule.id }"
          >
            <header class="proxy-rule-head">
              <label
                class="tk-switch proxy-rule-switch"
                :title="
                  rule.enabled
                    ? t('toolkitNetwork.common.enabled')
                    : t('toolkitNetwork.common.disabled')
                "
              >
                <input
                  v-model="rule.enabled"
                  type="checkbox"
                  :aria-label="t('toolkitNetwork.proxy.enableRuleAria', { name: label(rule.name) })"
                />
              </label>
              <div class="proxy-rule-summary">
                <span class="proxy-rule-summary-name" :title="label(rule.name)">
                  {{ label(rule.name) || t('toolkitNetwork.common.unnamedRule') }}
                </span>
                <span class="proxy-rule-meta">
                  <span class="tk-chip" :title="ruleActionText(rule)">{{
                    ruleActionText(rule)
                  }}</span>
                  <span class="tk-chip" :title="ruleTargetCountLabel(rule)">{{
                    ruleTargetCountLabel(rule)
                  }}</span>
                  <span
                    v-if="ruleEgressBroken(rule)"
                    class="tk-chip tk-chip-bad"
                    :title="t('toolkitNetwork.proxy.brokenTitle')"
                    >{{ t('toolkitNetwork.proxy.egressBroken') }}</span
                  >
                </span>
              </div>
              <button
                class="tk-btn small ghost"
                type="button"
                :aria-expanded="editingRuleId === rule.id"
                @click="toggleRule(rule)"
              >
                {{
                  editingRuleId === rule.id
                    ? t('toolkitNetwork.common.collapse')
                    : t('toolkitNetwork.common.edit')
                }}
              </button>
            </header>

            <div v-if="editingRuleId === rule.id" class="proxy-rule-editor">
              <div class="tk-field">
                <label>{{ t('toolkitNetwork.proxy.ruleNameLabel') }}</label>
                <input
                  :value="label(rule.name)"
                  maxlength="80"
                  @change="
                    rule.name = ($event.target as HTMLInputElement).value.trim().slice(0, 80)
                  "
                  :placeholder="t('toolkitNetwork.proxy.ruleNamePlaceholder')"
                  :aria-label="t('toolkitNetwork.proxy.ruleNameAria')"
                />
              </div>
              <div class="proxy-rule-fields">
                <div class="tk-field">
                  <label>{{ t('toolkitNetwork.proxy.ruleActionLabel') }}</label>
                  <select
                    v-model="rule.action"
                    :aria-label="t('toolkitNetwork.proxy.ruleActionAria')"
                  >
                    <option value="proxy">{{ t('toolkitNetwork.proxy.actionProxy') }}</option>
                    <option value="direct">{{ t('toolkitNetwork.proxy.actionDirect') }}</option>
                  </select>
                </div>
                <div v-if="rule.action === 'proxy'" class="tk-field">
                  <label>{{ t('toolkitNetwork.proxy.ruleProxyLabel') }}</label>
                  <select
                    :value="ruleEgressValue(rule)"
                    :aria-label="t('toolkitNetwork.proxy.ruleProxyAria')"
                    @change="setRuleEgress(rule, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="">{{ t('toolkitNetwork.proxy.defaultProxyOption') }}</option>
                    <optgroup :label="t('toolkitNetwork.proxy.optgroupServers')">
                      <option
                        v-for="item in proxy.profiles"
                        :key="item.id"
                        :value="`server:${item.id}`"
                      >
                        {{ label(item.name) }}
                      </option>
                    </optgroup>
                    <optgroup
                      v-if="proxy.chains.length"
                      :label="t('toolkitNetwork.proxy.optgroupChains')"
                    >
                      <option
                        v-for="item in proxy.chains"
                        :key="item.id"
                        :value="`chain:${item.id}`"
                      >
                        {{ label(item.name)
                        }}{{ item.enabled ? '' : t('toolkitNetwork.proxy.chainDisabledSuffix') }}
                      </option>
                    </optgroup>
                    <optgroup
                      v-if="proxy.pools.length"
                      :label="t('toolkitNetwork.proxy.optgroupPools')"
                    >
                      <option v-for="item in proxy.pools" :key="item.id" :value="`pool:${item.id}`">
                        {{ label(item.name) }}
                      </option>
                    </optgroup>
                  </select>
                </div>
              </div>
              <div class="tk-field">
                <label>{{ t('toolkitNetwork.proxy.ruleTargetsLabel') }}</label>
                <textarea
                  class="proxy-rule-targets"
                  rows="5"
                  spellcheck="false"
                  :aria-label="t('toolkitNetwork.proxy.ruleTargetsAria')"
                  placeholder="example.com&#10;*.internal.corp&#10;10.0.0.0/8&#10;intranet.local:8080"
                  :value="targetsText(rule)"
                  @input="updateTargets(rule, $event)"
                ></textarea>
                <p class="tk-hint">{{ t('toolkitNetwork.proxy.ruleTargetsHint') }}</p>
                <p v-if="targetInputHint(rule)" class="tk-hint danger-text" role="alert">
                  {{ targetInputHint(rule) }}
                </p>
              </div>
              <div class="proxy-rule-tools">
                <button
                  class="tk-btn small ghost icon-btn"
                  type="button"
                  :title="t('toolkitNetwork.common.moveUpPriority')"
                  :aria-label="t('toolkitNetwork.proxy.moveRuleUpAria')"
                  :disabled="index === 0"
                  @click="moveRule(rule, -1)"
                >
                  ↑
                </button>
                <button
                  class="tk-btn small ghost icon-btn"
                  type="button"
                  :title="t('toolkitNetwork.common.moveDown')"
                  :aria-label="t('toolkitNetwork.proxy.moveRuleDownAria')"
                  :disabled="index === proxy.rules.length - 1"
                  @click="moveRule(rule, 1)"
                >
                  ↓
                </button>
                <button
                  class="tk-btn small ghost danger-text"
                  type="button"
                  @click="removeRule(rule)"
                >
                  {{ t('toolkitNetwork.common.delete') }}
                </button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <section class="tk-section">
        <div class="tk-field">
          <label>{{ t('toolkitNetwork.proxy.testUrlLabel') }}</label>
          <input
            v-model.trim="proxy.testUrl"
            placeholder="https://api.ipify.org?format=json"
            :aria-label="t('toolkitNetwork.proxy.testUrlAria')"
          />
        </div>
        <div class="tk-field" style="margin-top: 8px">
          <label>{{ t('toolkitNetwork.proxy.testTimeoutLabel') }}</label>
          <input
            v-model.number="proxy.testTimeoutMs"
            type="number"
            min="500"
            max="60000"
            step="500"
            :aria-label="t('toolkitNetwork.proxy.testTimeoutAria')"
          />
        </div>
        <div class="tk-actions" style="justify-content: flex-start; margin-top: 8px">
          <button class="tk-btn small" type="button" :disabled="testing" @click="testExit">
            {{
              testing ? t('toolkitNetwork.common.testing') : t('toolkitNetwork.proxy.testExitIp')
            }}
          </button>
          <span v-if="testResult" class="tk-hint" role="status">{{ testResult }}</span>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.proxy.testHint') }}</p>
      </section>

      <div class="tk-actions">
        <button
          class="tk-btn primary"
          type="button"
          :disabled="busy"
          @click="save(t('toolkitNetwork.proxy.configApplied'))"
        >
          {{ busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply') }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.chain-hops {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.chain-hop {
  display: grid;
  grid-template-columns: 20px 96px minmax(120px, 1fr) 84px;
  gap: 6px;
  align-items: center;
}
.chain-hop input,
.chain-hop select {
  min-width: 0;
}
.chain-hop-actions {
  display: flex;
  gap: 2px;
  justify-content: flex-end;
}
.chain-hop-index {
  font-family: var(--ac-font-mono, monospace);
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
  text-align: center;
}
@media (max-width: 420px) {
  .chain-hop {
    grid-template-columns: 20px 1fr 72px;
  }
  .chain-hop select:nth-of-type(2) {
    grid-column: 2 / 3;
  }
}

.proxy-server-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}
.proxy-server {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  min-width: 0;
}
.proxy-server.active {
  border-color: var(--ac-accent, #ac4d2f);
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
}
.proxy-server-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.proxy-server-pick input {
  flex: none;
  margin: 0;
}
.proxy-server-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}
.proxy-server-name {
  font-size: 12px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proxy-server-meta {
  font-size: 10.5px;
  color: var(--ac-text-muted, #5d574d);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proxy-server-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.proxy-rule-empty-hint {
  margin-top: 8px;
}
.proxy-rule-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.proxy-rule {
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 10px;
  background: var(--ac-surface-inset, #f4f1ea);
  min-width: 0;
}
.proxy-rule.off {
  opacity: 0.62;
}
.proxy-rule.editing {
  border-color: var(--ac-accent, #ac4d2f);
}
.proxy-rule-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.proxy-rule-head > .tk-btn {
  flex: none;
}
.proxy-rule-switch {
  flex: none;
}
.proxy-rule-summary {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.proxy-rule-summary-name {
  font-size: 12px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proxy-rule-meta {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  min-width: 0;
}
.proxy-rule-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--ac-border, #e2ddd2);
}
.proxy-rule-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.proxy-rule-fields .tk-field {
  flex: 1 1 120px;
}
.proxy-rule-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.icon-btn {
  min-width: 32px;
  padding-inline: 6px;
}
.proxy-rule .tk-field {
  margin-top: 0;
}
.proxy-rule-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-left: auto;
  min-width: 0;
  max-width: 100%;
}
.proxy-rule-actions .tk-btn {
  flex: none;
}
.proxy-rule-targets {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.55;
  min-height: 96px;
  resize: vertical;
}
.warn-text {
  color: var(--ac-warning, #85560f);
}
.tk-chip-bad {
  color: var(--ac-danger, #b23a35);
  border-color: var(--ac-danger-border, #e3b2ac);
}
.danger-text {
  color: var(--ac-danger, #b23a35);
}
</style>
