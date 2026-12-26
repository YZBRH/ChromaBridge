<template>
  <div class="popup-container agent-theme" :data-agent-theme="agentTheme">
    <header class="header">
      <div class="brand">
        <img
          class="brand-logo"
          src="/icon/48.png"
          width="24"
          height="24"
          alt=""
          aria-hidden="true"
        />
        <div class="brand-text">
          <h1 class="header-title">{{ t('common.appName') }}</h1>
          <span class="version">v{{ appVersion }}</span>
        </div>
      </div>
      <div class="header-actions">
        <button
          class="theme-toggle"
          type="button"
          :title="t('popup.theme.title', { mode: themeModeLabel })"
          :aria-label="t('popup.theme.aria', { mode: themeModeLabel })"
          @click="cycleThemeMode"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" />
          </svg>
          <span>{{ themeModeLabel }}</span>
        </button>
        <LanguageToggle />
        <button
          class="icon-button"
          :title="t('popup.header.refresh')"
          :aria-label="t('popup.header.refresh')"
          :disabled="refreshing"
          @click="manualRefresh"
        >
          <RefreshIcon class="icon-small" />
        </button>
      </div>
    </header>

    <main class="content">
      <!-- sidePanel.open failures surface here so the click is not a silent no-op -->
      <p v-if="sidePanelErrorText" class="hint warn sidepanel-error" role="alert">
        {{ sidePanelErrorText }}
      </p>
      <!-- 连接与 MCP 接入（连接后自动折叠） -->
      <section class="card connection-card">
        <div
          ref="cardHeadRef"
          class="card-head card-head-toggle"
          role="button"
          tabindex="0"
          :aria-expanded="configExpanded"
          @click="toggleConfig"
          @keydown.enter.prevent="toggleConfig"
          @keydown.space.prevent="toggleConfig"
        >
          <h2 class="card-title">{{ t('popup.connection.title') }}</h2>
          <span :class="['pill', statusClass]">{{ statusText }}</span>
          <svg
            class="chevron"
            :class="{ rotated: configExpanded }"
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        </div>

        <div v-if="!configExpanded" class="compact-line">
          <span class="status-dot" :class="statusClass"></span>
          <span role="status" aria-live="polite">{{ statusDetail }}</span>
          <button class="link-button" @click.stop="expandConfig">
            {{ t('popup.connection.viewConfig') }}
          </button>
        </div>

        <Transition name="section-expand">
          <div v-if="configExpanded" ref="connectionBodyRef" class="connection-body">
            <div class="connection-body-inner">
              <div class="status-line">
                <span class="status-dot" :class="statusClass"></span>
                <span role="status" aria-live="polite">{{ statusDetail }}</span>
              </div>

              <div class="grid one">
                <label class="field">
                  <span>{{ t('popup.connection.port') }}</span>
                  <input
                    v-model.number="port"
                    type="number"
                    min="1"
                    max="65535"
                    @change="savePort"
                  />
                </label>
                <label v-if="!connected" class="field">
                  <span>{{ t('popup.connection.pairCode') }}</span>
                  <input
                    v-model.trim="pairToken"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="xxxx-xxxx-xxxx-xxxx-xxxx-xxxx-xxxx-xxxx"
                    @change="savePairTokenDraft"
                    @keyup.enter="handleConnect"
                  />
                </label>
              </div>

              <div class="row connect-row">
                <button
                  ref="connectButtonRef"
                  class="btn primary"
                  :disabled="connecting || !canConnect"
                  :title="canConnect ? undefined : t('popup.connection.enterPairCodeFirst')"
                  @click="handleConnect"
                >
                  <BoltIcon class="icon-small" />
                  {{
                    connecting
                      ? t('popup.connection.processing')
                      : connected
                        ? t('popup.connection.disconnect')
                        : pairToken
                          ? t('popup.connection.saveAndConnect')
                          : hasToken
                            ? t('popup.connection.reconnect')
                            : t('popup.connection.connect')
                  }}
                </button>
                <button class="btn ghost" :disabled="refreshing" @click="manualRefresh">
                  {{
                    refreshing ? t('popup.connection.refreshing') : t('popup.connection.refresh')
                  }}
                </button>
              </div>

              <Transition name="fade-slide">
                <p
                  v-if="pairMessageText"
                  :class="['hint', pairMessageKind]"
                  role="status"
                  aria-live="polite"
                >
                  {{ pairMessageText }}
                </p>
              </Transition>
              <Transition name="fade-slide">
                <p v-if="refreshMessageText" class="hint ok" role="status" aria-live="polite">
                  {{ refreshMessageText }}
                </p>
              </Transition>
              <Transition name="fade-slide">
                <p v-if="portMessageText" class="hint warn" role="status" aria-live="polite">
                  {{ portMessageText }}
                </p>
              </Transition>

              <div class="instance-block">
                <div class="instance-line">
                  <span class="instance-label">{{ t('popup.connection.instanceId') }}</span>
                  <code class="instance-id" :title="instanceId">{{
                    instanceId || t('popup.connection.generating')
                  }}</code>
                  <button class="link-button" :disabled="!instanceId" @click="copyInstanceId">{{
                    t('popup.common.copy')
                  }}</button>
                </div>
                <label class="field">
                  <span>{{ t('popup.connection.instanceAlias') }}</span>
                  <input
                    v-model.trim="instanceAlias"
                    type="text"
                    maxlength="64"
                    :placeholder="t('popup.connection.instanceAliasPlaceholder')"
                    @change="saveInstanceAlias"
                  />
                </label>
                <Transition name="fade-slide">
                  <p v-if="instanceMessageText" class="hint ok" role="status" aria-live="polite">
                    {{ instanceMessageText }}
                  </p>
                </Transition>
              </div>

              <p v-if="!connected" class="hint">
                {{ t('popup.connection.pairCodeHint') }}
              </p>

              <p class="hint">
                {{ t('popup.connection.silentHint') }}
              </p>

              <div class="mcp-block">
                <div class="mcp-head">
                  <h3 class="mcp-title">{{ t('popup.connection.mcpTitle') }}</h3>
                  <div class="segmented" @keydown="handleRovingKeydown">
                    <button
                      :class="{ active: configMode === 'stdio' }"
                      :aria-pressed="configMode === 'stdio'"
                      @click="selectConfigMode('stdio')"
                    >
                      {{ t('popup.connection.modeStdio') }}
                    </button>
                    <button
                      :class="{ active: configMode === 'http' }"
                      :aria-pressed="configMode === 'http'"
                      @click="selectConfigMode('http')"
                    >
                      HTTP
                    </button>
                  </div>
                </div>

                <pre class="config">{{ configText }}</pre>

                <div class="row">
                  <button class="btn primary" @click="copyConfig">
                    {{ copied ? t('popup.connection.copied') : t('popup.connection.copyConfig') }}
                  </button>
                  <button v-if="configMode === 'stdio'" class="btn ghost" @click="downloadBridge">
                    {{ t('popup.connection.downloadBridge') }}
                  </button>
                </div>
                <p v-if="copyMessageText" class="hint warn" role="status" aria-live="polite">
                  {{ copyMessageText }}
                </p>
                <p v-if="downloadMessageText" class="hint" role="status" aria-live="polite">
                  {{ downloadMessageText }}
                </p>

                <p class="hint">
                  {{
                    configMode === 'stdio'
                      ? t('popup.connection.stdioHint')
                      : t('popup.connection.httpHint')
                  }}
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </section>

      <!-- 录制与回放 -->
      <section class="card">
        <div class="card-head">
          <h2 class="card-title">{{ t('popup.recording.title') }}</h2>
          <span :class="['pill', recording ? 'pill-red recording-pill' : 'pill-gray']">
            {{ recording ? t('popup.recording.recording') : t('popup.recording.idle') }}
          </span>
        </div>

        <p class="hint">{{ t('popup.recording.hint') }}</p>

        <div class="row recording-actions">
          <button class="btn primary" :disabled="recording || busy" @click="startRecording">
            {{ t('popup.recording.start') }}
          </button>
          <button class="btn" :disabled="!recording || busy" @click="stopRecording">
            {{ t('popup.recording.stopAndSave') }}
          </button>
          <button class="btn ghost" @click="openWorkflows">
            {{ t('popup.recording.openWorkflows') }}
          </button>
        </div>

        <Transition name="fade-slide">
          <p
            v-if="recordMessageText"
            :class="['hint', recordMessageKind]"
            role="status"
            aria-live="polite"
          >
            {{ recordMessageText }}
          </p>
        </Transition>
      </section>

      <!-- 更多功能 -->
      <section class="card tools-card">
        <div class="card-head">
          <h2 class="card-title">{{ t('popup.tools.title') }}</h2>
          <span v-if="activeToolCount" class="tools-legend">
            <span class="tools-legend-dot" aria-hidden="true"></span>
            {{ t('popup.tools.enabledCount', { n: activeToolCount }) }}
          </span>
        </div>
        <div
          class="tools"
          @dragover.prevent
          @dragleave="onToolsDragLeave"
          @drop.prevent="onToolDrop"
        >
          <button
            v-for="item in orderedTools"
            :key="item.key"
            class="tool"
            :class="[
              `tool-${item.key}`,
              {
                'tool-dragging': dragToolKey === item.key,
                'tool-drag-over': dragOverToolKey === item.key,
              },
            ]"
            draggable="true"
            :data-tool-key="item.key"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            :aria-pressed="isToolActive(item.key)"
            :title="toolTitle(item.key)"
            @click="runTool(item.key)"
            @keydown="onToolKeydown(item.key, $event)"
            @dragstart="startToolDrag(item.key, $event)"
            @dragover.prevent="overTool(item.key)"
            @dragend="endToolDrag"
          >
            <svg
              class="icon-small"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              :stroke-width="item.strokeWidth ?? 1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path :d="item.icon" />
            </svg>
            <span>{{ item.title }}</span>
            <span v-if="isToolActive(item.key)" class="tool-status-dot" aria-hidden="true"></span>
          </button>
        </div>
        <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {{ toolReorderAnnouncementText }}
        </span>
        <Transition name="fade-slide">
          <p v-if="toolMessageText" class="hint" role="status" aria-live="polite">
            {{ toolMessageText }}
          </p>
        </Transition>
      </section>
    </main>

    <footer class="footer">
      <button class="footer-link" @click="openGuide">{{ t('popup.footer.guide') }}</button>
      <span class="footer-dot">·</span>
      <span class="footer-text">{{ appVersion }}</span>
    </footer>

    <AppDialogHost />
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { BACKGROUND_MESSAGE_TYPES } from '@/common/message-types';
import { normalizeWebToolkitSettings, type WebToolkitSettings } from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';
import {
  getInstanceAlias,
  getOrCreateInstanceId,
  setInstanceAlias,
} from '@/common/browser-instance';
import { useAgentTheme } from '../sidepanel/composables/useAgentTheme';
import { handleRovingKeydown } from '@/common/toolkit/roving';
import { mergeToolkitSlots, normalizeOrderList, sameOrder } from '@/common/toolkit/ui-sync';
import { resolveAppVersion } from '@/utils/app-version';
import {
  msg,
  rawMessage,
  resolveLocalizedMessage,
  type LocalizedMessage,
} from '@/common/i18n/localized-message';
import { BoltIcon, RefreshIcon } from './components/icons';
import { useDocumentTitle, useUiLocale } from '@/entrypoints/shared/composables';
import LanguageToggle from '@/entrypoints/shared/components/LanguageToggle.vue';
import AppDialogHost from '@/entrypoints/shared/components/AppDialogHost.vue';

