<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { parseUserScriptFile } from 'chromabridge-shared';
import type { MessageParams } from '@/common/i18n';
import { localizeParserWarning } from '@/common/i18n/parser-warnings';
import LanguageToggle from '../shared/components/LanguageToggle.vue';
import { useDocumentTitle, useUiLocale } from '../shared/composables/useUiLocale';

type Phase = 'loading' | 'ready' | 'installing' | 'done' | 'error';
type ErrorState = { key: string; params?: MessageParams } | { raw: string };

const agentTheme = document.documentElement.dataset.agentTheme || 'warm-editorial';

const { t } = useUiLocale();
useDocumentTitle(() => t('pages.install.title'));

class LocalizedError extends Error {
  constructor(
    readonly key: string,
    readonly params?: MessageParams,
  ) {
    super(t(key, params));
  }
}

const MAX_BYTES = 2 * 1024 * 1024;
const params = new URLSearchParams(location.search);
const sourceUrl = params.get('url') || '';

const phase = ref<Phase>('loading');
const errorState = ref<ErrorState | null>(null);
const errorText = computed(() => {
  const state = errorState.value;
  if (!state) return '';
  return 'key' in state ? t(state.key, state.params) : state.raw;
});
const sourceText = ref('');
const PREVIEW_LIMIT = 200_000;
const sourcePreview = computed(() =>
  sourceText.value.length > PREVIEW_LIMIT
    ? `${sourceText.value.slice(0, PREVIEW_LIMIT)}\n\n${t('pages.install.sourceTruncated', {
        limit: PREVIEW_LIMIT.toLocaleString(),
      })}`
    : sourceText.value,
);
const enableAfterInstall = ref(false);
const resultName = ref('');
const iconFailed = ref(false);

const parsed = computed(() => (sourceText.value ? parseUserScriptFile(sourceText.value) : null));
const localizedWarnings = computed(() =>
  (parsed.value?.warnings ?? []).map((warning) =>
    localizeParserWarning(warning, t, 'pages.install'),
  ),
);
watch(
  () => sourceText.value,
  () => {
    iconFailed.value = false;
  },
);
const fileName = computed(() => {
  try {
    const name = decodeURIComponent(new URL(sourceUrl).pathname.split('/').pop() || '');
    return name || 'install.user.js';
  } catch {
    return 'install.user.js';
  }
});
const meta = computed(() => parsed.value?.meta ?? null);
const iconSrc = computed(() => {
  const icon = meta.value?.icon ?? '';
  if (!icon || iconFailed.value) return '';
  // The extension CSP blocks http images; fall back before requesting them.
  return /^(https:|data:|blob:)/i.test(icon) ? icon : '';
});
const scriptInitial = computed(() => {
  const name = meta.value?.name?.trim() ?? '';
  if (!name || /^[（(]/.test(name)) return 'JS';
  const letter = Array.from(name).find((character) => /[\p{L}\p{N}]/u.test(character));
  return letter ? letter.toLocaleUpperCase() : 'JS';
});
const matches = computed(() => {
  const value = meta.value;
  if (!value) return [];
  return [
    ...value.matches.map((item) => ({ kind: 'match', value: item })),
    ...value.includes.map((item) => ({ kind: 'include', value: item })),
  ];
});
const excludes = computed(() => {
  const value = meta.value;
  if (!value) return [];
  return [
    ...value.excludes.map((item) => ({ kind: 'exclude', value: item })),
    ...value.excludeMatches.map((item) => ({ kind: 'exclude-match', value: item })),
  ];
});

async function load(): Promise<void> {
  errorState.value = null;
  if (!/^https?:\/\//i.test(sourceUrl)) {
    phase.value = 'error';
    errorState.value = { key: 'pages.install.errorMissingUrl' };
    return;
  }
  try {
    // Do not attach credentials: this page runs at the extension origin and
    // must not become an authenticated cross-origin fetch primitive. Script
    // URLs that need a login should be downloaded in a normal tab first and
    // then installed from the local file.
    const response = await fetch(sourceUrl, { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 404) {
        throw new LocalizedError('pages.install.errorNotFound');
      }
      if (response.status === 401 || response.status === 403) {
        throw new LocalizedError('pages.install.errorForbidden');
      }
      throw new LocalizedError('pages.install.errorHttp', { status: response.status });
    }
    // Reject oversized scripts before reading the body when the server tells us
    // the size. A missing/lying Content-Length is still caught while streaming.
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      throw new LocalizedError('pages.install.errorTooLarge');
    }
    let text: string;
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      let decoded = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new LocalizedError('pages.install.errorTooLarge');
          }
          decoded += decoder.decode(value, { stream: true });
        }
        text = decoded + decoder.decode();
      } finally {
        reader.releaseLock();
      }
    } else {
      text = await response.text();
      if (new Blob([text]).size > MAX_BYTES) {
        throw new LocalizedError('pages.install.errorTooLarge');
      }
    }
    sourceText.value = text;
    phase.value = 'ready';
  } catch (error: any) {
    phase.value = 'error';
    if (error instanceof LocalizedError) {
      errorState.value = { key: error.key, params: error.params };
      return;
    }
    const message = String(error?.message || error);
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      errorState.value = { key: 'pages.install.errorNetwork' };
    } else {
      errorState.value = { raw: message };
    }
  }
}

