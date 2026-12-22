<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  makeProxyPool,
  makeProxyPoolMember,
  makeProxyRule,
  parseProxyUrl,
  type ProxyPool,
  type ProxyPoolMember,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';
import { localizeToolkitDataLabel, useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t } = useUiLocale();

const props = defineProps<{
  settings: WebToolkitSettings;
  busy: boolean;
  /** ProxyPanel's validated save/apply call; resolves after the backend save. */
  saveSettings?: (text: string) => Promise<SaveOutcome>;
}>();
const emit = defineEmits<{ (event: 'save', text?: string): void }>();

interface SaveOutcome {
  ok: boolean;
  error?: string;
}

const DEFAULT_TEST_BATCH = 25;
const FOFA_TEST_BATCH = 20;

const COUNTRIES = computed(() => [
  { value: 'ALL', label: t('toolkitNetwork.proxyPool.country.ALL') },
  { value: 'CN', label: t('toolkitNetwork.proxyPool.country.CN') },
  { value: 'US', label: t('toolkitNetwork.proxyPool.country.US') },
  { value: 'JP', label: t('toolkitNetwork.proxyPool.country.JP') },
  { value: 'KR', label: t('toolkitNetwork.proxyPool.country.KR') },
  { value: 'SG', label: t('toolkitNetwork.proxyPool.country.SG') },
  { value: 'HK', label: t('toolkitNetwork.proxyPool.country.HK') },
  { value: 'TW', label: t('toolkitNetwork.proxyPool.country.TW') },
  { value: 'DE', label: t('toolkitNetwork.proxyPool.country.DE') },
  { value: 'GB', label: t('toolkitNetwork.proxyPool.country.GB') },
  { value: 'NL', label: t('toolkitNetwork.proxyPool.country.NL') },
  { value: 'FR', label: t('toolkitNetwork.proxyPool.country.FR') },
  { value: 'IT', label: t('toolkitNetwork.proxyPool.country.IT') },
  { value: 'ES', label: t('toolkitNetwork.proxyPool.country.ES') },
  { value: 'SE', label: t('toolkitNetwork.proxyPool.country.SE') },
  { value: 'CH', label: t('toolkitNetwork.proxyPool.country.CH') },
  { value: 'AT', label: t('toolkitNetwork.proxyPool.country.AT') },
  { value: 'BE', label: t('toolkitNetwork.proxyPool.country.BE') },
  { value: 'DK', label: t('toolkitNetwork.proxyPool.country.DK') },
  { value: 'NO', label: t('toolkitNetwork.proxyPool.country.NO') },
  { value: 'FI', label: t('toolkitNetwork.proxyPool.country.FI') },
  { value: 'IE', label: t('toolkitNetwork.proxyPool.country.IE') },
  { value: 'PL', label: t('toolkitNetwork.proxyPool.country.PL') },
  { value: 'CZ', label: t('toolkitNetwork.proxyPool.country.CZ') },
  { value: 'PT', label: t('toolkitNetwork.proxyPool.country.PT') },
  { value: 'GR', label: t('toolkitNetwork.proxyPool.country.GR') },
  { value: 'RO', label: t('toolkitNetwork.proxyPool.country.RO') },
  { value: 'HU', label: t('toolkitNetwork.proxyPool.country.HU') },
  { value: 'BG', label: t('toolkitNetwork.proxyPool.country.BG') },
  { value: 'RU', label: t('toolkitNetwork.proxyPool.country.RU') },
  { value: 'UA', label: t('toolkitNetwork.proxyPool.country.UA') },
  { value: 'TR', label: t('toolkitNetwork.proxyPool.country.TR') },
  { value: 'IN', label: t('toolkitNetwork.proxyPool.country.IN') },
  { value: 'ID', label: t('toolkitNetwork.proxyPool.country.ID') },
  { value: 'TH', label: t('toolkitNetwork.proxyPool.country.TH') },
  { value: 'VN', label: t('toolkitNetwork.proxyPool.country.VN') },
  { value: 'MY', label: t('toolkitNetwork.proxyPool.country.MY') },
  { value: 'PH', label: t('toolkitNetwork.proxyPool.country.PH') },
  { value: 'PK', label: t('toolkitNetwork.proxyPool.country.PK') },
  { value: 'BD', label: t('toolkitNetwork.proxyPool.country.BD') },
  { value: 'AE', label: t('toolkitNetwork.proxyPool.country.AE') },
  { value: 'IL', label: t('toolkitNetwork.proxyPool.country.IL') },
  { value: 'SA', label: t('toolkitNetwork.proxyPool.country.SA') },
  { value: 'EG', label: t('toolkitNetwork.proxyPool.country.EG') },
  { value: 'ZA', label: t('toolkitNetwork.proxyPool.country.ZA') },
  { value: 'NG', label: t('toolkitNetwork.proxyPool.country.NG') },
  { value: 'BR', label: t('toolkitNetwork.proxyPool.country.BR') },
  { value: 'AR', label: t('toolkitNetwork.proxyPool.country.AR') },
  { value: 'CL', label: t('toolkitNetwork.proxyPool.country.CL') },
  { value: 'MX', label: t('toolkitNetwork.proxyPool.country.MX') },
  { value: 'CO', label: t('toolkitNetwork.proxyPool.country.CO') },
  { value: 'CA', label: t('toolkitNetwork.proxyPool.country.CA') },
  { value: 'AU', label: t('toolkitNetwork.proxyPool.country.AU') },
  { value: 'NZ', label: t('toolkitNetwork.proxyPool.country.NZ') },
]);

