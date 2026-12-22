<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import {
  makeUaGroup,
  normalizeRuleTarget,
  normalizeRuleTargets,
  type UaGroup,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';
import { localizeToolkitDataLabel } from './toolkit-messages';
import './toolkit-ui.css';

const { t } = useUiLocale();

function label(name: string | undefined): string {
  return localizeToolkitDataLabel(name || '', t);
}
const props = defineProps<{ settings: WebToolkitSettings }>();

const host = ref('');
const editingGroupId = ref('');
const targetText = reactive<Record<string, string>>({});
const invalidTargetLines = reactive<Record<string, string[]>>({});

const ua = computed(() => props.settings.ua);

async function detectHost(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = String(tab?.url || '');
  if (!/^https?:/i.test(url)) {
    host.value = '';
    return;
  }
  try {
    host.value = new URL(url).hostname.toLowerCase();
  } catch {
    host.value = '';
  }
}

function onTabUpdated(_tabId: number, changeInfo: chrome.tabs.TabChangeInfo): void {
  if (changeInfo.url || changeInfo.status === 'complete') void detectHost();
}

function onTabActivated(): void {
  void detectHost();
}

function targetsText(group: UaGroup): string {
  return targetText[group.id] ?? group.targets.join('\n');
}

function shortLine(line: string): string {
  return line.length > 24 ? `${line.slice(0, 24)}…` : line;
}

function invalidTargetHint(groupId: string): string {
  const invalid = invalidTargetLines[groupId] ?? [];
  if (!invalid.length) return '';
  const preview = invalid.slice(0, 3).map(shortLine).join(t('toolkitNetwork.common.listSeparator'));
  return t('toolkitNetwork.siteGroups.invalidIgnored', {
    count: invalid.length,
    preview,
    more: invalid.length > 3 ? t('toolkitNetwork.common.etcSuffix') : '',
  });
}

function updateTargets(group: UaGroup, event: Event): void {
  const text = (event.target as HTMLTextAreaElement).value;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  targetText[group.id] = text;
  group.targets = normalizeRuleTargets(lines);
  invalidTargetLines[group.id] = lines.filter((line) => !normalizeRuleTarget(line));
}

function addGroup(targets: string[] = []): void {
  const name =
    targets.length === 1
      ? targets[0]
      : t('toolkitNetwork.siteGroups.newGroupName', { index: ua.value.groups.length + 1 });
  const group = makeUaGroup({ name, targets });
  ua.value.groups.push(group);
  targetText[group.id] = group.targets.join('\n');
  invalidTargetLines[group.id] = [];
  editingGroupId.value = group.id;
}

function toggleGroup(group: UaGroup): void {
  editingGroupId.value = editingGroupId.value === group.id ? '' : group.id;
}

async function removeGroup(group: UaGroup): Promise<void> {
  const index = ua.value.groups.findIndex((item) => item.id === group.id);
  if (index < 0) return;
  const usedBy = props.settings.network.profiles.filter((profile) =>
    profile.groupIds.includes(group.id),
  );
  const referenceNote = usedBy.length
    ? t('toolkitNetwork.siteGroups.removeReferenceNote', { count: usedBy.length })
    : '';
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.siteGroups.removeConfirm', {
        name: label(group.name) || t('toolkitNetwork.common.unnamedGroup'),
        note: referenceNote,
      }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  ua.value.groups.splice(index, 1);
  delete targetText[group.id];
  delete invalidTargetLines[group.id];
  if (editingGroupId.value === group.id) editingGroupId.value = '';
}

function moveGroup(group: UaGroup, delta: number): void {
  const index = ua.value.groups.findIndex((item) => item.id === group.id);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= ua.value.groups.length) return;
  const [item] = ua.value.groups.splice(index, 1);
  ua.value.groups.splice(next, 0, item);
}

function groupPreview(group: UaGroup): string {
  const head = group.targets.slice(0, 3).join(t('toolkitNetwork.common.listSeparator'));
  const suffix =
    group.targets.length > 3
      ? t('toolkitNetwork.siteGroups.previewMore', { count: group.targets.length })
      : '';
  return head ? `${head}${suffix}` : t('toolkitNetwork.siteGroups.previewEmpty');
}

onMounted(() => {
  void detectHost();
  chrome.tabs.onActivated.addListener(onTabActivated);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
});

onUnmounted(() => {
  chrome.tabs.onActivated.removeListener(onTabActivated);
  chrome.tabs.onUpdated.removeListener(onTabUpdated);
});
</script>

