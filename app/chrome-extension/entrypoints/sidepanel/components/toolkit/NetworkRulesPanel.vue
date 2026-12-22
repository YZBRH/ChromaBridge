<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  isPlainRuleTarget,
  isValidRedirectPattern,
  makeHeaderOp,
  makeNetworkProfile,
  makeRedirectOp,
  TOOLKIT_RESOURCE_TYPES,
  type NetworkRuleProfile,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import { NETWORK_PRESETS, applyNetworkPreset } from '@/common/toolkit/http-presets';
import { handleRovingKeydown } from '@/common/toolkit/roving';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';
import NetworkInterceptPanel from './NetworkInterceptPanel.vue';
import SiteGroupsPanel from './SiteGroupsPanel.vue';
import UaPresetPicker from './UaPresetPicker.vue';
import WorkbenchPanel from './WorkbenchPanel.vue';
import { localizeToolkitDataLabel, localizeToolkitMessage, useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t } = useUiLocale();

const props = defineProps<{
  settings: WebToolkitSettings;
  status: ToolkitStatus | null;
  busy: boolean;
}>();
const emit = defineEmits<{
  (event: 'save', text?: string, kind?: 'ok' | 'warn' | 'blocked'): void;
}>();

type SubView = 'rules' | 'workbench' | 'presets' | 'intercept';
const SUBVIEW_KEY = 'cmp.toolkit.network.subview';
const savedSubview = localStorage.getItem(SUBVIEW_KEY);
const subview = ref<SubView>(
  savedSubview === 'workbench' || savedSubview === 'presets' || savedSubview === 'intercept'
    ? savedSubview
    : 'rules',
);
watch(subview, (value) => localStorage.setItem(SUBVIEW_KEY, value));
const notice = useLiveText();
const uaPickerOpen = ref(false);
const uaPickerOrigin = ref<'rules' | 'presets'>('rules');

const network = computed(() => props.settings.network);
const ua = computed(() => props.settings.ua);
const profile = computed<NetworkRuleProfile | undefined>(() =>
  network.value.profiles.find((item) => item.id === network.value.activeProfileId),
);
/** User-Agent is an ordinary request header; this row is the single source of truth. */
const uaHeader = computed(() =>
  profile.value?.request.find((op) => op.name.trim().toLowerCase() === 'user-agent'),
);
const sharedGroups = computed(() => props.settings.ua.groups);
const scopeIsGlobal = computed(() => !profile.value?.groupIds.length);
const selectedGroupTargets = computed(() => {
  const selected = profile.value?.groupIds ?? [];
  if (!selected.length) return [];
  return sharedGroups.value
    .filter((group) => selected.includes(group.id) && group.enabled)
    .flatMap((group) => group.targets);
});
const missingGroupIds = computed(() => {
  const selected = profile.value?.groupIds ?? [];
  return selected.filter((id) => !sharedGroups.value.some((group) => group.id === id));
});
const scopeHasTargets = computed(() => {
  const selected = profile.value?.groupIds ?? [];
  if (!selected.length) return true;
  // CIDR cannot be expressed in a DNR request-domain/regex condition.
  return selectedGroupTargets.value.some((target) => !target.includes('/'));
});
const scopeFilterNote = computed(() => {
  const current = profile.value;
  if (!current?.urlFilter.trim() || !current.groupIds.length) return '';
  const complex = selectedGroupTargets.value.filter(
    (target) =>
      target !== '*' &&
      (target.includes(':') ||
        (!target.startsWith('*.') &&
          !isPlainRuleTarget(target) &&
          !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(target))),
  );
  if (!complex.length) return '';
  const preview = complex.slice(0, 3).join(t('toolkitNetwork.common.listSeparator'));
  const suffix =
    complex.length > 3 ? t('toolkitNetwork.networkRules.moreItems', { count: complex.length }) : '';
  return t('toolkitNetwork.networkRules.scopeFilterNote', { preview, more: suffix });
});

