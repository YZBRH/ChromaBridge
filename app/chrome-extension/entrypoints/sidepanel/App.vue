<template>
  <div class="h-full w-full relative agent-theme" :data-agent-theme="currentTheme">
    <!-- Sidepanel Navigator -->
    <SidepanelNavigator
      :activeTab="activeTab"
      :active-toolkit-view="toolkitView"
      @change="handleTabChange"
      @toolkit-view="handleToolkitView"
    />

    <!-- Workflows Tab -->
    <Transition name="view" appear>
      <div v-show="activeTab === 'workflows'" class="h-full" :inert="activeTab !== 'workflows'">
        <WorkflowsView
          :flows="filtered"
          :runs="runs"
          :triggers="triggers"
          :only-bound="onlyBound"
          :open-run-id="openRunId"
          :loading="workflowsLoading"
          :error="workflowsError"
          @refresh="handleWorkflowRefresh"
          @create="createFlow"
          @run="run"
          @edit="edit"
          @delete="remove"
          @export="exportFlow"
          @update:only-bound="onlyBound = $event"
          @toggle-run="toggleRun"
          @prune-runs="pruneRuns"
          @create-trigger="createTrigger"
          @edit-trigger="editTrigger"
          @remove-trigger="removeTrigger"
        />
      </div>
    </Transition>

    <!-- User Scripts Tab -->
    <Transition name="view">
      <div v-show="activeTab === 'userscripts'" class="h-full" :inert="activeTab !== 'userscripts'">
        <UserScriptsView />
      </div>
    </Transition>

    <!-- Web Toolkit Tab -->
    <Transition name="view">
      <div v-show="activeTab === 'toolkit'" class="h-full" :inert="activeTab !== 'toolkit'">
        <ToolkitView :requested-view="toolkitView" />
      </div>
    </Transition>

    <!-- Element Markers Tab -->
    <Transition name="view">
      <div
        v-show="activeTab === 'element-markers'"
        class="element-markers-content"
        :inert="activeTab !== 'element-markers'"
      >
        <div class="px-4 py-4">
          <!-- Toolbar: Search + Add Button -->
          <div class="em-toolbar">
            <div class="em-search-wrapper">
              <svg class="em-search-icon" viewBox="0 0 20 20" width="16" height="16">
                <path
                  fill="currentColor"
                  d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z"
                />
              </svg>
              <input
                v-model="markerSearch"
                class="em-search-input"
                :placeholder="t('sidepanel.markers.searchPlaceholder')"
                type="text"
                :aria-label="t('sidepanel.markers.searchAria')"
              />
              <button
                v-if="markerSearch"
                class="em-search-clear"
                type="button"
                :aria-label="t('sidepanel.markers.clearSearch')"
                @click="markerSearch = ''"
              >
                <svg viewBox="0 0 20 20" width="14" height="14">
                  <path
                    fill="currentColor"
                    d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
                  />
                </svg>
              </button>
            </div>
            <button
              class="em-add-btn"
              @click="openMarkerEditor()"
              :title="t('sidepanel.markers.add')"
              :aria-label="t('sidepanel.markers.add')"
            >
              <svg viewBox="0 0 20 20" width="18" height="18">
                <path
                  fill="currentColor"
                  d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z"
                />
              </svg>
            </button>
          </div>

          <!-- Marker operation error -->
          <div v-if="markerErrorText" class="em-alert" role="alert">
            <span class="em-alert-text">{{
              t('sidepanel.markers.actionFailed', { error: markerErrorText })
            }}</span>
            <div class="em-alert-actions">
              <button class="em-alert-btn" type="button" @click="loadMarkers">
                {{ t('sidepanel.markers.retry') }}
              </button>
              <button class="em-alert-btn" type="button" @click="markerError = null">
                {{ t('sidepanel.markers.close') }}
              </button>
            </div>
          </div>

          <div v-if="markerLoading" class="em-loading" role="status" aria-live="polite">
            <span class="em-spinner" aria-hidden="true"></span>
            {{ t('sidepanel.markers.loading') }}
          </div>

          <!-- Modal: Add/Edit Marker -->
          <Transition name="modal">
            <div
              v-if="markerEditorOpen"
              class="em-modal-overlay"
              @click.self="closeMarkerEditor"
              @keydown.esc.stop.prevent="closeMarkerEditor"
              @keydown.tab="trapMarkerDialogFocus"
            >
              <div
                ref="markerDialogRef"
                class="em-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="em-modal-title"
              >
                <div class="em-modal-header">
                  <h3 id="em-modal-title" class="em-modal-title">
                    {{
                      editingMarkerId
                        ? t('sidepanel.markers.editTitle')
                        : t('sidepanel.markers.add')
                    }}
                  </h3>
                  <button
                    class="em-modal-close"
                    @click="closeMarkerEditor"
                    :aria-label="t('sidepanel.markers.close')"
                  >
                    <svg viewBox="0 0 20 20" width="18" height="18">
                      <path
                        fill="currentColor"
                        d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
                      />
                    </svg>
                  </button>
                </div>
                <form @submit.prevent="saveMarker" class="em-form">
                  <div class="em-form-row">
                    <div class="em-field">
                      <label class="em-field-label">{{ t('sidepanel.markers.nameLabel') }}</label>
                      <input
                        v-model="markerForm.name"
                        class="em-input"
                        :placeholder="t('sidepanel.markers.namePlaceholder')"
                        :aria-label="t('sidepanel.markers.nameAria')"
                        required
                      />
                    </div>
                  </div>

                  <div class="em-form-row em-form-row-multi">
                    <div class="em-field">
                      <label class="em-field-label">{{
                        t('sidepanel.markers.selectorType')
                      }}</label>
                      <div class="em-select-wrapper">
                        <select
                          v-model="markerForm.selectorType"
                          class="em-select"
                          :aria-label="t('sidepanel.markers.selectorType')"
                        >
                          <option value="css">{{ t('sidepanel.markers.selectorCss') }}</option>
                          <option value="xpath">{{ t('sidepanel.markers.selectorXpath') }}</option>
                        </select>
                      </div>
                    </div>
                    <div class="em-field">
                      <label class="em-field-label">{{ t('sidepanel.markers.matchType') }}</label>
                      <div class="em-select-wrapper">
                        <select
                          v-model="markerForm.matchType"
                          class="em-select"
                          :aria-label="t('sidepanel.markers.matchType')"
                        >
                          <option value="prefix">{{ t('sidepanel.markers.matchPrefix') }}</option>
                          <option value="exact">{{ t('sidepanel.markers.matchExact') }}</option>
                          <option value="host">{{ t('sidepanel.markers.matchHost') }}</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div class="em-form-row">
                    <div class="em-field">
                      <label class="em-field-label">{{ t('sidepanel.markers.selector') }}</label>
                      <textarea
                        v-model="markerForm.selector"
                        class="em-textarea"
                        :placeholder="t('sidepanel.markers.selectorPlaceholder')"
                        :aria-label="t('sidepanel.markers.selector')"
                        rows="3"
                        required
                      ></textarea>
                    </div>
                  </div>

                  <div class="em-form-row em-form-row-multi">
                    <div class="em-field">
                      <label class="em-field-label">{{
                        t('sidepanel.markers.scriptAction')
                      }}</label>
                      <div class="em-select-wrapper">
                        <select
                          v-model="markerForm.scriptAction"
                          class="em-select"
                          :aria-label="t('sidepanel.markers.scriptAction')"
                        >
                          <option :value="undefined">{{
                            t('sidepanel.markers.actionNone')
                          }}</option>
                          <option value="hide">{{ t('sidepanel.markers.actionHide') }}</option>
                          <option value="remove">{{ t('sidepanel.markers.actionRemove') }}</option>
                          <option value="click">{{ t('sidepanel.markers.actionClick') }}</option>
                          <option value="text">{{ t('sidepanel.markers.actionText') }}</option>
                        </select>
                      </div>
                    </div>
                    <div v-if="markerForm.scriptAction === 'text'" class="em-field">
                      <label class="em-field-label">{{ t('sidepanel.markers.textContent') }}</label>
                      <input
                        v-model="markerForm.scriptValue"
                        class="em-input"
                        :placeholder="t('sidepanel.markers.textPlaceholder')"
                        :aria-label="t('sidepanel.markers.textAria')"
                      />
                    </div>
                  </div>
                  <p v-if="markerForm.scriptAction" class="em-hint">
                    {{
                      t('sidepanel.markers.scriptHint', {
                        name: markerForm.name || t('sidepanel.markers.unnamed'),
                      })
                    }}
                  </p>

                  <div class="em-modal-actions">
                    <button type="button" class="em-btn em-btn-ghost" @click="closeMarkerEditor">
                      {{ t('sidepanel.markers.cancel') }}
                    </button>
                    <button type="submit" class="em-btn em-btn-primary">
                      {{
                        editingMarkerId
                          ? t('sidepanel.markers.update')
                          : t('sidepanel.markers.save')
                      }}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </Transition>

          <!-- Markers List -->
          <div v-if="filteredMarkers.length > 0" class="em-list">
            <!-- Statistics (compact) -->
            <div class="em-stats-bar">
              <span class="em-stats-text">
                <template v-if="markerSearch">
                  {{
                    t('sidepanel.markers.statsFiltered', {
                      count: filteredMarkers.length,
                      total: markers.length,
                      domains: groupedMarkers.length,
                    })
                  }}
                </template>
                <template v-else>
                  {{
                    t('sidepanel.markers.statsAll', {
                      total: markers.length,
                      domains: groupedMarkers.length,
                    })
                  }}
                </template>
              </span>
            </div>

            <!-- Grouped Markers by Domain -->
            <div
              v-for="(domainGroup, groupIndex) in groupedMarkers"
              :key="domainGroup.domain"
              class="em-domain-group"
            >
              <!-- Domain Header -->
              <div
                class="em-domain-header"
                role="button"
                tabindex="0"
                :aria-expanded="expandedDomains.has(domainGroup.domain)"
                :aria-controls="
                  expandedDomains.has(domainGroup.domain)
                    ? `em-domain-content-${groupIndex}`
                    : undefined
                "
                @click="toggleDomain(domainGroup.domain)"
                @keydown.enter.prevent="toggleDomain(domainGroup.domain)"
                @keydown.space.prevent="toggleDomain(domainGroup.domain)"
              >
                <div class="em-domain-info">
                  <svg
                    class="em-domain-icon"
                    :class="{ 'em-domain-icon-expanded': expandedDomains.has(domainGroup.domain) }"
                    viewBox="0 0 20 20"
                    width="16"
                    height="16"
                  >
                    <path fill="currentColor" d="M6 8l4 4 4-4" />
                  </svg>
                  <h3 class="em-domain-name" :title="domainGroup.domain">
                    {{ domainGroup.domain }}
                  </h3>
                  <span class="em-domain-count">{{
                    t('sidepanel.markers.domainCount', { count: domainGroup.count })
                  }}</span>
                </div>
              </div>

              <!-- URLs and Markers -->
              <div
                v-if="expandedDomains.has(domainGroup.domain)"
                :id="`em-domain-content-${groupIndex}`"
                class="em-domain-content"
              >
                <div class="em-content-wrapper">
                  <div
                    v-for="urlGroup in domainGroup.urls"
                    :key="urlGroup.url"
                    class="em-url-group"
                  >
                    <div class="em-url-header">
                      <svg class="em-url-icon" viewBox="0 0 16 16" width="12" height="12">
                        <path
                          fill="currentColor"
                          d="M4 4a1 1 0 011-1h6a1 1 0 011 1v8a1 1 0 01-1 1H5a1 1 0 01-1-1V4zm2 1v1h4V5H6zm0 3v1h4V8H6z"
                        />
                      </svg>
                      <span class="em-url-path" :title="urlGroup.url">{{ urlGroup.url }}</span>
                    </div>

                    <div class="em-markers-list">
                      <div
                        v-for="marker in urlGroup.markers"
                        :key="marker.id"
                        class="em-marker-item"
                      >
                        <div class="em-marker-row-top">
                          <span class="em-marker-name" :title="marker.name">{{ marker.name }}</span>
                          <div class="em-marker-actions">
                            <button
                              class="em-action-btn em-action-verify"
                              @click="validateMarker(marker)"
                              :title="t('sidepanel.markers.validate')"
                              :aria-label="t('sidepanel.markers.validateAria')"
                            >
                              <svg viewBox="0 0 24 24" width="14" height="14">
                                <path
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                  d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                                />
                              </svg>
                            </button>
                            <button
                              class="em-action-btn em-action-edit"
                              @click="editMarker(marker)"
                              :title="t('sidepanel.markers.edit')"
                              :aria-label="t('sidepanel.markers.editAria')"
                            >
                              <svg viewBox="0 0 24 24" width="14" height="14">
                                <path
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                  d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
                                />
                              </svg>
                            </button>
                            <button
                              class="em-action-btn em-action-delete"
                              @click="deleteMarker(marker)"
                              :title="t('sidepanel.markers.delete')"
                              :aria-label="t('sidepanel.markers.deleteAria')"
                            >
                              <svg viewBox="0 0 24 24" width="14" height="14">
                                <path
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                />
                              </svg>
                            </button>
                          </div>
                        </div>
                        <div class="em-marker-row-bottom">
                          <code class="em-marker-selector" :title="marker.selector">{{
                            marker.selector
                          }}</code>
                          <div class="em-marker-tags">
                            <span class="em-tag">{{ marker.selectorType || 'css' }}</span>
                            <span class="em-tag">{{ marker.matchType }}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- No search results -->
          <div v-else-if="markers.length > 0 && filteredMarkers.length === 0" class="em-empty">
            <p>{{ t('sidepanel.markers.noMatch') }}</p>
            <button class="em-btn em-btn-ghost em-empty-btn" @click="markerSearch = ''">
              {{ t('sidepanel.markers.clearSearch') }}
            </button>
          </div>

          <!-- Empty state -->
          <div v-else-if="!markerLoading && !markerErrorText" class="em-empty">
            <p>{{ t('sidepanel.markers.empty') }}</p>
            <button class="em-btn em-btn-primary em-empty-btn" @click="openMarkerEditor()">
              {{ t('sidepanel.markers.add') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- Lightweight status toast for workflow actions -->
    <Transition name="sp-toast">
      <div
        v-if="workflowNoticeText"
        class="sp-toast"
        :class="workflowNoticeKind"
        role="status"
        aria-live="polite"
      >
        {{ workflowNoticeText }}
      </div>
    </Transition>

    <AppDialogHost />
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, onUnmounted, watch, nextTick } from 'vue';
import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import { STORAGE_KEYS } from '@/common/constants';
import type { ElementMarker, UpsertMarkerRequest } from '@/common/element-marker-types';
import {
  msg,
  rawMessage,
  resolveLocalizedMessage,
  type LocalizedMessage,
  type LocalizedParam,
} from '@/common/i18n/localized-message';
import { workflowErrorMessage } from '@/common/i18n/workflow-errors';
import SidepanelNavigator from './components/SidepanelNavigator.vue';
import { WorkflowsView } from './components/workflows';
import UserScriptsView from './components/userscripts/UserScriptsView.vue';
import ToolkitView from './components/toolkit/ToolkitView.vue';
import { useAgentTheme } from './composables/useAgentTheme';
import { useWorkflowsV3, type FlowLite } from './composables/useWorkflowsV3';
import { shouldApplySidepanelRequest } from '@/common/toolkit/ui-sync';
import { useDocumentTitle, useUiLocale } from '@/entrypoints/shared/composables';
import AppDialogHost from '@/entrypoints/shared/components/AppDialogHost.vue';
import { confirmDialog, notify } from '@/entrypoints/shared/dialogs';

const { t } = useUiLocale();
useDocumentTitle(() => t('sidepanel.documentTitle'));

// Agent theme for consistent styling
const { theme: currentTheme, initTheme } = useAgentTheme();

// Tab state - default to AgentChat
const activeTab = ref<'workflows' | 'element-markers' | 'userscripts' | 'toolkit'>('workflows');
const toolkitView = ref<'network' | 'tech' | 'proxy' | 'privacy'>('network');

// Handle tab change and update URL for deep linking
const SIDEPANEL_TABS = ['workflows', 'element-markers', 'userscripts', 'toolkit'] as const;
type SidepanelTab = (typeof SIDEPANEL_TABS)[number];

// This sidepanel instance only serves one browser window. Popup requests carry
// the originating window id so a click in W2 cannot retarget W1's panel.
let sidepanelWindowId: number | null = null;
let consumedRequestSeq: string | null = null;

function isSidepanelTab(value: unknown): value is SidepanelTab {
  return typeof value === 'string' && (SIDEPANEL_TABS as readonly string[]).includes(value);
}

function isToolkitView(value: unknown): value is 'network' | 'tech' | 'proxy' | 'privacy' {
  return value === 'network' || value === 'tech' || value === 'proxy' || value === 'privacy';
}

/**
 * Apply a popup one-shot request. Deliberately does not touch the URL or the
 * stored "last user tab": a consumed request must not survive a reload and
 * quietly pin the panel to the popup's module.
 */
async function applySidepanelRequest(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.SIDEPANEL_ACTIVE_TAB,
      STORAGE_KEYS.SIDEPANEL_TOOLKIT_VIEW,
      STORAGE_KEYS.SIDEPANEL_REQUEST_SEQ,
      STORAGE_KEYS.SIDEPANEL_REQUEST_WINDOW,
      STORAGE_KEYS.SIDEPANEL_REQUEST_CONSUMED,
    ]);
    const seq = stored[STORAGE_KEYS.SIDEPANEL_REQUEST_SEQ];
    if (
      !shouldApplySidepanelRequest({
        seq,
        consumedSeq: consumedRequestSeq ?? stored[STORAGE_KEYS.SIDEPANEL_REQUEST_CONSUMED],
        requestWindow: stored[STORAGE_KEYS.SIDEPANEL_REQUEST_WINDOW],
        currentWindow: sidepanelWindowId,
      })
    ) {
      return;
    }
    const requestedTab = stored[STORAGE_KEYS.SIDEPANEL_ACTIVE_TAB];
    if (isSidepanelTab(requestedTab)) {
      activeTab.value = requestedTab;
      if (requestedTab === 'element-markers') await loadMarkers();
    }
    const requestedView = stored[STORAGE_KEYS.SIDEPANEL_TOOLKIT_VIEW];
    if (isToolkitView(requestedView)) toolkitView.value = requestedView;
    // Mark it consumed both in memory and in storage: a reload sees the same
    // sequence but must no longer apply it.
    consumedRequestSeq = seq;
    await chrome.storage.local
      .set({ [STORAGE_KEYS.SIDEPANEL_REQUEST_CONSUMED]: seq })
      .catch(() => undefined);
  } catch {
    // ignore
  }
}