async function install(): Promise<void> {
  if (!sourceText.value || phase.value === 'installing') return;
  errorState.value = null;
  phase.value = 'installing';
  try {
    const imported: any = await chrome.runtime.sendMessage({
      type: 'us_import',
      text: sourceText.value,
      fileNames: [fileName.value],
    });
    const entry = imported?.imported?.[0];
    if (!imported?.success || !entry) {
      if (imported?.error) throw new Error(String(imported.error));
      throw new LocalizedError('pages.install.importFailed');
    }
    resultName.value = entry.name;
    if (enableAfterInstall.value) {
      const listed: any = await chrome.runtime.sendMessage({ type: 'us_list' });
      const script = listed?.scripts?.find((item: any) => item.id === entry.id);
      if (script) {
        await chrome.runtime.sendMessage({
          type: 'us_save',
          id: entry.id,
          script: { ...script, enabled: true },
        });
      }
    }
    phase.value = 'done';
  } catch (error: any) {
    phase.value = 'error';
    if (error instanceof LocalizedError) {
      errorState.value = { key: error.key, params: error.params };
    } else {
      errorState.value = { raw: String(error?.message || error) };
    }
  }
}

function cancel(): void {
  if (history.length > 1) history.back();
  else window.close();
}

onMounted(() => {
  void load();
});
</script>