const { t, locale } = useUiLocale();
useDocumentTitle(() => t('popup.documentTitle'));

const {
  theme: agentTheme,
  mode: agentThemeMode,
  cycleMode: cycleThemeMode,
  initTheme,
} = useAgentTheme();
const themeModeLabel = computed(() => {
  switch (agentThemeMode.value) {
    case 'auto':
      return t('popup.themeMode.auto');
    case 'light':
      return t('popup.themeMode.light');
    default:
      return t('popup.themeMode.dark');
  }
});

const appVersion = resolveAppVersion(chrome.runtime.getManifest());

const CONNECTED_CACHE_KEY = 'cmp.popup.connected.v1';
/**
 * Last known connection state, read synchronously so the card is laid out in
 * its final (collapsed) shape on the first paint. Reading it asynchronously
 * made the expanded config body animate away after status resolved, shifting
 * everything below it on every popup open (CLS ~0.22).
 */
function readCachedConnected(): boolean {
  try {
    return localStorage.getItem(CONNECTED_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

type ToolkitViewKey = 'network' | 'tech' | 'proxy' | 'privacy';
type QuickToolKey = 'edit' | 'marker' | 'manage' | 'script';
type PopupToolKey = QuickToolKey | ToolkitViewKey;
interface PopupToolItem {
  key: PopupToolKey;
  title: string;
  icon: string;
  strokeWidth?: number;
}

/**
 * All eight tiles in the 「更多功能」 card are one reorderable set: the four
 * page actions keep no privileged position over the four toolkit modules.
 */
const QUICK_TOOLS = computed<PopupToolItem[]>(() => [
  {
    key: 'edit',
    title: t('popup.tools.edit'),
    strokeWidth: 2,
    icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z',
  },
  {
    key: 'marker',
    title: t('popup.tools.marker'),
    strokeWidth: 2,
    icon: 'M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3zM6 6h.008v.008H6V6z',
  },
  {
    key: 'manage',
    title: t('popup.tools.manage'),
    strokeWidth: 1.5,
    icon: 'M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z',
  },
  {
    key: 'script',
    title: t('popup.tools.script'),
    strokeWidth: 2,
    icon: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z',
  },
]);
const TOOLKIT_TOOLS = computed<PopupToolItem[]>(() => [
  { key: 'network', title: t('popup.tools.network'), icon: 'M3 12h3l2.5 7 5-14L16 12h5' },
  {
    key: 'tech',
    title: t('popup.tools.tech'),
    icon: 'M12 3l8 4.5-8 4.5-8-4.5L12 3zM4 12l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5',
  },
  {
    key: 'proxy',
    title: t('popup.tools.proxy'),
    icon: 'M4 7h9a4 4 0 010 8H8l3-3M8 15l-3 3 3 3M17 4v5M14.5 6.5h5',
  },
  {
    key: 'privacy',
    title: t('popup.tools.privacy'),
    icon: 'M12 3l7 3v5.5c0 4.2-3 7.5-7 9.5-4-2-7-5.3-7-9.5V6l7-3zM9.5 12l1.8 1.8 3.5-3.6',
  },
]);
const TOOL_ITEMS = computed<PopupToolItem[]>(() => [...QUICK_TOOLS.value, ...TOOLKIT_TOOLS.value]);
const TOOL_TITLE_KEYS: Record<PopupToolKey, string> = {
  edit: 'popup.tools.edit',
  marker: 'popup.tools.marker',
  manage: 'popup.tools.manage',
  script: 'popup.tools.script',
  network: 'popup.tools.network',
  tech: 'popup.tools.tech',
  proxy: 'popup.tools.proxy',
  privacy: 'popup.tools.privacy',
};
const DEFAULT_TOOL_ORDER: PopupToolKey[] = TOOL_ITEMS.value.map((item) => item.key);
const DEFAULT_TOOLKIT_ORDER: ToolkitViewKey[] = ['network', 'tech', 'proxy', 'privacy'];

const TOOL_ORDER_CACHE_KEY = 'cmp.popup.toolOrder.v1';

function readCachedToolOrder(): PopupToolKey[] {
  try {
    const raw = localStorage.getItem(TOOL_ORDER_CACHE_KEY);
    if (raw) return normalizeToolOrder(JSON.parse(raw));
  } catch {
    // localStorage unavailable or corrupt — fall back to defaults
  }
  return [...DEFAULT_TOOL_ORDER];
}

// Seed synchronously so a reordered grid doesn't flash the default order
// before chrome.storage.local resolves (same pattern as CONNECTED_CACHE_KEY).
const toolOrder = ref<PopupToolKey[]>(readCachedToolOrder());
const orderedTools = computed(() =>
  toolOrder.value
    .map((key) => TOOL_ITEMS.value.find((item) => item.key === key))
    .filter((item): item is PopupToolItem => !!item),
);
const activeToolCount = computed(
  () => orderedTools.value.filter((item) => isToolActive(item.key)).length,
);
const dragToolKey = ref<PopupToolKey | ''>('');
const dragOverToolKey = ref<PopupToolKey | ''>('');
let suppressToolClick = false;
let dragOriginOrder: PopupToolKey[] = [];
let dragStartToolkit = '';
let toolDropped = false;
let pendingToolkitOrder: ToolkitViewKey[] | null = null;
let pendingToolOrder: PopupToolKey[] | null = null;
const toolReorderAnnouncement = ref<LocalizedMessage | null>(null);
const toolReorderAnnouncementText = computed(() =>
  resolveLocalizedMessage(toolReorderAnnouncement.value, t),
);

const toolkitSettings = ref<WebToolkitSettings | null>(null);
const editorActive = ref(false);
const markerActive = ref(false);
const enabledUserScriptCount = ref(0);

function toolkitModuleOn(key: ToolkitViewKey): boolean {
  const settings = toolkitSettings.value;
  if (!settings || settings.core?.pauseAll) return false;
  switch (key) {
    case 'network':
      return settings.network?.enabled === true || settings.ua?.enabled === true;
    case 'tech':
      return settings.tech?.enabled === true;
    case 'proxy':
      return settings.proxy?.enabled === true;
    case 'privacy':
      return settings.webrtc?.enabled === true;
  }
}

function isToolActive(key: PopupToolKey): boolean {
  switch (key) {
    case 'edit':
      return editorActive.value;
    case 'marker':
      return markerActive.value;
    case 'script':
      return enabledUserScriptCount.value > 0;
    case 'manage':
      return false;
    default:
      return toolkitModuleOn(key);
  }
}

function toolTitle(key: PopupToolKey): string {
  const label = TOOL_ITEMS.value.find((item) => item.key === key)?.title ?? '';
  const suffix = isToolActive(key) ? t('popup.tools.enabledSuffix') : '';
  return `${label}${suffix}${t('popup.tools.dragHint')}`;
}

async function pingTab(tabId: number, action: string): Promise<boolean> {
  try {
    const response = await Promise.race([
      chrome.tabs.sendMessage(tabId, { action }, { frameId: 0 }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
    ]);
    return response?.active === true;
  } catch {
    return false;
  }
}

let toolStatusSeq = 0;

async function loadToolStatus(): Promise<void> {
  const seq = ++toolStatusSeq;
  try {
    const [stored, tabs] = await Promise.all([
      chrome.storage.local.get([STORAGE_KEYS.WEB_TOOLKIT_SETTINGS, STORAGE_KEYS.USER_SCRIPTS]),
      chrome.tabs.query({ active: true, currentWindow: true }),
    ]);
    if (seq !== toolStatusSeq) return;
    toolkitSettings.value = normalizeWebToolkitSettings(stored[STORAGE_KEYS.WEB_TOOLKIT_SETTINGS]);
    const scripts = stored[STORAGE_KEYS.USER_SCRIPTS];
    enabledUserScriptCount.value = Array.isArray(scripts)
      ? scripts.filter((script) => script && (script as { enabled?: boolean }).enabled).length
      : 0;
    const tabId = tabs[0]?.id;
    if (typeof tabId === 'number') {
      const [editor, marker] = await Promise.all([
        pingTab(tabId, 'web_editor_ping_v2'),
        pingTab(tabId, 'element_marker_ping'),
      ]);
      if (seq !== toolStatusSeq) return;
      editorActive.value = editor;
      markerActive.value = marker;
    } else {
      editorActive.value = false;
      markerActive.value = false;
    }
  } catch {
    if (seq === toolStatusSeq) toolkitSettings.value = null;
  }
}

function onToolStatusStorage(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void {
  if (area !== 'local') return;
  const settingsChanged = !!changes[STORAGE_KEYS.WEB_TOOLKIT_SETTINGS];
  const scriptsChanged = !!changes[STORAGE_KEYS.USER_SCRIPTS];
  if (!settingsChanged && !scriptsChanged) return;
  // Invalidate any in-flight loadToolStatus() read: this event carries newer
  // values than that read may have observed.
  toolStatusSeq += 1;
  if (settingsChanged) {
    toolkitSettings.value = normalizeWebToolkitSettings(
      changes[STORAGE_KEYS.WEB_TOOLKIT_SETTINGS].newValue,
    );
  }
  if (scriptsChanged) {
    const scripts = changes[STORAGE_KEYS.USER_SCRIPTS].newValue;
    enabledUserScriptCount.value = Array.isArray(scripts)
      ? scripts.filter((script) => script && (script as { enabled?: boolean }).enabled).length
      : 0;
  }
}

function isToolkitKey(key: PopupToolKey): key is ToolkitViewKey {
  return DEFAULT_TOOLKIT_ORDER.includes(key as ToolkitViewKey);
}

function normalizeToolkitOrder(value: unknown): ToolkitViewKey[] {
  return normalizeOrderList(value, DEFAULT_TOOLKIT_ORDER);
}

function normalizeToolOrder(value: unknown): PopupToolKey[] {
  return normalizeOrderList(value, DEFAULT_TOOL_ORDER);
}

/** Keep the four toolkit slots in place, only swapping which module sits there. */
function mergeToolkitOrder(order: PopupToolKey[], toolkitOrder: ToolkitViewKey[]): PopupToolKey[] {
  return mergeToolkitSlots(order, isToolkitKey, toolkitOrder);
}

function cacheToolOrder(): void {
  try {
    localStorage.setItem(TOOL_ORDER_CACHE_KEY, JSON.stringify(toolOrder.value));
  } catch {
    // cache is optional
  }
}

async function loadToolOrder(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.POPUP_TOOL_ORDER,
      STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER,
    ]);
    const saved = stored[STORAGE_KEYS.POPUP_TOOL_ORDER];
    const sharedToolkit = stored[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER];
    const base = Array.isArray(saved) ? normalizeToolOrder(saved) : [...DEFAULT_TOOL_ORDER];
    // The sidepanel can be the newest writer while the popup is closed, so
    // always overlay its toolkit sub-order instead of trusting only the
    // copied subset inside popupToolOrder.
    toolOrder.value = Array.isArray(sharedToolkit)
      ? mergeToolkitOrder(base, normalizeToolkitOrder(sharedToolkit))
      : base;
    cacheToolOrder();
  } catch {
    toolOrder.value = [...DEFAULT_TOOL_ORDER];
  }
}

function toolkitOrderFromTools(): ToolkitViewKey[] {
  return toolOrder.value.filter(isToolkitKey);
}

function persistToolOrder(toolkitBaseline = dragStartToolkit): void {
  const nextToolkit = toolkitOrderFromTools();
  const payload: Record<string, unknown> = {
    [STORAGE_KEYS.POPUP_TOOL_ORDER]: [...toolOrder.value],
  };
  // Only touch the navigator's key when this drag actually moved a toolkit
  // tile; otherwise a quick-tile drag could clobber a newer sidepanel order.
  if (nextToolkit.join('|') !== toolkitBaseline) {
    payload[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER] = nextToolkit;
  }
  void chrome.storage.local.set(payload).catch(() => undefined);
  cacheToolOrder();
}

function onToolKeydown(key: PopupToolKey, event: KeyboardEvent): void {
  if (!event.altKey) return;
  // Alt+Left/Right is the browser back/forward shortcut, so use vertical keys.
  const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
  if (!direction) return;
  event.preventDefault();
  const from = toolOrder.value.indexOf(key);
  if (from < 0) return;
  const to = Math.max(0, Math.min(toolOrder.value.length - 1, from + direction));
  if (to === from) return;
  const baseline = toolkitOrderFromTools().join('|');
  const next = [...toolOrder.value];
  next.splice(from, 1);
  next.splice(to, 0, key);
  toolOrder.value = next;
  persistToolOrder(baseline);
  toolReorderAnnouncement.value = msg('popup.tools.reorderAnnouncement', {
    label: msg(TOOL_TITLE_KEYS[key]),
    index: to + 1,
    total: toolOrder.value.length,
  });
  void nextTick(() => {
    document
      .querySelector<HTMLElement>(`.tools [data-tool-key="${key}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  });
}

function moveToolKey(dragKey: PopupToolKey, targetKey: PopupToolKey): void {
  if (!dragKey || dragKey === targetKey) return;
  const next = [...toolOrder.value];
  const from = next.indexOf(dragKey);
  const to = next.indexOf(targetKey);
  if (from < 0 || to < 0) return;
  next.splice(from, 1);
  next.splice(to, 0, dragKey);
  toolOrder.value = next;
}

function startToolDrag(key: PopupToolKey, event: DragEvent): void {
  dragToolKey.value = key;
  dragOriginOrder = [...toolOrder.value];
  dragStartToolkit = toolkitOrderFromTools().join('|');
  toolDropped = false;
  suppressToolClick = true;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
  }
}

function overTool(key: PopupToolKey): void {
  if (!dragToolKey.value) return;
  if (dragToolKey.value !== key) moveToolKey(dragToolKey.value, key);
  // After the live move the dragged tile sits under the pointer; highlight
  // that slot instead of the tile it displaced.
  dragOverToolKey.value = dragToolKey.value;
}

function onToolsDragLeave(event: DragEvent): void {
  const container = event.currentTarget as HTMLElement | null;
  const to = event.relatedTarget as Node | null;
  if (container && to && container.contains(to)) return;
  dragOverToolKey.value = '';
}

function onToolDrop(): void {
  if (!dragToolKey.value) return;
  toolDropped = true;
  endToolDrag();
}

function endToolDrag(): void {
  // dragend fires again after onToolDrop already completed the drag; ignore it.
  if (!dragToolKey.value && !toolDropped) return;
  const dropped = toolDropped;
  const draggedKey = dragToolKey.value;
  const startOrder = [...dragOriginOrder];
  if (!dropped && dragOriginOrder.length) {
    // Esc or a release outside the grid: roll the live preview back.
    toolOrder.value = [...dragOriginOrder];
  }
  // Persist before clearing dragStartToolkit: persistToolOrder compares the
  // toolkit subsequence against that pre-drag snapshot.
  const toolkitChanged = toolkitOrderFromTools().join('|') !== dragStartToolkit;
  if (dropped && !sameOrder(toolOrder.value, startOrder)) persistToolOrder();
  // External writes can land while the pointer is down. Queue them in
  // onToolOrderStorage and apply/merge them now instead of discarding them.
  const beforePending = [...toolOrder.value];
  if (pendingToolOrder) {
    const adopted = [...pendingToolOrder];
    if (dropped && draggedKey) {
      // Keep the position the user just chose for the dragged tile while
      // adopting foreign quick-tool moves.
      const targetIndex = toolOrder.value.indexOf(draggedKey);
      const from = adopted.indexOf(draggedKey);
      if (from >= 0 && targetIndex >= 0 && from !== targetIndex) {
        adopted.splice(from, 1);
        adopted.splice(targetIndex, 0, draggedKey);
      }
    }
    toolOrder.value = adopted;
  }
  // A sidepanel/second-window toolkit write can land while the pointer is
  // down. Apply it after the drop too: keep the slot the user chose for a
  // dragged toolkit tile, but adopt the rest of the external order.
  if (pendingToolkitOrder) {
    if (!toolkitChanged) {
      toolOrder.value = mergeToolkitOrder(toolOrder.value, pendingToolkitOrder);
    } else if (dropped && draggedKey && isToolkitKey(draggedKey)) {
      const targetIndex = toolOrder.value.indexOf(draggedKey);
      const merged = mergeToolkitOrder(toolOrder.value, pendingToolkitOrder);
      const from = merged.indexOf(draggedKey);
      if (from >= 0 && targetIndex >= 0 && from !== targetIndex) {
        merged.splice(from, 1);
        merged.splice(targetIndex, 0, draggedKey);
      }
      toolOrder.value = merged;
    }
  }
  if (!sameOrder(toolOrder.value, beforePending)) {
    cacheToolOrder();
    const payload: Record<string, unknown> = {
      [STORAGE_KEYS.POPUP_TOOL_ORDER]: [...toolOrder.value],
    };
    const nextToolkit = toolkitOrderFromTools();
    // If the external toolkit order was merged with a dragged slot, publish the
    // merged result so the navigator and popup do not diverge.
    if (pendingToolkitOrder && !sameOrder(nextToolkit, pendingToolkitOrder)) {
      payload[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER] = nextToolkit;
    }
    void chrome.storage.local.set(payload).catch(() => undefined);
  }
  pendingToolOrder = null;
  pendingToolkitOrder = null;
  dragToolKey.value = '';
  dragOverToolKey.value = '';
  dragOriginOrder = [];
  dragStartToolkit = '';
  toolDropped = false;
  setTimeout(() => {
    suppressToolClick = false;
  }, 150);
}

function onToolOrderStorage(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void {
  if (area !== 'local') return;
  if (dragToolKey.value) {
    // Do not discard either order key while a drag owns the local preview.
    if (changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER]) {
      pendingToolkitOrder = normalizeToolkitOrder(
        changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER].newValue,
      );
    }
    if (changes[STORAGE_KEYS.POPUP_TOOL_ORDER]) {
      pendingToolOrder = normalizeToolOrder(changes[STORAGE_KEYS.POPUP_TOOL_ORDER].newValue);
    }
    return;
  }
  if (changes[STORAGE_KEYS.POPUP_TOOL_ORDER]) {
    const next = normalizeToolOrder(changes[STORAGE_KEYS.POPUP_TOOL_ORDER].newValue);
    // Ignore our own echo / a redundant write; re-writing it would loop.
    if (!sameOrder(next, toolOrder.value)) {
      toolOrder.value = next;
      cacheToolOrder();
    }
    return;
  }
  // Reordering inside the sidepanel's 「更多功能」 group should be reflected here.
  if (changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER]) {
    const merged = mergeToolkitOrder(
      toolOrder.value,
      normalizeToolkitOrder(changes[STORAGE_KEYS.SIDEPANEL_TOOLKIT_ORDER].newValue),
    );
    if (sameOrder(merged, toolOrder.value)) return;
    toolOrder.value = merged;
    cacheToolOrder();
    void chrome.storage.local
      .set({ [STORAGE_KEYS.POPUP_TOOL_ORDER]: [...toolOrder.value] })
      .catch(() => undefined);
  }
}

function runTool(key: PopupToolKey): void {
  if (suppressToolClick) return;
  switch (key) {
    case 'edit':
      void toggleWebEditor();
      return;
    case 'marker':
      void toggleElementMarker();
      return;
    case 'manage':
      openElementMarkers();
      return;
    case 'script':
      openUserScripts();
      return;
    default:
      openToolkitView(key);
  }
}

const connected = ref(false);
// True once at least one status probe has returned; drives a neutral
// "checking" status so a connected user never sees a flash of "未连接".
const statusChecked = ref(false);
// Connection and MCP configuration share one card; once connected it collapses
// so the popup opens on the compact status view.
const configExpanded = ref(!readCachedConnected());
const cardHeadRef = ref<HTMLElement | null>(null);
const connectionBodyRef = ref<HTMLElement | null>(null);
const connectButtonRef = ref<HTMLButtonElement | null>(null);

/**
 * Whether focus inside the connection body should block automatic collapse.
 *
 * A successful click-to-connect leaves the Connect button as the focused
 * element, back inside the body we are about to collapse. Counting that as
 * "user is still interacting" kept the card expanded forever, so the connect
 * button itself is treated as non-interaction. Inputs (port / pair code) and
 * other controls still block the collapse while focused.
 */
function connectionBodyBlocksCollapse(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !connectionBodyRef.value?.contains(active)) return false;
  return active !== connectButtonRef.value;
}

/** Collapse/expand while keeping keyboard focus off a removed subtree. */
function toggleConfig() {
  const hadFocus = !!connectionBodyRef.value?.contains(document.activeElement);
  configExpanded.value = !configExpanded.value;
  if (hadFocus || !configExpanded.value) {
    void nextTick(() => cardHeadRef.value?.focus({ preventScroll: true }));
  }
}

/** Expand from the compact “查看配置” link, which is removed on expand. */
function expandConfig() {
  configExpanded.value = true;
  void nextTick(() => {
    const first = connectionBodyRef.value?.querySelector<HTMLElement>(
      'input, select, textarea, button',
    );
    (first ?? cardHeadRef.value)?.focus({ preventScroll: true });
  });
}

watch(connected, (value) => {
  try {
    localStorage.setItem(CONNECTED_CACHE_KEY, value ? '1' : '0');
  } catch {
    // storage unavailable — collapse state simply won't be cached
  }
  // Never collapse the config while the user is editing it: the collapse
  // removes the focused subtree and makes the connection feel flaky. The
  // Connect button is excluded because it is the action that triggers this
  // state change (and often keeps focus after being clicked).
  const hadFocus = connectionBodyBlocksCollapse();
  if (!hadFocus) {
    configExpanded.value = !value;
    if (!configExpanded.value) {
      void nextTick(() => cardHeadRef.value?.focus({ preventScroll: true }));
    }
  }
});
const connecting = ref(false);
const serverRunning = ref(false);
const activePort = ref<number | null>(null);
const portMessage = ref<LocalizedMessage | null>(null);
const downloadMessage = ref<LocalizedMessage | null>(null);
const copyMessage = ref<LocalizedMessage | null>(null);
const sidePanelError = ref<LocalizedMessage | null>(null);
const refreshMessage = ref<LocalizedMessage | null>(null);
const refreshing = ref(false);
const port = ref(12307);
const hasPortPreference = ref(false);
const configMode = ref<'stdio' | 'http'>('stdio');
const copied = ref(false);

const recording = ref(false);
const busy = ref(false);
const recordMessage = ref<LocalizedMessage | null>(null);
const recordMessageKind = ref<'ok' | 'warn'>('ok');
const toolMessage = ref<LocalizedMessage | null>(null);
const pairToken = ref('');
const pairMessage = ref<LocalizedMessage | null>(null);
const pairMessageKind = ref<'ok' | 'warn'>('ok');
const hasToken = ref(true);
const storedPairToken = ref('');
const authError = ref('');

const instanceId = ref('');
const instanceAlias = ref('');
const instanceMessage = ref<LocalizedMessage | null>(null);

const sidePanelErrorText = computed(() => resolveLocalizedMessage(sidePanelError.value, t));
const pairMessageText = computed(() => resolveLocalizedMessage(pairMessage.value, t));
const refreshMessageText = computed(() => resolveLocalizedMessage(refreshMessage.value, t));
const portMessageText = computed(() => resolveLocalizedMessage(portMessage.value, t));
const instanceMessageText = computed(() => resolveLocalizedMessage(instanceMessage.value, t));
const copyMessageText = computed(() => resolveLocalizedMessage(copyMessage.value, t));
const downloadMessageText = computed(() => resolveLocalizedMessage(downloadMessage.value, t));
const recordMessageText = computed(() => resolveLocalizedMessage(recordMessage.value, t));
const toolMessageText = computed(() => resolveLocalizedMessage(toolMessage.value, t));

let statusTimer: ReturnType<typeof setInterval> | null = null;
let currentWindowId: number | null = null;

const AUTH_ERROR_KEYS: Record<string, string> = {
  invalid_proof: 'popup.auth.invalidProof',
  auth_required: 'popup.auth.invalidProof',
  auth_timeout: 'popup.auth.timeout',
  invalid_server_proof: 'popup.auth.invalidServerProof',
  invalid_pair_token: 'popup.auth.invalidPairToken',
  crypto_error: 'popup.auth.cryptoError',
  missing_pair_token: 'popup.auth.missingPairToken',
};

function authErrorParam(reason: string): LocalizedMessage {
  const key = AUTH_ERROR_KEYS[reason];
  return key ? msg(key) : rawMessage(reason);
}

const authErrorText = computed(() => {
  const reason = authError.value;
  if (!reason) return '';
  return resolveLocalizedMessage(authErrorParam(reason), t);
});

function thrownErrorParam(error: any): LocalizedMessage {
  return rawMessage(error?.message || String(error));
}

const statusClass = computed(() => {
  if (!statusChecked.value) return 'pill-amber';
  if (!connected.value) return hasToken.value ? 'pill-red' : 'pill-amber';
  return serverRunning.value ? 'pill-green' : 'pill-amber';
});

const statusText = computed(() => {
  if (!statusChecked.value) return t('popup.status.checking');
  if (!connected.value) {
    return hasToken.value ? t('popup.status.disconnected') : t('popup.status.unpaired');
  }
  return serverRunning.value
    ? t('popup.status.connected')
    : t('popup.status.connectedRelayNotReady');
});

const statusDetail = computed(() => {
  if (!statusChecked.value) return t('popup.status.checkingDetail');
  if (!connected.value) {
    if (authError.value) {
      return t('popup.status.pairFailedDetail', { error: authErrorText.value });
    }
    if (!hasToken.value) {
      return t('popup.status.unpairedDetail');
    }
    return t('popup.status.disconnectedDetail');
  }
  return serverRunning.value
    ? t('popup.status.relayRunningAt', { port: activePort.value ?? port.value })
    : t('popup.status.relayNotReporting');
});

const canConnect = computed(
  () => connected.value || hasToken.value || pairToken.value.trim().length > 0,
);

const configText = computed(() => {
  const token = storedPairToken.value || t('popup.connection.tokenPlaceholder');
  if (configMode.value === 'stdio') {
    return JSON.stringify(
      {
        mcpServers: {
          chromabridge: {
            command: 'node',
            args: ['/absolute/path/to/chromabridge-bridge.mjs', '--stdio'],
            env: { CHROME_MCP_BRIDGE_TOKEN: token },
          },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        chromabridge: {
          type: 'streamable-http',
          url: `http://127.0.0.1:${port.value}/mcp`,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
});

function normalizePairTokenInput(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]/g, '');
}

function formatPairToken(raw: string): string {
  const normalized = normalizePairTokenInput(raw);
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized;
}

async function loadPort() {
  try {
    const stored = await chrome.storage.local.get([
      'nativeServerPort',
      'nativePairToken',
      'mcpConfigMode',
    ]);
    if (typeof stored.nativeServerPort === 'number') {
      port.value = stored.nativeServerPort;
      hasPortPreference.value = true;
    }
    if (typeof stored.nativePairToken === 'string' && stored.nativePairToken.trim()) {
      hasToken.value = true;
      storedPairToken.value = normalizePairTokenInput(stored.nativePairToken);
      pairToken.value = formatPairToken(storedPairToken.value);
    }
    if (stored.mcpConfigMode === 'http' || stored.mcpConfigMode === 'stdio') {
      configMode.value = stored.mcpConfigMode;
    }
  } catch {
    // keep defaults
  }
}

async function savePort() {
  const value = Math.max(1, Math.min(65535, Number(port.value) || 12307));
  port.value = value;
  hasPortPreference.value = true;
  await chrome.storage.local.set({ nativeServerPort: value });
  if (connected.value && activePort.value !== null && activePort.value !== value) {
    portMessage.value = msg('popup.connection.portSavedReconnect', {
      port: activePort.value,
    });
  } else {
    portMessage.value = null;
  }
}

async function loadInstance() {
  try {
    const [id, alias] = await Promise.all([getOrCreateInstanceId(), getInstanceAlias()]);
    instanceId.value = id;
    instanceAlias.value = alias;
  } catch {
    // keep empty state
  }
}

async function saveInstanceAlias() {
  try {
    const saved = await setInstanceAlias(instanceAlias.value);
    instanceAlias.value = saved;
    const message = msg(saved ? 'popup.connection.aliasSaved' : 'popup.connection.aliasCleared');
    instanceMessage.value = message;
    setTimeout(() => {
      if (instanceMessage.value === message) {
        instanceMessage.value = null;
      }
    }, 2000);
  } catch {
    instanceMessage.value = msg('popup.connection.saveFailed');
  }
}

async function copyInstanceId() {
  if (!instanceId.value) return;
  try {
    await navigator.clipboard.writeText(instanceId.value);
    instanceMessage.value = msg('popup.connection.instanceIdCopied');
  } catch {
    instanceMessage.value = msg('popup.connection.copyFailedManual');
  }
}

async function savePairTokenDraft() {
  const normalized = normalizePairTokenInput(pairToken.value);

  if (!normalized) return;
  if (!/^[0-9a-f]{32,}$/.test(normalized)) {
    pairMessage.value = msg('popup.connection.invalidPairFormat');
    pairMessageKind.value = 'warn';
    return;
  }
  pairToken.value = formatPairToken(normalized);
  storedPairToken.value = normalized;
  hasToken.value = true;
  await chrome.storage.local.set({ nativePairToken: normalized });
  const savedMessage = msg('popup.connection.pairSaved');
  pairMessage.value = savedMessage;
  pairMessageKind.value = 'ok';
  setTimeout(() => {
    if (pairMessage.value === savedMessage) pairMessage.value = null;
  }, 2000);
}

async function selectConfigMode(mode: 'stdio' | 'http') {
  configMode.value = mode;
  try {
    await chrome.storage.local.set({ mcpConfigMode: mode });
  } catch {
    // Preference persistence is best-effort.
  }
}

async function refreshStatus() {
  try {
    const res = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.GET_SERVER_STATUS,
    });
    if (res?.serverStatus) {
      serverRunning.value = !!res.serverStatus.isRunning;
      if (typeof res.serverStatus.port === 'number') activePort.value = res.serverStatus.port;
      // Only seed the port from status when the user has no explicit preference;
      // otherwise the 2s poll would overwrite what they are typing.
      if (
        typeof res.serverStatus.port === 'number' &&
        !connected.value &&
        !hasPortPreference.value
      ) {
        port.value = res.serverStatus.port;
      }
    }
    if (typeof res?.connected === 'boolean') connected.value = res.connected;
    if (typeof res?.pairingRequired === 'boolean') hasToken.value = !res.pairingRequired;
    authError.value = typeof res?.authError === 'string' ? res.authError : '';
    // A transient failure banner must not sit next to a green "已连接" pill.
    if (connected.value && pairMessageKind.value === 'warn') {
      pairMessage.value = null;
    }
  } catch {
    // background may be waking up; retry via timer
  } finally {
    statusChecked.value = true;
  }
}