function handleSidepanelTabStorage(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== 'local') return;
  // Only the sequence key starts a request. Tab/view keys may also be written
  // by another window's local navigation; listening to them directly would
  // retarget this panel.
  if (changes[STORAGE_KEYS.SIDEPANEL_REQUEST_SEQ]) {
    void applySidepanelRequest();
  }
}

/** Keep the address bar in step with the module the sidepanel is showing. */
function syncToolkitUrl(view: 'network' | 'tech' | 'proxy' | 'privacy'): void {
  const url = new URL(window.location.href);
  url.searchParams.set('tab', 'toolkit');
  url.searchParams.set('toolkit', view);
  history.replaceState(null, '', url.toString());
}

function handleToolkitView(view: 'network' | 'tech' | 'proxy' | 'privacy'): void {
  toolkitView.value = view;
  syncToolkitUrl(view);
  // Local navigation updates only this window's user preference. The request
  // keys stay untouched so sibling windows do not jump to this module.
  void chrome.storage.local
    .set({ [STORAGE_KEYS.SIDEPANEL_LAST_USER_TOOLKIT_VIEW]: view })
    .catch(() => undefined);
}

function handleTabChange(tab: 'workflows' | 'element-markers' | 'userscripts' | 'toolkit') {
  activeTab.value = tab;
  // Update URL params for deep link
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  // A stale module deep link must not override the next module switch on reload.
  if (tab !== 'toolkit') url.searchParams.delete('toolkit');
  history.replaceState(null, '', url.toString());
  // Keep the user's own tab separate from popup one-shot requests.
  void chrome.storage.local
    .set({ [STORAGE_KEYS.SIDEPANEL_LAST_USER_TAB]: tab })
    .catch(() => undefined);
  // Note: loadMarkers is already called by the watch on activeTab, no need to call here
}

