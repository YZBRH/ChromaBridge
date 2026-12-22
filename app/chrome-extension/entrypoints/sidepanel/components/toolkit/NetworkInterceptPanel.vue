<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { ToolkitStatus } from '@/entrypoints/background/toolkit';
import type {
  InterceptAction,
  InterceptMode,
  InterceptRecord,
  InterceptRule,
  InterceptTrafficEntry,
} from '@/entrypoints/background/toolkit/intercept';
import {
  decodeBodyBase64,
  headersToText,
  parseHeadersText,
  parseRawHttpRequest,
  parseRawHttpResponse,
  toWireCrlf,
  toWireRawMessage,
} from '@/common/toolkit/http';
import { handleRovingKeydown } from '@/common/toolkit/roving';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables';
import { confirmDialog } from '@/entrypoints/shared/dialogs';
import HttpMessageEditor from './HttpMessageEditor.vue';
import { useLiveText } from './toolkit-messages';
import './toolkit-ui.css';

const { t, locale } = useUiLocale();
defineProps<{ status: ToolkitStatus | null }>();

const running = ref(false);
const stale = ref(false);
const tabId = ref<number | null>(null);
const targetUrl = ref('');
const urlPattern = ref('*');
const interceptResponse = ref(false);
const mode = ref<InterceptMode>('manual');
const rules = ref<InterceptRule[]>([]);
const excludeHostsText = ref('');
const methods = ref<string[]>([]);
const resourceTypes = ref<string[]>([]);
const autoForwarded = ref(0);
const records = ref<InterceptRecord[]>([]);
const traffic = ref<InterceptTrafficEntry[]>([]);
const selectedId = ref('');
const dropped = ref(0);
const busy = ref(false);
const error = useLiveText();
const notice = useLiveText();
const appliedConfig = ref('');
const DRAFT_PREFIX = 'cmp.intercept.draft.';
const LAST_CONFIG_KEY = 'cmp.intercept.last';
const MODE_OPTIONS = computed<Array<{ id: InterceptMode; label: string }>>(() => [
  { id: 'manual', label: t('toolkitNetwork.intercept.modeManual') },
  { id: 'auto', label: t('toolkitNetwork.intercept.modeAuto') },
]);
const METHOD_OPTIONS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const RESOURCE_OPTIONS = [
  'document',
  'xhr',
  'script',
  'stylesheet',
  'image',
  'font',
  'media',
  'websocket',
  'other',
];

function currentConfig() {
  return {
    pattern: effectivePattern(),
    response: interceptResponse.value,
    mode: mode.value,
    rules: rules.value.map((rule) => ({
      id: rule.id,
      enabled: rule.enabled,
      pattern: rule.pattern,
      action: rule.action,
    })),
    exclude: excludeHostsText.value.trim(),
    methods: [...methods.value].sort(),
    types: [...resourceTypes.value].sort(),
  };
}

function configSignature(): string {
  return JSON.stringify(currentConfig());
}

const configDirty = computed(
  () => running.value && appliedConfig.value !== '' && configSignature() !== appliedConfig.value,
);

function addRule(): void {
  rules.value.push({
    id: `r${Date.now().toString(36)}${rules.value.length}`,
    enabled: true,
    pattern: '',
    action: 'hijack',
  });
}

function moveRule(index: number, delta: number): void {
  const next = index + delta;
  if (next < 0 || next >= rules.value.length) return;
  const [rule] = rules.value.splice(index, 1);
  rules.value.splice(next, 0, rule);
}

function removeRule(id: string): void {
  rules.value = rules.value.filter((rule) => rule.id !== id);
}

function toggleMethod(method: string): void {
  const set = new Set(methods.value);
  if (set.has(method)) set.delete(method);
  else set.add(method);
  methods.value = [...set];
}

function toggleResourceType(type: string): void {
  // CDP reports fetch() as XHR; the old "fetch" chip could never match.
  const set = new Set(resourceTypes.value.map((item) => (item === 'fetch' ? 'xhr' : item)));
  if (set.has(type)) set.delete(type);
  else set.add(type);
  resourceTypes.value = [...set];
}

function draftKey(): string {
  return tabId.value === null ? '' : `${DRAFT_PREFIX}${tabId.value}`;
}

// Drafts live in chrome.storage.session so they survive a side panel context
// being torn down and re-created (tab switching, panel close/reopen), while
// still being scoped to the current browser session.
async function clearDraft(ownerTab: number | null = tabId.value): Promise<void> {
  if (ownerTab === null) return;
  try {
    await chrome.storage.session.remove(`${DRAFT_PREFIX}${ownerTab}`);
  } catch {
    // storage.session may be unavailable in restricted contexts.
  }
}

let lastConfigTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleLastConfig(): void {
  if (lastConfigTimer) clearTimeout(lastConfigTimer);
  lastConfigTimer = setTimeout(() => {
    lastConfigTimer = null;
    void chrome.storage.local.set({ [LAST_CONFIG_KEY]: currentConfig() }).catch(() => undefined);
  }, 300);
}

async function applyLastConfig(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(LAST_CONFIG_KEY);
    const parsed = stored?.[LAST_CONFIG_KEY];
    if (!parsed || typeof parsed !== 'object') return;
    if (typeof parsed.pattern === 'string') urlPattern.value = parsed.pattern;
    if (typeof parsed.response === 'boolean') interceptResponse.value = parsed.response;
    if (parsed.mode === 'auto' || parsed.mode === 'manual') mode.value = parsed.mode;
    if (Array.isArray(parsed.rules)) rules.value = parsed.rules;
    if (typeof parsed.exclude === 'string') excludeHostsText.value = parsed.exclude;
    if (Array.isArray(parsed.methods)) methods.value = parsed.methods;
    if (Array.isArray(parsed.types)) resourceTypes.value = parsed.types;
  } catch {
    // Ignore corrupt/absent config.
  }
}