async function handleConnect() {
  if (connecting.value) return;
  connecting.value = true;
  pairMessage.value = null;
  try {
    if (connected.value) {
      await chrome.runtime.sendMessage({ type: 'disconnect_native' });
      connected.value = false;
      serverRunning.value = false;
      activePort.value = null;
      return;
    }

    const token = pairToken.value.trim();
    const payload: Record<string, unknown> = {
      type: 'connectNative',
      port: Number(port.value) || 12307,
    };
    if (token) payload.token = token;

    const res = await chrome.runtime.sendMessage(payload);
    connected.value = !!res?.connected;
    if (typeof res?.pairingRequired === 'boolean') hasToken.value = !res.pairingRequired;
    authError.value = typeof res?.authError === 'string' ? res.authError : '';

    if (connected.value) {
      pairMessage.value = msg(
        token ? 'popup.connection.pairSuccess' : 'popup.connection.reconnected',
      );
      pairMessageKind.value = 'ok';
      portMessage.value = null;
      const normalized = token ? normalizePairTokenInput(token) : storedPairToken.value;
      if (normalized) {
        storedPairToken.value = normalized;
        pairToken.value = formatPairToken(normalized);
      }
      hasPortPreference.value = true;
      await chrome.storage.local.set({ nativeServerPort: port.value });
    } else {
      if (token) {
        const reason = res?.error
          ? rawMessage(res.error)
          : authError.value
            ? authErrorParam(authError.value)
            : msg('popup.connection.pairFailedFallback');
        pairMessage.value = msg('popup.connection.pairFailed', { reason });
      } else {
        const reason = authError.value
          ? authErrorParam(authError.value)
          : msg('popup.connection.connectFailedFallback');
        pairMessage.value = msg('popup.connection.connectFailed', { reason });
      }
      pairMessageKind.value = 'warn';
    }
    await refreshStatus();
  } catch (e: any) {
    pairMessage.value = msg('popup.connection.connectFailed', {
      reason: thrownErrorParam(e),
    });
    pairMessageKind.value = 'warn';
  } finally {
    connecting.value = false;
  }
}