// Workflows state - using V3 data layer
const workflowsV3 = useWorkflowsV3({ autoConnect: true });
const { flows, runs, triggers, loading: workflowsLoading, error: workflowsError } = workflowsV3;
const onlyBound = ref(false);
const search = ref('');
const currentUrl = ref('');
const openRunId = ref<string | null>(null);

// Workflow action feedback (run/export/trigger failures). Local toast in the
// same style as the toolkit and user-script panels.
const workflowNotice = ref<LocalizedMessage | null>(null);
const workflowNoticeText = computed(() => resolveLocalizedMessage(workflowNotice.value, t));
const workflowNoticeKind = ref<'ok' | 'warn'>('warn');
let workflowNoticeTimer: ReturnType<typeof setTimeout> | null = null;

function flashWorkflowNotice(message: LocalizedMessage, kind: 'ok' | 'warn' = 'warn'): void {
  workflowNotice.value = message;
  workflowNoticeKind.value = kind;
  if (workflowNoticeTimer) clearTimeout(workflowNoticeTimer);
  workflowNoticeTimer = setTimeout(
    () => (workflowNotice.value = null),
    kind === 'warn' ? 7000 : 4000,
  );
}

function workflowErrorParam(raw: unknown): LocalizedParam {
  return workflowErrorMessage(raw, 'sidepanel.workflows.unknownReason');
}