<template>
  <section class="tk-section">
    <div class="tk-row">
      <div>
        <h3>{{ t('toolkitNetwork.siteGroups.title') }}</h3>
        <span class="tk-hint">{{
          t('toolkitNetwork.siteGroups.summary', { count: ua.groups.length })
        }}</span>
      </div>
      <div class="group-actions">
        <button v-if="host" class="tk-btn small ghost" type="button" @click="addGroup([host])">
          {{ t('toolkitNetwork.siteGroups.addCurrentSite') }}
        </button>
        <button class="tk-btn small" type="button" @click="addGroup()">
          {{ t('toolkitNetwork.siteGroups.addGroup') }}
        </button>
      </div>
    </div>

    <p class="tk-hint">{{ t('toolkitNetwork.siteGroups.hint') }}</p>

    <div v-if="!ua.groups.length" class="group-empty">
      {{ t('toolkitNetwork.siteGroups.empty') }}
    </div>

    <div v-else class="group-list">
      <article
        v-for="(group, index) in ua.groups"
        :key="group.id"
        class="group-card"
        :class="{ off: !group.enabled, editing: editingGroupId === group.id }"
      >
        <header class="group-head">
          <label
            class="tk-switch group-switch"
            :title="
              group.enabled
                ? t('toolkitNetwork.common.enabled')
                : t('toolkitNetwork.common.disabled')
            "
          >
            <input
              v-model="group.enabled"
              type="checkbox"
              :aria-label="
                t('toolkitNetwork.siteGroups.toggleGroupAria', { name: label(group.name) })
              "
            />
          </label>
          <div class="group-summary">
            <span class="group-name" :title="label(group.name)">{{
              label(group.name) || t('toolkitNetwork.common.unnamedGroup')
            }}</span>
            <span class="group-preview" :title="group.targets.join('\n')">
              {{ groupPreview(group) }}
            </span>
          </div>
          <span class="tk-chip">{{
            t('toolkitNetwork.siteGroups.targetCount', { count: group.targets.length })
          }}</span>
          <button
            class="tk-btn small ghost"
            type="button"
            :aria-expanded="editingGroupId === group.id"
            @click="toggleGroup(group)"
          >
            {{
              editingGroupId === group.id
                ? t('toolkitNetwork.common.collapse')
                : t('toolkitNetwork.common.edit')
            }}
          </button>
        </header>

        <div v-if="editingGroupId === group.id" class="group-editor">
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.siteGroups.nameLabel') }}</label>
            <input
              :value="label(group.name)"
              maxlength="80"
              :placeholder="t('toolkitNetwork.siteGroups.nameLabel')"
              :aria-label="t('toolkitNetwork.siteGroups.nameLabel')"
              @change="group.name = ($event.target as HTMLInputElement).value.trim().slice(0, 80)"
            />
          </div>
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.siteGroups.targetsLabel') }}</label>
            <textarea
              class="group-targets"
              rows="4"
              spellcheck="false"
              :aria-label="t('toolkitNetwork.siteGroups.targetsAria')"
              placeholder="example.com&#10;*.google.com&#10;203.0.113.7"
              :value="targetsText(group)"
              @input="updateTargets(group, $event)"
            ></textarea>
            <p v-if="targetsText(group).trim() && !group.targets.length" class="tk-hint warn-text">
              {{ t('toolkitNetwork.siteGroups.noValidTargets') }}
            </p>
            <p v-else-if="invalidTargetHint(group.id)" class="tk-hint warn-text">
              {{ invalidTargetHint(group.id) }}
            </p>
          </div>
          <div class="group-tools">
            <button
              class="tk-btn small ghost icon-btn"
              type="button"
              :title="t('toolkitNetwork.common.moveUpPriority')"
              :aria-label="t('toolkitNetwork.siteGroups.moveUpAria')"
              :disabled="index === 0"
              @click="moveGroup(group, -1)"
            >
              ↑
            </button>
            <button
              class="tk-btn small ghost icon-btn"
              type="button"
              :title="t('toolkitNetwork.common.moveDown')"
              :aria-label="t('toolkitNetwork.siteGroups.moveDownAria')"
              :disabled="index === ua.groups.length - 1"
              @click="moveGroup(group, 1)"
            >
              ↓
            </button>
            <button
              class="tk-btn small ghost danger-text"
              type="button"
              @click="removeGroup(group)"
            >
              {{ t('toolkitNetwork.common.delete') }}
            </button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.group-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-left: auto;
  min-width: 0;
  max-width: 100%;
}
.group-actions .tk-btn {
  flex: none;
}
.ua-switches {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-top: 8px;
}
.ua-default-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.ua-default-row .tk-field {
  flex: 1;
  min-width: 0;
}
.ua-default-row > .tk-btn {
  flex: none;
  margin-bottom: 1px;
}
.group-empty {
  margin-top: 10px;
  padding: 12px;
  border: 1px dashed var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  line-height: 1.6;
}
.group-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}
.group-card {
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 9px 10px;
  background: var(--ac-surface-inset, #f4f1ea);
  min-width: 0;
}
.group-card.off {
  opacity: 0.62;
}
.group-card.editing {
  border-color: var(--ac-accent, #ac4d2f);
}
.group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.group-switch {
  flex: none;
}
.group-summary {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.group-name {
  font-size: 12px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-preview {
  color: var(--ac-text-muted, #5d574d);
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 9px;
  padding-top: 9px;
  border-top: 1px dashed var(--ac-border, #e2ddd2);
}
.ua-edit-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.ua-edit-row .tk-field {
  flex: 1;
  min-width: 0;
}
.ua-edit-row > .tk-btn {
  flex: none;
  margin-bottom: 1px;
}
.group-targets {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.55;
  min-height: 84px;
  resize: vertical;
}
.group-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.icon-btn {
  min-width: 32px;
  padding-inline: 6px;
}
.warn-text {
  color: var(--ac-warning, #85560f);
  overflow-wrap: anywhere;
}
.danger-text {
  color: var(--ac-danger, #b23a35);
}
</style>