async function saveDraft(): Promise<void> {
  const key = draftKey();
  if (!key || !running.value) return;
  try {
    // Only keep a draft while it differs from the applied config; writing the
    // applied values back (programmatic assignment after a restart) would look
    // like an unapplied edit on the next reload.
    if (configDirty.value) {
      await chrome.storage.session.set({
        [key]: {
          config: currentConfig(),
        },
      });
    } else {
      await chrome.storage.session.remove(key);
    }
  } catch {
    // Ignore storage failures; the draft is a convenience, not state of record.
  }
}

watch(
  [urlPattern, interceptResponse, mode, rules, excludeHostsText, methods, resourceTypes],
  () => {
    void saveDraft();
    if (tabId.value !== null) scheduleLastConfig();
  },
  { deep: true },
);

watch(configDirty, (dirty) => {
  if (!dirty && notice.has('toolkitNetwork.intercept.cancelRestart')) notice.clear();
});

const form = ref({
  method: 'GET',
  url: '',
  headers: '',
  body: '',
  status: 200,
  statusText: '',
  responseHeaders: '',
  responseBody: '',
});

const selected = computed(() => records.value.find((item) => item.id === selectedId.value) ?? null);
const isResponse = computed(() => selected.value?.stage === 'response');
const requestHex = computed(() =>
  bodyBinary.value ? hexPreview(selected.value?.requestBody) : '',
);
const responseHex = computed(() =>
  responseBinary.value ? hexPreview(selected.value?.responseBody) : '',
);
const bodyBinary = ref(false);
const responseBinary = ref(false);
const requestRaw = ref('');
const responseRaw = ref('');
const forgedOpen = ref(false);

/**
 * A response body is editable only when it was fully prefetched. Streamed
 * (skipped) or still-loading bodies cannot be represented in the text editor,
 * so the body area is read-only and continueResponse never sends one.
 */
const bodyReady = computed(() => !isResponse.value || selected.value?.bodyState === 'ready');
const bodyLocked = computed(() => isResponse.value && !bodyReady.value);

/** Status line + headers of the raw response, with the body left untouched. */
const responseHead = computed({
  get(): string {
    const separator = /\r?\n[ \t]*\r?\n/.exec(responseRaw.value);
    return separator ? responseRaw.value.slice(0, separator.index) : responseRaw.value;
  },
  set(value: string): void {
    const separator = /\r?\n[ \t]*\r?\n/.exec(responseRaw.value);
    const body = separator ? responseRaw.value.slice(separator.index + separator[0].length) : '';
    responseRaw.value = `${value}\n\n${body}`;
  },
});

function fillForm(record: InterceptRecord | null): void {
  if (!record) {
    form.value = {
      method: 'GET',
      url: '',
      headers: '',
      body: '',
      status: 200,
      statusText: '',
      responseHeaders: '',
      responseBody: '',
    };
    requestRaw.value = '';
    responseRaw.value = '';
    return;
  }
  const requestBody = decodeBodyBase64(record.requestBody);
  const responseBody = decodeBodyBase64(record.responseBody);
  bodyBinary.value = requestBody.binary;
  responseBinary.value = responseBody.binary;
  form.value = {
    method: record.method,
    url: record.url,
    headers: headersToText(record.requestHeaders || []),
    body: requestBody.text,
    status: record.responseStatus ?? 200,
    statusText: record.responseStatusText || '',
    responseHeaders: headersToText(record.responseHeaders || []),
    responseBody: responseBody.text,
  };
  requestRaw.value = `${record.method} ${record.url} HTTP/1.1\n${form.value.headers}\n\n${
    requestBody.binary ? '' : requestBody.text
  }`;
  responseRaw.value =
    record.stage === 'response'
      ? `HTTP/1.1 ${form.value.status} ${form.value.statusText}\n${form.value.responseHeaders}\n\n${
          responseBody.binary ? '' : responseBody.text
        }`
      : 'HTTP/1.1 200 OK\n\n';
}

watch(selectedId, () => {
  forgedOpen.value = false;
  fillForm(selected.value);
});

function applyRequestRaw(): boolean {
  // The textarea normalized the pasted message to LF; the wire form restores
  // CRLF and refreshes an explicit Content-Length before forwarding.
  const parsed = parseRawHttpRequest(
    toWireRawMessage(requestRaw.value, { recalcContentLength: !bodyBinary.value }),
  );
  if (!parsed.ok) {
    error.setRaw(parsed.error);
    return false;
  }
  form.value.method = parsed.request.method;
  form.value.url = parsed.request.url;
  form.value.headers = headersToText(parsed.request.headers);
  form.value.body = parsed.request.body;
  return true;
}

function applyResponseRaw(): boolean {
  // Same CRLF restoration on the response path so edited bodies keep their wire
  // line endings and an unchanged body still matches the original bytes.
  const parsed = parseRawHttpResponse(
    toWireRawMessage(responseRaw.value, { recalcContentLength: !responseBinary.value }),
  );
  if (!parsed.ok) {
    error.setRaw(parsed.error);
    return false;
  }
  form.value.status = parsed.response.status;
  form.value.statusText = parsed.response.statusText;
  form.value.responseHeaders = headersToText(parsed.response.headers);
  form.value.responseBody = parsed.response.body;
  return true;
}

function syncSelection(): void {
  if (!records.value.some((item) => item.id === selectedId.value)) {
    selectedId.value = records.value[0]?.id ?? '';
  }
  if (!selectedId.value) fillForm(null);
}

async function send(payload: Record<string, unknown>): Promise<any> {
  const reply = await chrome.runtime.sendMessage(payload);
  if (!reply || reply.success === false)
    throw new Error(reply?.error || t('toolkitNetwork.common.operationFailed'));
  return reply;
}

async function detectTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Only real web pages are valid CDP Fetch targets. When the panel itself is
  // focused (sidepanel opened as a tab, or an extension/chrome page) keep the
  // last web tab instead of re-pointing at a page we cannot intercept.
  const url = String(tab?.url || '');
  const webPage = /^https?:/i.test(url);
  if (webPage && typeof tab?.id === 'number') {
    tabId.value = tab.id;
    targetUrl.value = url;
    return;
  }
  if (tabId.value !== null) {
    // Do not keep a stale target: it may have been closed or navigated away.
    const alive = await chrome.tabs.get(tabId.value).catch(() => null);
    if (!alive || !/^https?:/i.test(String(alive.url || ''))) {
      tabId.value = null;
      targetUrl.value = '';
    } else {
      targetUrl.value = String(alive.url);
    }
  }
}