const proxy = computed(() => props.settings.proxy);
const selectedPoolId = ref(proxy.value.activePoolId || proxy.value.pools[0]?.id || '');
const joinUrl = ref('');
const notice = useLiveText();
const fofaBusy = ref(false);
const fofaMessage = useLiveText();
const testProgress = reactive({ done: 0, total: 0, running: false });
const fofaInput = reactive({
  key: '',
  country: 'ALL',
  query: '',
});

const selectedPool = computed<ProxyPool | undefined>(() =>
  proxy.value.pools.find((pool) => pool.id === selectedPoolId.value),
);
const activePool = computed(() =>
  proxy.value.pools.find((pool) => pool.id === proxy.value.activePoolId),
);
const stats = computed(() => {
  const members = selectedPool.value?.members ?? [];
  return {
    total: members.length,
    alive: members.filter((member) => member.alive === true).length,
    dead: members.filter((member) => member.alive === false).length,
  };
});
const activeMember = computed(() =>
  selectedPool.value?.members.find((member) => member.id === selectedPool.value?.activeMemberId),
);
const rotationText = computed(() => {
  const pool = selectedPool.value;
  if (!pool || pool.strategy === 'manual') return t('toolkitNetwork.proxyPool.rotationManual');
  if (pool.members.length < 2) return t('toolkitNetwork.proxyPool.rotationInsufficient');
  const nextAt = pool.lastRotateAt + pool.rotateSeconds * 1000;
  const seconds = Math.max(0, Math.round((nextAt - Date.now()) / 1000));
  return t('toolkitNetwork.proxyPool.rotationAuto', {
    seconds: pool.rotateSeconds,
    secondsLeft: seconds,
  });
});

function syncFofaInput(pool: ProxyPool | undefined): void {
  fofaInput.key = pool?.fofaKey ?? '';
  fofaInput.query = pool?.fofaQuery ?? '';
  fofaInput.country = pool?.fofaCountry || 'ALL';
}

function selectPool(pool: ProxyPool): void {
  selectedPoolId.value = pool.id;
  syncFofaInput(pool);
  notice.clear();
}

function addPool(): void {
  const pool = makeProxyPool({
    name: t('toolkitNetwork.proxyPool.newPoolName', { index: proxy.value.pools.length + 1 }),
  });
  proxy.value.pools.push(pool);
  selectedPoolId.value = pool.id;
  syncFofaInput(pool);
  notice.set('toolkitNetwork.proxyPool.created');
}

async function removePool(pool: ProxyPool): Promise<void> {
  const fallback = proxy.value.profiles.find((item) => item.id === proxy.value.activeProfileId);
  const activeNote =
    proxy.value.activePoolId === pool.id
      ? fallback
        ? t('toolkitNetwork.proxyPool.removeActiveFallback', { name: label(fallback.name) })
        : t('toolkitNetwork.proxyPool.removeActiveNoFallback')
      : '';
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.proxyPool.removeConfirm', {
        name: label(pool.name),
        activeNote,
      }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  proxy.value.pools = proxy.value.pools.filter((item) => item.id !== pool.id);
  if (proxy.value.activePoolId === pool.id) proxy.value.activePoolId = null;
  if (selectedPoolId.value === pool.id) {
    selectedPoolId.value = proxy.value.pools[0]?.id || '';
    syncFofaInput(proxy.value.pools[0]);
  }
}

function label(name: string | undefined): string {
  return localizeToolkitDataLabel(name || '', t);
}

/** Display-only label for the selected pool's name input. */
const selectedPoolNameDisplay = computed({
  get: () => label(selectedPool.value?.name),
  set: (value: string) => {
    if (selectedPool.value) selectedPool.value.name = value;
  },
});

function displayUrl(url: string): string {
  // Never show proxy credentials in the list or its tooltip.
  return url.replace(/\/\/([^:@/]+)(?::[^@/]*)?@/, '//$1:***@');
}

/**
 * Only a test that actually exercised the proxy path may mark a member dead.
 * Control-plane failures, skipped tests and malformed member URLs leave the
 * previous alive state untouched. Mirrors backend isRealProxyFailure().
 */
function isRealProxyFailure(result: any): boolean {
  if (!result || result.ok === true || result.skipped === true || result.controlPlane === true) {
    return false;
  }
  return result.kind === undefined || result.kind === 'proxy' || result.kind === 'network';
}

async function persist(text: string): Promise<SaveOutcome> {
  try {
    if (typeof props.saveSettings === 'function') return await props.saveSettings(text);
    emit('save', text);
    return { ok: true };
  } catch (error: any) {
    return {
      ok: false,
      error: String(error?.message || error || t('toolkitNetwork.common.saveFailed')),
    };
  }
}