const redirectScopeNote = computed(() => {
  const current = profile.value;
  if (!current || !current.redirects.some((rule) => rule.enabled)) return '';
  const notes: string[] = [];
  if (current.urlFilter.trim()) {
    notes.push(t('toolkitNetwork.networkRules.redirectScopeNoteUrl'));
  }
  if (current.groupIds.length) {
    const unsupported = selectedGroupTargets.value.filter(
      (target) =>
        target !== '*' &&
        (target.includes('/') ||
          target.includes(':') ||
          (!target.startsWith('*.') && !isPlainRuleTarget(target))),
    );
    if (unsupported.length) {
      const preview = unsupported.slice(0, 3).join(t('toolkitNetwork.common.listSeparator'));
      const suffix =
        unsupported.length > 3
          ? t('toolkitNetwork.networkRules.moreItems', { count: unsupported.length })
          : '';
      notes.push(
        t('toolkitNetwork.networkRules.redirectScopeNoteTargets', {
          preview,
          more: suffix,
        }),
      );
    }
  }
  return notes.join(' ');
});

function toggleGroupScope(id: string, checked: boolean): void {
  const current = profile.value;
  if (!current) return;
  const next = new Set(current.groupIds);
  if (checked) next.add(id);
  else next.delete(id);
  current.groupIds = Array.from(next);
}

function clearGroupScope(): void {
  if (profile.value) profile.value.groupIds = [];
}

function addProfile(): void {
  const next = makeNetworkProfile({
    name: t('toolkitNetwork.networkRules.newProfileName', {
      index: network.value.profiles.length + 1,
    }),
  });
  network.value.profiles.push(next);
  network.value.activeProfileId = next.id;
}

async function removeProfile(): Promise<void> {
  if (network.value.profiles.length <= 1 || !profile.value) return;
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.networkRules.deleteProfileConfirm', {
        name: profileLabel(profile.value.name),
      }),
      tone: 'danger',
    }))
  )
    return;
  const id = profile.value.id;
  network.value.profiles = network.value.profiles.filter((item) => item.id !== id);
  network.value.activeProfileId = network.value.profiles[0]?.id ?? null;
  emit('save', t('toolkitNetwork.networkRules.profileDeleted'));
}

function addHeader(bucket: 'request' | 'response'): void {
  profile.value?.[bucket].push(makeHeaderOp({ operation: 'set' }));
}

function addRedirect(): void {
  profile.value?.redirects.push(makeRedirectOp());
}

function toggleResourceType(type: string, checked: boolean): void {
  if (!profile.value) return;
  const set = new Set(profile.value.resourceTypes);
  if (checked) set.add(type);
  else set.delete(type);
  profile.value.resourceTypes = Array.from(set);
}

function editExcludeDomains(value: string): void {
  if (!profile.value) return;
  profile.value.excludeDomains = value
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const excludeDomainsText = computed(() => profile.value?.excludeDomains.join(', ') ?? '');

const invalidRedirects = computed(() =>
  (profile.value?.redirects ?? [])
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.enabled && !isValidRedirectPattern(rule.pattern)),
);

function save(): void {
  if (invalidRedirects.value.length) {
    const rows = invalidRedirects.value
      .map(({ index }) => index + 1)
      .join(t('toolkitNetwork.common.listSeparator'));
    emit('save', t('toolkitNetwork.networkRules.invalidRedirectsSave', { rows }), 'warn');
    return;
  }
  emit(
    'save',
    network.value.enabled || props.settings.ua.enabled
      ? t('toolkitNetwork.networkRules.settingsApplied')
      : t('toolkitNetwork.networkRules.settingsDisabled'),
  );
}

function openUaPicker(origin: 'rules' | 'presets'): void {
  uaPickerOrigin.value = origin;
  uaPickerOpen.value = true;
}

function applyUaPreset(preset: { label: string; ua: string }): void {
  const current = profile.value;
  if (!current || !preset.ua) return;
  const existing = current.request.find((op) => op.name.trim().toLowerCase() === 'user-agent');
  if (existing) {
    existing.enabled = true;
    existing.operation = 'set';
    existing.value = preset.ua;
  } else {
    current.request.unshift(
      makeHeaderOp({ name: 'User-Agent', value: preset.ua, operation: 'set' }),
    );
  }
  network.value.enabled = true;
  current.enabled = true;
  uaPickerOpen.value = false;
  // The presets page has no save button of its own; apply immediately like the
  // header presets. The rules page keeps it as a draft for review.
  if (uaPickerOrigin.value === 'presets') {
    notice.set('toolkitNetwork.networkRules.uaPresetNotice', { label: () => preset.label });
    emit('save', notice.value);
  }
}