onUnmounted(() => {
  if (workflowNoticeTimer) clearTimeout(workflowNoticeTimer);
});

// Element markers state
const currentPageUrl = ref('');
const markers = ref<ElementMarker[]>([]);
const editingMarkerId = ref<string | null>(null);
const markerForm = ref<UpsertMarkerRequest>({
  url: '',
  name: '',
  selector: '',
  selectorType: 'css',
  matchType: 'prefix',
  scriptAction: undefined,
  scriptValue: '',
});
const expandedDomains = ref<Set<string>>(new Set());
const markerSearch = ref('');
const markerEditorOpen = ref(false);
const markerLoading = ref(false);
const markerError = ref<LocalizedMessage | null>(null);
const markerErrorText = computed(() => resolveLocalizedMessage(markerError.value, t));

// Filter markers based on search term
const filteredMarkers = computed(() => {
  const query = markerSearch.value.trim().toLowerCase();
  if (!query) return markers.value;
  return markers.value.filter((m) => {
    const name = (m.name || '').toLowerCase();
    const selector = (m.selector || '').toLowerCase();
    const url = (m.url || '').toLowerCase();
    return name.includes(query) || selector.includes(query) || url.includes(query);
  });
});

// Group markers by domain and URL
const groupedMarkers = computed(() => {
  const groups = new Map<string, Map<string, ElementMarker[]>>();

  for (const marker of filteredMarkers.value) {
    // Use pre-normalized fields from storage instead of reparsing URLs
    const domain = marker.host || t('sidepanel.markers.localFile');
    const fullUrl = marker.url || t('sidepanel.markers.unknownUrl');

    if (!groups.has(domain)) {
      groups.set(domain, new Map());
    }

    const domainGroup = groups.get(domain)!;
    if (!domainGroup.has(fullUrl)) {
      domainGroup.set(fullUrl, []);
    }

    domainGroup.get(fullUrl)!.push(marker);
  }

  // Convert to array and sort
  return Array.from(groups.entries())
    .map(([domain, urlMap]) => ({
      domain,
      count: Array.from(urlMap.values()).reduce((sum, arr) => sum + arr.length, 0),
      urls: Array.from(urlMap.entries())
        .map(([url, markers]) => ({ url, markers }))
        .sort((a, b) => a.url.localeCompare(b.url)),
    }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
});

const _totalMarkersCount = computed(() => filteredMarkers.value.length);

const filtered = computed(() => {
  const list = onlyBound.value ? flows.value.filter(isBoundToCurrent) : flows.value;
  const q = search.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((f) => {
    const name = String(f.name || '').toLowerCase();
    const domain = String(f?.meta?.domain || '').toLowerCase();
    const tags = ((f?.meta?.tags || []) as any[]).join(',').toLowerCase();
    return name.includes(q) || domain.includes(q) || tags.includes(q);
  });
});

function isBoundToCurrent(f: FlowLite) {
  try {
    const bindings = f?.meta?.bindings || [];
    if (!bindings.length) return false;
    if (!currentUrl.value) return true;
    const u = new URL(currentUrl.value);
    return bindings.some((b: any) => {
      // Support both V3 'kind' and V2 'type' field names
      const bindingType = b.kind || b.type;
      if (bindingType === 'domain') return u.hostname.includes(b.value);
      if (bindingType === 'path') return u.pathname.startsWith(b.value);
      if (bindingType === 'url') return (u.href || '').startsWith(b.value);
      return false;
    });
  } catch {
    return false;
  }
}

// V3 Workflows methods - delegating to composable
async function handleWorkflowRefresh() {
  await workflowsV3.refresh();
}

async function exportFlow(id: string) {
  try {
    const flowData = await workflowsV3.exportFlow(id);
    if (!flowData) {
      flashWorkflowNotice(
        msg('sidepanel.workflows.exportFailed', {
          error: workflowErrorParam(workflowsV3.error.value),
        }),
      );
      return;
    }
    const blob = new Blob([JSON.stringify(flowData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workflow-${id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e: any) {
    console.warn('Export failed:', e);
    flashWorkflowNotice(
      msg('sidepanel.workflows.exportFailed', { error: rawMessage(e?.message || String(e)) }),
    );
  }
}

function createTrigger() {
  // Triggers are authored as trigger nodes in the workflow builder.
  if (!flows.value.length) {
    createFlow();
    return;
  }
  openBuilder({ flowId: flows.value[0].id });
}

function editTrigger(id: string) {
  const trigger = triggers.value.find((t) => t.id === id);
  if (trigger?.flowId) {
    openBuilder({ flowId: trigger.flowId });
    return;
  }
  createTrigger();
}

async function removeTrigger(id: string) {
  const trigger = triggers.value.find((item) => item.id === id);
  const label = trigger
    ? msg('sidepanel.workflows.triggerLabel', { type: trigger.type })
    : msg('sidepanel.workflows.thisTrigger');
  if (
    !(await confirmDialog({
      title: msg('sidepanel.workflows.confirmDeleteTrigger', { label }),
      tone: 'danger',
    }))
  )
    return;
  const removed = await workflowsV3.deleteTrigger(id);
  if (!removed) {
    flashWorkflowNotice(
      msg('sidepanel.workflows.deleteTriggerFailed', {
        error: workflowErrorParam(workflowsV3.error.value),
      }),
    );
  }
}

function toggleRun(id: string) {
  openRunId.value = openRunId.value === id ? null : id;
}

async function pruneRuns() {
  const removed = await workflowsV3.pruneRuns(100);
  if (removed > 0) {
    flashWorkflowNotice(msg('sidepanel.workflows.prunedRuns', { count: removed }), 'ok');
  } else {
    flashWorkflowNotice(msg('sidepanel.workflows.noRunsToPrune'));
  }
}

async function run(id: string) {
  try {
    const result = await workflowsV3.runFlow(id);
    if (!result) {
      flashWorkflowNotice(
        msg('sidepanel.workflows.replayFailed', {
          error: workflowErrorParam(workflowsV3.error.value),
        }),
      );
    }
  } catch (e: any) {
    flashWorkflowNotice(
      msg('sidepanel.workflows.replayFailed', { error: rawMessage(e?.message || String(e)) }),
    );
  }
}

function edit(id: string) {
  openBuilder({ flowId: id });
}

function createFlow() {
  openBuilder({ newFlow: true });
}

async function remove(id: string) {
  try {
    const ok = await confirmDialog({
      title: msg('sidepanel.workflows.confirmDelete'),
      tone: 'danger',
    });
    if (!ok) return;
    const deleted = await workflowsV3.deleteFlow(id);
    // The backend refuses to delete a flow that still has triggers; without
    // this the menu just closes and nothing appears to happen.
    if (!deleted) {
      const raw = workflowsV3.error.value ?? '';
      const linkedTrigger = /linked trigger/i.test(raw);
      notify(
        linkedTrigger
          ? msg('sidepanel.workflows.deleteLinkedTrigger')
          : msg('sidepanel.workflows.deleteFailed', {
              error: workflowErrorParam(raw),
            }),
        'error',
      );
    }
  } catch (e: any) {
    notify(
      msg('sidepanel.workflows.deleteFailed', {
        error: workflowErrorParam(e?.message || String(e)),
      }),
      'error',
    );
  }
}

function openBuilder(opts: { flowId?: string; newFlow?: boolean }) {
  // Open dedicated builder window for better UX
  const url = new URL(chrome.runtime.getURL('builder.html'));
  if (opts.flowId) url.searchParams.set('flowId', opts.flowId);
  if (opts.newFlow) url.searchParams.set('new', '1');
  void chrome.windows.create({ url: url.toString(), type: 'popup', width: 1280, height: 800 });
}

// Element markers functions
const markerDialogRef = ref<HTMLElement | null>(null);
let markerReturnFocus: HTMLElement | null = null;

function markerDialogFocusables(): HTMLElement[] {
  const root = markerDialogRef.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}

function trapMarkerDialogFocus(event: KeyboardEvent): void {
  const items = markerDialogFocusables();
  if (!items.length) {
    event.preventDefault();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && (active === first || !active || !markerDialogRef.value?.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    (active === last || !active || !markerDialogRef.value?.contains(active))
  ) {
    event.preventDefault();
    first.focus();
  }
}

function openMarkerEditor(marker?: ElementMarker) {
  markerReturnFocus = document.activeElement as HTMLElement | null;
  if (marker) {
    editingMarkerId.value = marker.id;
    markerForm.value = {
      url: marker.url,
      name: marker.name,
      selector: marker.selector,
      selectorType: marker.selectorType || 'css',
      listMode: marker.listMode,
      matchType: marker.matchType || 'prefix',
      action: marker.action,
      scriptAction: marker.scriptAction,
      scriptValue: marker.scriptValue || '',
    };
  } else {
    resetForm();
  }
  markerEditorOpen.value = true;
  void nextTick(() => {
    const firstInput = markerDialogRef.value?.querySelector<HTMLElement>(
      '.em-input, input, textarea, select',
    );
    (firstInput ?? markerDialogFocusables()[0])?.focus({ preventScroll: true });
  });
}

function closeMarkerEditor() {
  markerEditorOpen.value = false;
  resetForm();
  const target = markerReturnFocus;
  markerReturnFocus = null;
  void nextTick(() => target?.focus({ preventScroll: true }));
}

function resetForm() {
  markerForm.value = {
    url: currentPageUrl.value,
    name: '',
    selector: '',
    selectorType: 'css',
    matchType: 'prefix',
    scriptAction: undefined,
    scriptValue: '',
  };
  editingMarkerId.value = null;
}

async function loadMarkers() {
  markerLoading.value = true;
  markerError.value = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    currentPageUrl.value = String(tab?.url || '');

    // Only update form URL when not editing - prevents polluting edited marker's URL
    if (!editingMarkerId.value) {
      markerForm.value.url = currentPageUrl.value;
    }

    // Load all markers from all pages
    const res: any = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_LIST_ALL,
    });

    if (res?.success) {
      markers.value = res.markers || [];
    } else {
      markerError.value = res?.error
        ? rawMessage(res.error)
        : msg('sidepanel.markers.noBackendData');
    }
  } catch (e: any) {
    console.error('Failed to load markers:', e);
    markerError.value = rawMessage(e?.message || String(e));
  } finally {
    markerLoading.value = false;
  }
}

async function saveMarker() {
  try {
    if (!markerForm.value.selector) return;

    const isEditing = !!editingMarkerId.value;

    // Only set URL for new markers, not when editing existing ones
    if (!isEditing) {
      markerForm.value.url = currentPageUrl.value;
    }

    let res: any;

    if (isEditing) {
      // Use UPDATE for editing to preserve createdAt
      const existingMarker = markers.value.find((m) => m.id === editingMarkerId.value);
      if (existingMarker) {
        const updatedMarker: ElementMarker = {
          ...existingMarker,
          ...markerForm.value,
          id: editingMarkerId.value!,
        };
        res = await chrome.runtime.sendMessage({
          type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_UPDATE,
          marker: updatedMarker,
        });
      } else {
        // Fallback to SAVE if existing marker not found in local state
        console.warn('Editing marker not found in local state, falling back to SAVE');
        res = await chrome.runtime.sendMessage({
          type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_SAVE,
          marker: { ...markerForm.value, id: editingMarkerId.value },
        });
      }
    } else {
      // Use SAVE for new markers
      res = await chrome.runtime.sendMessage({
        type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_SAVE,
        marker: { ...markerForm.value },
      });
    }

    if (res?.success) {
      markerError.value = null;
      closeMarkerEditor();
      await loadMarkers();
    } else {
      markerError.value = res?.error ? rawMessage(res.error) : msg('sidepanel.markers.saveFailed');
    }
  } catch (e: any) {
    console.error('Failed to save marker:', e);
    markerError.value = rawMessage(e?.message || String(e));
  }
}

function editMarker(marker: ElementMarker) {
  openMarkerEditor(marker);
}

function _cancelEdit() {
  closeMarkerEditor();
}

async function deleteMarker(marker: ElementMarker) {
  try {
    const confirmed = await confirmDialog({
      title: msg('sidepanel.markers.confirmDelete', { name: marker.name }),
      tone: 'danger',
    });
    if (!confirmed) return;

    const res: any = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_DELETE,
      id: marker.id,
    });

    if (res?.success) {
      markerError.value = null;
      await loadMarkers();
    } else {
      markerError.value = res?.error
        ? rawMessage(res.error)
        : msg('sidepanel.markers.deleteFailed');
    }
  } catch (e: any) {
    console.error('Failed to delete marker:', e);
    markerError.value = rawMessage(e?.message || String(e));
  }
}

async function validateMarker(marker: ElementMarker) {
  try {
    markerError.value = null;
    const res: any = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_VALIDATE,
      selector: marker.selector,
      selectorType: marker.selectorType || 'css',
      action: 'hover',
      listMode: !!marker.listMode,
    } as any);

    if (res?.success === false) {
      markerError.value = msg('sidepanel.markers.validationFailed', {
        error: res?.error ? rawMessage(res.error) : msg('sidepanel.markers.selectorParseError'),
      });
      return;
    }

    // Trigger highlight in the page
    if (res?.tool?.ok !== false) {
      await highlightInTab(marker);
    } else {
      markerError.value = msg('sidepanel.markers.validationFailed', {
        error: res?.tool?.error
          ? rawMessage(res.tool.error)
          : msg('sidepanel.markers.elementNotFound'),
      });
    }
  } catch (e: any) {
    console.error('Failed to validate marker:', e);
    markerError.value = rawMessage(e?.message || String(e));
  }
}