function addMember(): void {
  const pool = selectedPool.value;
  if (!pool) return;
  const member = makeProxyPoolMember({ url: joinUrl.value });
  if (!parseProxyUrl(member.url)) {
    notice.set('toolkitNetwork.proxyPool.invalidProxyUrl');
    return;
  }
  if (pool.members.some((item) => item.url === member.url)) {
    notice.set('toolkitNetwork.proxyPool.alreadyInPool');
    return;
  }
  pool.members.push(member);
  if (!pool.activeMemberId) pool.activeMemberId = member.id;
  joinUrl.value = '';
  notice.set('toolkitNetwork.proxyPool.memberAdded', { url: displayUrl(member.url) });
}

async function removeMember(member: ProxyPoolMember): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  const activeNote =
    pool.activeMemberId === member.id
      ? `\n\n${t('toolkitNetwork.proxyPool.removeMemberActiveNote')}`
      : '';
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.proxyPool.removeMemberConfirm', {
        url: displayUrl(member.url),
        note: activeNote,
      }),
      tone: 'danger',
    }))
  )
    return;
  const previousMembers = pool.members;
  const previousActive = pool.activeMemberId;
  pool.members = pool.members.filter((item) => item.id !== member.id);
  if (pool.activeMemberId === member.id) {
    pool.activeMemberId = pool.members[0]?.id ?? null;
  }
  notice.set('toolkitNetwork.common.savingApplying');
  const saved = await persist(t('toolkitNetwork.proxyPool.memberRemoved'));
  if (!saved.ok) {
    pool.members = previousMembers;
    pool.activeMemberId = previousActive;
    notice.set('toolkitNetwork.proxyPool.removeMemberFailed', {
      error: saved.error || (() => t('toolkitNetwork.common.saveIncomplete')),
    });
    return;
  }
  notice.set('toolkitNetwork.proxyPool.memberRemovedNotice', {
    url: displayUrl(member.url),
  });
}

async function removeDeadMembers(): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  const dead = pool.members.filter((member) => member.alive === false);
  if (!dead.length) {
    notice.set('toolkitNetwork.proxyPool.noDeadMembers');
    return;
  }
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.proxyPool.deleteDeadConfirm', { count: dead.length }),
      tone: 'danger',
    }))
  )
    return;
  const previousMembers = pool.members;
  const previousActive = pool.activeMemberId;
  pool.members = pool.members.filter((member) => member.alive !== false);
  if (!pool.members.some((member) => member.id === pool.activeMemberId)) {
    pool.activeMemberId = pool.members[0]?.id ?? null;
  }
  notice.set('toolkitNetwork.common.savingApplying');
  const saved = await persist(t('toolkitNetwork.proxyPool.deadDeleted', { count: dead.length }));
  if (!saved.ok) {
    pool.members = previousMembers;
    pool.activeMemberId = previousActive;
    notice.set('toolkitNetwork.proxyPool.deleteDeadFailed', {
      error: saved.error || (() => t('toolkitNetwork.common.saveIncomplete')),
    });
    return;
  }
  notice.set('toolkitNetwork.proxyPool.deadDeleted', { count: dead.length });
}

async function applyMember(member: ProxyPoolMember): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  const previous = {
    activeMemberId: pool.activeMemberId,
    lastRotateAt: pool.lastRotateAt,
    activePoolId: proxy.value.activePoolId,
  };
  pool.activeMemberId = member.id;
  pool.lastRotateAt = Date.now();
  proxy.value.activePoolId = pool.id;
  // Selecting an egress is not the same as enabling the proxy: leave
  // proxy.enabled exactly as the user set it.
  notice.set('toolkitNetwork.common.savingApplying');
  const saved = await persist(t('toolkitNetwork.proxyPool.memberApplied'));
  if (!saved.ok) {
    pool.activeMemberId = previous.activeMemberId;
    pool.lastRotateAt = previous.lastRotateAt;
    proxy.value.activePoolId = previous.activePoolId;
    notice.set('toolkitNetwork.proxyPool.switchFailed', {
      error: saved.error || (() => t('toolkitNetwork.common.saveIncomplete')),
    });
    return;
  }
  if (proxy.value.enabled) {
    notice.set('toolkitNetwork.proxyPool.switchedTo', { url: displayUrl(member.url) });
  } else {
    notice.set('toolkitNetwork.proxyPool.selectedDisabled', { url: displayUrl(member.url) });
  }
}