function removeUaHeader(): void {
  const current = profile.value;
  if (!current) return;
  current.request = current.request.filter((op) => op.name.trim().toLowerCase() !== 'user-agent');
  if (subview.value === 'presets') {
    notice.set('toolkitNetwork.networkRules.uaHeaderRemoved');
    emit('save', notice.value);
  }
}

async function clearLegacyUa(): Promise<void> {
  if (!props.settings.ua.enabled) return;
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.networkRules.clearLegacyUaConfirm'),
      tone: 'danger',
    }))
  ) {
    return;
  }
  ua.value.enabled = false;
  ua.value.groups = [];
}

function applyPreset(presetId: string): void {
  const preset = NETWORK_PRESETS.find((item) => item.id === presetId);
  if (!preset || !profile.value) return;
  const result = applyNetworkPreset(profile.value, preset);
  network.value.enabled = true;
  if (result.added) {
    notice.set('toolkitNetwork.networkRules.presetAppliedWithAdded', {
      name: () => preset.name,
      added: result.added,
      skipped: () =>
        result.skipped
          ? t('toolkitNetwork.networkRules.presetSkippedSuffix', { skipped: result.skipped })
          : '',
    });
  } else {
    notice.set('toolkitNetwork.networkRules.presetAlreadyExists', { name: () => preset.name });
  }
  emit('save', notice.value);
}

function profileLabel(name: string | undefined): string {
  return localizeToolkitDataLabel(name || '', t);
}

function scopeGroupTitle(group: { name?: string; enabled: boolean }): string {
  const name = profileLabel(group.name) || t('toolkitNetwork.common.unnamedGroup');
  return group.enabled ? name : `${name} — ${t('toolkitNetwork.networkRules.groupDisabledTitle')}`;
}

const profileNameDisplay = computed({
  get: () => profileLabel(profile.value?.name),
  set: (value: string) => {
    if (profile.value) profile.value.name = value;
  },
});

function kindLabel(kind: string): string {
  if (kind === 'request') return t('toolkitNetwork.networkRules.kindRequest');
  if (kind === 'response') return t('toolkitNetwork.networkRules.kindResponse');
  if (kind === 'redirect') return t('toolkitNetwork.networkRules.kindRedirect');
  return t('toolkitNetwork.networkRules.kindBoth');
}
</script>