async function copyConfig() {
  try {
    await navigator.clipboard.writeText(configText.value);
    copied.value = true;
    copyMessage.value = null;
    setTimeout(() => (copied.value = false), 1500);
  } catch (error: any) {
    copied.value = false;
    copyMessage.value = msg('popup.connection.copyConfigFailed', {
      reason: error?.message
        ? rawMessage(error.message)
        : msg('popup.connection.clipboardUnavailable'),
    });
  }
}

async function downloadBridge() {
  downloadMessage.value = null;
  try {
    await chrome.downloads.download({
      url: chrome.runtime.getURL('bridge/chromabridge-bridge.mjs'),
      filename: 'chromabridge-bridge.mjs',
      saveAs: false,
    });
    downloadMessage.value = msg('popup.connection.downloadStarted');
  } catch (error: any) {
    downloadMessage.value = msg('popup.connection.downloadFailed', {
      reason: thrownErrorParam(error),
    });
  }
}

async function manualRefresh() {
  if (refreshing.value) return;
  refreshing.value = true;
  refreshMessage.value = null;
  try {
    await refreshStatus();
    refreshMessage.value = msg(
      connected.value
        ? 'popup.connection.statusRefreshed'
        : 'popup.connection.statusRefreshedStillDisconnected',
    );
  } finally {
    refreshing.value = false;
    setTimeout(() => (refreshMessage.value = null), 1800);
  }
}