async function loadSnapshot(): Promise<void> {
  if (tabId.value === null) return;
  try {
    const reply = await send({ type: 'tk_intercept_snapshot', tabId: tabId.value });
    const snapshot = reply.snapshot;
    if (!snapshot) {
      // No live session for this tab: any leftover draft is orphaned.
      await clearDraft();
      return;
    }
    records.value = snapshot.queue ?? [];
    traffic.value = Array.isArray(snapshot.traffic) ? snapshot.traffic : [];
    dropped.value = snapshot.meta?.dropped ?? 0;
    stale.value = snapshot.meta?.stale === true;
    autoForwarded.value = Number(snapshot.meta?.autoForwarded) || 0;
    if (!configDirty.value) {
      if (snapshot.meta?.urlPattern) urlPattern.value = snapshot.meta.urlPattern;
      if (typeof snapshot.meta?.interceptResponse === 'boolean') {
        interceptResponse.value = snapshot.meta.interceptResponse;
      }
      if (snapshot.meta?.mode === 'auto' || snapshot.meta?.mode === 'manual') {
        mode.value = snapshot.meta.mode;
      }
      if (Array.isArray(snapshot.meta?.rules)) {
        rules.value = snapshot.meta.rules.map((rule: any, index: number) => ({
          id: String(rule?.id || `r${index}`),
          enabled: rule?.enabled !== false,
          pattern: String(rule?.pattern || ''),
          action: rule?.action === 'forward' ? 'forward' : 'hijack',
        }));
      }
      excludeHostsText.value = Array.isArray(snapshot.meta?.excludeHosts)
        ? snapshot.meta.excludeHosts.join(', ')
        : '';
      methods.value = Array.isArray(snapshot.meta?.methods) ? snapshot.meta.methods : [];
      resourceTypes.value = Array.isArray(snapshot.meta?.resourceTypes)
        ? snapshot.meta.resourceTypes
        : [];
      appliedConfig.value = configSignature();
    }
    const key = draftKey();
    if (key) {
      try {
        const stored = await chrome.storage.session.get(key);
        const parsed = stored?.[key]?.config;
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.pattern === 'string') urlPattern.value = parsed.pattern;
          if (typeof parsed.response === 'boolean') interceptResponse.value = parsed.response;
          if (parsed.mode === 'auto' || parsed.mode === 'manual') mode.value = parsed.mode;
          if (Array.isArray(parsed.rules)) rules.value = parsed.rules;
          if (typeof parsed.exclude === 'string') excludeHostsText.value = parsed.exclude;
          if (Array.isArray(parsed.methods)) methods.value = parsed.methods;
          if (Array.isArray(parsed.types)) resourceTypes.value = parsed.types;
        }
      } catch {
        await clearDraft();
      }
    }
    running.value = true;
    if (stale.value) {
      running.value = false;
      notice.set('toolkitNetwork.intercept.stoppedStale');
    }
    syncSelection();
  } catch {
    // No snapshot is fine.
  }
}

function effectivePattern(): string {
  const raw = urlPattern.value.trim() || '*';
  if (raw === '*') return '*';
  if (!raw.includes('*')) return `*${raw}*`;
  // `*` anywhere but at the start (e.g. `/api/*`) still means "contains".
  if (!raw.startsWith('*') && !/^https?:\/\//i.test(raw)) return `*${raw}`;
  return raw;
}

function startPayload(pattern: string) {
  return {
    urlPattern: pattern,
    interceptResponse: interceptResponse.value,
    mode: mode.value,
    rules: rules.value,
    excludeHosts: excludeHostsText.value
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean),
    methods: methods.value,
    resourceTypes: resourceTypes.value,
  };
}

async function start(): Promise<void> {
  if (busy.value || tabId.value === null) return;
  busy.value = true;
  error.clear();
  notice.clear();
  try {
    const pattern = effectivePattern();
    urlPattern.value = pattern;
    await send({
      type: 'tk_intercept_start',
      tabId: tabId.value,
      ...startPayload(pattern),
    });
    running.value = true;
    stale.value = false;
    records.value = [];
    traffic.value = [];
    dropped.value = 0;
    autoForwarded.value = 0;
    appliedConfig.value = configSignature();
    void clearDraft();
    notice.set('toolkitNetwork.intercept.startedNotice');
  } catch (err: any) {
    error.setRaw(err?.message || err);
  } finally {
    busy.value = false;
  }
}

async function stop(): Promise<void> {
  if (busy.value || tabId.value === null) return;
  busy.value = true;
  error.clear();
  try {
    await send({ type: 'tk_intercept_stop', tabId: tabId.value });
    running.value = false;
    records.value = [];
    traffic.value = [];
    dropped.value = 0;
    autoForwarded.value = 0;
    appliedConfig.value = '';
    void clearDraft();
    notice.set('toolkitNetwork.intercept.stoppedNotice');
  } catch (err: any) {
    error.setRaw(err?.message || err);
  } finally {
    busy.value = false;
  }
}

async function restart(): Promise<void> {
  if (busy.value || tabId.value === null) return;
  if (
    records.value.length &&
    !(await confirmDialog({
      title: msg('toolkitNetwork.intercept.restartConfirm', { count: records.value.length }),
      tone: 'danger',
    }))
  ) {
    if (configDirty.value) notice.set('toolkitNetwork.intercept.cancelRestart');
    else notice.clear();
    return;
  }
  busy.value = true;
  error.clear();
  try {
    await send({ type: 'tk_intercept_stop', tabId: tabId.value });
    const pattern = effectivePattern();
    urlPattern.value = pattern;
    await send({
      type: 'tk_intercept_start',
      tabId: tabId.value,
      ...startPayload(pattern),
    });
    running.value = true;
    stale.value = false;
    records.value = [];
    traffic.value = [];
    selectedId.value = '';
    dropped.value = 0;
    autoForwarded.value = 0;
    appliedConfig.value = configSignature();
    void clearDraft();
    notice.set('toolkitNetwork.intercept.restarted');
  } catch (err: any) {
    error.setRaw(err?.message || err);
  } finally {
    busy.value = false;
    await loadSnapshot();
  }
}