<template>
  <div class="tk-form">
    <div class="tk-seg tk-seg-wide" @keydown="handleRovingKeydown">
      <button
        :class="{ active: subview === 'rules' }"
        :aria-pressed="subview === 'rules'"
        @click="subview = 'rules'"
      >
        {{ t('toolkitNetwork.networkRules.tabRules') }}
      </button>
      <button
        :class="{ active: subview === 'workbench' }"
        :aria-pressed="subview === 'workbench'"
        @click="subview = 'workbench'"
      >
        {{ t('toolkitNetwork.networkRules.tabWorkbench') }}
      </button>
      <button
        :class="{ active: subview === 'presets' }"
        :aria-pressed="subview === 'presets'"
        @click="subview = 'presets'"
      >
        {{ t('toolkitNetwork.networkRules.tabPresets') }}
      </button>
      <button
        :class="{ active: subview === 'intercept' }"
        :aria-pressed="subview === 'intercept'"
        @click="subview = 'intercept'"
      >
        {{ t('toolkitNetwork.networkRules.tabIntercept') }}
      </button>
    </div>

    <template v-if="subview === 'rules'">
      <section class="tk-section">
        <div class="tk-row">
          <label class="tk-switch">
            <input v-model="network.enabled" type="checkbox" />
            {{ t('toolkitNetwork.networkRules.enableRules') }}
          </label>
          <span class="tk-hint">
            {{
              status?.network.errors.length
                ? t('toolkitNetwork.networkRules.ruleErrorsRejected', {
                    count: status.network.errors.length,
                  })
                : t('toolkitNetwork.networkRules.rulesDynamicHint')
            }}
          </span>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.networkRules.rulesPriorityHint') }}</p>
      </section>

      <section class="tk-section">
        <div class="tk-row">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.networkRules.profileLabel') }}</label>
            <select
              v-model="network.activeProfileId"
              :aria-label="t('toolkitNetwork.networkRules.profileLabel')"
            >
              <option v-for="item in network.profiles" :key="item.id" :value="item.id">
                {{ profileLabel(item.name) }}
              </option>
            </select>
          </div>
          <button class="tk-btn small" type="button" @click="addProfile">
            {{ t('toolkitNetwork.networkRules.newProfile') }}
          </button>
          <button
            class="tk-btn small danger"
            type="button"
            :disabled="network.profiles.length <= 1"
            @click="removeProfile"
          >
            {{ t('toolkitNetwork.common.delete') }}
          </button>
        </div>
        <template v-if="profile">
          <div class="tk-row">
            <div class="tk-field">
              <label>{{ t('toolkitNetwork.networkRules.profileNameLabel') }}</label>
              <input
                v-model.trim="profileNameDisplay"
                maxlength="80"
                :aria-label="t('toolkitNetwork.networkRules.profileNameAria')"
              />
            </div>
            <label class="tk-switch">
              <input v-model="profile.enabled" type="checkbox" />
              {{ t('toolkitNetwork.common.enable') }}
            </label>
          </div>
        </template>
      </section>

      <template v-if="profile">
        <section class="tk-section">
          <h3>{{ t('toolkitNetwork.networkRules.requestHeaders') }}</h3>
          <div class="tk-table">
            <div v-for="(op, index) in profile.request" :key="op.id" class="tk-table-row">
              <label class="tk-check">
                <input
                  v-model="op.enabled"
                  type="checkbox"
                  :aria-label="t('toolkitNetwork.networkRules.enableAria')"
                />
              </label>
              <input
                v-model.trim="op.name"
                placeholder="X-Header"
                :aria-label="t('toolkitNetwork.networkRules.nameAria')"
              />
              <input
                v-model="op.value"
                class="tk-value-input"
                :placeholder="t('toolkitNetwork.networkRules.valuePlaceholder')"
                :aria-label="t('toolkitNetwork.networkRules.valueAria')"
              />
              <select
                v-model="op.operation"
                :aria-label="t('toolkitNetwork.networkRules.operationAria')"
              >
                <option value="set">set</option>
                <option value="append">append</option>
                <option value="remove">remove</option>
              </select>
              <button
                class="tk-icon-btn"
                type="button"
                :aria-label="t('toolkitNetwork.networkRules.deleteRequestHeaderAria')"
                @click="profile.request.splice(index, 1)"
              >
                ×
              </button>
            </div>
          </div>
          <div class="tk-actions">
            <button class="tk-btn small" type="button" @click="addHeader('request')">
              {{ t('toolkitNetwork.networkRules.addRequestHeader') }}
            </button>
          </div>
          <div class="ua-inline">
            <div class="tk-row">
              <div class="tk-field">
                <label>User-Agent</label>
                <input
                  :value="uaHeader?.value || ''"
                  readonly
                  :placeholder="t('toolkitNetwork.networkRules.uaUnsetPlaceholder')"
                  :aria-label="t('toolkitNetwork.networkRules.uaHeaderAria')"
                />
              </div>
              <button class="tk-btn small" type="button" @click="openUaPicker('rules')">
                {{ t('toolkitNetwork.networkRules.chooseUaPreset') }}
              </button>
              <button
                v-if="uaHeader"
                class="tk-btn small danger"
                type="button"
                @click="removeUaHeader"
              >
                {{ t('toolkitNetwork.networkRules.remove') }}
              </button>
            </div>
            <label class="tk-switch">
              <input v-model="ua.patchNavigator" type="checkbox" />
              {{ t('toolkitNetwork.networkRules.patchNavigator') }}
            </label>
            <p class="tk-hint">{{ t('toolkitNetwork.networkRules.uaInlineHint') }}</p>
            <p v-if="settings.ua.enabled" class="tk-warn" role="alert">
              {{ t('toolkitNetwork.networkRules.legacyUaWarning') }}
              <button class="tk-btn small" type="button" @click="clearLegacyUa">
                {{ t('toolkitNetwork.networkRules.clearLegacyUa') }}
              </button>
            </p>
          </div>
        </section>

        <section class="tk-section">
          <h3>{{ t('toolkitNetwork.networkRules.responseHeaders') }}</h3>
          <div class="tk-table">
            <div v-for="(op, index) in profile.response" :key="op.id" class="tk-table-row">
              <label class="tk-check">
                <input
                  v-model="op.enabled"
                  type="checkbox"
                  :aria-label="t('toolkitNetwork.networkRules.enableAria')"
                />
              </label>
              <input
                v-model.trim="op.name"
                placeholder="X-Header"
                :aria-label="t('toolkitNetwork.networkRules.nameAria')"
              />
              <input
                v-model="op.value"
                class="tk-value-input"
                :placeholder="t('toolkitNetwork.networkRules.valuePlaceholder')"
                :aria-label="t('toolkitNetwork.networkRules.valueAria')"
              />
              <select
                v-model="op.operation"
                :aria-label="t('toolkitNetwork.networkRules.operationAria')"
              >
                <option value="set">set</option>
                <option value="append">append</option>
                <option value="remove">remove</option>
              </select>
              <button
                class="tk-icon-btn"
                type="button"
                :aria-label="t('toolkitNetwork.networkRules.deleteResponseHeaderAria')"
                @click="profile.response.splice(index, 1)"
              >
                ×
              </button>
            </div>
          </div>
          <div class="tk-actions">
            <button class="tk-btn small" type="button" @click="addHeader('response')">
              {{ t('toolkitNetwork.networkRules.addResponseHeader') }}
            </button>
          </div>
        </section>

        <section class="tk-section">
          <h3>{{ t('toolkitNetwork.networkRules.redirectsTitle') }}</h3>
          <div class="tk-table">
            <div
              v-for="(rule, index) in profile.redirects"
              :key="rule.id"
              class="tk-table-row redirect"
            >
              <label class="tk-check">
                <input
                  v-model="rule.enabled"
                  type="checkbox"
                  :aria-label="t('toolkitNetwork.networkRules.enableAria')"
                />
              </label>
              <input
                v-model="rule.pattern"
                placeholder="^https://old\\.test/(.*)"
                :aria-label="t('toolkitNetwork.networkRules.redirectPatternAria')"
              />
              <input
                v-model="rule.replacement"
                placeholder="https://new.test/\1"
                :aria-label="t('toolkitNetwork.networkRules.redirectTargetAria')"
              />
              <button
                class="tk-icon-btn"
                type="button"
                :aria-label="t('toolkitNetwork.networkRules.deleteRedirectAria')"
                @click="profile.redirects.splice(index, 1)"
              >
                ×
              </button>
            </div>
          </div>
          <div class="tk-actions">
            <button class="tk-btn small" type="button" @click="addRedirect">
              {{ t('toolkitNetwork.networkRules.addRedirect') }}
            </button>
          </div>
          <p v-if="invalidRedirects.length" class="tk-warn" role="alert">
            {{
              t('toolkitNetwork.networkRules.invalidRedirectsWarning', {
                rows: invalidRedirects
                  .map(({ index }) => index + 1)
                  .join(t('toolkitNetwork.common.listSeparator')),
              })
            }}
          </p>
          <p v-if="redirectScopeNote" class="tk-warn" role="alert">{{ redirectScopeNote }}</p>
        </section>

        <section class="tk-section">
          <h3>{{ t('toolkitNetwork.networkRules.scopeTitle') }}</h3>
          <div class="tk-stack">
            <div class="tk-field">
              <label>{{ t('toolkitNetwork.networkRules.applyToGroups') }}</label>
              <div class="tk-chips">
                <label
                  class="tk-chip scope-chip"
                  :title="t('toolkitNetwork.networkRules.allSitesDefault')"
                >
                  <input
                    :checked="scopeIsGlobal"
                    type="checkbox"
                    :aria-label="t('toolkitNetwork.networkRules.allSitesAria')"
                    @change="clearGroupScope"
                  />
                  {{ t('toolkitNetwork.networkRules.allSitesDefault') }}
                </label>
                <label
                  v-for="group in sharedGroups"
                  :key="group.id"
                  class="tk-chip scope-chip"
                  :class="{ dim: !group.enabled }"
                  :title="scopeGroupTitle(group)"
                >
                  <input
                    :checked="profile.groupIds.includes(group.id)"
                    type="checkbox"
                    @change="
                      toggleGroupScope(group.id, ($event.target as HTMLInputElement).checked)
                    "
                  />
                  {{ profileLabel(group.name) || t('toolkitNetwork.common.unnamedGroup') }}
                </label>
              </div>
              <p class="tk-hint">{{ t('toolkitNetwork.networkRules.scopeHint') }}</p>
              <p v-if="missingGroupIds.length" class="tk-warn" role="alert">
                {{
                  t('toolkitNetwork.networkRules.missingGroupsWarning', {
                    count: missingGroupIds.length,
                  })
                }}
              </p>
              <p v-if="!scopeHasTargets" class="tk-warn">
                {{ t('toolkitNetwork.networkRules.scopeNoTargets') }}
              </p>
              <p v-if="scopeFilterNote" class="tk-warn" role="alert">{{ scopeFilterNote }}</p>
            </div>
            <div class="tk-field">
              <label>{{ t('toolkitNetwork.networkRules.urlFilterLabel') }}</label>
              <input
                v-model.trim="profile.urlFilter"
                placeholder="||example.com^"
                :aria-label="t('toolkitNetwork.networkRules.urlFilterAria')"
              />
            </div>
            <div class="tk-field">
              <label>{{ t('toolkitNetwork.networkRules.excludeDomainsLabel') }}</label>
              <input
                :value="excludeDomainsText"
                :aria-label="t('toolkitNetwork.networkRules.excludeDomainsAria')"
                @change="editExcludeDomains(($event.target as HTMLInputElement).value)"
              />
            </div>
            <label class="tk-switch">
              <input v-model="profile.includeLocalhost" type="checkbox" />
              {{ t('toolkitNetwork.networkRules.includeLocalhost') }}
            </label>
            <div>
              <p class="tk-hint">{{ t('toolkitNetwork.networkRules.resourceTypesHint') }}</p>
              <div class="tk-chips">
                <label v-for="type in TOOLKIT_RESOURCE_TYPES" :key="type" class="tk-chip">
                  <input
                    :checked="profile.resourceTypes.includes(type)"
                    type="checkbox"
                    @change="toggleResourceType(type, ($event.target as HTMLInputElement).checked)"
                  />
                  {{ type }}
                </label>
              </div>
            </div>
          </div>
        </section>

        <div v-if="status?.network.errors.length" class="tk-warn">
          <div v-for="error in status.network.errors" :key="error">
            {{ localizeToolkitMessage(error, t) }}
          </div>
        </div>
      </template>

      <SiteGroupsPanel :settings="settings" />

      <div
        class="tk-savebar"
        role="region"
        :aria-label="t('toolkitNetwork.networkRules.savebarAria')"
      >
        <span class="tk-savebar-hint">{{ t('toolkitNetwork.networkRules.savebarHint') }}</span>
        <button class="tk-btn primary" type="button" :disabled="busy" @click="save">
          {{ busy ? t('toolkitNetwork.common.applying') : t('toolkitNetwork.common.saveAndApply') }}
        </button>
      </div>
    </template>

    <WorkbenchPanel v-else-if="subview === 'workbench'" />

    <template v-else-if="subview === 'presets'">
      <section class="tk-section">
        <div class="tk-row">
          <h3 style="margin: 0">User-Agent</h3>
          <span class="tk-hint">
            {{
              t('toolkitNetwork.networkRules.presetsWriteTo', {
                profile: profileLabel(profile?.name) || t('toolkitNetwork.common.currentProfile'),
              })
            }}
          </span>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.networkRules.presetsUaHint') }}</p>
        <div class="tk-row">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.networkRules.currentUaHeaderLabel') }}</label>
            <input
              :value="uaHeader?.value || ''"
              readonly
              :placeholder="t('toolkitNetwork.networkRules.uaUnsetPlaceholder')"
              :aria-label="t('toolkitNetwork.networkRules.currentUaHeaderAria')"
            />
          </div>
        </div>
        <div class="tk-actions" style="justify-content: flex-start">
          <button class="tk-btn small primary" type="button" @click="openUaPicker('presets')">
            {{ t('toolkitNetwork.networkRules.chooseUaPreset') }}
          </button>
          <button v-if="uaHeader" class="tk-btn small danger" type="button" @click="removeUaHeader">
            {{ t('toolkitNetwork.networkRules.removeUaHeader') }}
          </button>
          <button v-if="uaHeader" class="tk-btn small" type="button" @click="subview = 'rules'">
            {{ t('toolkitNetwork.networkRules.goToRules') }}
          </button>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.networkRules.presetsNavigatorHint') }}</p>
      </section>

      <section class="tk-section">
        <div class="tk-row">
          <h3 style="margin: 0">{{ t('toolkitNetwork.networkRules.commonPresets') }}</h3>
          <span class="tk-hint">
            {{
              t('toolkitNetwork.networkRules.presetsApplyTo', {
                profile: profileLabel(profile?.name) || t('toolkitNetwork.common.currentProfile'),
              })
            }}
          </span>
        </div>
        <p class="tk-hint">{{ t('toolkitNetwork.networkRules.presetsHint') }}</p>
      </section>

      <div class="preset-grid">
        <section v-for="preset in NETWORK_PRESETS" :key="preset.id" class="tk-section preset-card">
          <div class="preset-head">
            <div>
              <div class="preset-title">{{ preset.name }}</div>
              <div class="tk-hint">{{ preset.description }}</div>
            </div>
            <span class="tk-chip">{{ kindLabel(preset.kind) }}</span>
          </div>
          <div class="tk-actions" style="justify-content: flex-start; margin-top: 8px">
            <button class="tk-btn small primary" type="button" @click="applyPreset(preset.id)">
              {{ t('toolkitNetwork.networkRules.apply') }}
            </button>
          </div>
        </section>
      </div>
      <p v-if="notice" class="tk-hint">{{ notice }}</p>
    </template>

    <NetworkInterceptPanel v-else :status="status" />

    <UaPresetPicker
      :open="uaPickerOpen"
      :current-ua="uaHeader?.value || ''"
      :target-label="
        t('toolkitNetwork.networkRules.uaTargetLabel', {
          profile: profileLabel(profile?.name) || t('toolkitNetwork.common.currentProfile'),
        })
      "
      @select="applyUaPreset"
      @close="uaPickerOpen = false"
    />
  </div>