async function refreshRecording() {
  try {
    const res = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.RR_GET_RECORDING_STATUS,
    });
    if (res?.success) recording.value = res.status === 'recording';
  } catch {
    // ignore
  }
}

async function startRecording() {
  if (busy.value || recording.value) return;
  busy.value = true;
  recordMessage.value = null;
  try {
    const res = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.RR_START_RECORDING,
      meta: {
        name: t('popup.recording.flowName', { time: new Date().toLocaleString(locale.value) }),
      },
    });
    if (res?.success) {
      recording.value = true;
      recordMessage.value = msg('popup.recording.started');
      recordMessageKind.value = 'ok';
    } else {
      recordMessage.value = msg('popup.recording.startFailed', {
        reason: res?.error ? rawMessage(res.error) : msg('popup.recording.startFailedFallback'),
      });
      recordMessageKind.value = 'warn';
    }
  } catch (error: any) {
    recordMessage.value = msg('popup.recording.startFailed', {
      reason: thrownErrorParam(error),
    });
    recordMessageKind.value = 'warn';
  } finally {
    busy.value = false;
  }
}

async function stopRecording() {
  if (busy.value || !recording.value) return;
  busy.value = true;
  try {
    const res = await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.RR_STOP_RECORDING,
    });
    recording.value = false;
    if (res?.success) {
      if (res.v3Saved) {
        recordMessage.value = msg('popup.recording.saved');
        recordMessageKind.value = 'ok';
      } else {
        recordMessage.value = msg('popup.recording.syncFailed', {
          reason: res.v3Error ? rawMessage(res.v3Error) : msg('popup.common.unknownReason'),
        });
        recordMessageKind.value = 'warn';
      }
    } else {
      recordMessage.value = msg('popup.recording.stopFailed', {
        reason: res?.error ? rawMessage(res.error) : msg('popup.common.unknownReason'),
      });
      recordMessageKind.value = 'warn';
    }
  } catch (error: any) {
    recordMessage.value = msg('popup.recording.stopFailed', {
      reason: thrownErrorParam(error),
    });
    recordMessageKind.value = 'warn';
  } finally {
    busy.value = false;
  }
}

