<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { WebToolkitSettings } from 'chromabridge-shared';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import NetworkRulesPanel from './NetworkRulesPanel.vue';
import TechPanel from './TechPanel.vue';
import ProxyPanel from './ProxyPanel.vue';
import PrivacyPanel from './PrivacyPanel.vue';
import { useUiLocale } from '@/entrypoints/shared/composables';
import {
  liveSegment,
  localizeToolkitDataLabel,
  useLiveText,
  type LiveSegment,
} from './toolkit-messages';

type ViewKey = 'network' | 'tech' | 'proxy' | 'privacy';
const props = withDefaults(
  defineProps<{ requestedView?: 'network' | 'tech' | 'proxy' | 'privacy' }>(),
  { requestedView: 'network' },
);

const { t, locale } = useUiLocale();
const view = ref<ViewKey>(props.requestedView || 'network');
watch(
  () => props.requestedView,
  (next) => {
    if (next) view.value = next;
  },
);
const settings = ref<WebToolkitSettings | null>(null);
const status = ref<ToolkitStatus | null>(null);
const savedSnapshot = ref('');
const loading = ref(true);
const loadError = useLiveText();
const saving = ref(false);
const message = useLiveText();
const messageKind = ref<'ok' | 'warn'>('ok');
let messageTimer: ReturnType<typeof setTimeout> | null = null;

// Toasts from child panels arrive already rendered in the locale that was
// active when the action ran; drop the toast on a locale switch instead of
// leaving a mixed-language banner on screen.
watch(locale, () => {
  if (messageTimer) {
    clearTimeout(messageTimer);
    messageTimer = null;
  }
  message.clear();
});

function flash(text: string | LiveSegment, kind: 'ok' | 'warn' = 'ok'): void {
  if (typeof text === 'string') message.setRaw(text);
  else message.set(text.key, text.params);
  messageKind.value = kind;
  if (messageTimer) clearTimeout(messageTimer);
  messageTimer = setTimeout(() => message.clear(), kind === 'warn' ? 7000 : 4000);
}

async function send(payload: Record<string, unknown>): Promise<any> {
  const reply = await chrome.runtime.sendMessage(payload);
  if (!reply || reply.success === false)
    throw new Error(reply?.error || t('toolkitNetwork.common.operationFailed'));
  return reply;
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.clear();
  try {
    const reply = await send({ type: 'tk_get_settings' });
    settings.value = reply.settings;
    savedSnapshot.value = JSON.stringify(reply.settings);
    status.value = reply.status;
  } catch (error: any) {
    const detail = error?.message || error;
    if (detail) loadError.setRaw(detail);
    else loadError.set('toolkitNetwork.view.loadFailed');
    flash(loadError.value, 'warn');
  } finally {
    loading.value = false;
  }
}

async function save(text?: string, kind: 'ok' | 'warn' | 'blocked' = 'ok'): Promise<boolean> {
  const messageText = text ?? t('toolkitNetwork.view.savedApplied');
  if (kind === 'blocked') {
    flash(messageText, 'warn');
    return false;
  }
  if (!settings.value || saving.value) return false;
  saving.value = true;
  try {
    const reply = await send({ type: 'tk_save_settings', settings: settings.value });
    settings.value = reply.settings;
    savedSnapshot.value = JSON.stringify(reply.settings);
    status.value = reply.status;
    const ruleErrors: string[] = Array.isArray(reply.status?.network?.errors)
      ? reply.status.network.errors
      : [];
    if (ruleErrors.length) {
      flash(
        liveSegment('toolkitNetwork.view.savedWithRuleError', {
          text: messageText,
          error: ruleErrors[0],
        }),
        'warn',
      );
    } else {
      flash(messageText, kind);
    }
    return true;
  } catch (error: any) {
    flash(String(error?.message || error), 'warn');
    return false;
  } finally {
    saving.value = false;
  }
}

async function togglePause(): Promise<void> {
  if (!settings.value) return;
  const next = !settings.value.core.pauseAll;
  settings.value.core.pauseAll = next;
  const saved = await save(
    next ? t('toolkitNetwork.view.pausedAll') : t('toolkitNetwork.view.resumedAll'),
  );
  if (!saved) settings.value.core.pauseAll = !next;
}

const cards = computed(() => {
  const s = settings.value;
  const st = status.value;
  if (!s) return [];
  const uaGroupCount = s.ua.groups.filter((group) => group.enabled && group.targets.length).length;
  const networkParts: string[] = [];
  if (s.network.enabled)
    networkParts.push(
      t('toolkitNetwork.view.networkRuleCount', { count: st?.network.networkRules ?? 0 }),
    );
  if (s.ua.enabled)
    networkParts.push(
      uaGroupCount
        ? t('toolkitNetwork.view.uaGroupCount', { count: uaGroupCount })
        : t('toolkitNetwork.view.globalUa'),
    );
  return [
    {
      key: 'tech' as const,
      title: t('toolkitNetwork.view.cardTechTitle'),
      desc: t('toolkitNetwork.view.cardTechDesc'),
      state: s.tech.enabled ? t('toolkitNetwork.common.enabled') : t('toolkitNetwork.common.off'),
      on: s.tech.enabled,
    },
    {
      key: 'network' as const,
      title: t('toolkitNetwork.view.cardNetworkTitle'),
      desc: t('toolkitNetwork.view.cardNetworkDesc'),
      state: networkParts.length
        ? t('toolkitNetwork.view.networkStateOn', { parts: networkParts.join(' · ') })
        : st?.network.activeProfileName
          ? t('toolkitNetwork.view.networkStateOffNamed', {
              name: localizeToolkitDataLabel(st.network.activeProfileName, t),
            })
          : t('toolkitNetwork.common.off'),
      on: s.network.enabled || s.ua.enabled,
    },
    {
      key: 'proxy' as const,
      title: t('toolkitNetwork.view.cardProxyTitle'),
      desc: t('toolkitNetwork.view.cardProxyDesc'),
      state: s.proxy.enabled
        ? t('toolkitNetwork.view.proxyState', {
            servers: s.proxy.profiles.length,
            rules: s.proxy.rules.filter((rule) => rule.enabled && rule.targets.length).length,
          })
        : t('toolkitNetwork.common.off'),
      on: s.proxy.enabled,
    },
    {
      key: 'privacy' as const,
      title: t('toolkitNetwork.view.cardPrivacyTitle'),
      desc: t('toolkitNetwork.view.cardPrivacyDesc'),
      state: s.webrtc.enabled ? t('toolkitNetwork.common.enabled') : t('toolkitNetwork.common.off'),
      on: s.webrtc.enabled,
    },
  ];
});