</template>

<style scoped>
.tk-chip.dim {
  opacity: 0.55;
}
.tk-chip.scope-chip {
  white-space: nowrap;
  max-width: 100%;
}
.tk-chip input {
  margin: 0 4px 0 0;
}
.preset-grid {
  display: grid;
  /* Single column in narrow side panels; two columns once each card keeps a
     readable inner width (>= 240px). */
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.preset-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  min-width: 0;
}
.preset-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px 10px;
  min-width: 0;
}
.preset-head > div:first-child {
  flex: 1 1 150px;
  min-width: 0;
}
.preset-head .tk-chip {
  flex: none;
  white-space: nowrap;
  align-self: flex-start;
  max-width: 100%;
}
.preset-title {
  font-size: 13px;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.preset-head .tk-hint,
.preset-card > .tk-hint {
  overflow-wrap: anywhere;
  line-height: 1.45;
}
.ua-inline {
  margin-top: 12px;
  padding-top: 12px;
  border-top: var(--ac-border-width, 1px) solid var(--ac-border, #2a2a2a);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* Give the UA header field the full row before the action buttons wrap. */
.ua-inline .tk-row > .tk-field {
  flex: 1 1 200px;
}
.ua-inline .tk-row > .tk-btn {
  flex: none;
}
</style>