async function refreshTarget(): Promise<void> {
  if (tabId.value === null) return;
  try {
    await chrome.tabs.reload(tabId.value);
    notice.set('toolkitNetwork.intercept.targetRefreshed');
  } catch (err: any) {
    error.setRaw(err?.message || err);
  }
}

async function act(action: string, payload: Record<string, unknown> = {}): Promise<void> {
  if (stale.value || !running.value) {
    error.set('toolkitNetwork.intercept.staleStateError');
    return;
  }
  if (!selected.value || tabId.value === null || busy.value) return;
  busy.value = true;
  error.clear();
  try {
    await send({
      type: 'tk_intercept_action',
      tabId: tabId.value,
      action,
      requestId: selected.value.id,
      ...payload,
    });
  } catch (err: any) {
    const message = String(err?.message || err);
    if (/Invalid InterceptionId|请求已不在队列/i.test(message) && selected.value) {
      try {
        await chrome.runtime.sendMessage({
          type: 'tk_intercept_action',
          tabId: tabId.value,
          action: 'remove',
          requestId: selected.value.id,
        });
        error.set('toolkitNetwork.intercept.requestExpiredRemoved');
      } catch {
        error.setRaw(message);
      }
    } else {
      error.setRaw(message);
    }
  } finally {
    busy.value = false;
    await loadSnapshot();
  }
}

function removeRecord(): void {
  void act('remove');
}

function hexPreview(base64?: string, limit = 4096): string {
  if (!base64) return '';
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const slice = bytes.subarray(0, limit);
    const lines: string[] = [];
    for (let offset = 0; offset < slice.length; offset += 16) {
      const chunk = slice.subarray(offset, offset + 16);
      const hex = [...chunk].map((v) => v.toString(16).padStart(2, '0')).join(' ');
      const ascii = [...chunk]
        .map((v) => (v >= 32 && v < 127 ? String.fromCharCode(v) : '.'))
        .join('');
      lines.push(`${offset.toString(16).padStart(6, '0')}  ${hex.padEnd(47)}  ${ascii}`);
    }
    return `${lines.join('\n')}${
      bytes.length > limit ? t('toolkitNetwork.intercept.hexPreviewTruncated') : ''
    }`;
  } catch {
    return '';
  }
}

function forwardRequest(): void {
  if (!applyRequestRaw()) return;
  try {
    const parsed = new URL(form.value.url);
    if (!/^https?:$/i.test(parsed.protocol))
      throw new Error(t('toolkitNetwork.intercept.onlyHttp'));
  } catch {
    error.set('toolkitNetwork.intercept.invalidUrlError');
    return;
  }
  const original = selected.value?.requestBody;
  const originalText = decodeBodyBase64(original).text;
  // A binary body cannot be represented in the text editor; omitting postData
  // preserves the original CDP bytes. When the wire-normalized editor body still
  // equals the original, also omit it so untouched LF-only bodies keep their
  // exact wire bytes instead of being rewritten as CRLF.
  const preserveOriginal =
    bodyBinary.value ||
    (original === undefined && !form.value.body) ||
    (!bodyBinary.value && original !== undefined && form.value.body === toWireCrlf(originalText));
  void act('continue_request', {
    url: form.value.url,
    method: form.value.method,
    headers: parseHeadersText(form.value.headers),
    postData: preserveOriginal ? undefined : form.value.body,
  });
}

async function dropRequest(): Promise<void> {
  const target = selected.value
    ? `${selected.value.method} ${shortUrl(selected.value.url)}`
    : t('toolkitNetwork.intercept.currentRequest');
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.intercept.dropConfirm', { target }),
      tone: 'danger',
    }))
  )
    return;
  void act('drop');
}

async function batchContinue(): Promise<void> {
  if (stale.value || !running.value) {
    error.set('toolkitNetwork.intercept.staleStateError');
    return;
  }
  if (busy.value || !records.value.length || tabId.value === null) return;
  busy.value = true;
  error.clear();
  const list = [...records.value];
  let failed = 0;
  for (const record of list) {
    try {
      const reply = await chrome.runtime.sendMessage({
        type: 'tk_intercept_action',
        tabId: tabId.value,
        action: record.stage === 'response' ? 'continue_response' : 'continue_request',
        requestId: record.id,
        ...(record.stage === 'response'
          ? {}
          : { url: record.url, method: record.method, headers: record.requestHeaders || [] }),
      });
      if (!reply?.success) failed += 1;
    } catch {
      failed += 1;
    }
  }
  if (failed) {
    notice.set('toolkitNetwork.intercept.batchContinuePartial', {
      forwarded: list.length - failed,
      failed,
    });
  } else {
    notice.set('toolkitNetwork.intercept.batchContinueAll', { count: list.length });
  }
  busy.value = false;
  await loadSnapshot();
}

async function batchDrop(): Promise<void> {
  if (stale.value || !running.value) {
    error.set('toolkitNetwork.intercept.staleStateError');
    return;
  }
  if (busy.value || !records.value.length || tabId.value === null) return;
  if (
    !(await confirmDialog({
      title: msg('toolkitNetwork.intercept.batchDropConfirm', { count: records.value.length }),
      tone: 'danger',
    }))
  )
    return;
  busy.value = true;
  error.clear();
  const list = [...records.value];
  let failed = 0;
  for (const record of list) {
    try {
      const reply = await chrome.runtime.sendMessage({
        type: 'tk_intercept_action',
        tabId: tabId.value,
        action: 'drop',
        requestId: record.id,
      });
      if (!reply?.success) failed += 1;
    } catch {
      failed += 1;
    }
  }
  if (failed) {
    notice.set('toolkitNetwork.intercept.batchDropPartial', {
      dropped: list.length - failed,
      failed,
    });
  } else {
    notice.set('toolkitNetwork.intercept.batchDropAll', { count: list.length });
  }
  busy.value = false;
  await loadSnapshot();
}