function reportSidePanelOpenFailure(error: any): void {
  const message = error?.message || String(error);
  console.warn('打开侧边栏失败:', error);
  sidePanelError.value = msg('popup.sidePanel.openFailed', { reason: rawMessage(message) });
  // The popup stays open on failure; drop the pending request so a later
  // sidepanel open does not jump to a tab the user never actually reached.
  void chrome.storage.local
    .remove([
      STORAGE_KEYS.SIDEPANEL_ACTIVE_TAB,
      STORAGE_KEYS.SIDEPANEL_REQUEST_SEQ,
      STORAGE_KEYS.SIDEPANEL_REQUEST_WINDOW,
    ])
    .catch(() => undefined);
  void chrome.storage.local
    .set({ [STORAGE_KEYS.SIDEPANEL_LAST_OPEN_ERROR]: message })
    .catch(() => undefined);
}

function openSidepanel(
  tab: 'workflows' | 'element-markers' | 'userscripts' | 'toolkit',
  toolkitView?: 'network' | 'tech' | 'proxy' | 'privacy',
) {
  // sidePanel.open() must be called synchronously inside the click gesture.
  // Persist the request atomically; the sequence key makes the sidepanel react
  // even when tab/view already hold the requested values (identical writes do
  // not emit storage.onChanged).
  sidePanelError.value = null;
  const request: Record<string, unknown> = {
    [STORAGE_KEYS.SIDEPANEL_ACTIVE_TAB]: tab,
    [STORAGE_KEYS.SIDEPANEL_REQUEST_SEQ]: crypto.randomUUID(),
  };
  if (tab === 'toolkit' && toolkitView) {
    request[STORAGE_KEYS.SIDEPANEL_TOOLKIT_VIEW] = toolkitView;
  }
  // Tag the request with the window it came from. Other windows' sidepanels
  // read the same storage area and must ignore it.
  if (typeof currentWindowId === 'number') {
    request[STORAGE_KEYS.SIDEPANEL_REQUEST_WINDOW] = currentWindowId;
  }
  void chrome.storage.local.set(request).catch(() => {});
  const windowId = currentWindowId ?? chrome.windows.WINDOW_ID_CURRENT;
  try {
    void chrome.sidePanel
      .open({ windowId })
      .then(() => {
        void chrome.storage.local
          .set({ [STORAGE_KEYS.SIDEPANEL_LAST_OPEN_AT]: Date.now() })
          .catch(() => {});
        window.close();
      })
      .catch(reportSidePanelOpenFailure);
  } catch (error: any) {
    reportSidePanelOpenFailure(error);
  }
}

function openWorkflows() {
  void openSidepanel('workflows');
}

function openElementMarkers() {
  void openSidepanel('element-markers');
}

function openUserScripts() {
  void openSidepanel('userscripts');
}

function openToolkitView(view: ToolkitViewKey) {
  if (suppressToolClick) return;
  void openSidepanel('toolkit', view);
}