/**
 * Check if element-marker.js is already injected in the tab
 * Uses a short timeout to avoid hanging on unresponsive tabs
 */
async function isMarkerInjected(tabId: number): Promise<boolean> {
  try {
    const response = await Promise.race([
      chrome.tabs.sendMessage(tabId, { action: 'element_marker_ping' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
    ]);
    return response?.status === 'pong';
  } catch {
    return false;
  }
}

async function highlightInTab(marker: ElementMarker) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs[0]?.id;
    if (!tabId) return;

    // Check if already injected via ping to avoid duplicate injection
    const alreadyInjected = await isMarkerInjected(tabId);

    if (!alreadyInjected) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          files: ['inject-scripts/element-marker.js'],
          world: 'ISOLATED',
        });
      } catch {
        // Script injection may fail on some pages
      }
    }

    // Send highlight message to content script
    await chrome.tabs.sendMessage(tabId, {
      action: 'element_marker_highlight',
      selector: marker.selector,
      selectorType: marker.selectorType || 'css',
      listMode: !!marker.listMode,
    });
  } catch (e) {
    // Ignore errors (tab might not support content scripts)
    console.error('Failed to highlight in tab:', e);
  }
}

function toggleDomain(domain: string) {
  if (expandedDomains.value.has(domain)) {
    expandedDomains.value.delete(domain);
  } else {
    expandedDomains.value.add(domain);
  }
  // Trigger reactivity
  expandedDomains.value = new Set(expandedDomains.value);
}