<template>
  <main class="page agent-theme" :data-agent-theme="agentTheme">
    <section class="card">
      <header class="head">
        <div class="head-top">
          <div class="brand">
            <img
              class="brand-logo"
              src="/icon/48.png"
              width="18"
              height="18"
              alt=""
              aria-hidden="true"
            />
            <span>{{ t('common.appName') }}</span>
          </div>
          <LanguageToggle />
        </div>
        <h1>{{ t('pages.install.heading') }}</h1>
        <p class="url" :title="sourceUrl">{{ fileName }}</p>
      </header>

      <div v-if="phase === 'loading'" class="state">{{ t('pages.install.loading') }}</div>

      <div v-else-if="phase === 'error'" class="state error">
        <p>{{ errorText }}</p>
        <div class="actions">
          <button class="btn ghost" type="button" @click="cancel">
            {{ t('pages.install.close') }}
          </button>
          <button
            class="btn"
            type="button"
            @click="
              phase = 'loading';
              load();
            "
            >{{ t('pages.install.retry') }}</button
          >
        </div>
      </div>

      <div v-else-if="phase === 'done'" class="state done">
        <p>
          {{
            enableAfterInstall
              ? t('pages.install.doneImportedEnabled', { name: resultName })
              : t('pages.install.doneImported', { name: resultName })
          }}
        </p>
        <p class="hint">{{ t('pages.install.doneHint') }}</p>
        <div class="actions">
          <button class="btn" type="button" @click="cancel">
            {{ t('pages.install.doneButton') }}
          </button>
        </div>
      </div>

      <template v-else>
        <div class="meta">
          <div class="title-row">
            <img
              v-if="iconSrc"
              class="icon"
              :src="iconSrc"
              alt=""
              referrerpolicy="no-referrer"
              @error="iconFailed = true"
            />
            <span v-else class="icon icon-fallback" aria-hidden="true">{{ scriptInitial }}</span>
            <div class="title-text">
              <h2 :title="meta?.name || t('pages.install.unnamedScript')">
                {{ meta?.name || t('pages.install.unnamedScript') }}
              </h2>
              <p class="sub">
                <span v-if="meta?.version">v{{ meta.version }}</span>
                <span v-if="meta?.author">· {{ meta.author }}</span>
                <span v-if="meta?.namespace">· {{ meta.namespace }}</span>
              </p>
            </div>
          </div>
          <p v-if="meta?.description" class="desc" :title="meta.description">
            {{ meta.description }}
          </p>
        </div>

        <dl class="facts">
          <div>
            <dt>{{ t('pages.install.matches') }}</dt>
            <dd>
              <span v-for="rule in matches" :key="rule.kind + rule.value" class="chip">
                {{ rule.value }}
              </span>
              <span v-if="!matches.length" class="muted">{{ t('pages.install.runManually') }}</span>
            </dd>
          </div>
          <div v-if="excludes.length">
            <dt>{{ t('pages.install.excludes') }}</dt>
            <dd>
              <span v-for="rule in excludes" :key="rule.kind + rule.value" class="chip danger">
                {{ rule.value }}
              </span>
            </dd>
          </div>
          <div v-if="meta?.requires?.length">
            <dt>{{ t('pages.install.requires') }}</dt>
            <dd>
              <span v-for="url in meta.requires" :key="url" class="chip">{{ url }}</span>
            </dd>
          </div>
          <div v-if="meta?.resources?.length">
            <dt>{{ t('pages.install.resources') }}</dt>
            <dd>
              <span v-for="resource in meta.resources" :key="resource.name" class="chip">
                {{ resource.name }}
              </span>
            </dd>
          </div>
          <div>
            <dt>{{ t('pages.install.permissions') }}</dt>
            <dd>
              <span v-for="grant in meta?.grants ?? []" :key="grant" class="chip grant">
                {{ grant }}
              </span>
              <span v-if="meta?.connects?.length" class="chip grant">
                @connect {{ meta.connects.join(', ') }}
              </span>
              <span v-if="!(meta?.grants?.length || meta?.connects?.length)" class="muted">
                {{ t('pages.install.noGmPermissions') }}
              </span>
            </dd>
          </div>
        </dl>

        <ul v-if="localizedWarnings.length" class="warnings">
          <li v-for="(warning, index) in localizedWarnings" :key="index">{{ warning }}</li>
        </ul>

        <details class="source">
          <summary>{{ t('pages.install.sourceSummary', { count: sourceText.length }) }}</summary>
          <pre>{{ sourcePreview }}</pre>
        </details>

        <label class="enable">
          <input v-model="enableAfterInstall" type="checkbox" />
          <span>{{ t('pages.install.enableAfterInstall') }}</span>
        </label>

        <div class="actions">
          <button class="btn ghost" type="button" @click="cancel">
            {{ t('pages.install.cancel') }}
          </button>
          <button
            class="btn primary"
            type="button"
            :disabled="phase === 'installing'"
            @click="install"
          >
            {{
              phase === 'installing' ? t('pages.install.installing') : t('pages.install.install')
            }}
          </button>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.page {
  min-height: 100vh;
  margin: 0;
  padding: 32px 16px;
  display: flex;
  justify-content: center;
  background: var(--ac-bg, #f6f4ef);
  color: var(--ac-text, #211f1b);
  font:
    14px/1.6 -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    system-ui,
    sans-serif;
}
.card {
  width: min(720px, 100%);
  height: fit-content;
  padding: 24px;
  border-radius: var(--ac-radius-card, 12px);
  background: var(--ac-surface, #fffefb);
  border: 1px solid var(--ac-border, #e2ddd2);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
}
.head-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.head h1 {
  margin: 4px 0 2px;
  font-size: 20px;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.brand-logo {
  display: block;
  width: 18px;
  height: 18px;
  flex: none;
}
.url {
  margin: 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.state {
  padding: 32px 0;
  text-align: center;
  color: var(--ac-text-muted, #5d574d);
}
.state.error {
  color: var(--ac-danger, #b23a35);
}
.state.done {
  color: var(--ac-success, #1b7046);
}
.hint,
.muted {
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
}
.title-row {
  display: flex;
  gap: 12px;
  align-items: center;
  min-width: 0;
}
.title-text {
  flex: 1;
  min-width: 0;
}
.icon {
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: var(--ac-radius-inner, 8px);
  object-fit: cover;
}
.icon-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  border: 1px solid var(--ac-border, #e2ddd2);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
  user-select: none;
}
.title-row h2 {
  margin: 0;
  font-size: 18px;
  overflow-wrap: anywhere;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.sub {
  margin: 2px 0 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.desc {
  margin: 12px 0 0;
  color: var(--ac-text, #211f1b);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.facts {
  margin: 18px 0 0;
  display: grid;
  gap: 10px;
}
.facts > div {
  display: grid;
  grid-template-columns: minmax(64px, max-content) minmax(0, 1fr);
  gap: 8px;
}
.facts dt {
  color: var(--ac-text-muted, #5d574d);
  font-size: 12px;
  padding-top: 2px;
}
.facts dd {
  margin: 0;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  padding: 1px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-info-bg, #e5eef8);
  color: var(--ac-info, #2563a8);
  font-size: 12px;
  word-break: break-all;
}
.chip.danger {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.chip.grant {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.warnings {
  margin: 14px 0 0;
  padding: 10px 12px 10px 28px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
  border: 1px solid var(--ac-warning-border, #e0c88f);
  font-size: 12px;
}
.source {
  margin-top: 14px;
  font-size: 12px;
}
.source summary {
  cursor: pointer;
  color: var(--ac-text, #211f1b);
  min-height: 32px;
  display: flex;
  align-items: center;
}
.source pre {
  max-height: 240px;
  overflow: auto;
  margin: 8px 0 0;
  padding: 10px;
  border: 1px solid var(--ac-code-border, #ddd6c9);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-code-bg, #f3efe7);
  color: var(--ac-code-text, #29251f);
  font-size: 11px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.enable {
  margin-top: 16px;
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: 32px;
  color: var(--ac-text, #211f1b);
  font-size: 13px;
  cursor: pointer;
}
.enable input {
  flex: none;
}
.actions {
  margin-top: 20px;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}
.btn {
  padding: 8px 18px;
  border: 1px solid var(--ac-border-strong, #c9c2b4);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface, #fffefb);
  color: var(--ac-text, #211f1b);
  font: inherit;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    border-color 120ms ease,
    color 120ms ease,
    transform 120ms ease;
}
.btn:hover:not(:disabled) {
  background: var(--ac-hover-bg, #ece8df);
}
.btn:active:not(:disabled) {
  transform: scale(0.98);
}
.btn:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}
.btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.btn.primary {
  border-color: var(--ac-accent, #ac4d2f);
  background: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
}
.btn.primary:hover:not(:disabled) {
  border-color: var(--ac-accent-hover, #963f26);
  background: var(--ac-accent-hover, #963f26);
}
.btn.ghost {
  border-color: var(--ac-border, #e2ddd2);
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
}
.btn.ghost:hover:not(:disabled) {
  background: var(--ac-hover-bg, #ece8df);
  color: var(--ac-text, #211f1b);
}
</style>