async function setActivePool(pool: ProxyPool): Promise<void> {
  if (testProgress.running) return;
  const enabling = proxy.value.activePoolId !== pool.id;
  const previous = {
    activePoolId: proxy.value.activePoolId,
    lastRotateAt: pool.lastRotateAt,
    enabled: proxy.value.enabled,
  };
  let disabledProxyForSafety = false;
  if (enabling) {
    proxy.value.activePoolId = pool.id;
    pool.lastRotateAt = Date.now();
  } else {
    proxy.value.activePoolId = null;
    // With no effective rules the backend would fall back to the active
    // server profile, which is often the placeholder 127.0.0.1:8080. Turn the
    // proxy off instead of silently routing the whole browser there.
    const hasEffectiveRules = proxy.value.rules.some(
      (rule) => rule.enabled && rule.targets.length > 0,
    );
    if (!hasEffectiveRules && proxy.value.enabled) {
      proxy.value.enabled = false;
      disabledProxyForSafety = true;
    }
  }
  notice.set('toolkitNetwork.common.savingApplying');
  const saved = await persist(
    enabling
      ? t('toolkitNetwork.proxyPool.poolEnabledPersist', { name: label(pool.name) })
      : t('toolkitNetwork.proxyPool.poolDisabled'),
  );
  if (!saved.ok) {
    proxy.value.activePoolId = previous.activePoolId;
    pool.lastRotateAt = previous.lastRotateAt;
    proxy.value.enabled = previous.enabled;
    notice.set('toolkitNetwork.proxyPool.operationFailedRestored', {
      error: saved.error || (() => t('toolkitNetwork.common.saveIncomplete')),
    });
    return;
  }
  if (enabling) {
    if (proxy.value.enabled) {
      notice.set('toolkitNetwork.proxyPool.poolEnabled', { name: label(pool.name) });
    } else {
      notice.set('toolkitNetwork.proxyPool.poolDefaultSelected', { name: label(pool.name) });
    }
  } else if (disabledProxyForSafety) {
    notice.set('toolkitNetwork.proxyPool.poolDisabledSafety');
  } else {
    notice.set('toolkitNetwork.proxyPool.poolDisabled');
  }
}

async function usePoolForAll(): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  if (!pool.members.length) {
    notice.set('toolkitNetwork.proxyPool.addMembersFirst');
    return;
  }
  const previous = {
    activePoolId: proxy.value.activePoolId,
    enabled: proxy.value.enabled,
    lastRotateAt: pool.lastRotateAt,
    rules: proxy.value.rules.map((rule) => ({ ...rule, targets: [...rule.targets] })),
  };
  proxy.value.activePoolId = pool.id;
  proxy.value.enabled = true;
  pool.lastRotateAt = Date.now();
  let rule = proxy.value.rules.find((item) => item.targets.includes('*'));
  if (!rule) {
    rule = makeProxyRule({
      name: t('toolkitNetwork.common.defaultRuleName'),
      targets: ['*'],
      action: 'proxy',
    });
    proxy.value.rules.push(rule);
  }
  rule.enabled = true;
  rule.action = 'proxy';
  rule.targetKind = 'pool';
  rule.targetId = pool.id;
  rule.profileId = null;
  notice.set('toolkitNetwork.common.savingApplying');
  const saved = await persist(
    t('toolkitNetwork.proxyPool.allGlobalSwitched', { name: label(pool.name) }),
  );
  if (!saved.ok) {
    proxy.value.rules = previous.rules;
    proxy.value.activePoolId = previous.activePoolId;
    proxy.value.enabled = previous.enabled;
    pool.lastRotateAt = previous.lastRotateAt;
    notice.set('toolkitNetwork.proxyPool.switchFailed', {
      error: saved.error || (() => t('toolkitNetwork.common.saveIncomplete')),
    });
    return;
  }
  notice.set('toolkitNetwork.proxyPool.defaultRuleUsesPool', { name: label(pool.name) });
}

type TestOutcome = 'alive' | 'dead' | 'unchanged';

async function testMember(member: ProxyPoolMember): Promise<TestOutcome> {
  let reply: any;
  try {
    reply = await chrome.runtime.sendMessage({
      type: 'tk_proxy_pool_test',
      url: member.url,
    });
  } catch (error: any) {
    // Message/control-plane failure: not the member's fault, keep its state.
    notice.set('toolkitNetwork.proxyPool.controlFailed', {
      error: error?.message || String(error),
    });
    return 'unchanged';
  }
  if (!reply?.success) {
    // The extension could not run the test (bridge/scripting/API problem), so
    // the proxy itself was never exercised. Do not mark it dead.
    notice.set('toolkitNetwork.proxyPool.controlFailed', {
      error: reply?.error || (() => t('toolkitNetwork.common.unknownError')),
    });
    return 'unchanged';
  }
  const result = reply.result;
  if (!result) {
    notice.set('toolkitNetwork.proxyPool.emptyResult');
    return 'unchanged';
  }
  if (result.ok === true && result.skipped !== true && result.controlPlane !== true) {
    member.alive = true;
    member.latencyMs = Number(result.latencyMs) || 0;
    member.checkedAt = Date.now();
    notice.set('toolkitNetwork.proxyPool.memberAlive', {
      url: displayUrl(member.url),
      latency: member.latencyMs,
    });
    return 'alive';
  }
  if (isRealProxyFailure(result)) {
    member.alive = false;
    member.latencyMs = 0;
    member.checkedAt = Date.now();
    notice.set('toolkitNetwork.proxyPool.memberDead', {
      url: displayUrl(member.url),
      reason: result.error || result.kind || (() => t('toolkitNetwork.proxyPool.timeout')),
    });
    return 'dead';
  }
  // Skipped, control-plane or invalid URL: keep the previous alive state.
  notice.set('toolkitNetwork.proxyPool.memberUnchanged', {
    url: displayUrl(member.url),
    reason: result.error || (() => t('toolkitNetwork.proxyPool.cannotTest')),
  });
  return 'unchanged';
}