function fulfillRequest(): void {
  if (!applyResponseRaw()) return;
  void act('fulfill_request', {
    status: form.value.status,
    statusText: form.value.statusText,
    headers: parseHeadersText(form.value.responseHeaders),
    body: form.value.responseBody,
  });
}

function continueResponse(): void {
  if (!applyResponseRaw()) return;
  const bodyIsReady = selected.value?.bodyState === 'ready';
  const originalBodyText = decodeBodyBase64(selected.value?.responseBody).text;
  const changed =
    headersToText(parseHeadersText(form.value.responseHeaders)) !==
      headersToText(selected.value?.responseHeaders || []) ||
    Number(form.value.status) !== (selected.value?.responseStatus ?? 200) ||
    form.value.statusText !== (selected.value?.responseStatusText || '') ||
    (bodyIsReady && form.value.responseBody !== toWireCrlf(originalBodyText));
  if (!changed) {
    // Pass through without re-sending headers so duplicate response headers
    // (e.g. Set-Cookie / X-Dup) survive instead of being de-duplicated.
    void act('continue_response', {});
    return;
  }
  void act('continue_response', {
    status: form.value.status,
    statusText: form.value.statusText,
    headers: parseHeadersText(form.value.responseHeaders),
    // Never clear a body that was not read (streamed/skipped) or is binary.
    ...(responseBinary.value || !bodyIsReady ? {} : { body: form.value.responseBody }),
  });
}

function toggleForge(): void {
  forgedOpen.value = !forgedOpen.value;
  if (forgedOpen.value && !responseRaw.value.trim()) {
    responseRaw.value = 'HTTP/1.1 200 OK\n\n';
  }
}

function onRuntimeMessage(message: any): void {
  if (!message || message.type !== 'tk_intercept_event') return;
  if (message.tabId !== tabId.value) return;
  if (message.kind === 'dropped') {
    dropped.value = Number(message.dropped) || dropped.value;
    return;
  }
  if (message.kind === 'auto-forwarded') {
    autoForwarded.value = Number(message.autoForwarded) || autoForwarded.value;
    const entry = message.trafficEntry as InterceptTrafficEntry | undefined;
    if (entry) {
      const index = traffic.value.findIndex((item) => item.id === entry.id);
      if (index >= 0) traffic.value.splice(index, 1, entry);
      else {
        traffic.value.push(entry);
        if (traffic.value.length > 200) traffic.value.splice(0, traffic.value.length - 200);
      }
    }
    return;
  }
  if (message.kind === 'started') {
    void loadSnapshot();
    return;
  }
  if (message.kind === 'body') {
    void (async () => {
      await loadSnapshot();
      const record = records.value.find((item) => item.id === selectedId.value);
      if (
        record &&
        record.id === message.record?.id &&
        record.bodyState === 'ready' &&
        form.value.responseBody === ''
      ) {
        fillForm(record);
      }
    })();
    return;
  }
  if (message.kind === 'stopped') {
    running.value = false;
    records.value = [];
    traffic.value = [];
    autoForwarded.value = 0;
    dropped.value = 0;
    appliedConfig.value = '';
    void clearDraft();
    if (message.reason === 'tab-switched') {
      notice.set('toolkitNetwork.intercept.tabSwitchedStopped');
    } else if (message.reason === 'tab-closed') {
      notice.set('toolkitNetwork.intercept.tabClosedStopped');
    } else {
      // Stopped from another panel or the background; drop any stale banner.
      notice.set('toolkitNetwork.intercept.stoppedElsewhere');
    }
    return;
  }
  void loadSnapshot();
}

onMounted(async () => {
  await detectTab();
  await loadSnapshot();
  if (!running.value) await applyLastConfig();
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.tabs.onActivated.addListener(onTabActivated);
  chrome.tabs.onUpdated.addListener(onTabUpdated);
  chrome.tabs.onRemoved.addListener(onTabRemoved);
});

onUnmounted(() => {
  chrome.runtime.onMessage.removeListener(onRuntimeMessage);
  chrome.tabs.onActivated.removeListener(onTabActivated);
  chrome.tabs.onUpdated.removeListener(onTabUpdated);
  chrome.tabs.onRemoved.removeListener(onTabRemoved);
});

// The side panel outlives tab switches. Re-point at the tab the user is
// actually looking at, and stop interception on the tab we just left so no
// request is left paused behind an invisible debugger session.
async function onTabActivated(): Promise<void> {
  await adoptActiveTab();
}

async function adoptActiveTab(): Promise<void> {
  const previous = tabId.value;
  const wasRunning = running.value;
  await detectTab();
  if (tabId.value === previous) return;
  if (wasRunning && previous !== null) {
    try {
      await send({ type: 'tk_intercept_stop', tabId: previous });
    } catch {
      // Background may already have dropped the session; just clear the UI.
    }
    await clearDraft(previous);
  }
  records.value = [];
  traffic.value = [];
  selectedId.value = '';
  if (wasRunning) notice.set('toolkitNetwork.intercept.tabSwitchedStopped');
  else notice.clear();
  error.clear();
  dropped.value = 0;
  stale.value = false;
  running.value = false;
  await loadSnapshot();
}

function onTabUpdated(
  updatedTabId: number,
  changeInfo: chrome.tabs.TabChangeInfo,
  tab: chrome.tabs.Tab,
): void {
  if (updatedTabId !== tabId.value && !(tab.active && changeInfo.url)) return;
  if (changeInfo.url || changeInfo.status === 'complete') {
    void adoptActiveTab();
  }
}