// Watch tab changes to load data
watch(activeTab, async (newTab, oldTab) => {
  // Only load if tab actually changed (avoid double-loading on mount)
  if (newTab === 'element-markers' && oldTab !== undefined) {
    await loadMarkers();
  }
});

// Auto-expand domains when search matches
watch(markerSearch, (query) => {
  if (!query.trim()) return;
  // Expand all domains that have matching markers
  const domainsToExpand = new Set<string>();
  for (const group of groupedMarkers.value) {
    domainsToExpand.add(group.domain);
  }
  expandedDomains.value = domainsToExpand;
});

onMounted(async () => {
  // Initialize theme
  await initTheme();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentUrl.value = String(tab?.url || '');
  } catch {}

  // Check URL params for initial tab
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  const validTabParam =
    tabParam === 'element-markers' ||
    tabParam === 'userscripts' ||
    tabParam === 'workflows' ||
    tabParam === 'toolkit';
  if (tabParam === 'element-markers') {
    activeTab.value = 'element-markers';
    await loadMarkers();
  } else if (tabParam === 'userscripts') {
    activeTab.value = 'userscripts';
  } else if (tabParam === 'workflows') {
    activeTab.value = 'workflows';
  } else if (tabParam === 'toolkit') {
    activeTab.value = 'toolkit';
  }
  const toolkitParam = params.get('toolkit');
  const validToolkitParam =
    toolkitParam === 'network' ||
    toolkitParam === 'tech' ||
    toolkitParam === 'proxy' ||
    toolkitParam === 'privacy';
  if (validToolkitParam) {
    toolkitView.value = toolkitParam as 'network' | 'tech' | 'proxy' | 'privacy';
  }
  // A documented deep link is user intent: remember it as the last user tab,
  // separately from one-shot popup requests.
  const deepLinkState: Record<string, unknown> = {};
  if (isSidepanelTab(tabParam)) deepLinkState[STORAGE_KEYS.SIDEPANEL_LAST_USER_TAB] = tabParam;
  if (isToolkitView(toolkitParam)) {
    deepLinkState[STORAGE_KEYS.SIDEPANEL_LAST_USER_TOOLKIT_VIEW] = toolkitParam;
  }
  if (Object.keys(deepLinkState).length) {
    void chrome.storage.local.set(deepLinkState).catch(() => undefined);
  }

  // Restore the user's own last tab when the URL did not pin one. This is kept
  // separate from popup requests so a consumed request cannot survive reload.
  if (!validTabParam || !validToolkitParam) {
    try {
      const userStored = await chrome.storage.local.get([
        STORAGE_KEYS.SIDEPANEL_LAST_USER_TAB,
        STORAGE_KEYS.SIDEPANEL_LAST_USER_TOOLKIT_VIEW,
      ]);
      const lastUserTab = userStored[STORAGE_KEYS.SIDEPANEL_LAST_USER_TAB];
      if (!validTabParam && isSidepanelTab(lastUserTab)) {
        activeTab.value = lastUserTab;
        if (lastUserTab === 'element-markers') await loadMarkers();
      }
      const lastUserView = userStored[STORAGE_KEYS.SIDEPANEL_LAST_USER_TOOLKIT_VIEW];
      if (!validToolkitParam && isToolkitView(lastUserView)) {
        toolkitView.value = lastUserView;
      }
    } catch {
      // ignore
    }
  }

  // Which window this panel belongs to, so popup requests for other windows
  // are ignored. Resolved before the request is applied.
  try {
    const currentWindow = await chrome.windows.getCurrent();
    sidepanelWindowId = currentWindow.id ?? null;
  } catch {
    sidepanelWindowId = null;
  }

  // Subscribe before the initial apply so a request written while the panel is
  // hydrating is not missed. applySidepanelRequest always re-reads storage and
  // is idempotent thanks to the consumed sequence.
  chrome.storage.onChanged.addListener(handleSidepanelTabStorage);
  // An unconsumed popup request wins over URL/last-user restoration, but only
  // once: applying it stores the consumed sequence.
  await applySidepanelRequest();

  // V3 workflows data is auto-refreshed by useWorkflowsV3 composable
  // No need to manually call refresh here

  // V2 push-based refresh is no longer needed - V3 uses event subscription
  // Keeping commented for reference:
  // const onMessage = (message: { type?: string }) => {
  //   if (message?.type === BACKGROUND_MESSAGE_TYPES.RR_FLOWS_CHANGED) refresh();
  // };
  // chrome.runtime.onMessage.addListener(onMessage);
});