async function runTestBatch(
  members: ProxyPoolMember[],
): Promise<{ alive: number; dead: number; unchanged: number }> {
  const summary = { alive: 0, dead: 0, unchanged: 0 };
  testProgress.total = members.length;
  testProgress.done = 0;
  testProgress.running = true;
  try {
    for (const member of members) {
      let outcome: TestOutcome = 'unchanged';
      try {
        outcome = await testMember(member);
      } catch (error: any) {
        // One rejected member must not abort the whole batch, and a rejected
        // promise is not evidence that the proxy is dead.
        notice.set('toolkitNetwork.proxyPool.controlFailed', {
          error: error?.message || String(error),
        });
      }
      summary[outcome] += 1;
      testProgress.done += 1;
    }
  } finally {
    testProgress.running = false;
  }
  return summary;
}

async function testAll(scope: 'batch' | 'all' = 'batch'): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  const total = pool.members.length;
  if (!total) return;
  const limit = scope === 'all' ? total : Math.min(total, DEFAULT_TEST_BATCH);
  const scopeText =
    scope === 'all'
      ? t('toolkitNetwork.proxyPool.testAllScopeAll', { total })
      : `${t('toolkitNetwork.proxyPool.testAllScopeBatch', { limit })}${
          total > limit
            ? t('toolkitNetwork.proxyPool.testAllScopeBatchNote', {
                total,
                batch: DEFAULT_TEST_BATCH,
              })
            : ''
        }`;
  if (
    !(await confirmDialog({
      title: msg('common.confirmAction'),
      message: msg('toolkitNetwork.proxyPool.testAllConfirm', { scope: scopeText }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  const summary = await runTestBatch(pool.members.slice(0, limit));
  const saved = await persist(
    scope === 'all'
      ? t('toolkitNetwork.proxyPool.testAllDoneAll')
      : t('toolkitNetwork.proxyPool.testAllDoneBatch'),
  );
  const summaryText = t('toolkitNetwork.proxyPool.testSummary', {
    alive: summary.alive,
    dead: summary.dead,
    unchanged: summary.unchanged,
  });
  if (!saved.ok) {
    notice.set('toolkitNetwork.proxyPool.testSaveFailed', {
      summary: summaryText,
      error: saved.error || (() => t('toolkitNetwork.common.unknownError')),
    });
    return;
  }
  if (total > limit) {
    notice.set('toolkitNetwork.proxyPool.testBatchNotice', {
      limit,
      summary: summaryText,
      total,
    });
  } else {
    notice.set('toolkitNetwork.proxyPool.testDoneNotice', { summary: summaryText });
  }
}

async function testSingle(member: ProxyPoolMember): Promise<void> {
  if (testProgress.running) return;
  if (
    !(await confirmDialog({
      title: msg('common.confirmAction'),
      message: msg('toolkitNetwork.proxyPool.testSingleConfirm', {
        url: displayUrl(member.url),
      }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  testProgress.total = 1;
  testProgress.done = 0;
  testProgress.running = true;
  try {
    await testMember(member);
  } finally {
    testProgress.done = 1;
    testProgress.running = false;
  }
  const saved = await persist(t('toolkitNetwork.proxyPool.memberTestResultSaved'));
  if (!saved.ok) {
    notice.set('toolkitNetwork.proxyPool.memberTestSaveFailed', {
      error: saved.error || (() => t('toolkitNetwork.common.unknownError')),
    });
  }
}

async function fetchFofa(): Promise<void> {
  const pool = selectedPool.value;
  if (!pool || fofaBusy.value || testProgress.running) return;
  if (!fofaInput.key.trim()) {
    notice.set('toolkitNetwork.proxyPool.fofaKeyRequired');
    return;
  }
  if (
    !(await confirmDialog({
      title: msg('common.confirmAction'),
      message: msg('toolkitNetwork.proxyPool.fofaConfirm', { count: FOFA_TEST_BATCH }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  const before = new Set(pool.members.map((member) => member.url));
  const startPage = pool.fofaPage || 1;
  fofaBusy.value = true;
  fofaMessage.set('toolkitNetwork.proxyPool.fofaQuerying');
  try {
    const reply = await chrome.runtime.sendMessage({
      type: 'tk_proxy_pool_fetch',
      input: {
        key: fofaInput.key.trim(),
        query: fofaInput.query.trim(),
        country: fofaInput.country,
        page: pool.fofaPage || 1,
        pages: 5,
        exclude: pool.members.map((member) => member.url),
      },
    });
    if (!reply?.success)
      throw new Error(reply?.error || t('toolkitNetwork.proxyPool.fofaQueryFailed'));
    const result = reply.result as {
      query: string;
      members: Array<{ url: string }>;
      nextPage: number;
    };
    pool.fofaKey = fofaInput.key.trim();
    // Persist the base query; the country is stored separately, so changing it
    // replaces the country condition instead of stacking `&& country="…"`.
    pool.fofaQuery = fofaInput.query.trim();
    pool.fofaCountry = fofaInput.country;
    pool.fofaPage = result.nextPage || (pool.fofaPage || 1) + 3;
    let added = 0;
    for (const item of result.members) {
      if (pool.members.some((member) => member.url === item.url)) continue;
      pool.members.push(makeProxyPoolMember({ url: item.url }));
      added += 1;
    }
    const fresh = pool.members
      .filter((member) => !before.has(member.url))
      .slice(0, FOFA_TEST_BATCH);
    if (!added) {
      fofaMessage.set('toolkitNetwork.proxyPool.fofaAllExisting', {
        start: startPage,
        returned: result.members.length,
        next: pool.fofaPage,
      });
      const saved = await persist(t('toolkitNetwork.proxyPool.fofaCursorAdvanced'));
      if (!saved.ok) {
        fofaMessage.append('toolkitNetwork.proxyPool.fofaSaveFailedSuffix', {
          error: saved.error || (() => t('toolkitNetwork.common.unknownError')),
        });
      }
      return;
    }
    fofaMessage.set('toolkitNetwork.proxyPool.fofaProgress', {
      start: startPage,
      returned: result.members.length,
      added,
      next: pool.fofaPage,
      fresh: fresh.length,
    });
    const summary = await runTestBatch(fresh);
    fofaMessage.set('toolkitNetwork.proxyPool.fofaTestSummary', {
      added,
      fresh: fresh.length,
      alive: summary.alive,
      dead: summary.dead,
      unchanged: summary.unchanged,
    });
    const saved = await persist(t('toolkitNetwork.proxyPool.fofaPoolUpdated'));
    if (!saved.ok) {
      fofaMessage.append('toolkitNetwork.proxyPool.fofaSaveFailedSuffix', {
        error: saved.error || (() => t('toolkitNetwork.common.unknownError')),
      });
    }
  } catch (error: any) {
    fofaMessage.setRaw(error?.message || error);
  } finally {
    fofaBusy.value = false;
  }
}

function useFastest(): void {
  const pool = selectedPool.value;
  if (!pool || testProgress.running) return;
  const alive = pool.members
    .filter((member) => member.alive === true)
    .sort((left, right) => (left.latencyMs ?? 99999) - (right.latencyMs ?? 99999));
  if (!alive.length) {
    notice.set('toolkitNetwork.proxyPool.noAliveMembers');
    return;
  }
  void applyMember(alive[0]);
}

async function save(): Promise<void> {
  const pool = selectedPool.value;
  if (pool) {
    pool.fofaKey = fofaInput.key.trim();
    pool.fofaQuery = fofaInput.query.trim();
    pool.fofaCountry = fofaInput.country;
  }
  const saved = await persist(t('toolkitNetwork.proxyPool.settingsSaved'));
  if (saved.ok) {
    notice.set('toolkitNetwork.proxyPool.settingsSaved');
  } else {
    notice.set('toolkitNetwork.proxyPool.saveFailedWithReason', {
      error: saved.error || (() => t('toolkitNetwork.common.unknownError')),
    });
  }
}

// Initialize the FOFA form for a pool selected by default.
syncFofaInput(selectedPool.value);
</script>

<template>
  <div class="tk-form">
    <section class="tk-section">
      <div class="tk-row">
        <div>
          <h3 style="margin: 0">{{ t('toolkitNetwork.proxyPool.title') }}</h3>
          <span class="tk-hint">
            {{
              activePool
                ? t('toolkitNetwork.proxyPool.activePool', { name: label(activePool.name) })
                : t('toolkitNetwork.proxyPool.noActivePool')
            }}
          </span>
        </div>
        <button class="tk-btn small" type="button" @click="addPool">
          {{ t('toolkitNetwork.proxyPool.addPool') }}
        </button>
      </div>
      <div v-if="proxy.pools.length" class="pool-tabs">
        <button
          v-for="pool in proxy.pools"
          :key="pool.id"
          class="pool-tab"
          :class="{ active: pool.id === selectedPoolId, enabled: pool.id === proxy.activePoolId }"
          type="button"
          :title="label(pool.name)"
          @click="selectPool(pool)"
        >
          {{ label(pool.name) }}
          <span>{{ pool.members.length }}</span>
        </button>
      </div>
      <div v-else class="tk-empty-inline">{{ t('toolkitNetwork.proxyPool.empty') }}</div>
    </section>

    <p v-if="testProgress.running" class="tk-warn pool-test-warning" role="alert">
      {{
        t('toolkitNetwork.proxyPool.testingBanner', {
          done: testProgress.done,
          total: testProgress.total,
        })
      }}
    </p>

    <template v-if="selectedPool">
      <section class="tk-section">
        <div class="tk-row">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxyPool.nameLabel') }}</label>
            <input
              v-model.trim="selectedPoolNameDisplay"
              maxlength="80"
              :aria-label="t('toolkitNetwork.proxyPool.nameAria')"
            />
          </div>
          <button
            class="tk-btn small danger"
            type="button"
            :disabled="busy || testProgress.running"
            @click="removePool(selectedPool)"
          >
            {{ t('toolkitNetwork.common.delete') }}
          </button>
        </div>
        <div class="pool-grid">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxyPool.strategyLabel') }}</label>
            <select
              v-model="selectedPool.strategy"
              :aria-label="t('toolkitNetwork.proxyPool.strategyAria')"
            >
              <option value="manual">{{ t('toolkitNetwork.proxyPool.strategyManual') }}</option>
              <option value="round-robin">
                {{ t('toolkitNetwork.proxyPool.strategyRoundRobin') }}
              </option>
              <option value="random">{{ t('toolkitNetwork.proxyPool.strategyRandom') }}</option>
            </select>
          </div>
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxyPool.intervalLabel') }}</label>
            <select
              v-model.number="selectedPool.rotateSeconds"
              :aria-label="t('toolkitNetwork.proxyPool.intervalAria')"
            >
              <option :value="30">{{ t('toolkitNetwork.proxyPool.interval30s') }}</option>
              <option :value="60">{{ t('toolkitNetwork.proxyPool.interval1m') }}</option>
              <option :value="300">{{ t('toolkitNetwork.proxyPool.interval5m') }}</option>
              <option :value="900">{{ t('toolkitNetwork.proxyPool.interval15m') }}</option>
            </select>
          </div>
        </div>
        <p class="tk-hint">
          {{ t('toolkitNetwork.proxyPool.rotationHint', { rotation: rotationText }) }}
        </p>
        <div class="pool-actions">
          <button
            class="tk-btn small"
            :class="{ primary: proxy.activePoolId === selectedPool.id }"
            type="button"
            :disabled="busy || testProgress.running"
            @click="setActivePool(selectedPool)"
          >
            {{
              proxy.activePoolId === selectedPool.id
                ? t('toolkitNetwork.proxyPool.disablePool')
                : t('toolkitNetwork.proxyPool.enablePool')
            }}
          </button>
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="busy || testProgress.running"
            @click="usePoolForAll"
          >
            {{ t('toolkitNetwork.proxyPool.useForAll') }}
          </button>
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="busy || testProgress.running"
            @click="useFastest"
          >
            {{ t('toolkitNetwork.proxyPool.useFastest') }}
          </button>
        </div>
        <p v-if="activeMember" class="tk-hint">
          {{ t('toolkitNetwork.proxyPool.currentMember', { url: displayUrl(activeMember.url) }) }}
        </p>
        <p v-if="notice" class="tk-hint" role="status">{{ notice }}</p>
      </section>

      <section class="tk-section">
        <div class="tk-row">
          <div>
            <h3 style="margin: 0">{{ t('toolkitNetwork.proxyPool.membersTitle') }}</h3>
            <span class="tk-hint">
              {{
                t('toolkitNetwork.proxyPool.stats', {
                  total: stats.total,
                  alive: stats.alive,
                  dead: stats.dead,
                })
              }}
            </span>
          </div>
          <div class="pool-actions">
            <button
              class="tk-btn small ghost"
              type="button"
              :disabled="busy || testProgress.running || !stats.total"
              @click="testAll('batch')"
            >
              {{
                testProgress.running
                  ? t('toolkitNetwork.proxyPool.testAllRunning', {
                      done: testProgress.done,
                      total: testProgress.total,
                    })
                  : stats.total > DEFAULT_TEST_BATCH
                    ? t('toolkitNetwork.proxyPool.testFirst', { count: DEFAULT_TEST_BATCH })
                    : t('toolkitNetwork.proxyPool.testAll', { count: stats.total })
              }}
            </button>
            <button
              v-if="stats.total > DEFAULT_TEST_BATCH"
              class="tk-btn small ghost danger-text"
              type="button"
              :disabled="busy || testProgress.running"
              @click="testAll('all')"
            >
              {{ t('toolkitNetwork.proxyPool.continueAll', { count: stats.total }) }}
            </button>
            <button
              class="tk-btn small danger"
              type="button"
              :disabled="busy || testProgress.running || !stats.dead"
              @click="removeDeadMembers"
            >
              {{ t('toolkitNetwork.proxyPool.deleteDead', { count: stats.dead }) }}
            </button>
          </div>
        </div>
        <div class="pool-addrow">
          <input
            v-model.trim="joinUrl"
            :placeholder="t('toolkitNetwork.proxyPool.memberUrlPlaceholder')"
            :aria-label="t('toolkitNetwork.proxyPool.addMemberAria')"
            :disabled="busy || testProgress.running"
            @keyup.enter="addMember"
          />
          <button
            class="tk-btn small"
            type="button"
            :disabled="busy || testProgress.running"
            @click="addMember"
          >
            {{ t('toolkitNetwork.proxyPool.add') }}
          </button>
        </div>
        <div v-if="selectedPool.members.length" class="pool-list">
          <div
            v-for="member in selectedPool.members"
            :key="member.id"
            class="pool-row"
            :class="{ active: member.id === selectedPool.activeMemberId }"
          >
            <span class="pool-addr" :title="displayUrl(member.url)">{{
              displayUrl(member.url)
            }}</span>
            <span v-if="member.alive === true" class="pool-badge ok"
              >{{ member.latencyMs ?? '?' }}ms</span
            >
            <span v-else-if="member.alive === false" class="pool-badge bad">{{
              t('toolkitNetwork.proxyPool.badgeDead')
            }}</span>
            <span v-else class="pool-badge">{{ t('toolkitNetwork.proxyPool.badgeUntested') }}</span>
            <button
              class="tk-btn small ghost"
              type="button"
              :disabled="busy || testProgress.running"
              @click="testSingle(member)"
            >
              {{ t('toolkitNetwork.proxyPool.test') }}
            </button>
            <button
              class="tk-btn small ghost"
              type="button"
              :disabled="busy || testProgress.running"
              @click="applyMember(member)"
            >
              {{ t('toolkitNetwork.proxyPool.switch') }}
            </button>
            <button
              class="pool-del"
              type="button"
              :aria-label="t('toolkitNetwork.proxyPool.deleteMemberAria')"
              :disabled="busy || testProgress.running"
              @click="removeMember(member)"
            >
              ×
            </button>
          </div>
        </div>
        <div v-else class="tk-empty-inline">{{ t('toolkitNetwork.proxyPool.noMembers') }}</div>
      </section>

      <section class="tk-section">
        <div class="tk-row">
          <h3 style="margin: 0">{{ t('toolkitNetwork.proxyPool.fofaTitle') }}</h3>
          <span class="tk-hint">{{
            t('toolkitNetwork.proxyPool.fofaPaging', { page: selectedPool.fofaPage || 1 })
          }}</span>
        </div>
        <div class="tk-field" style="margin-top: 8px">
          <label>FOFA API Key</label>
          <input
            v-model.trim="fofaInput.key"
            type="password"
            autocomplete="off"
            placeholder="FOFA API Key"
            aria-label="FOFA API Key"
          />
        </div>
        <div class="pool-grid">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxyPool.countryLabel') }}</label>
            <select
              v-model="fofaInput.country"
              :aria-label="t('toolkitNetwork.proxyPool.countryAria')"
            >
              <option v-for="item in COUNTRIES" :key="item.value" :value="item.value">
                {{ item.label }}
              </option>
            </select>
          </div>
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.proxyPool.queryLabel') }}</label>
            <input
              v-model.trim="fofaInput.query"
              placeholder='protocol="socks5"'
              :aria-label="t('toolkitNetwork.proxyPool.queryAria')"
            />
          </div>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.proxyPool.fofaHint') }}</p>
        <div class="pool-actions">
          <button
            class="tk-btn small primary"
            type="button"
            :disabled="busy || fofaBusy || testProgress.running"
            @click="fetchFofa"
          >
            {{
              fofaBusy
                ? t('toolkitNetwork.proxyPool.fetching')
                : t('toolkitNetwork.proxyPool.fetchAndTest')
            }}
          </button>
        </div>
        <p v-if="fofaMessage" class="tk-hint" role="status">{{ fofaMessage }}</p>
      </section>
    </template>

    <div class="tk-actions">
      <button class="tk-btn primary" type="button" :disabled="busy" @click="save">
        {{ busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.pool-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.pool-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 5px 10px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-pill, 999px);
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 11.5px;
  cursor: pointer;
  min-height: 30px;
}
.pool-tab span {
  font-size: 10px;
  opacity: 0.75;
}
.pool-tab.active {
  border-color: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent, #ac4d2f);
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
}
.pool-tab.enabled::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ac-success, #1b7046);
}
.pool-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-top: 8px;
}
.pool-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.pool-test-warning {
  position: sticky;
  top: 0;
  z-index: 3;
  margin-top: 8px;
  border-color: var(--ac-warning-border, #e0c88f);
  /* Warning tints are translucent in dark mode; mix to an opaque surface so
     scrolled content never shows through the sticky bar or its corners. */
  background: color-mix(in srgb, var(--ac-warning) 13%, var(--ac-surface, #fffefb));
}
.danger-text {
  color: var(--ac-danger, #b23a35);
}
.pool-addrow {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.pool-addrow input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 11.5px;
}
.pool-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  max-height: 280px;
  overflow-y: auto;
}
.pool-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
  min-width: 0;
}
.pool-row.active {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
}
.pool-addr {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font:
    11px ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace;
}
.pool-badge {
  flex: none;
  padding: 0 6px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 10px;
  line-height: 1.7;
}
.pool-badge.ok {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.pool-badge.bad {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.pool-del {
  flex: none;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--ac-radius-xs, 4px);
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
.pool-del:hover {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
@media (max-width: 340px) {
  .pool-grid {
    grid-template-columns: 1fr;
  }
}
</style>