function onTabRemoved(removedTabId: number): void {
  if (removedTabId !== tabId.value) return;
  tabId.value = null;
  targetUrl.value = '';
  records.value = [];
  traffic.value = [];
  selectedId.value = '';
  running.value = false;
  error.clear();
  notice.set('toolkitNetwork.intercept.tabClosedSelect');
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString(locale.value);
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}${parsed.search ? '?…' : ''}`;
  } catch {
    return url;
  }
}
</script>

<template>
  <div class="tk-form">
    <section class="tk-section">
      <div class="tk-row intercept-toolbar">
        <button
          v-if="!running"
          class="tk-btn primary"
          type="button"
          :disabled="busy || tabId === null"
          @click="start"
        >
          {{ t('toolkitNetwork.intercept.start') }}
        </button>
        <button v-else class="tk-btn danger" type="button" :disabled="busy" @click="stop">
          {{ t('toolkitNetwork.intercept.stop') }}
        </button>
        <button v-if="running" class="tk-btn small" type="button" :disabled="busy" @click="restart">
          {{ t('toolkitNetwork.intercept.restart') }}
        </button>
        <button
          v-if="running && tabId !== null"
          class="tk-btn small ghost"
          type="button"
          @click="refreshTarget"
        >
          {{ t('toolkitNetwork.intercept.refreshTarget') }}
        </button>
        <span class="tk-hint">
          {{
            running
              ? t('toolkitNetwork.intercept.runningSummary', { count: records.length })
              : t('toolkitNetwork.intercept.notStarted')
          }}
          <template v-if="autoForwarded">
            {{ t('toolkitNetwork.intercept.autoForwardedSuffix', { count: autoForwarded }) }}
          </template>
          <template v-if="dropped">
            {{ t('toolkitNetwork.intercept.droppedSuffix', { count: dropped }) }}
          </template>
        </span>
      </div>
      <p class="tk-hint">
        {{ t('toolkitNetwork.intercept.targetTab') }}
        <template v-if="tabId !== null">
          {{ targetUrl ? shortUrl(targetUrl) : t('toolkitNetwork.intercept.currentWebPage') }}
          (#{{ tabId }})
        </template>
        <template v-else>{{ t('toolkitNetwork.intercept.noWebTab') }}</template>
      </p>
      <div class="tk-inline">
        <div class="tk-field">
          <label>{{ t('toolkitNetwork.intercept.urlFilterLabel') }}</label>
          <input
            v-model.trim="urlPattern"
            placeholder="*"
            :aria-label="t('toolkitNetwork.intercept.urlFilterAria')"
          />
        </div>
        <label class="tk-switch" style="align-self: flex-end">
          <input v-model="interceptResponse" type="checkbox" />
          {{ t('toolkitNetwork.intercept.interceptResponse') }}
        </label>
      </div>
      <div class="tk-inline">
        <div class="tk-field">
          <label>{{ t('toolkitNetwork.intercept.modeLabel') }}</label>
          <div class="tk-seg" @keydown="handleRovingKeydown">
            <button
              v-for="item in MODE_OPTIONS"
              :key="item.id"
              :class="{ active: mode === item.id }"
              :aria-pressed="mode === item.id"
              type="button"
              @click="mode = item.id"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
        <span class="tk-hint">
          {{
            mode === 'manual'
              ? t('toolkitNetwork.intercept.modeHintManual')
              : t('toolkitNetwork.intercept.modeHintAuto')
          }}
        </span>
      </div>
      <details class="intercept-config">
        <summary>{{ t('toolkitNetwork.intercept.rulesFilters') }}</summary>
        <div class="tk-stack">
          <div class="tk-row">
            <h4 style="margin: 0">{{ t('toolkitNetwork.intercept.hijackRules') }}</h4>
            <button class="tk-btn small" type="button" @click="addRule">
              {{ t('toolkitNetwork.intercept.addRule') }}
            </button>
          </div>
          <p class="tk-hint">
            {{ t('toolkitNetwork.intercept.rulesHintPrefix') }}<code>*</code> / <code>?</code
            >{{ t('toolkitNetwork.intercept.rulesHintSuffix') }}
          </p>
          <div v-if="rules.length" class="intercept-rules">
            <div v-for="(rule, index) in rules" :key="rule.id" class="intercept-rule">
              <input
                v-model="rule.enabled"
                type="checkbox"
                :aria-label="t('toolkitNetwork.intercept.enableRuleAria')"
              />
              <input
                v-model.trim="rule.pattern"
                placeholder="*/api/*"
                :aria-label="t('toolkitNetwork.intercept.rulePatternAria')"
              />
              <select
                v-model="rule.action"
                :aria-label="t('toolkitNetwork.intercept.ruleActionAria')"
              >
                <option value="hijack">{{ t('toolkitNetwork.intercept.actionHijack') }}</option>
                <option value="forward">{{ t('toolkitNetwork.intercept.actionForward') }}</option>
              </select>
              <button
                class="tk-icon-btn"
                type="button"
                :title="t('toolkitNetwork.common.moveUp')"
                :aria-label="t('toolkitNetwork.intercept.moveRuleUpAria')"
                :disabled="index === 0"
                @click="moveRule(index, -1)"
              >
                ↑
              </button>
              <button
                class="tk-icon-btn"
                type="button"
                :title="t('toolkitNetwork.common.moveDown')"
                :aria-label="t('toolkitNetwork.intercept.moveRuleDownAria')"
                :disabled="index === rules.length - 1"
                @click="moveRule(index, 1)"
              >
                ↓
              </button>
              <button
                class="tk-icon-btn"
                type="button"
                :title="t('toolkitNetwork.common.delete')"
                :aria-label="t('toolkitNetwork.intercept.deleteRuleAria')"
                @click="removeRule(rule.id)"
              >
                ×
              </button>
            </div>
          </div>
          <p v-else class="tk-hint">{{ t('toolkitNetwork.intercept.noRules') }}</p>
          <div class="tk-field">
            <label>{{ t('toolkitNetwork.intercept.excludeHostsLabel') }}</label>
            <input
              v-model="excludeHostsText"
              placeholder="analytics.example.com"
              :aria-label="t('toolkitNetwork.intercept.excludeHostsAria')"
            />
          </div>
          <div>
            <p class="tk-hint">{{ t('toolkitNetwork.intercept.methodsHint') }}</p>
            <div class="tk-chips">
              <label v-for="item in METHOD_OPTIONS" :key="item" class="tk-chip">
                <input
                  :checked="methods.includes(item)"
                  type="checkbox"
                  @change="toggleMethod(item)"
                />
                {{ item }}
              </label>
            </div>
          </div>
          <div>
            <p class="tk-hint">{{ t('toolkitNetwork.intercept.typesHint') }}</p>
            <div class="tk-chips">
              <label v-for="item in RESOURCE_OPTIONS" :key="item" class="tk-chip">
                <input
                  :checked="resourceTypes.includes(item)"
                  type="checkbox"
                  @change="toggleResourceType(item)"
                />
                {{ item === 'xhr' ? 'xhr / fetch' : item }}
              </label>
            </div>
          </div>
        </div>
      </details>
      <p v-if="running && configDirty" class="tk-warn" role="status">
        {{ t('toolkitNetwork.intercept.configDirty') }}
      </p>
      <p class="tk-hint">
        {{ t('toolkitNetwork.intercept.hintBeforeCode') }}<code>*</code
        >{{ t('toolkitNetwork.intercept.hintAfterCode') }}
      </p>
      <p v-if="notice" class="tk-hint" role="status" aria-live="polite">{{ notice }}</p>
      <p v-if="error" class="tk-warn" role="alert">{{ error }}</p>
    </section>

    <section class="tk-section">
      <div class="tk-row">
        <h3 style="margin: 0">{{ t('toolkitNetwork.intercept.pausedQueue') }}</h3>
        <span class="tk-hint">{{ t('toolkitNetwork.intercept.clickRecordHint') }}</span>
        <div v-if="records.length" class="queue-actions">
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="busy || stale || !running"
            @click="batchContinue"
          >
            {{ t('toolkitNetwork.intercept.forwardAll') }}
          </button>
          <button
            class="tk-btn small danger"
            type="button"
            :disabled="busy || stale || !running"
            @click="batchDrop"
          >
            {{ t('toolkitNetwork.intercept.dropAll') }}
          </button>
        </div>
      </div>
      <div class="tk-list intercept-queue" :class="{ empty: !records.length }">
        <button
          v-for="record in records"
          :key="record.id"
          type="button"
          class="tk-list-item intercept-item"
          :class="{ active: record.id === selectedId }"
          :aria-pressed="record.id === selectedId"
          @click="selectedId = record.id"
        >
          <span class="stage-chip" :class="record.stage">
            {{
              record.stage === 'request'
                ? t('toolkitNetwork.intercept.stageRequest')
                : t('toolkitNetwork.intercept.stageResponse')
            }}
          </span>
          <span class="method">{{ record.method }}</span>
          <span class="url">{{ shortUrl(record.url) }}</span>
          <span v-if="record.responseStatus" class="meta">{{ record.responseStatus }}</span>
        </button>
        <div v-if="!records.length" class="tk-empty-inline">
          {{
            running
              ? t('toolkitNetwork.intercept.queueWaiting')
              : t('toolkitNetwork.intercept.queueEmpty')
          }}
        </div>
      </div>
    </section>

    <section v-if="traffic.length" class="tk-section">
      <details open>
        <summary class="traffic-summary">
          {{ t('toolkitNetwork.intercept.autoTraffic') }}
          <span class="tk-chip">{{ traffic.length }}</span>
        </summary>
        <div class="traffic-list">
          <div
            v-for="entry in traffic.slice().reverse()"
            :key="entry.id + entry.stage"
            class="traffic-row"
          >
            <span class="traffic-method">{{ entry.method }}</span>
            <span class="traffic-url" :title="entry.url">{{ shortUrl(entry.url) }}</span>
            <span class="tk-chip">{{ entry.resourceType || 'other' }}</span>
            <span class="traffic-meta">
              {{
                entry.status
                  ? `${entry.status} ${entry.statusText || ''}`
                  : t('toolkitNetwork.intercept.forwarded')
              }}
            </span>
            <span class="traffic-meta">{{ formatTime(entry.at) }}</span>
          </div>
        </div>
      </details>
    </section>

    <section v-if="selected" class="tk-section">
      <div class="yakit-panes" :class="{ single: isResponse || forgedOpen }">
        <div v-if="!isResponse && !forgedOpen" class="yakit-pane">
          <div class="pane-title">
            <span>{{ t('toolkitNetwork.intercept.requestMessage') }}</span>
            <span class="tk-hint">{{ t('toolkitNetwork.intercept.fullMessageEditable') }}</span>
          </div>
          <p v-if="bodyBinary" class="tk-hint">
            {{ t('toolkitNetwork.intercept.requestBinaryHint') }}
          </p>
          <HttpMessageEditor
            v-model="requestRaw"
            mode="http"
            :rows="18"
            :aria-label="t('toolkitNetwork.intercept.requestMessageAria')"
          />
          <p class="tk-hint">{{ t('toolkitNetwork.intercept.requestEditorHint') }}</p>
        </div>

        <div v-if="isResponse || forgedOpen" class="yakit-pane">
          <div class="pane-title">
            <span>{{ t('toolkitNetwork.intercept.responseMessage') }}</span>
            <span class="tk-hint">{{
              isResponse
                ? bodyLocked
                  ? t('toolkitNetwork.intercept.responseStatusHeadersLocked')
                  : t('toolkitNetwork.intercept.fullMessageEditable')
                : t('toolkitNetwork.intercept.forgedResponse')
            }}</span>
          </div>
          <p v-if="selected.bodyState === 'pending'" class="tk-hint" role="status">
            {{ t('toolkitNetwork.intercept.pendingBodyHint') }}
          </p>
          <p v-else-if="selected.bodyState === 'skipped'" class="tk-hint">
            {{ t('toolkitNetwork.intercept.skippedBodyHint') }}
          </p>
          <p v-if="responseBinary" class="tk-hint">
            {{ t('toolkitNetwork.intercept.responseBinaryHint') }}
          </p>
          <template v-if="bodyLocked">
            <HttpMessageEditor
              v-model="responseHead"
              mode="headers"
              :rows="10"
              :aria-label="t('toolkitNetwork.intercept.responseHeadAria')"
            />
            <p class="tk-hint">{{ t('toolkitNetwork.intercept.responseBodyReadonly') }}</p>
            <HttpMessageEditor
              :model-value="form.responseBody"
              mode="body"
              :rows="5"
              :aria-label="t('toolkitNetwork.intercept.responseBodyReadonlyAria')"
              :placeholder="t('toolkitNetwork.intercept.responseBodyPlaceholder')"
              readonly
            />
          </template>
          <HttpMessageEditor
            v-else
            v-model="responseRaw"
            mode="http"
            :rows="18"
            :aria-label="t('toolkitNetwork.intercept.responseMessageAria')"
          />
          <p v-if="!isResponse" class="tk-hint">
            {{ t('toolkitNetwork.intercept.forgeHint') }}
          </p>
        </div>
      </div>

      <div class="yakit-actions">
        <template v-if="!isResponse && !forgedOpen">
          <button class="tk-btn small danger" type="button" :disabled="busy" @click="dropRequest">
            {{ t('toolkitNetwork.intercept.drop') }}
          </button>
          <button class="tk-btn small" type="button" :disabled="busy" @click="toggleForge">
            {{ t('toolkitNetwork.intercept.forgeResponse') }}
          </button>
          <button
            class="tk-btn small primary"
            type="button"
            :disabled="busy"
            @click="forwardRequest"
          >
            {{ t('toolkitNetwork.intercept.forward') }}
          </button>
        </template>
        <template v-else-if="forgedOpen">
          <button class="tk-btn small ghost" type="button" :disabled="busy" @click="toggleForge">
            {{ t('toolkitNetwork.intercept.backToRequest') }}
          </button>
          <button
            class="tk-btn small primary"
            type="button"
            :disabled="busy || selected.bodyState === 'pending'"
            @click="fulfillRequest"
          >
            {{ t('toolkitNetwork.intercept.sendForgedResponse') }}
          </button>
        </template>
        <template v-else>
          <button class="tk-btn small danger" type="button" :disabled="busy" @click="dropRequest">
            {{ t('toolkitNetwork.intercept.drop') }}
          </button>
          <button
            class="tk-btn small primary"
            type="button"
            :disabled="busy || selected.bodyState === 'pending'"
            @click="continueResponse"
          >
            {{ t('toolkitNetwork.intercept.continueOrRewrite') }}
          </button>
          <button class="tk-btn small ghost" type="button" :disabled="busy" @click="removeRecord">
            {{ t('toolkitNetwork.intercept.remove') }}
          </button>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.intercept-line {
  margin: 2px 0 6px;
  padding: 4px 8px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-code-bg, #0d1117);
  font: 12px/1.5 var(--ac-font-code, ui-monospace, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.intercept-line .hl-method {
  color: var(--ac-syntax-method, #97325e);
  font-weight: 700;
}
.intercept-line .hl-url {
  color: var(--ac-syntax-url, #1d5c9e);
}
.intercept-line .hl-proto,
.intercept-line .hl-status-text {
  color: var(--ac-syntax-proto, #5d574d);
}
.intercept-line .hl-status {
  color: var(--ac-syntax-status, #1b7046);
  font-weight: 700;
}
.intercept-hex {
  margin: 4px 0 0;
  max-height: 160px;
  overflow: auto;
  padding: 6px 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-code-bg, #0d1117);
  font: 11px/1.45 var(--ac-font-code, ui-monospace, monospace);
  white-space: pre;
  color: var(--ac-text-muted, #5d574d);
}
.intercept-toolbar {
  flex-wrap: wrap;
  align-items: center;
}
.intercept-toolbar .tk-btn {
  flex: none;
  white-space: nowrap;
}
.intercept-toolbar .tk-hint {
  flex: 1;
  min-width: 120px;
}
.queue-actions {
  display: inline-flex;
  gap: 6px;
  margin-left: auto;
  flex-wrap: wrap;
}
.intercept-queue {
  margin-top: 8px;
  height: 220px;
  min-height: 80px;
  max-height: 55vh;
  overflow-y: auto;
  resize: vertical;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 4px;
}
.intercept-queue.empty {
  height: auto;
  min-height: 64px;
  resize: none;
}
.intercept-item {
  border: 0;
  width: 100%;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.intercept-item:focus-visible {
  outline-offset: -2px;
}
.intercept-item.active {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
}
.stage-chip {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 10px;
  background: var(--ac-info-bg, #e5eef8);
  color: var(--ac-info, #2563a8);
}
.stage-chip.response {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.method {
  flex: none;
  font-weight: 650;
  font-size: 11px;
}
.url {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
}
.traffic-summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 650;
}
.traffic-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow: auto;
}
.traffic-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 4px 6px;
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  font-size: 11px;
}
.traffic-method {
  font-weight: 700;
  color: var(--ac-accent, #0284c7);
  flex: none;
}
.traffic-url {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.traffic-meta {
  color: var(--ac-text-muted, #5d574d);
  white-space: nowrap;
}
.yakit-panes {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.yakit-pane {
  flex: 1 1 260px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
}
.pane-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  font-size: 12px;
  font-weight: 650;
}
.pane-title > span:first-child {
  white-space: nowrap;
}
.yakit-panes.single .yakit-pane {
  flex: 1 1 100%;
}
.yakit-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
}
.yakit-actions .tk-btn {
  flex: none;
}
.intercept-config {
  margin-top: 10px;
  border: var(--ac-border-width, 1px) solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 8px 10px;
  background: var(--ac-surface-muted, #121821);
}
.intercept-config summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 650;
  color: var(--ac-text-muted, #5d574d);
}
.intercept-config[open] summary {
  margin-bottom: 8px;
}
.intercept-rules {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.intercept-rule {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) 84px 28px;
  gap: 6px;
  align-items: center;
}
.intercept-rule input,
.intercept-rule select {
  min-width: 0;
}
</style>