const activeTitle = computed(() => {
  const card = cards.value.find((item) => item.key === view.value);
  return card?.title ?? '';
});

// Settings are edited in place by the panels; compare against the last
// persisted copy so users can see that a save is still pending.
const dirty = computed(
  () =>
    !!settings.value &&
    savedSnapshot.value !== '' &&
    JSON.stringify(settings.value) !== savedSnapshot.value,
);

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="tk-page">
    <header class="tk-head">
      <div class="tk-head-main">
        <div>
          <h1>
            {{ activeTitle }}
            <span v-if="dirty" class="tk-dirty" role="status">{{
              t('toolkitNetwork.view.unsaved')
            }}</span>
          </h1>
          <p class="tk-sub">{{ t('toolkitNetwork.view.subtitle') }}</p>
        </div>
      </div>
      <button
        class="tk-pause"
        :class="{ paused: settings?.core.pauseAll }"
        type="button"
        :disabled="loading"
        @click="togglePause"
      >
        {{
          settings?.core.pauseAll
            ? t('toolkitNetwork.view.pausedShort')
            : t('toolkitNetwork.view.pauseAll')
        }}
      </button>
    </header>

    <div v-if="loading" class="tk-empty">{{ t('toolkitNetwork.view.loading') }}</div>

    <div v-else-if="!settings" class="tk-empty tk-load-error" role="alert">
      <p>{{ loadError || t('toolkitNetwork.view.loadErrorRetry') }}</p>
      <button class="tk-btn small primary" type="button" @click="load">
        {{ t('toolkitNetwork.common.retry') }}
      </button>
    </div>

    <template v-else-if="settings">
      <NetworkRulesPanel
        v-if="view === 'network'"
        :settings="settings"
        :status="status"
        :busy="saving"
        @save="save"
      />
      <TechPanel
        v-else-if="view === 'tech'"
        :settings="settings"
        :status="status"
        :busy="saving"
        @save="save"
      />
      <ProxyPanel
        v-else-if="view === 'proxy'"
        :settings="settings"
        :status="status"
        :busy="saving"
        @save="save"
      />
      <PrivacyPanel
        v-else-if="view === 'privacy'"
        :settings="settings"
        :status="status"
        :busy="saving"
        @save="save"
      />
    </template>

    <Transition name="fade">
      <div v-if="message" class="tk-toast" :class="messageKind" role="status" aria-live="polite">
        {{ message }}
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.tk-dirty {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 7px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 11px;
  font-weight: 600;
  vertical-align: middle;
  color: var(--ac-warning, #85560f);
  background: var(--ac-warning-bg, #f7eed8);
  border: 1px solid var(--ac-warning-border, #e0c88f);
}

.tk-page {
  height: 100%;
  overflow: auto;
  padding: 14px 14px 104px;
  background: var(--ac-bg, transparent);
  color: var(--ac-text, #211f1b);
}
.tk-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.tk-head h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}
.tk-sub {
  margin: 3px 0 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  line-height: 1.5;
}
.tk-pause {
  flex: none;
  white-space: nowrap;
  border: 1px solid var(--ac-border, #e2ddd2);
  background: var(--ac-surface, #fffefb);
  color: var(--ac-text, #211f1b);
  border-radius: var(--ac-radius-pill, 999px);
  padding: 6px 12px;
  font-size: 12px;
  cursor: pointer;
}
.tk-pause.paused {
  border-color: var(--ac-warning-border, #e0c88f);
  color: var(--ac-warning, #85560f);
  background: var(--ac-warning-bg, #f7eed8);
}
.tk-pause:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}
.tk-empty {
  padding: 40px 0;
  text-align: center;
  color: var(--ac-text-muted, #5d574d);
  font-size: 13px;
}
.tk-load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.tk-load-error p {
  margin: 0;
  max-width: 320px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.tk-toast {
  position: fixed;
  left: 12px;
  /* Sit above the sticky save bar in the network view. */
  bottom: 76px;
  padding: 8px 12px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-toast-bg, #2b2822);
  color: var(--ac-toast-text, #f7f4ee);
  font-size: 12px;
  max-width: calc(100% - 24px);
  z-index: 50;
}
.tk-toast.warn {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
  border: 1px solid var(--ac-warning-border, #e0c88f);
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--ac-motion-fast, 140ms) var(--ac-ease-out, ease-out);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