onUnmounted(() => {
  chrome.storage.onChanged.removeListener(handleSidepanelTabStorage);
  // V3 workflows cleanup is handled by useWorkflowsV3 composable
});
</script>

<style scoped>
/* reuse popup styles; only tune list item spacing for sidepanel width */
.rr-item {
  margin-bottom: 8px;
}
.rr-actions button {
  margin-left: 6px;
}

/* Element Markers Styles - Using agent-theme tokens */
.element-markers-content {
  padding-bottom: 80px;
  min-height: 100%;
  background: var(--ac-bg, #f6f4ef);
  color: var(--ac-text, #211f1b);
}

.em-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.em-form-row {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.em-form-row-multi {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

@media (max-width: 400px) {
  .em-form-row-multi {
    grid-template-columns: 1fr;
  }
}

.em-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.em-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ac-text-muted, #737373);
}

.em-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--ac-text-subtle, #737373);
}

.em-input {
  width: 100%;
  height: 44px;
  padding: 0 16px;
  background: var(--ac-surface-muted, #f5f5f5);
  border: none;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 14px;
  color: var(--ac-text, #262626);
  font-family: inherit;
  outline: none;
  transition: background var(--ac-motion-fast, 150ms) ease;
}

.em-input:focus {
  background: var(--ac-hover-bg, #e5e5e5);
}

.em-input:focus-visible,
.em-textarea:focus-visible,
.em-select:focus-visible,
.em-search-input:focus-visible {
  outline: 2px solid var(--ac-focus-color, var(--ac-accent, #ac4d2f));
  outline-offset: -1px;
}

.em-textarea {
  width: 100%;
  min-height: 80px;
  padding: 12px 16px;
  background: var(--ac-surface-muted, #f5f5f5);
  border: none;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 14px;
  color: var(--ac-text, #262626);
  font-family: var(--ac-font-mono, 'Monaco', 'Menlo', 'Ubuntu Mono', monospace);
  outline: none;
  transition: background var(--ac-motion-fast, 150ms) ease;
  resize: vertical;
}

.em-textarea:focus {
  background: var(--ac-hover-bg, #e5e5e5);
}

.em-select-wrapper {
  position: relative;
}

.em-select {
  width: 100%;
  height: 44px;
  padding: 0 40px 0 16px;
  background: var(--ac-surface-muted, #f5f5f5);
  border: none;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 14px;
  color: var(--ac-text, #262626);
  font-family: inherit;
  outline: none;
  cursor: pointer;
  appearance: none;
}

.em-select-wrapper::after {
  content: '';
  position: absolute;
  right: 16px;
  top: 50%;
  transform: translateY(-50%);
  width: 0;
  height: 0;
  border-left: 5px solid transparent;
  border-right: 5px solid transparent;
  border-top: 6px solid var(--ac-text-subtle, #737373);
  pointer-events: none;
}

.em-actions {
  display: flex;
  gap: 8px;
  margin-top: 4px;
}

.em-btn {
  flex: 1;
  height: 44px;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
}

.em-btn-primary {
  background: var(--ac-accent, #d97757);
  color: var(--ac-accent-contrast, #ffffff);
}

.em-btn-primary:hover {
  background: var(--ac-accent-hover, #c4664a);
  transform: translateY(-1px);
  box-shadow: var(--ac-shadow-float, 0 4px 12px rgba(0, 0, 0, 0.15));
}

.em-btn-ghost {
  background: var(--ac-surface-muted, #f5f5f5);
  color: var(--ac-text, #404040);
}

.em-btn-ghost:hover {
  background: var(--ac-hover-bg, #e5e5e5);
}

.em-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.em-empty {
  text-align: center;
  padding: 48px 20px;
  color: var(--ac-text-subtle, #a3a3a3);
  font-size: 14px;
}

.em-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 12px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--ac-danger, #b91c1c);
  background: var(--ac-danger-bg, #f9e6e3);
  border: var(--ac-border-width, 1px) solid var(--ac-danger-border, rgba(178, 58, 53, 0.35));
  border-radius: var(--ac-radius-inner, 8px);
}

.em-alert-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.em-alert-actions {
  display: flex;
  flex: none;
  gap: 6px;
}

.em-alert-btn {
  padding: 3px 8px;
  font-size: 12px;
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: var(--ac-radius-inner, 8px);
  cursor: pointer;
}

.em-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--ac-text-muted, #737373);
}

.em-spinner {
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: 50%;
  border: 2px solid var(--ac-border, #e7e5e4);
  border-top-color: var(--ac-accent, #d97757);
  animation: em-spin 0.8s linear infinite;
}

@keyframes em-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Toolbar */
.em-toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  align-items: center;
}

.em-search-wrapper {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
}

.em-search-icon {
  position: absolute;
  left: 12px;
  color: var(--ac-text-muted, #737373);
  pointer-events: none;
}

.em-search-input {
  width: 100%;
  height: 40px;
  padding: 0 36px;
  background: var(--ac-surface-muted, #f5f5f5);
  border: none;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 14px;
  color: var(--ac-text, #262626);
  outline: none;
  transition: background var(--ac-motion-fast, 150ms) ease;
}

.em-search-input:focus {
  background: var(--ac-hover-bg, #e5e5e5);
}

.em-search-input::placeholder {
  color: var(--ac-text-muted, #a3a3a3);
}

.em-search-clear {
  position: absolute;
  right: 4px;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: 50%;
  color: var(--ac-text-muted, #737373);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
}

.em-search-clear:hover {
  background: var(--ac-hover-bg, #e5e5e5);
  color: var(--ac-text, #262626);
}

.em-add-btn {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ac-accent, #d97757);
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  color: var(--ac-accent-contrast, #ffffff);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
  flex-shrink: 0;
}

.em-add-btn:hover {
  background: var(--ac-accent-hover, #c4664a);
  transform: translateY(-1px);
  box-shadow: var(--ac-shadow-float, 0 4px 12px rgba(0, 0, 0, 0.15));
}

/* Modal */
.em-modal-overlay {
  position: fixed;
  inset: 0;
  background: var(--ac-scrim, rgba(33, 28, 20, 0.36));
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.em-modal {
  width: calc(100% - 32px);
  max-width: 480px;
  max-height: calc(100vh - 64px);
  display: flex;
  flex-direction: column;
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
  overflow: hidden;
  overscroll-behavior: contain;
}

/* Fixed header outside the scroll body so it spans the full inner width and
   meets the dialog's rounded top corners without a scrollbar-width gap. */
.em-modal-header {
  flex: none;
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--ac-border, #e5e5e5);
}

.em-modal-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--ac-text, #262626);
  margin: 0;
}

.em-modal-close {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  color: var(--ac-text-muted, #737373);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
}

.em-modal-close:hover {
  background: var(--ac-hover-bg, #f5f5f5);
  color: var(--ac-text, #262626);
}

.em-modal .em-form {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px;
  overscroll-behavior: contain;
}

.em-modal-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 16px;
}

.em-modal-actions .em-btn {
  flex: none;
  min-width: 80px;
}

/* Statistics Bar (compact) */
.em-stats-bar {
  padding: 10px 16px;
  background: var(--ac-surface-muted, #f5f5f5);
  border-radius: var(--ac-radius-inner, 8px);
}

.em-stats-text {
  font-size: 13px;
  color: var(--ac-text-muted, #737373);
}

.em-stats-text strong {
  color: var(--ac-text, #262626);
  font-weight: 600;
}

.em-domain-header {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  background: var(--ac-surface, #ffffff);
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e7e5e4);
  border-radius: var(--ac-radius-card, 12px);
  padding: 6px 12px;
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
  user-select: none;
}

.em-domain-header:hover {
  background: var(--ac-hover-bg, #f5f5f4);
  box-shadow: var(--ac-shadow-float, 0 4px 12px rgba(0, 0, 0, 0.1));
}

.em-domain-header:focus-visible {
  outline: 2px solid var(--ac-accent, #d97757);
  outline-offset: 2px;
}

.em-domain-info {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.em-domain-icon {
  flex-shrink: 0;
  color: var(--ac-text-muted, #525252);
  transition: transform var(--ac-motion-fast, 150ms) ease;
}

.em-domain-icon-expanded {
  transform: rotate(0deg);
}

.em-domain-icon:not(.em-domain-icon-expanded) {
  transform: rotate(-90deg);
}

.em-domain-name {
  font-size: 16px;
  font-weight: 600;
  color: var(--ac-text, #262626);
  margin: 0;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.em-domain-count {
  font-size: 13px;
  color: var(--ac-text-muted, #737373);
  background: var(--ac-surface-muted, rgba(255, 255, 255, 0.6));
  padding: 4px 12px;
  border-radius: var(--ac-radius-pill, 999px);
  font-weight: 500;
}

/* Domain Content */
.em-domain-content {
  animation: slideDown 200ms ease-out;
}

@keyframes slideDown {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* Content wrapper with left border for visual hierarchy */
.em-content-wrapper {
  margin-left: 8px;
  margin-top: 8px;
  padding-left: 12px;
  border-left: 2px solid var(--ac-border, #e5e5e5);
}

/* URL Group */
.em-url-group {
  margin-bottom: 12px;
}

.em-url-group:last-child {
  margin-bottom: 0;
}

.em-url-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
}

.em-url-icon {
  color: var(--ac-text-muted, #a3a3a3);
  flex-shrink: 0;
}

.em-url-path {
  font-size: 12px;
  color: var(--ac-text-muted, #737373);
  font-family: var(--ac-font-mono, 'Monaco', 'Menlo', 'Ubuntu Mono', monospace);
  line-height: 1.4;
  /* Keep the URL to one line; long query strings previously wrapped into six
     lines per row and dominated the list. Full URL is in the title tooltip. */
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Markers List */
.em-markers-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* Marker Item - Two row layout */
.em-marker-item {
  padding: 8px 10px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-hover-bg, rgba(0, 0, 0, 0.03));
  margin-bottom: 4px;
}

.em-marker-item:last-child {
  margin-bottom: 0;
}

.em-marker-item:hover {
  background: var(--ac-hover-bg, rgba(0, 0, 0, 0.05));
}

/* Top row: name + actions */
.em-marker-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.em-marker-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ac-text, #262626);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.em-marker-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.em-action-btn {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 150ms) ease,
    color var(--ac-motion-fast, 150ms) ease,
    border-color var(--ac-motion-fast, 150ms) ease,
    box-shadow var(--ac-motion-fast, 150ms) ease,
    opacity var(--ac-motion-fast, 150ms) ease,
    transform var(--ac-motion-fast, 150ms) ease,
    outline-color var(--ac-motion-fast, 150ms) ease;
}

.em-action-btn svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
}

.em-action-btn.em-action-verify {
  background: var(--ac-accent-subtle, rgba(217, 119, 87, 0.1));
  color: var(--ac-accent, #d97757);
}

.em-action-btn.em-action-verify:hover {
  background: var(--ac-accent-subtle, rgba(217, 119, 87, 0.18));
}

.em-action-btn.em-action-edit {
  background: var(--ac-surface-muted, #f5f5f5);
  color: var(--ac-text-muted, #737373);
}

.em-action-btn.em-action-edit:hover {
  background: var(--ac-hover-bg, #e5e5e5);
  color: var(--ac-text, #262626);
}

.em-action-btn.em-action-delete {
  background: var(--ac-danger-subtle, rgba(178, 58, 53, 0.09));
  color: var(--ac-danger, #ef4444);
}

.em-action-btn.em-action-delete:hover {
  background: color-mix(in srgb, var(--ac-danger) 16%, transparent);
}

/* Bottom row: selector + tags */
.em-marker-row-bottom {
  display: flex;
  align-items: center;
  gap: 8px;
}

.em-marker-selector {
  font-size: 11px;
  font-family: var(--ac-font-mono, 'Monaco', 'Menlo', 'Ubuntu Mono', monospace);
  color: var(--ac-text-muted, #737373);
  background: var(--ac-surface-muted, #f5f5f5);
  padding: 2px 6px;
  border-radius: var(--ac-radius-xs, 4px);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: help;
}

.em-marker-tags {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.em-tag {
  font-size: 9px;
  padding: 2px 5px;
  background: transparent;
  color: var(--ac-text-muted, #a3a3a3);
  border: 1px solid var(--ac-border, #e5e5e5);
  border-radius: var(--ac-radius-xs, 4px);
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.3px;
}

/* Empty state button */
.em-empty-btn {
  margin-top: 16px;
  width: auto;
  padding: 0 24px;
}

/* Tab switch: enter only, so the previous view disappears immediately. */
.view-enter-active {
  transition:
    opacity 140ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    transform 140ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.view-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.view-leave-active {
  transition: none;
}

/* Marker editor modal, with a real leave transition. */
.modal-enter-active {
  transition: opacity 160ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.modal-enter-active .em-modal {
  transition:
    opacity 180ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    transform 180ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.modal-enter-from {
  opacity: 0;
}

.modal-enter-from .em-modal {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}

.modal-leave-active {
  transition: opacity 120ms ease;
}

.modal-leave-to {
  opacity: 0;
}

/* Workflow action toast */
.sp-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 2000;
  max-width: calc(100vw - 32px);
  padding: 10px 14px;
  transform: translateX(-50%);
  font-size: 13px;
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-float, 0 4px 20px -2px rgba(0, 0, 0, 0.15));
  background: var(--ac-surface, #ffffff);
  color: var(--ac-text, #1a1a1a);
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e7e5e4);
}

.sp-toast.warn {
  color: var(--ac-danger, #b91c1c);
  border-color: rgba(239, 68, 68, 0.35);
  background: var(--ac-danger-bg, #f9e6e3);
}

.sp-toast-enter-active,
.sp-toast-leave-active {
  transition:
    opacity 140ms ease,
    transform 140ms ease;
}

.sp-toast-enter-from,
.sp-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}
</style>