/** Close the popup, or the pinned popup.html tab if it was opened as a tab. */
function closeExtensionUi() {
  try {
    window.close();
  } catch {
    // ignore
  }
  chrome.tabs
    .getCurrent()
    .then((tab) => {
      if (tab?.id !== undefined) void chrome.tabs.remove(tab.id);
    })
    .catch(() => {
      // Not running in a tab (normal popup) - window.close() handled it.
    });
}

async function toggleWebEditor() {
  try {
    await chrome.runtime.sendMessage({ type: BACKGROUND_MESSAGE_TYPES.WEB_EDITOR_TOGGLE });
    // The overlay is now active on the page; close the popup/tab so the user
    // can interact with it without closing the extension UI manually.
    closeExtensionUi();
  } catch (error: any) {
    toolMessage.value = msg('popup.tools.toggleFailed', {
      reason: thrownErrorParam(error),
    });
  }
}

async function toggleElementMarker() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      toolMessage.value = msg('popup.tools.noActiveTab');
      return;
    }
    await chrome.runtime.sendMessage({
      type: BACKGROUND_MESSAGE_TYPES.ELEMENT_MARKER_TOGGLE,
      tabId: tab.id,
    });
    // Same as the web editor: close the extension UI once the marker overlay
    // is running on the page.
    closeExtensionUi();
  } catch (error: any) {
    toolMessage.value = msg('popup.tools.enableFailed', {
      reason: thrownErrorParam(error),
    });
  }
}

async function openGuide() {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
    window.close();
  } catch {
    // ignore
  }
}

function onRuntimeMessage(message: { type?: string }) {
  if (message?.type === BACKGROUND_MESSAGE_TYPES.SERVER_STATUS_CHANGED) {
    void refreshStatus();
  }
}

let toolStatusRefreshTimer: ReturnType<typeof setTimeout> | null = null;

/** Status dots depend on the active tab; refresh them without thrashing. */
function scheduleToolStatusRefresh(): void {
  if (toolStatusRefreshTimer) clearTimeout(toolStatusRefreshTimer);
  toolStatusRefreshTimer = setTimeout(() => {
    toolStatusRefreshTimer = null;
    void loadToolStatus();
  }, 120);
}

function onToolsTabActivated(): void {
  scheduleToolStatusRefresh();
}

function onToolsTabUpdated(_tabId: number, changeInfo: chrome.tabs.TabChangeInfo): void {
  if (changeInfo.status || changeInfo.url) scheduleToolStatusRefresh();
}

onMounted(async () => {
  // Resolve the window first: openSidepanel() tags requests with it so sibling
  // windows' sidepanels know to ignore them.
  try {
    const current = await chrome.windows.getCurrent();
    currentWindowId = current.id ?? null;
  } catch {
    currentWindowId = null;
  }
  // Hydrate the order before subscribing: an early storage event must not be
  // overwritten by the initial read resolving afterwards.
  await loadToolOrder();
  chrome.storage.onChanged.addListener(onToolOrderStorage);
  // Status uses a sequence guard (onToolStatusStorage bumps it), so it can
  // subscribe first and load concurrently without delaying theme startup.
  chrome.storage.onChanged.addListener(onToolStatusStorage);
  void loadToolStatus();
  chrome.tabs.onActivated.addListener(onToolsTabActivated);
  chrome.tabs.onUpdated.addListener(onToolsTabUpdated);
  // Reset any stale deep-link path installed by older versions.
  void chrome.sidePanel?.setOptions?.({ path: 'sidepanel.html', enabled: true }).catch(() => {});
  await initTheme();
  await loadPort();
  await loadInstance();
  await refreshStatus();
  configExpanded.value = !connected.value;
  await refreshRecording();
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  statusTimer = setInterval(() => {
    void refreshStatus();
    void refreshRecording();
  }, 2000);
});

