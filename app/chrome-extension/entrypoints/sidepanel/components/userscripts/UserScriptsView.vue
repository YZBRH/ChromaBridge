<template>
  <div class="us-page">
    <header class="page-header">
      <div class="title-row">
        <div class="page-title">
          <h1>{{ t('sidepanel.userscripts.title') }}</h1>
          <p class="sub">{{ t('sidepanel.userscripts.subtitle') }}</p>
        </div>
        <span class="pill" :class="status.backend === 'userScripts' ? 'ok' : 'warn'">
          {{
            status.backend === 'userScripts'
              ? t('sidepanel.userscripts.modeNative')
              : t('sidepanel.userscripts.modeCompat')
          }}
        </span>
      </div>
      <div class="header-actions">
        <label class="silent-toggle" :title="t('sidepanel.userscripts.silentTitle')">
          <input v-model="silent" type="checkbox" @change="saveSilent" />
          <span>{{ t('sidepanel.userscripts.silent') }}</span>
        </label>
        <div class="header-buttons">
          <button class="btn small" @click="openFilePicker">
            {{ t('sidepanel.userscripts.importFile') }}
          </button>
          <button class="btn small" @click="togglePaste">
            {{ t('sidepanel.userscripts.pasteImport') }}
          </button>
          <button class="btn small" :disabled="!scripts.length || exportingAll" @click="exportAll">
            {{
              exportingAll
                ? t('sidepanel.userscripts.exporting')
                : t('sidepanel.userscripts.exportAll')
            }}
          </button>
          <button class="btn primary" @click="createNew">
            {{ t('sidepanel.userscripts.newScript') }}
          </button>
        </div>
        <input
          ref="fileInputRef"
          class="file-input"
          type="file"
          accept=".js,.user.js,text/javascript"
          multiple
          @change="onFileInputChange"
        />
      </div>
    </header>

    <main class="content">
      <p v-if="statusNote" class="banner">{{ statusNote }}</p>

      <div v-if="pasteOpen" class="paste-panel">
        <textarea
          v-model="pasteText"
          spellcheck="false"
          :placeholder="t('sidepanel.userscripts.pastePlaceholder')"
        />
        <div class="paste-actions">
          <button class="btn small ghost" @click="togglePaste">
            {{ t('sidepanel.userscripts.cancel') }}
          </button>
          <button class="btn small primary" :disabled="!pasteText.trim()" @click="parsePaste">
            {{ t('sidepanel.userscripts.parse') }}
          </button>
        </div>
      </div>

      <section
        v-if="importPreview.length"
        class="import-preview"
        role="region"
        aria-labelledby="import-preview-title"
        :aria-busy="importing"
      >
        <div class="preview-head">
          <h2 id="import-preview-title">{{ t('sidepanel.userscripts.importPreview') }}</h2>
          <p class="preview-hint">{{ t('sidepanel.userscripts.importHint') }}</p>
        </div>
        <ul class="preview-list">
          <li v-for="(item, index) in importPreview" :key="index" class="preview-item">
            <div class="preview-title">
              <span class="preview-name">{{ displayParsedName(item.parsed.meta.name) }}</span>
              <span v-if="item.parsed.meta.version" class="chip version">
                {{ versionLabel(item.parsed.meta.version) }}
              </span>
              <span class="preview-file">{{
                item.fileNameKey ? t(item.fileNameKey) : item.fileName
              }}</span>
            </div>
            <div class="preview-rows">
              <span class="preview-key">@match</span>
              <span class="preview-val">{{ joinRules(item.parsed.meta.matches) }}</span>
              <span class="preview-key">@include</span>
              <span class="preview-val">{{ joinRules(item.parsed.meta.includes) }}</span>
              <span class="preview-key">@exclude</span>
              <span class="preview-val">{{ joinRules(item.parsed.meta.excludes) }}</span>
              <span class="preview-key">@grant</span>
              <span class="preview-val">{{ joinRules(item.parsed.meta.grants) }}</span>
              <span class="preview-key">@connect</span>
              <span class="preview-val">{{ joinRules(item.parsed.meta.connects) }}</span>
              <span class="preview-key">@run-at</span>
              <span class="preview-val">{{ runAtLabel(item.parsed.meta.runAt) }}</span>
              <span class="preview-key">@frames</span>
              <span class="preview-val">{{
                item.parsed.meta.allFrames
                  ? t('sidepanel.userscripts.allFrames')
                  : t('sidepanel.userscripts.topFrameOnly')
              }}</span>
            </div>
            <div v-if="item.parsed.warnings.length" class="preview-warnings">
              <div
                v-for="(warning, wIndex) in item.parsed.warnings"
                :key="wIndex"
                class="preview-warning"
              >
                {{
                  t('sidepanel.userscripts.warningLine', {
                    warning: localizeParserWarning(warning, t, 'sidepanel.userscripts'),
                  })
                }}
              </div>
            </div>
          </li>
        </ul>
        <div class="preview-actions">
          <button class="btn ghost" :disabled="importing" @click="cancelImport">
            {{ t('sidepanel.userscripts.cancel') }}
          </button>
          <button class="btn primary" :disabled="importing" @click="confirmImport">
            {{
              importing
                ? t('sidepanel.userscripts.importing')
                : t('sidepanel.userscripts.confirmImport')
            }}
          </button>
        </div>
      </section>

      <div v-if="loadErrorText" class="load-error" role="alert">
        <span class="load-error-text">{{ loadErrorText }}</span>
        <button class="btn small" @click="load">{{ t('sidepanel.userscripts.retry') }}</button>
      </div>
      <div v-else-if="loading && !scripts.length" class="empty" role="status" aria-live="polite">
        {{ t('sidepanel.userscripts.loading') }}
      </div>
      <div v-else-if="!scripts.length" class="empty">{{ t('sidepanel.userscripts.empty') }}</div>

      <div v-else ref="listRef">
        <TransitionGroup name="list" tag="div" class="list" @before-leave="onRowBeforeLeave">
          <div
            v-for="(script, index) in scripts"
            :key="script.id"
            :data-script-id="script.id"
            class="row"
            :class="{ 'drag-placeholder': draggingId === script.id }"
            @pointerdown="onRowPointerDown($event, index)"
          >
            <div class="order">
              <span
                class="drag-handle"
                :title="t('sidepanel.userscripts.dragTitle')"
                role="button"
                tabindex="0"
                :aria-label="
                  t('sidepanel.userscripts.dragAria', { name: displayScriptName(script) })
                "
                @keydown.up.prevent="moveScript(index, -1)"
                @keydown.down.prevent="moveScript(index, 1)"
                >⠿</span
              >
              <span class="order-num">{{ script.order }}</span>
            </div>

            <div class="meta">
              <div class="name-line">
                <img
                  v-if="scriptIconSrc(script)"
                  class="script-icon"
                  :src="scriptIconSrc(script)"
                  alt=""
                  referrerpolicy="no-referrer"
                  @error="markScriptIconFailed(script)"
                />
                <span
                  v-else-if="script.icon"
                  class="script-icon script-icon-fallback"
                  aria-hidden="true"
                  >{{ scriptIconInitial(script) }}</span
                >
                <span class="name" :title="displayScriptTitle(script)">{{
                  displayScriptName(script)
                }}</span>
                <span class="chips">
                  <span v-if="script.version" class="chip version">{{
                    versionLabel(script.version)
                  }}</span>
                  <span v-if="script.source === 'imported'" class="chip import">{{
                    t('sidepanel.userscripts.imported')
                  }}</span>
                  <span v-if="(script.grants?.length ?? 0) > 0" class="chip gm">GM</span>
                  <span
                    v-if="script.builtin"
                    class="chip builtin"
                    :title="t('sidepanel.userscripts.builtinTitle')"
                    >{{ t('sidepanel.userscripts.builtin') }}</span
                  >
                </span>
              </div>
              <div class="trigger">
                <span class="trigger-rule" :title="triggerTitle(script)">{{
                  triggerLabel(script)
                }}</span>
                <span v-if="script.matchType !== 'manual'" class="trigger-runat"
                  >· {{ runAtLabel(script.runAt) }}</span
                >
              </div>
            </div>

            <label
              class="switch"
              :title="
                script.enabled
                  ? t('sidepanel.userscripts.disableScript')
                  : t('sidepanel.userscripts.enableScript')
              "
            >
              <span class="switch-label">{{
                script.enabled
                  ? t('sidepanel.userscripts.enabled')
                  : t('sidepanel.userscripts.enable')
              }}</span>
              <input
                type="checkbox"
                :checked="script.enabled"
                :aria-label="
                  script.enabled
                    ? t('sidepanel.userscripts.disableScriptAria', {
                        name: displayScriptName(script),
                      })
                    : t('sidepanel.userscripts.enableScriptAria', {
                        name: displayScriptName(script),
                      })
                "
                @change="toggleEnabled(script)"
              />
            </label>

            <div class="row-footer">
              <div v-if="gmMenus[script.id]?.length" class="gm-menus">
                <button
                  v-for="command in gmMenus[script.id]"
                  :key="command.id"
                  class="btn small ghost gm-menu-btn"
                  :title="
                    command.accessKey
                      ? t('sidepanel.userscripts.shortcut', { key: command.accessKey })
                      : command.name
                  "
                  @click="runGmCommand(script, command)"
                >
                  {{ command.name }}
                </button>
              </div>

              <div class="row-actions">
                <button
                  class="btn small"
                  :aria-label="
                    t('sidepanel.userscripts.runScriptAria', { name: displayScriptName(script) })
                  "
                  @click="run(script)"
                >
                  {{ t('sidepanel.userscripts.run') }}
                </button>
                <button
                  class="btn small ghost"
                  :aria-label="
                    t('sidepanel.userscripts.exportScriptAria', { name: displayScriptName(script) })
                  "
                  @click="exportScript(script)"
                >
                  {{ t('sidepanel.userscripts.export') }}
                </button>
                <button
                  v-if="!script.builtin"
                  class="btn small ghost"
                  :aria-label="
                    t('sidepanel.userscripts.editScriptAria', { name: displayScriptName(script) })
                  "
                  @click="edit(script)"
                >
                  {{ t('sidepanel.userscripts.edit') }}
                </button>
                <button
                  v-if="!script.builtin"
                  class="btn small danger"
                  :aria-label="
                    t('sidepanel.userscripts.deleteScriptAria', { name: displayScriptName(script) })
                  "
                  @click="remove(script)"
                >
                  {{ t('sidepanel.userscripts.delete') }}
                </button>
              </div>
            </div>
          </div>
        </TransitionGroup>
      </div>

      <section v-if="draft" ref="editorRef" class="editor" tabindex="-1">
        <h2>{{
          isNew ? t('sidepanel.userscripts.newScript') : t('sidepanel.userscripts.editScript')
        }}</h2>

        <div class="grid">
          <label class="field">
            <span>{{ t('sidepanel.userscripts.nameLabel') }}</span>
            <input
              v-model.trim="draft.name"
              type="text"
              :placeholder="t('sidepanel.userscripts.namePlaceholder')"
            />
          </label>
          <label class="field">
            <span>{{ t('sidepanel.userscripts.orderLabel') }}</span>
            <input v-model.number="draft.order" type="number" />
          </label>
          <label v-if="draft.source !== 'imported'" class="field">
            <span>{{ t('sidepanel.userscripts.trigger') }}</span>
            <select v-model="draft.matchType">
              <option value="pattern">{{ t('sidepanel.userscripts.triggerPattern') }}</option>
              <option value="contains">{{ t('sidepanel.userscripts.triggerContains') }}</option>
              <option value="regex">{{ t('sidepanel.userscripts.triggerRegex') }}</option>
              <option value="manual">{{ t('sidepanel.userscripts.triggerManual') }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('sidepanel.userscripts.runAt') }}</span>
            <select v-model="draft.runAt">
              <option value="document_start">{{
                t('sidepanel.userscripts.runAtDocumentStart')
              }}</option>
              <option value="document_end">{{
                t('sidepanel.userscripts.runAtDocumentEnd')
              }}</option>
              <option value="document_idle">{{
                t('sidepanel.userscripts.runAtDocumentIdle')
              }}</option>
            </select>
          </label>
        </div>

        <label v-if="draft.source !== 'imported' && draft.matchType !== 'manual'" class="field">
          <span>{{
            draft.matchType === 'pattern'
              ? t('sidepanel.userscripts.conditionPattern')
              : draft.matchType === 'contains'
                ? t('sidepanel.userscripts.conditionContains')
                : t('sidepanel.userscripts.conditionRegex')
          }}</span>
          <input
            v-model.trim="draft.matchValue"
            type="text"
            :placeholder="
              draft.matchType === 'pattern'
                ? '*://*.example.com/*'
                : draft.matchType === 'contains'
                  ? 'example.com/path'
                  : '^https?://example\\.com/'
            "
          />
        </label>

        <div v-if="draft.source === 'imported'" class="meta-readonly">
          <div class="meta-readonly-title">{{ t('sidepanel.userscripts.metaReadonly') }}</div>
          <div class="meta-row">
            <span class="meta-key">@namespace</span>
            <span class="meta-val">{{ draft.namespace || '—' }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@version</span>
            <span class="meta-val">{{ draft.version || '—' }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@description</span>
            <span class="meta-val">{{ draft.description || '—' }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@match</span>
            <span class="meta-val">{{ joinRules(editorMatches) }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@include</span>
            <span class="meta-val">{{ joinRules(draft.includes) }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@exclude</span>
            <span class="meta-val">{{ joinRules(draft.excludes) }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@grant</span>
            <span class="meta-val">{{ joinRules(draft.grants) }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">@connect</span>
            <span class="meta-val">{{ joinRules(draft.connects) }}</span>
          </div>
          <label class="check all-frames">
            <input v-model="draft.allFrames" type="checkbox" />
            {{ t('sidepanel.userscripts.allFramesCheckbox') }}
          </label>
          <p v-if="draft.allFrames && status.backend !== 'userScripts'" class="compat-note">
            {{ t('sidepanel.userscripts.compatNote') }}
          </p>
        </div>

        <label class="field code-field">
          <span>{{ codeLabel }}</span>
          <textarea v-model="draft.code" spellcheck="false" />
        </label>

        <div class="editor-actions">
          <label class="check">
            <input v-model="draft.enabled" type="checkbox" />
            {{ t('sidepanel.userscripts.enable') }}
          </label>
          <div class="spacer" />
          <button class="btn ghost" @click="cancelEdit">
            {{ t('sidepanel.userscripts.cancel') }}
          </button>
          <button class="btn primary" :disabled="saving" @click="save">
            {{ saving ? t('sidepanel.userscripts.saving') : t('sidepanel.userscripts.save') }}
          </button>
        </div>
      </section>
    </main>

    <Transition name="fade">
      <div v-if="toastMessage" class="toast" :class="messageKind" role="status" aria-live="polite">
        {{ toastText }}
      </div>
    </Transition>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { parseUserScriptFile } from 'chromabridge-shared';
import type { ParsedUserScriptFile, UserScript, UserScriptRunAt } from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';
import {
  msg,
  rawMessage,
  resolveLocalizedMessage,
  type LocalizedMessage,
  type LocalizedParam,
} from '@/common/i18n/localized-message';
import { localizeParserWarning } from '@/common/i18n/parser-warnings';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';

const { t, locale } = useUiLocale();

interface GmMenuCommand {
  id: string;
  name: string;
  accessKey?: string;
}

interface ImportPreviewItem {
  fileName: string;
  fileNameKey?: string;
  text: string;
  parsed: ParsedUserScriptFile;
}

const scripts = ref<UserScript[]>([]);
const gmMenus = ref<Record<string, GmMenuCommand[]>>({});
const status = reactive({ backend: 'debugger' as 'userScripts' | 'debugger', note: '', count: 0 });

/** Background notes are stored as zh-CN strings; map known ones to i18n keys. */
const STATUS_NOTE_KEYS: Readonly<Record<string, string>> = {
  '原生用户脚本接口不可用，已使用调试器兼容模式运行。':
    'sidepanel.userscripts.statusNoteUnavailable',
  '当前浏览器未开启原生用户脚本接口，脚本会以兼容模式运行（页面顶部可能出现调试提示）；子 frame 脚本需开启原生模式。':
    'sidepanel.userscripts.statusNoteNoApi',
  '当前浏览器不支持 chrome.userScripts.execute，已使用调试器兼容模式运行（页面顶部可能出现调试提示）。':
    'sidepanel.userscripts.statusNoteNoExecute',
  '原生用户脚本接口未启用（可能未在扩展详情页勾选“允许用户脚本”），已切换到兼容模式；子 frame 脚本需原生模式。':
    'sidepanel.userscripts.statusNoteDisabled',
  '注册自动用户脚本失败，已回退到调试器注入。': 'sidepanel.userscripts.statusNoteRegisterFailed',
  'chrome.userScripts 执行失败，已回退到调试器注入。':
    'sidepanel.userscripts.statusNoteExecuteFailed',
};

const statusNote = computed(() => {
  const note = status.note;
  if (!note) return '';
  const key = STATUS_NOTE_KEYS[note];
  return key ? t(key) : note;
});

/** Built-in script metadata is authored in zh-CN; localize it for display only. */
const BUILTIN_SCRIPT_DISPLAY_KEYS: Readonly<Record<string, { name: string; description: string }>> =
  {
    'builtin-csdn-clean': {
      name: 'sidepanel.userscripts.builtinCsdnName',
      description: 'sidepanel.userscripts.builtinCsdnDescription',
    },
    'builtin-copy-unlock': {
      name: 'sidepanel.userscripts.builtinCopyUnlockName',
      description: 'sidepanel.userscripts.builtinCopyUnlockDescription',
    },
  };

const BUILTIN_SCRIPT_DISPLAY_KEYS_BY_NAME: Readonly<
  Record<string, { name: string; description: string }>
> = {
  'CSDN 去广告与免登录': BUILTIN_SCRIPT_DISPLAY_KEYS['builtin-csdn-clean'],
  网页复制限制解除: BUILTIN_SCRIPT_DISPLAY_KEYS['builtin-copy-unlock'],
};

function builtinDisplayKeys(script: UserScript): { name: string; description: string } | undefined {
  if (!script.builtin) return undefined;
  return BUILTIN_SCRIPT_DISPLAY_KEYS[script.id] ?? BUILTIN_SCRIPT_DISPLAY_KEYS_BY_NAME[script.name];
}

const UNNAMED_PLACEHOLDER = '(未命名脚本)';

function displayParsedName(name: string | undefined): string {
  if (!name || name === UNNAMED_PLACEHOLDER) return t('sidepanel.userscripts.unnamedScript');
  return name;
}

function displayScriptName(script: UserScript): string {
  const keys = builtinDisplayKeys(script);
  if (keys) return t(keys.name);
  if (script.name === UNNAMED_PLACEHOLDER) return t('sidepanel.userscripts.unnamedScript');
  return script.name;
}

function displayScriptDescription(script: UserScript): string {
  const keys = builtinDisplayKeys(script);
  return keys ? t(keys.description) : script.description || '';
}

const failedScriptIcons = ref<Record<string, string>>({});

/** Avoid broken images for icons blocked by CSP or that fail to load. */
function scriptIconSrc(script: UserScript): string {
  const icon = script.icon ?? '';
  if (!icon || failedScriptIcons.value[script.id] === icon) return '';
  return /^(https:|data:|blob:)/i.test(icon) ? icon : '';
}

function markScriptIconFailed(script: UserScript) {
  failedScriptIcons.value = { ...failedScriptIcons.value, [script.id]: script.icon ?? '' };
}

function scriptIconInitial(script: UserScript): string {
  const name = displayScriptName(script).trim();
  if (!name || /^[（(]/.test(name)) return 'JS';
  const letter = Array.from(name).find((character) => /[\p{L}\p{N}]/u.test(character));
  return letter ? letter.toLocaleUpperCase() : 'JS';
}

function displayScriptTitle(script: UserScript): string {
  if (!script.builtin) return displayScriptName(script);
  return displayScriptDescription(script) || displayScriptName(script);
}

/** Keep script names semantic in cached messages so they translate live. */
function scriptNameParam(script: UserScript): LocalizedParam {
  const keys = builtinDisplayKeys(script);
  if (keys) return msg(keys.name);
  if (script.name === UNNAMED_PLACEHOLDER) return msg('sidepanel.userscripts.unnamedScript');
  return script.name;
}

/** Background manager errors are zh-CN strings; map known ones at display time. */
const BACKEND_ERROR_KEYS: Readonly<Record<string, string>> = {
  脚本不存在: 'sidepanel.userscripts.backendErrorNotFound',
  脚本已停用: 'sidepanel.userscripts.backendErrorDisabled',
  '脚本已停用，请先启用后再运行': 'sidepanel.userscripts.backendErrorDisabledRun',
  没有可用的活动标签页: 'sidepanel.userscripts.backendErrorNoTab',
  '内置脚本为只读，无法删除；可以将其停用以禁用。':
    'sidepanel.userscripts.backendErrorBuiltinDelete',
  无效的用户脚本: 'sidepanel.userscripts.backendErrorInvalidScript',
  请填写脚本名称: 'sidepanel.userscripts.backendErrorNameRequired',
  脚本代码不能为空: 'sidepanel.userscripts.backendErrorCodeRequired',
  请填写触发条件: 'sidepanel.userscripts.backendErrorTriggerRequired',
  '存储空间不足，无法保存用户脚本。请删除不再需要的脚本，或在用户脚本页清除依赖缓存后重试。':
    'sidepanel.userscripts.backendErrorQuota',
  '只能在此类页面运行用户脚本（http/https/file），当前标签页不支持。':
    'sidepanel.userscripts.backendErrorUnsupportedPage',
  用户脚本模块尚未初始化: 'sidepanel.userscripts.backendErrorNotInitialized',
};

const SAVE_ERROR_PREFIX = '保存用户脚本失败：';

class BackendRequestError extends Error {
  constructor(readonly raw: string) {
    super(raw);
  }
}

function backendErrorMessage(raw: unknown): LocalizedMessage {
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  if (!text) return msg('sidepanel.userscripts.operationFailed');
  const key = BACKEND_ERROR_KEYS[text];
  if (key) return msg(key);
  if (text.startsWith(SAVE_ERROR_PREFIX)) {
    return msg('sidepanel.userscripts.backendErrorSavePrefix', {
      error: rawMessage(text.slice(SAVE_ERROR_PREFIX.length)),
    });
  }
  return rawMessage(text);
}

function errorMessage(error: unknown): LocalizedMessage {
  if (error instanceof BackendRequestError) return backendErrorMessage(error.raw);
  const raw = (error as any)?.message || String(error);
  return backendErrorMessage(raw);
}

const silent = ref(false);
const listRef = ref<HTMLElement | null>(null);
const editorRef = ref<HTMLElement | null>(null);
const draggingId = ref<string | null>(null);
const draft = ref<UserScript | null>(null);
const isNew = ref(false);
const saving = ref(false);
const toastMessage = ref<LocalizedMessage | null>(null);
const toastText = computed(() => resolveLocalizedMessage(toastMessage.value, t));
const messageKind = ref<'ok' | 'warn'>('ok');
const fileInputRef = ref<HTMLInputElement | null>(null);
const importPreview = ref<ImportPreviewItem[]>([]);
const importMode = ref<'file' | 'paste'>('file');
const importing = ref(false);
const pasteOpen = ref(false);
const pasteText = ref('');
const exportingAll = ref(false);
const loading = ref(true);
const loadError = ref<LocalizedMessage | null>(null);
const loadErrorText = computed(() =>
  loadError.value
    ? t('sidepanel.userscripts.loadFailed', {
        error: resolveLocalizedMessage(loadError.value, t),
      })
    : '',
);
let messageTimer: ReturnType<typeof setTimeout> | null = null;

function flash(next: LocalizedMessage, kind: 'ok' | 'warn' = 'ok') {
  toastMessage.value = next;
  messageKind.value = kind;
  if (messageTimer) clearTimeout(messageTimer);
  messageTimer = setTimeout(() => (toastMessage.value = null), kind === 'warn' ? 7000 : 4000);
}

function focusEditorField(selector: string): void {
  void nextTick(() => {
    editorRef.value?.querySelector<HTMLElement>(selector)?.focus();
  });
}

async function send(message: Record<string, unknown>): Promise<any> {
  const res = await chrome.runtime.sendMessage(message);
  if (!res || res.success === false) {
    throw new BackendRequestError(
      res?.error == null ? '' : typeof res.error === 'string' ? res.error : String(res.error),
    );
  }
  return res;
}

let loadSeq = 0;
let draftBaseline = '';

function draftIsDirty(): boolean {
  return !!draft.value && JSON.stringify(draft.value) !== draftBaseline;
}

async function confirmDiscardDraft(): Promise<boolean> {
  if (!draftIsDirty()) return true;
  return await confirmDialog({
    title: msg('sidepanel.userscripts.confirmDiscard'),
    tone: 'danger',
  });
}

async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await send({ type: 'us_list' });
    if (seq !== loadSeq) return;
    scripts.value = res.scripts || [];
    gmMenus.value = res.gmMenus && typeof res.gmMenus === 'object' ? res.gmMenus : {};
    Object.assign(status, res.status || {});
    if (typeof res.status?.silent === 'boolean') silent.value = res.status.silent;
    loadError.value = null;
  } catch (error: any) {
    if (seq !== loadSeq) return;
    loadError.value = errorMessage(error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function splitRuleList(value: string): string[] {
  return String(value ?? '')
    .split(/[\n,]+/)
    .map((rule) => rule.trim())
    .filter(Boolean);
}

function joinRules(list: readonly string[] | undefined): string {
  return list && list.length ? list.join('\n') : '—';
}

function versionLabel(version: string): string {
  return /^v/i.test(version) ? version : `v${version}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function openFilePicker() {
  fileInputRef.value?.click();
}

const MAX_IMPORT_FILES = 20;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

async function onFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (!files.length) return;
  if (files.length > MAX_IMPORT_FILES) {
    flash(msg('sidepanel.userscripts.tooManyFiles', { max: MAX_IMPORT_FILES }), 'warn');
    return;
  }
  const oversized = files.find((file) => file.size > MAX_IMPORT_BYTES);
  if (oversized) {
    flash(msg('sidepanel.userscripts.fileTooLarge', { name: oversized.name }), 'warn');
    return;
  }
  try {
    const items = await Promise.all(
      files.map(async (file) => {
        const text = await file.text();
        return { fileName: file.name, text, parsed: parseUserScriptFile(text) };
      }),
    );
    importMode.value = 'file';
    importPreview.value = items;
    pasteOpen.value = false;
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.readFileFailed', { error: errorMessage(error) }), 'warn');
  }
}

function togglePaste() {
  pasteOpen.value = !pasteOpen.value;
  if (pasteOpen.value) {
    importPreview.value = [];
    importMode.value = 'paste';
  }
}

function parsePaste() {
  const text = pasteText.value;
  if (!text.trim()) {
    flash(msg('sidepanel.userscripts.pasteEmpty'), 'warn');
    return;
  }
  importMode.value = 'paste';
  importPreview.value = [
    {
      fileName: '',
      fileNameKey: 'sidepanel.userscripts.pastedContent',
      text,
      parsed: parseUserScriptFile(text),
    },
  ];
}

function cancelImport() {
  importPreview.value = [];
  importMode.value = 'file';
}

async function confirmImport() {
  if (!importPreview.value.length) return;
  importing.value = true;
  try {
    const items = importPreview.value;
    const res =
      importMode.value === 'paste'
        ? await send({ type: 'us_import', text: items[0].text })
        : await send({
            type: 'us_import',
            files: items.map((item) => item.text),
            fileNames: items.map((item) => item.fileName),
          });
    const count = Array.isArray(res.imported) ? res.imported.length : items.length;
    const updated = Number(res.updated) || 0;
    const added = Math.max(0, count - updated);
    await load();
    importPreview.value = [];
    pasteOpen.value = false;
    pasteText.value = '';
    if (added === 0) {
      flash(msg('sidepanel.userscripts.importUpdatedOnly', { count: updated }));
    } else if (updated > 0) {
      flash(msg('sidepanel.userscripts.importMixed', { added, updated }));
    } else {
      flash(msg('sidepanel.userscripts.importedCount', { count: added }));
    }
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.importFailed', { error: errorMessage(error) }), 'warn');
  } finally {
    importing.value = false;
  }
}

function downloadScript(content: string, fileName: string) {
  const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportScript(script: UserScript) {
  try {
    const res = await send({ type: 'us_export', id: script.id });
    downloadScript(res.content, res.fileName || `${script.name || script.id}.user.js`);
    flash(msg('sidepanel.userscripts.exportedScript', { name: scriptNameParam(script) }));
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.exportFailed', { error: errorMessage(error) }), 'warn');
  }
}

function uniqueFileName(name: string, used: Set<string>): string {
  const ext = '.user.js';
  const base = name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name;
  let candidate = `${base}${ext}`;
  let suffix = 1;
  while (used.has(candidate.toLowerCase())) {
    suffix += 1;
    candidate = `${base} (${suffix})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

async function exportAll() {
  if (exportingAll.value || !scripts.value.length) return;
  exportingAll.value = true;
  try {
    const list = scripts.value;
    const usedNames = new Set<string>();
    let exported = 0;
    for (let index = 0; index < list.length; index++) {
      const script = list[index];
      try {
        const res = await send({ type: 'us_export', id: script.id });
        const fileName = res.fileName || `${script.name || script.id}.user.js`;
        downloadScript(res.content, uniqueFileName(fileName, usedNames));
        exported += 1;
      } catch (error: any) {
        flash(
          msg('sidepanel.userscripts.exportScriptFailed', {
            name: scriptNameParam(script),
            error: errorMessage(error),
          }),
          'warn',
        );
      }
      if (index < list.length - 1) await sleep(150);
    }
    flash(msg('sidepanel.userscripts.exportedCount', { count: exported }));
  } finally {
    exportingAll.value = false;
  }
}

async function runGmCommand(script: UserScript, command: GmMenuCommand) {
  try {
    await send({ type: 'us_gm_command', scriptId: script.id, commandId: command.id });
    flash(msg('sidepanel.userscripts.commandSent', { name: command.name }));
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.executionFailed', { error: errorMessage(error) }), 'warn');
  }
}

const editorMatches = computed(() => (draft.value ? splitRuleList(draft.value.matchValue) : []));

const codeLabel = computed(() => {
  if (draft.value?.source === 'imported') {
    return t('sidepanel.userscripts.codeLabelGm');
  }
  return t('sidepanel.userscripts.codeLabel');
});

async function saveSilent() {
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.USER_SCRIPTS_SILENT]: silent.value });
    flash(msg(silent.value ? 'sidepanel.userscripts.silentOn' : 'sidepanel.userscripts.silentOff'));
  } catch (error: any) {
    silent.value = !silent.value;
    flash(msg('sidepanel.userscripts.saveFailed', { error: errorMessage(error) }), 'warn');
  }
}

function nextOrder(): number {
  return scripts.value.reduce((max, s) => Math.max(max, s.order), 0) + 10;
}

function scrollToEditor() {
  void nextTick(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    editorRef.value?.scrollIntoView({
      block: 'start',
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
    editorRef.value?.focus({ preventScroll: true });
  });
}

let newScriptDefaultCode = '';

watch(locale, () => {
  if (!isNew.value || !draft.value || !newScriptDefaultCode) return;
  if (draft.value.code !== newScriptDefaultCode) {
    newScriptDefaultCode = '';
    return;
  }
  const next = t('sidepanel.userscripts.newScriptCode');
  if (next === newScriptDefaultCode) return;
  draft.value.code = next;
  try {
    const baseline = JSON.parse(draftBaseline);
    if (baseline && baseline.code === newScriptDefaultCode) {
      baseline.code = next;
      draftBaseline = JSON.stringify(baseline);
    }
  } catch {
    // Keep the existing dirty baseline if it cannot be parsed.
  }
  newScriptDefaultCode = next;
});

async function createNew() {
  if (!(await confirmDiscardDraft())) return;
  isNew.value = true;
  newScriptDefaultCode = t('sidepanel.userscripts.newScriptCode');
  draft.value = {
    id: '',
    name: '',
    enabled: true,
    order: nextOrder(),
    runAt: 'document_idle',
    matchType: 'pattern',
    matchValue: '*://*/*',
    code: newScriptDefaultCode,
    source: 'user',
  };
  draftBaseline = JSON.stringify(draft.value);
  scrollToEditor();
}

async function edit(script: UserScript) {
  if (script.builtin) {
    flash(msg('sidepanel.userscripts.builtinReadonly'), 'warn');
    return;
  }
  if (draft.value?.id === script.id && !isNew.value) {
    scrollToEditor();
    return;
  }
  if (!(await confirmDiscardDraft())) return;
  isNew.value = false;
  newScriptDefaultCode = '';
  draft.value = { ...script };
  draftBaseline = JSON.stringify(draft.value);
  scrollToEditor();
}

async function cancelEdit() {
  if (!(await confirmDiscardDraft())) return;
  draft.value = null;
  draftBaseline = '';
  newScriptDefaultCode = '';
}

async function save() {
  if (!draft.value) return;
  if (!draft.value.name.trim()) {
    flash(msg('sidepanel.userscripts.nameRequired'), 'warn');
    focusEditorField('input[type="text"]');
    return;
  }
  if (!draft.value.code.trim()) {
    flash(msg('sidepanel.userscripts.codeRequired'), 'warn');
    focusEditorField('textarea');
    return;
  }
  saving.value = true;
  try {
    await send({
      type: 'us_save',
      id: isNew.value ? undefined : draft.value.id,
      script: draft.value,
    });
    draft.value = null;
    draftBaseline = '';
    newScriptDefaultCode = '';
    await load();
    flash(msg('sidepanel.userscripts.saved'));
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.saveFailed', { error: errorMessage(error) }), 'warn');
  } finally {
    saving.value = false;
  }
}

/**
 * Leaving rows are taken out of flow (so siblings can close the gap). Pin the
 * leaving row to its current visual position first, otherwise FLIP moves it to
 * the list's top edge while it fades.
 */
function onRowBeforeLeave(el: Element) {
  const list = listRef.value;
  if (!list) return;
  const row = el as HTMLElement;
  const rowRect = row.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  row.style.top = `${rowRect.top - listRect.top}px`;
}

async function remove(script: UserScript) {
  if (script.builtin) {
    flash(msg('sidepanel.userscripts.builtinDelete'), 'warn');
    return;
  }
  if (
    !(await confirmDialog({
      title: msg('sidepanel.userscripts.confirmDelete', { name: displayScriptName(script) }),
      tone: 'danger',
    }))
  ) {
    return;
  }
  const index = scripts.value.findIndex((item) => item.id === script.id);
  try {
    await send({ type: 'us_delete', id: script.id });
    if (draft.value?.id === script.id) {
      draft.value = null;
      draftBaseline = '';
      newScriptDefaultCode = '';
    }
    await load();
    await nextTick();
    // TransitionGroup keeps the leaving row in the DOM for a moment; target the
    // remaining row by script id instead of position.
    const nextScript = scripts.value[Math.min(Math.max(index, 0), scripts.value.length - 1)];
    const nextRow = nextScript
      ? listRef.value?.querySelector<HTMLElement>(
          `.row[data-script-id="${CSS.escape(nextScript.id)}"]`,
        )
      : null;
    const target =
      nextRow?.querySelector<HTMLElement>('.row-actions button:nth-child(3)') ??
      document.querySelector<HTMLElement>('.header-buttons .btn.primary');
    target?.focus({ preventScroll: true });
    flash(msg('sidepanel.userscripts.deleted'));
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.deleteFailed', { error: errorMessage(error) }), 'warn');
  }
}

async function toggleEnabled(script: UserScript) {
  try {
    await send({ type: 'us_save', id: script.id, script: { ...script, enabled: !script.enabled } });
    await load();
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.updateFailed', { error: errorMessage(error) }), 'warn');
    await load();
  }
}

interface RowDragState {
  pointerId: number;
  id: string;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  started: boolean;
  initialIds: string;
  clone: HTMLElement | null;
  maxDistance: number;
  lastX: number;
  lastY: number;
  rafId: number | null;
}

let rowDrag: RowDragState | null = null;

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!(
    el &&
    el.closest &&
    el.closest(
      'button,input,select,textarea,a,label,[role="button"],[contenteditable="true"],.trigger',
    )
  );
}

function onRowPointerDown(event: PointerEvent, index: number) {
  if (rowDrag) return;
  if (event.button !== 0 && event.pointerType === 'mouse') return;
  const target = event.target as HTMLElement | null;
  if (isInteractiveTarget(target)) return;
  if (event.pointerType === 'touch' && !target?.closest('.drag-handle')) return;
  const script = scripts.value[index];
  const row = event.currentTarget as HTMLElement | null;
  if (!script || !row) return;
  const rect = row.getBoundingClientRect();
  rowDrag = {
    pointerId: event.pointerId,
    id: script.id,
    startX: event.clientX,
    startY: event.clientY,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    started: false,
    initialIds: scripts.value.map((s) => s.id).join(','),
    clone: null,
    maxDistance: 0,
    lastX: event.clientX,
    lastY: event.clientY,
    rafId: null,
  };
  window.addEventListener('pointermove', onRowPointerMove, { passive: false });
  window.addEventListener('pointerup', onRowPointerUp);
  window.addEventListener('pointercancel', onRowPointerUp);
  window.addEventListener('blur', onWindowBlur);
  // Suppress the browser's text selection while a whole-row drag is pending;
  // the trigger line is excluded above so match rules stay selectable.
  if (event.pointerType === 'mouse') event.preventDefault();
}

function startRowDrag(state: RowDragState): boolean {
  const row = listRef.value?.querySelector<HTMLElement>(
    `.row[data-script-id="${CSS.escape(state.id)}"]`,
  );
  if (!row) return false;
  const rect = row.getBoundingClientRect();
  const clone = row.cloneNode(true) as HTMLElement;
  clone.classList.add('drag-clone');
  clone.classList.remove('drag-placeholder');
  clone.removeAttribute('data-script-id');
  clone.style.cssText = [
    'position:fixed',
    `left:${rect.left}px`,
    `top:${rect.top}px`,
    `width:${rect.width}px`,
    `height:${rect.height}px`,
    'margin:0',
    'z-index:2147483647',
    'pointer-events:none',
    'opacity:0.98',
    'box-shadow:0 16px 40px rgba(15,23,42,0.28)',
    'transform:scale(1.02)',
    'transition:none',
    'background:var(--ac-surface,#fff)',
  ].join(';');
  // cloneNode copies attributes, not the checkbox's live `checked` property.
  const sourceInputs = row.querySelectorAll('input');
  const cloneInputs = clone.querySelectorAll('input');
  sourceInputs.forEach((source, index) => {
    const target = cloneInputs[index];
    if (source instanceof HTMLInputElement && target instanceof HTMLInputElement) {
      target.checked = source.checked;
    }
  });
  // Keep the drag clone inside the theme root so --ac-* tokens resolve.
  const host = row.closest('.agent-theme') ?? document.body;
  host.appendChild(clone);
  state.clone = clone;
  state.started = true;
  draggingId.value = state.id;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'grabbing';
  return true;
}

function reorderForPointer(state: RowDragState, clientY: number) {
  const list = listRef.value;
  if (!list) return;
  const rows = Array.from(list.querySelectorAll<HTMLElement>('.row'));
  let beforeId: string | null = null;
  for (const row of rows) {
    if (row.dataset.scriptId === state.id) continue;
    const rect = row.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      beforeId = row.dataset.scriptId || null;
      break;
    }
  }

  const current = scripts.value;
  const from = current.findIndex((s) => s.id === state.id);
  if (from < 0) return;
  const rest = current.filter((s) => s.id !== state.id);
  const targetIndex = beforeId ? rest.findIndex((s) => s.id === beforeId) : rest.length;
  const next = [...rest];
  next.splice(targetIndex < 0 ? rest.length : targetIndex, 0, current[from]);
  if (next.length === current.length && next.every((s, i) => s.id === current[i].id)) return;
  scripts.value = next;
}

/** Apply one coalesced drag frame: move the clone, then re-evaluate the order. */
function applyDragFrame(state: RowDragState) {
  if (state.clone) {
    state.clone.style.left = `${state.lastX - state.offsetX}px`;
    state.clone.style.top = `${state.lastY - state.offsetY}px`;
  }
  reorderForPointer(state, state.lastY);
}

function scheduleDragFrame(state: RowDragState) {
  if (state.rafId !== null) return;
  state.rafId = requestAnimationFrame(() => {
    state.rafId = null;
    if (rowDrag === state) applyDragFrame(state);
  });
}

function flushDragFrame(state: RowDragState) {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  applyDragFrame(state);
}

function onRowPointerMove(event: PointerEvent) {
  const state = rowDrag;
  if (!state || event.pointerId !== state.pointerId) return;
  const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY);
  state.maxDistance = Math.max(state.maxDistance, distance);
  if (!state.started) {
    if (state.maxDistance < 8) return;
    if (!startRowDrag(state)) {
      cleanupRowDrag();
      return;
    }
  }
  event.preventDefault();
  state.lastX = event.clientX;
  state.lastY = event.clientY;
  // Pointer events can outpace the compositor; one layout read per frame is enough.
  scheduleDragFrame(state);
}

async function onRowPointerUp(event: PointerEvent) {
  const state = rowDrag;
  if (!state || event.pointerId !== state.pointerId) return;
  flushDragFrame(state);
  await finishRowDrag();
}

function onWindowBlur() {
  void finishRowDrag();
}

async function finishRowDrag() {
  const state = rowDrag;
  if (!state) return;
  cleanupRowDrag();
  if (!state.started) return;
  const ids = scripts.value.map((s) => s.id);
  if (ids.join(',') === state.initialIds) return;
  try {
    await send({ type: 'us_reorder', ids });
    await load();
    flash(msg('sidepanel.userscripts.orderUpdated'));
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.reorderFailed', { error: errorMessage(error) }), 'warn');
    await load();
  }
}

/** Keyboard reordering: move one row up/down and keep focus on its handle. */
async function moveScript(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= scripts.value.length) return;
  const next = scripts.value.slice();
  const moved = next[index];
  if (!moved) return;
  next.splice(index, 1);
  next.splice(target, 0, moved);
  const ids = next.map((s) => s.id);
  try {
    await send({ type: 'us_reorder', ids });
    await load();
    flash(msg('sidepanel.userscripts.orderUpdated'));
    await nextTick();
    const selector = `.row[data-script-id="${CSS.escape(moved.id)}"] .drag-handle`;
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.reorderFailed', { error: errorMessage(error) }), 'warn');
    await load();
  }
}

function cleanupRowDrag() {
  window.removeEventListener('pointermove', onRowPointerMove);
  window.removeEventListener('pointerup', onRowPointerUp);
  window.removeEventListener('pointercancel', onRowPointerUp);
  window.removeEventListener('blur', onWindowBlur);
  const state = rowDrag;
  rowDrag = null;
  draggingId.value = null;
  if (state?.rafId != null) cancelAnimationFrame(state.rafId);
  if (state?.clone) state.clone.remove();
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
}

async function run(script: UserScript) {
  try {
    const res = await send({ type: 'us_run', id: script.id });
    flash(
      msg('sidepanel.userscripts.ranScript', {
        name: scriptNameParam(script),
        tabId: res.tabId,
      }),
    );
  } catch (error: any) {
    flash(msg('sidepanel.userscripts.runFailed', { error: errorMessage(error) }), 'warn');
  }
}

function triggerLabel(script: UserScript): string {
  if (script.source === 'imported') {
    const rules = [
      ...(script.matchType === 'pattern' ? splitRuleList(script.matchValue) : []),
      ...(script.includes ?? []),
    ];
    let label = rules.length ? rules[0] : t('sidepanel.userscripts.manualOnly');
    if (rules.length > 1) label += ` +${rules.length - 1}`;
    const excludes = script.excludes?.length ?? 0;
    if (excludes > 0) {
      label += ` · ${t('sidepanel.userscripts.excludeCount', { count: excludes })}`;
    }
    return label;
  }
  if (script.matchType === 'manual') return t('sidepanel.userscripts.manualOnly');
  if (script.matchType === 'contains') {
    return t('sidepanel.userscripts.triggerLabelContains', { value: script.matchValue });
  }
  if (script.matchType === 'regex') {
    return t('sidepanel.userscripts.triggerLabelRegex', { value: script.matchValue });
  }
  return t('sidepanel.userscripts.triggerLabelPattern', { value: script.matchValue });
}

function triggerTitle(script: UserScript): string {
  if (script.source === 'imported') {
    const rules = [
      ...(script.matchType === 'pattern' ? splitRuleList(script.matchValue) : []),
      ...(script.includes ?? []),
    ];
    const lines: string[] = [];
    if (rules.length) lines.push(...rules);
    else lines.push(t('sidepanel.userscripts.manualOnly'));
    if (script.excludes?.length) {
      lines.push('', t('sidepanel.userscripts.excludeHeading'), ...script.excludes);
    }
    if (rules.length) {
      lines.push(
        '',
        script.matchType === 'manual'
          ? t('sidepanel.userscripts.manualOnly')
          : runAtLabel(script.runAt),
      );
    }
    return lines.join('\n');
  }
  if (script.matchType === 'manual') return t('sidepanel.userscripts.manualOnly');
  return `${triggerLabel(script)} · ${runAtLabel(script.runAt)}`;
}

function runAtLabel(runAt: UserScriptRunAt): string {
  if (runAt === 'document_start') return t('sidepanel.userscripts.runAtDocumentStart');
  if (runAt === 'document_end') return t('sidepanel.userscripts.runAtDocumentEnd');
  return t('sidepanel.userscripts.runAtDocumentIdle');
}

onMounted(() => {
  void load();
  // The background owns storage; refresh when scripts change elsewhere.
  chrome.storage.onChanged.addListener(handleStorageChange);
  window.addEventListener('focus', handleFocus);
});

onUnmounted(() => {
  chrome.storage.onChanged.removeListener(handleStorageChange);
  window.removeEventListener('focus', handleFocus);
});

function handleStorageChange(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== 'local') return;
  if (changes.userScripts) void load();
  if (Object.keys(changes).some((key) => key.startsWith('us-gm-menus:'))) void load();
  if (changes[STORAGE_KEYS.USER_SCRIPTS_SILENT]) {
    silent.value = changes[STORAGE_KEYS.USER_SCRIPTS_SILENT].newValue === true;
  }
}

function handleFocus(): void {
  void load();
}
</script>

<style scoped>
.us-page {
  height: 100%;
  overflow: auto;
  background: var(--ac-bg, transparent);
  color: var(--ac-text, #211f1b);
  padding: 14px 14px 104px;
}

.page-header {
  margin: 0 0 14px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.page-title {
  min-width: 0;
  flex: 1 1 180px;
}

h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}

.sub {
  margin: 6px 0 0;
  color: var(--ac-text-muted, #5d574d);
  font-size: 13px;
  line-height: 1.5;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.header-buttons {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  flex: 1 1 100%;
}

.header-buttons .btn {
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  white-space: nowrap;
}

@media (min-width: 440px) {
  .header-buttons {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

.silent-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  cursor: pointer;
  user-select: none;
}

.silent-toggle input {
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.pill {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: var(--ac-radius-pill, 999px);
  border: 1px solid var(--ac-border, #e2ddd2);
  flex: none;
  white-space: nowrap;
}

.silent-toggle {
  min-height: 28px;
}

.pill.ok {
  color: var(--ac-success, #1b7046);
  background: var(--ac-success-bg, #e3f2e9);
  border-color: var(--ac-success-border, #b3d9c3);
}

.pill.warn {
  color: var(--ac-warning, #85560f);
  background: var(--ac-warning-bg, #f7eed8);
  border-color: var(--ac-warning-border, #e0c88f);
}

.content {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.banner {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-warning-bg, #f7eed8);
  border: 1px solid var(--ac-warning-border, #e0c88f);
  color: var(--ac-warning, #85560f);
  font-size: 13px;
}

.empty {
  padding: 40px;
  text-align: center;
  color: var(--ac-text-muted, #5d574d);
  background: var(--ac-surface, #fffefb);
  border: 1px dashed var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
}

.load-error {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-danger-bg, #f9e6e3);
  border: 1px solid var(--ac-danger-border, #e3b2ac);
  color: var(--ac-danger, #b23a35);
  font-size: 13px;
}

.load-error-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}

.list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.row {
  position: relative;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) auto;
  grid-template-areas:
    'order meta switch'
    'order footer footer';
  column-gap: 10px;
  row-gap: 8px;
  align-items: start;
  padding: 12px 14px;
  background: var(--ac-surface, #fffefb);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
  cursor: grab;
  transition:
    opacity 0.15s ease,
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.row.drag-placeholder {
  opacity: 0.18;
  border-style: dashed;
  box-shadow: none;
}

.row.drag-placeholder * {
  pointer-events: none;
}

.drag-clone {
  cursor: grabbing !important;
}

.list-move {
  transition: transform 200ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.list-enter-active {
  transition:
    opacity 160ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    transform 160ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.list-leave-active {
  position: absolute;
  left: 0;
  right: 0;
  transform: none !important;
  transition: opacity 120ms ease;
}

/* The FLIP move class must not drag the pinned leaving row upward. */
.list-leave-active.list-move {
  transition: opacity 120ms ease;
}

.list-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.list-leave-to {
  opacity: 0;
}

.order {
  grid-area: order;
  align-self: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  min-width: 28px;
}

.drag-handle {
  cursor: grab;
  font-size: 16px;
  line-height: 1;
  color: var(--ac-text-muted, #5d574d);
  user-select: none;
  touch-action: none;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--ac-radius-inner, 8px);
}

.drag-handle:active {
  cursor: grabbing;
}

.order-num {
  font-variant-numeric: tabular-nums;
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  cursor: pointer;
  font-size: 13px;
  padding: 0 4px;
}

.icon-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.meta {
  grid-area: meta;
  min-width: 0;
}

.name-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.script-icon {
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: var(--ac-radius-xs, 4px);
  object-fit: cover;
}

.script-icon-fallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  border: 1px solid var(--ac-border, #e2ddd2);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
  user-select: none;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
}

.name {
  flex: 1 1 auto;
  min-width: 8em;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
  /* Keep pathological names (unbroken tokens / long CJK) from stretching the
     row to many lines; the full name stays available via the title tooltip. */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.chip,
.builtin,
.disabled {
  flex: 0 0 auto;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  padding: 1px 6px;
  border-radius: var(--ac-radius-pill, 999px);
}

.builtin {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: var(--ac-accent, #ac4d2f);
}

.disabled {
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}

.switch {
  grid-area: switch;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  align-self: start;
  margin-top: 2px;
  min-height: 32px;
  cursor: pointer;
}

.switch-label {
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
  white-space: nowrap;
}

.switch input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--ac-accent, #ac4d2f);
  cursor: pointer;
}

.trigger {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  margin-top: 4px;
  font-size: 12px;
  color: var(--ac-text-muted, #5d574d);
  cursor: text;
  user-select: text;
}

.trigger-rule {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trigger-runat {
  flex: none;
}

.row-footer {
  grid-area: footer;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.btn {
  border: 1px solid var(--ac-border, #d1d5db);
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text, #211f1b);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
  transition:
    background-color 120ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    border-color 120ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    color 120ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    transform 120ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.btn:active:not(:disabled) {
  transform: scale(0.98);
}

.btn:hover {
  border-color: var(--ac-accent, #ac4d2f);
}

.btn.primary {
  background: var(--ac-accent, #ac4d2f);
  border-color: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent-contrast, #fffaf7);
  font-weight: 600;
}

.btn.small {
  padding: 5px 10px;
  font-size: 12px;
  min-height: 32px;
}

.btn.ghost {
  background: transparent;
}

.btn.danger {
  color: var(--ac-danger, #b23a35);
  border-color: var(--ac-danger-border, #e3b2ac);
}

.btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.editor {
  background: var(--ac-surface, #fffefb);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  padding: 20px;
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
}

.editor h2 {
  margin: 0 0 14px;
  font-size: 16px;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  color: var(--ac-text-muted, #5d574d);
}

.field input,
.field select,
.field textarea {
  box-sizing: border-box;
  min-width: 0;
  font: inherit;
  color: var(--ac-text, #211f1b);
  background: var(--ac-surface-muted, #efebe3);
  border: 1px solid var(--ac-border, #d1d5db);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 9px 10px;
  outline: none;
}

.field input:focus,
.field select:focus,
.field textarea:focus {
  border-color: var(--ac-accent, #ac4d2f);
  box-shadow: 0 0 0 3px var(--ac-focus-ring, rgba(172, 77, 47, 0.3));
}

.code-field {
  margin-top: 12px;
}

.code-field textarea {
  min-height: 220px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre;
}

.editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
}

.check {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  font-size: 13px;
  color: var(--ac-text-muted, #5d574d);
}

.spacer {
  flex: 1;
}

.file-input {
  display: none;
}

.chip {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  padding: 1px 6px;
  border-radius: var(--ac-radius-pill, 999px);
}

.chip.version {
  background: var(--ac-info-bg, #e5eef8);
  color: var(--ac-info, #2563a8);
}

.chip.import {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: var(--ac-accent, #ac4d2f);
}

.chip.gm {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}

.gm-menus {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.gm-menu-btn {
  padding: 3px 8px;
  font-size: 11.5px;
}

.paste-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  background: var(--ac-surface, #fffefb);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
}

.paste-panel textarea {
  min-height: 160px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre;
  color: var(--ac-text, #211f1b);
  background: var(--ac-surface-muted, #efebe3);
  border: 1px solid var(--ac-border, #d1d5db);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 9px 10px;
  outline: none;
}

.paste-panel textarea:focus {
  border-color: var(--ac-accent, #ac4d2f);
  box-shadow: 0 0 0 3px var(--ac-focus-ring, rgba(172, 77, 47, 0.3));
}

.paste-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.import-preview {
  padding: 16px 18px;
  background: var(--ac-surface, #fffefb);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  box-shadow: var(--ac-shadow-card, 0 1px 3px rgba(0, 0, 0, 0.08));
}

.preview-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.preview-head h2 {
  margin: 0;
  font-size: 15px;
}

.preview-hint {
  margin: 0;
  font-size: 12px;
  color: var(--ac-warning, #85560f);
}

.preview-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.preview-item {
  padding: 10px 12px;
  background: var(--ac-surface-muted, #efebe3);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  min-width: 0;
}

.preview-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13.5px;
  font-weight: 600;
  min-width: 0;
}

.preview-name {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.preview-file {
  font-size: 11px;
  font-weight: 400;
  color: var(--ac-text-muted, #5d574d);
  word-break: break-all;
}

.preview-rows {
  display: grid;
  grid-template-columns: 74px 1fr;
  gap: 4px 10px;
  margin-top: 8px;
  font-size: 12px;
}

.preview-key {
  color: var(--ac-text-muted, #5d574d);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.preview-val {
  color: var(--ac-text, #211f1b);
  white-space: pre-wrap;
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.preview-warnings {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 8px;
}

.preview-warning {
  font-size: 12px;
  color: var(--ac-warning, #85560f);
}

.preview-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.meta-readonly {
  margin-top: 14px;
  padding: 12px 14px;
  background: var(--ac-surface-muted, #efebe3);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
}

.meta-readonly-title {
  margin-bottom: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ac-text-muted, #5d574d);
}

.meta-row {
  display: grid;
  grid-template-columns: 110px 1fr;
  gap: 6px 10px;
  font-size: 12px;
}

.meta-key {
  color: var(--ac-text-muted, #5d574d);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.compat-note {
  margin: 6px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ac-warning, #85560f);
}

.meta-val {
  color: var(--ac-text, #211f1b);
  white-space: pre-wrap;
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.all-frames {
  margin-top: 10px;
}

.toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  max-width: 420px;
  padding: 10px 14px;
  border-radius: var(--ac-radius-inner, 8px);
  font-size: 13px;
  background: var(--ac-toast-bg, #2b2822);
  color: var(--ac-toast-text, #f7f4ee);
  box-shadow: var(--ac-shadow-float, 0 10px 30px -8px rgba(56, 45, 30, 0.18));
}

.toast.warn {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
  border: 1px solid var(--ac-warning-border, #e0c88f);
}

.fade-enter-active {
  transition:
    opacity 200ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1)),
    transform 200ms var(--ac-ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}

.fade-leave-active {
  transition:
    opacity 120ms ease,
    transform 120ms ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.meta-val,
.preview-val {
  overflow-wrap: anywhere;
}

.meta-row {
  grid-template-columns: 96px minmax(0, 1fr);
}

.toast {
  left: 16px;
  right: auto;
  bottom: 16px;
  max-width: min(420px, calc(100vw - 32px));
  overflow-wrap: anywhere;
  pointer-events: none;
}

.btn:focus-visible,
.field input:focus-visible,
.field textarea:focus-visible,
.field select:focus-visible,
.switch input:focus-visible,
.drag-handle:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}

@media (max-width: 420px) {
  .grid {
    grid-template-columns: 1fr;
  }

  .meta-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }

  .meta-key {
    font-size: 11px;
  }
}
</style>