onUnmounted(() => {
  if (statusTimer) clearInterval(statusTimer);
  if (toolStatusRefreshTimer) {
    clearTimeout(toolStatusRefreshTimer);
    toolStatusRefreshTimer = null;
  }
  chrome.storage.onChanged.removeListener(onToolOrderStorage);
  chrome.storage.onChanged.removeListener(onToolStatusStorage);
  try {
    chrome.tabs.onActivated.removeListener(onToolsTabActivated);
    chrome.tabs.onUpdated.removeListener(onToolsTabUpdated);
  } catch {
    // ignore
  }
  try {
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  } catch {
    // ignore
  }
});
</script>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.popup-container {
  width: 400px;
  height: 600px;
  display: flex;
  flex-direction: column;
  /* Full-bleed theme canvas: Chrome clips the native popup window at its own
     corners, so an inset radius/ring would only draw an inner rounded outline. */
  background: var(--ac-bg, #f6f4ef);
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  color: var(--ac-text, #211f1b);
  container-type: inline-size;
}

.header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 16px 20px 8px;
}

.header-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.theme-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text, #211f1b);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.theme-toggle:hover {
  background: var(--ac-hover-bg, #ece8df);
}

.theme-toggle:focus-visible {
  outline: 2px solid var(--ac-accent, #ac4d2f);
  outline-offset: 2px;
}

@media (max-width: 360px) {
  .theme-toggle {
    padding: 0 6px;
  }
  .theme-toggle span {
    display: none;
  }
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.brand-logo {
  display: block;
  width: 24px;
  height: 24px;
  flex: none;
}

.brand-text {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.header-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  color: var(--ac-text, #211f1b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.version {
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  white-space: nowrap;
  flex: none;
}

/* The popup canvas is always 400px wide; container queries keep the header
   layout correct regardless of the viewport the page is opened in. The
   version is already shown in the footer, so drop it here to give the English
   brand + three controls room to breathe without clipping. */
@container (max-width: 420px) {
  .header {
    padding: 16px 14px 8px;
    gap: 6px;
  }
  .header-actions {
    gap: 3px;
  }
  .version {
    display: none;
  }
}

.icon-button {
  border: none;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  padding: 6px;
  min-width: 32px;
  min-height: 32px;
  border-radius: 50%;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    opacity 0.2s ease,
    transform 0.2s ease,
    outline-color 0.2s ease;
}

.icon-button:hover {
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
}

.icon-button:active:not(:disabled) {
  transform: scale(0.96);
}

.content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 24px 12px;
  scrollbar-width: none;
}

.content::-webkit-scrollbar {
  display: none;
}

.card {
  background: var(--ac-surface, #fffefb);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow:
    inset 0 0 0 1px var(--ac-border, #e2ddd2),
    var(--ac-shadow-card, 0 1px 2px rgba(56, 45, 30, 0.06));
  padding: 16px;
  margin-bottom: 24px;
}

/* The last card's bottom margin would otherwise force a few pixels of
   invisible scroll in the 600px popup. */
.content > .card:last-child {
  margin-bottom: 16px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--ac-text, #374151);
}

.pill {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  white-space: nowrap;
}

.pill-green {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}

.pill-amber {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}

.pill-red {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}

.recording-pill {
  position: relative;
}

/* Pulse the halo's opacity instead of animating box-shadow, so recording
   stays on the compositor. */
.recording-pill::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: inherit;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ac-danger) 35%, transparent);
  opacity: 0.25;
  animation: pulse-recording 1.5s ease-in-out infinite;
  pointer-events: none;
}

@keyframes pulse-recording {
  0%,
  100% {
    opacity: 0.2;
  }
  50% {
    opacity: 0.75;
  }
}

.pill-gray {
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}

.status-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ac-text-muted, #475569);
  margin-bottom: 12px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-dot.pill-green {
  background: var(--ac-success, #1b7046);
  padding: 0;
}

.status-dot.pill-amber {
  background: var(--ac-warning, #85560f);
  padding: 0;
}

.status-dot.pill-red {
  background: var(--ac-danger, #b23a35);
  padding: 0;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 12px;
}

.grid.one {
  grid-template-columns: 1fr;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
  color: var(--ac-text-muted, #5d574d);
}

.field input,
.field select {
  width: 100%;
  padding: 12px;
  border: 1px solid var(--ac-border-strong, #d1d5db);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f8fafc);
  color: var(--ac-text, #1e293b);
  font-size: 14px;
  box-shadow: var(--ac-shadow-card, 0 1px 2px rgba(56, 45, 30, 0.06));
  outline: none;
}

.field input:focus,
.field select:focus {
  border-color: var(--ac-focus-color, var(--ac-accent, #ac4d2f));
  box-shadow: 0 0 0 3px var(--ac-focus-ring, rgba(172, 77, 47, 0.28));
}

.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 16px;
  min-height: 40px;
  border-radius: var(--ac-radius-button, 8px);
  border: 1px solid var(--ac-border-strong, #c9c2b4);
  background: var(--ac-surface, #fffefb);
  color: var(--ac-text, #211f1b);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 120ms) ease,
    color var(--ac-motion-fast, 120ms) ease,
    border-color var(--ac-motion-fast, 120ms) ease,
    box-shadow var(--ac-motion-fast, 120ms) ease,
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease,
    outline-color var(--ac-motion-fast, 120ms) ease;
}

.btn:hover:not(:disabled) {
  background: var(--ac-hover-bg, #ece8df);
  border-color: var(--ac-text-subtle, #6f685c);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.primary {
  background: var(--ac-accent, #ac4d2f);
  border-color: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
  font-weight: 600;
  padding: 10px 16px;
  box-shadow: var(--ac-shadow-card, 0 1px 2px rgba(56, 45, 30, 0.06));
}

.btn.primary:hover:not(:disabled) {
  background: var(--ac-accent-hover, #963f26);
  border-color: var(--ac-accent-hover, #963f26);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
}

.btn.ghost {
  background: transparent;
  border-color: var(--ac-border, #e2ddd2);
  color: var(--ac-text-muted, #5d574d);
}

.btn.ghost:hover:not(:disabled) {
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
}

/* Keep the three recording actions on one row for both locales: tighter
   inline padding plus grow-to-fill avoids a lone wrapped third button. Wrap
   stays enabled as a safety net for unusually wide fonts. */
.recording-actions {
  gap: 6px;
}
.recording-actions .btn {
  flex: 1 1 auto;
  padding-inline: 8px;
  white-space: nowrap;
}

.segmented {
  display: inline-flex;
  background: var(--ac-surface-muted, #f1f5f9);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 2px;
  gap: 2px;
}

.segmented button {
  border: none;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 11px;
  padding: 4px 8px;
  min-height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* Concentric with the 2px-padded segmented track (8px - 2px = 6px). */
  border-radius: max(0px, calc(var(--ac-radius-inner, 8px) - 2px));
  cursor: pointer;
  transition:
    background-color 150ms ease,
    color 150ms ease,
    box-shadow 150ms ease;
}

.segmented button:focus-visible {
  outline-offset: -2px;
}

.segmented button.active {
  background: var(--ac-surface-raised, var(--ac-surface, #fffefb));
  color: var(--ac-text, #211f1b);
  box-shadow: var(--ac-shadow-segment, 0 1px 2px rgba(56, 45, 30, 0.12));
}

.config {
  margin: 0 0 10px;
  padding: 12px;
  border: 1px solid var(--ac-code-border, #ddd6c9);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-code-bg, #f3efe7);
  color: var(--ac-code-text, #29251f);
  font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 200px;
  overflow-y: auto;
}

.instance-block {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed var(--ac-border, #e5e7eb);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.instance-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.instance-label {
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  flex: none;
}

.instance-id {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
  font-size: 11px;
  color: var(--ac-text-muted, #374151);
}

.link-button {
  flex: none;
  background: none;
  border: none;
  padding: 4px 2px;
  min-height: 32px;
  min-width: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ac-link, #ac4d2f);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.link-button:hover:not(:disabled) {
  color: var(--ac-link-hover, #963f26);
  text-decoration: underline;
}

.link-button:disabled {
  color: var(--ac-text-placeholder, #746d61);
  cursor: default;
}

.hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  line-height: 1.5;
}

.fade-slide-enter-active {
  transition:
    opacity 200ms cubic-bezier(0.23, 1, 0.32, 1),
    transform 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.fade-slide-leave-active {
  transition:
    opacity 120ms ease,
    transform 120ms ease;
}

.fade-slide-enter-from,
.fade-slide-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

/* Connection card: shared header stays visible, the body collapses. */
.card-head-toggle {
  cursor: pointer;
  gap: 8px;
  min-height: 32px;
  user-select: none;
}

.card-head-toggle:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 4px;
  border-radius: var(--ac-radius-inner, 8px);
}

.card-head-toggle .pill {
  margin-left: auto;
}

.chevron {
  flex: none;
  color: var(--ac-text-subtle, #6f685c);
  transition: transform 180ms cubic-bezier(0.23, 1, 0.32, 1);
}

.chevron.rotated {
  transform: rotate(180deg);
}

.compact-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--ac-text-muted, #6b7280);
}

.compact-line .link-button {
  margin-left: auto;
}

.section-expand-enter-active,
.section-expand-leave-active {
  overflow: hidden;
  transition:
    opacity 180ms cubic-bezier(0.23, 1, 0.32, 1),
    grid-template-rows 180ms cubic-bezier(0.23, 1, 0.32, 1);
}

.section-expand-enter-active > *,
.section-expand-leave-active > * {
  min-height: 0;
}

.section-expand-enter-from,
.section-expand-leave-to {
  opacity: 0;
  grid-template-rows: 0fr;
}

/* `.connection-body` also declares `grid-template-rows: 1fr`; this more
   specific rule keeps the collapsed row animating from 0fr to 1fr. */
.section-expand-enter-from.connection-body,
.section-expand-leave-to.connection-body {
  grid-template-rows: 0fr;
  opacity: 0;
}

.connection-body {
  display: grid;
  grid-template-rows: 1fr;
  /* Keep the collapsed-body column at the card width; without this the
     unbreakable JSON line in <pre class="config"> forces a ~525px track and
     every field overflows the 400px popup. */
  grid-template-columns: minmax(0, 1fr);
  /* No permanent overflow clip here: the collapse transition classes clip
     while animating, and leaving the body visible lets input focus rings
     paint outside the grid track at the card edges. */
}

.connection-body-inner {
  min-height: 0;
  min-width: 0;
}

.connection-body > * {
  min-width: 0;
}

.connect-row {
  margin-bottom: 12px;
}

.mcp-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--ac-border, #e2ddd2);
}

.mcp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.mcp-title {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--ac-text, #111827);
}

.hint.ok {
  color: var(--ac-success, #1b7046);
}

.hint.warn {
  color: var(--ac-warning, #85560f);
}

.tools-legend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--ac-text-muted, #6b7280);
}

.tools-legend-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-success, #1b7046);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ac-success) 20%, transparent);
}

.tools-card {
  padding: 10px 12px;
}

.tools-card .card-head {
  margin-bottom: 8px;
}

.tools {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  grid-auto-rows: 1fr;
  gap: 5px;
  margin-top: 0;
}

@media (max-width: 340px) {
  .tools {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.tool {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  /* Tall enough for a two-line English label so tile/card height stays
     identical across locales. */
  min-height: 58px;
  padding: 4px 1px;
  border: none;
  border-radius: var(--ac-radius-button, 8px);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 10.5px;
  line-height: 1.25;
  text-align: center;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition:
    background-color var(--ac-motion-fast, 120ms) ease,
    color var(--ac-motion-fast, 120ms) ease,
    border-color var(--ac-motion-fast, 120ms) ease,
    box-shadow var(--ac-motion-fast, 120ms) ease,
    opacity var(--ac-motion-fast, 120ms) ease,
    transform var(--ac-motion-fast, 120ms) ease,
    outline-color var(--ac-motion-fast, 120ms) ease;
}

.tool-status-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: var(--ac-radius-pill, 999px);
  background: currentColor;
  opacity: 0.9;
  box-shadow: 0 0 0 2px var(--ac-surface, #fff);
}

.tool:hover {
  transform: translateY(-2px);
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
}

.tool[aria-pressed='true'] {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: var(--ac-accent, #ac4d2f);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ac-accent) 28%, transparent);
}

.tool[aria-pressed='true']:hover {
  background: color-mix(in srgb, var(--ac-accent) 18%, var(--ac-surface));
  color: var(--ac-accent, #ac4d2f);
}

.tool:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}

.tool[draggable='true'] {
  cursor: grab;
}
.tool[draggable='true']:active {
  cursor: grabbing;
}
.tool-dragging {
  opacity: 0.55;
}
.tool-drag-over {
  box-shadow: inset 0 0 0 1.5px var(--ac-accent, #ac4d2f);
}

.footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 16px;
  font-size: 12px;
  color: var(--ac-text-subtle, #6f685c);
}

.footer-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 8px;
  min-height: 32px;
  border-radius: var(--ac-radius-inner, 8px);
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    opacity 0.2s ease,
    transform 0.2s ease,
    outline-color 0.2s ease;
}

.footer-link:hover {
  color: var(--ac-text, #211f1b);
  background: var(--ac-hover-bg, #ece8df);
}

.footer-dot {
  color: var(--ac-text-muted, #5d574d);
}

.footer-text {
  font-size: 12px;
  color: var(--ac-text-subtle, #6f685c);
}

.icon-small {
  width: 16px;
  height: 16px;
}
</style>
