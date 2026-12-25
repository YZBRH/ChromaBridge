<script setup lang="ts">
import { computed, nextTick, onMounted, watch, reactive, ref } from 'vue';
import { isValidHeaderName } from 'chromabridge-shared';
import {
  base64ToBytes,
  curlUrlEncode,
  normalizeWorkbenchUrl,
  parseRawHttpRequest,
  toWireRawMessage,
} from '@/common/toolkit/http';
import {
  buildEffectiveWorkbenchRequest,
  rawRequestFromWorkbenchFields,
} from '@/common/toolkit/workbench-request';
import HttpMessageEditor from './HttpMessageEditor.vue';
import ResponseDiff from './ResponseDiff.vue';
import { harToWorkbenchHistory, historyEntriesToHar, parseHar } from '@/common/toolkit/har';
import {
  MAX_COLLECTIONS,
  MAX_ITEM_BODY_BYTES,
  exportCollections,
  getCollectionsLoadState,
  loadCollections,
  makeCollection,
  makeSavedRequest,
  normalizeCollections,
  parseCollectionsDocument,
  saveCollections,
  WorkbenchCollectionError,
  type SavedRequest,
  type WorkbenchCollection,
} from '@/common/toolkit/workbench-collections';
import {
  MAX_ENVIRONMENTS,
  MAX_ENV_VARS,
  collectUnresolvedVariables,
  environmentToVariables,
  loadEnvironmentState,
  makeEnvironment,
  makeEnvironmentVariable,
  saveEnvironmentState,
  substituteText,
  WorkbenchEnvironmentError,
  type WorkbenchEnvironment,
} from '@/common/toolkit/workbench-environments';
import { msg } from '@/common/i18n/localized-message';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';
import { confirmDialog, promptDialog } from '@/entrypoints/shared/dialogs';
import {
  liveSegment,
  localizeToolkitDataLabel,
  localizeToolkitMessage,
  useLiveText,
  type LiveSegment,
} from './toolkit-messages';
import './toolkit-ui.css';

const { t, locale } = useUiLocale();

interface PairRow {
  id: string;
  key: string;
  value: string;
}

interface WorkbenchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  contentType?: string;
  body: string;
  rawBase64?: string;
  binary?: boolean;
  size: number;
  elapsedMs: number;
  finalUrl: string;
  truncated: boolean;
  warnings?: string[];
}

interface HistoryResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  contentType: string;
  body: string;
  binary: boolean;
  size: number;
  elapsedMs: number;
  finalUrl: string;
  truncated: boolean;
  warnings: string[];
  bodyTruncated?: boolean;
}

interface HistoryEntry {
  bodyTruncated?: boolean;
  id: string;
  time: number;
  method: string;
  url: string;
  status: number;
  elapsedMs: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
  followRedirects: boolean;
  timeout: number;
  response?: HistoryResponse;
}

const HISTORY_KEY = 'cmp.workbench.history.v1';
const MAX_HISTORY = 20;

const method = ref('GET');
const url = ref('');
const useHttps = ref(false);
const body = ref('');
const followRedirects = ref(true);
const timeout = ref(15);
const mode = ref<'basic' | 'raw'>('basic');
const curlOpen = ref(false);
const curlText = ref('');
const rawText = ref('');
const lastRequest = ref<{
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
} | null>(null);
const params = reactive<PairRow[]>([]);
const headers = reactive<PairRow[]>([]);
const response = ref<WorkbenchResponse | null>(null);
const respTab = ref<'raw' | 'body' | 'headers'>('raw');
const RESPONSE_TABS = ['raw', 'body', 'headers'] as const;

function onResponseTabKeydown(event: KeyboardEvent): void {
  const key = event.key;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const current = RESPONSE_TABS.indexOf(respTab.value);
  let next = current < 0 ? 0 : current;
  if (key === 'Home') next = 0;
  else if (key === 'End') next = RESPONSE_TABS.length - 1;
  else if (key === 'ArrowRight') next = (current + 1 + RESPONSE_TABS.length) % RESPONSE_TABS.length;
  else if (key === 'ArrowLeft') next = (current - 1 + RESPONSE_TABS.length) % RESPONSE_TABS.length;
  respTab.value = RESPONSE_TABS[next];
  void nextTick(() => document.getElementById(`wb-resp-tab-${RESPONSE_TABS[next]}`)?.focus());
}
const sending = ref(false);
const error = useLiveText();
const notice = useLiveText();
const noticeKind = ref<'ok' | 'warn'>('warn');
const sendingId = ref('');
const copied = ref('');
const history = ref<HistoryEntry[]>([]);
const renderResponse = ref(localStorage.getItem('cmp.wb.render') === '1');
watch(renderResponse, (value) => localStorage.setItem('cmp.wb.render', value ? '1' : '0'));

// --- Collections -----------------------------------------------------------
const collections = ref<WorkbenchCollection[]>([]);
const collectionsOpen = ref(false);
const collectionsBusy = ref(false);
const collectionDialog = ref<'' | 'save' | 'create' | 'rename'>('');
const collectionDialogError = useLiveText();
const collectionForm = reactive({
  collectionId: '',
  name: '',
  newCollectionName: '',
  folder: '',
  tags: '',
});
const collectionImportInput = ref<HTMLInputElement | null>(null);

// --- Environments ----------------------------------------------------------
const environments = ref<WorkbenchEnvironment[]>([]);
const activeEnvId = ref('');
const environmentsOpen = ref(false);
/** True when the loaded page body was binary and must not be templated. */
const bodyBinary = ref(false);

const requestBodyContentType = computed(
  () =>
    finalHeaderPairs(headers).find((pair) => pair.name.toLowerCase() === 'content-type')?.value ||
    '',
);

function onBodyInput(value: string): void {
  body.value = value;
  bodyBinary.value = false;
}
const activeEnvironment = computed(
  () => environments.value.find((environment) => environment.id === activeEnvId.value) ?? null,
);
const environmentVariables = computed(() => environmentToVariables(activeEnvironment.value));
/**
 * Live raw HTTP message for the current basic-mode fields. Basic mode is a
 * field projection; raw mode's editable `rawText` is never written from here.
 */
const liveRawRequest = computed(() =>
  rawRequestFromWorkbenchFields({
    method: method.value,
    url: url.value,
    useHttps: useHttps.value,
    params: params.map((row) => ({ key: row.key, value: row.value })),
    headers: headers.map((row) => ({ key: row.key, value: row.value })),
    body: body.value,
    bodyBinary: bodyBinary.value,
    variables: environmentVariables.value,
  }),
);
/** `{{var}}` placeholders in the current request that have no value. */
const unresolvedPreview = computed(() => {
  const variables = environmentVariables.value;
  const texts: string[] = [];
  if (mode.value === 'raw') {
    texts.push(rawText.value);
  } else {
    texts.push(url.value);
    for (const row of params) texts.push(row.key, row.value);
    for (const row of headers) texts.push(row.value);
    if (!bodyBinary.value) texts.push(body.value);
  }
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const name of collectUnresolvedVariables(text, variables)) {
      if (seen.has(name)) continue;
      seen.add(name);
      unresolved.push(name);
    }
  }
  return unresolved;
});

// --- Response diff ---------------------------------------------------------
interface DiffSide {
  label: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  contentType?: string;
  truncated?: boolean;
}
const selectedHistoryIds = ref<string[]>([]);
watch(history, (list) => {
  const ids = new Set(list.map((entry) => entry.id));
  selectedHistoryIds.value = selectedHistoryIds.value.filter((id) => ids.has(id));
});
const selectedHistoryEntries = computed(() =>
  selectedHistoryIds.value
    .map((id) => history.value.find((entry) => entry.id === id))
    .filter((entry): entry is HistoryEntry => entry !== undefined),
);
const diffOpen = ref(false);
const diffLeft = ref<DiffSide | null>(null);
const diffRight = ref<DiffSide | null>(null);
let rowSeed = 0;
function makeRow(key = '', value = ''): PairRow {
  rowSeed += 1;
  return { id: `r${rowSeed}`, key, value };
}

function addParam(key = '', value = ''): void {
  params.push(makeRow(key, value));
}
function addHeader(key = '', value = ''): void {
  headers.push(makeRow(key, value));
}
function removeRow(list: PairRow[], row: PairRow): void {
  const index = list.findIndex((item) => item.id === row.id);
  if (index >= 0) list.splice(index, 1);
}

/** URL field value with the explicit HTTP/HTTPS button applied. */
function normalizedTarget(value = url.value): string {
  return normalizeWorkbenchUrl(value, useHttps.value ? 'https' : 'http');
}

function parseRawWithScheme(text: string) {
  return parseRawHttpRequest(text, useHttps.value ? 'https' : 'http');
}

watch(url, (value) => {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https') useHttps.value = scheme === 'https';
});

function toggleScheme(): void {
  useHttps.value = !useHttps.value;
  const scheme = useHttps.value ? 'https' : 'http';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url.value)) {
    url.value = url.value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, `${scheme}://`);
  } else if (url.value.trim()) {
    url.value = `${scheme}://${url.value.trim()}`;
  }
}

/** Build a URL from an explicit base + param rows (used by send templates). */
function requestUrlFrom(
  baseUrl: string,
  paramRows: ReadonlyArray<{ key: string; value: string }>,
): string {
  const target = new URL(baseUrl);
  for (const row of paramRows) {
    const key = row.key.trim();
    // Append (not set) so repeated keys such as `?tag=a&tag=b` survive.
    if (key) target.searchParams.append(key, row.value);
  }
  return target.toString();
}

function requestUrl(): string {
  return requestUrlFrom(normalizedTarget(), params);
}

function finalHeaderPairs(
  rows: ReadonlyArray<{ key: string; value: string }> = headers,
): Array<{ name: string; value: string }> {
  const seen = new Map<string, { name: string; value: string }>();
  for (const row of rows) {
    const name = row.key.trim();
    if (!name) continue;
    seen.set(name.toLowerCase(), { name, value: row.value });
  }
  return [...seen.values()];
}

function headerObjectFrom(
  rows: ReadonlyArray<{ key: string; value: string }>,
  bodyText: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of finalHeaderPairs(rows)) out[pair.name] = pair.value;
  if (bodyText.trim() && !Object.keys(out).some((key) => key.toLowerCase() === 'content-type')) {
    const text = bodyText.trim();
    if (text.startsWith('{') || text.startsWith('[')) out['Content-Type'] = 'application/json';
    else if (/^(?:[^=&\s]+=[^&]*)(?:&[^=&\s]+=[^&]*)*$/.test(text)) {
      out['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }
  return out;
}

function headerObject(
  rows: ReadonlyArray<{ key: string; value: string }> = headers,
  bodyText = body.value,
): Record<string, string> {
  return headerObjectFrom(rows, bodyText);
}

function duplicateHeaderNames(): string[] {
  const seen = new Map<string, number>();
  for (const row of headers) {
    const key = row.key.trim().toLowerCase();
    if (!key) continue;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen.entries()].filter(([, count]) => count > 1).map(([name]) => name);
}

function invalidHeaderRows(): string[] {
  return headers
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const name = row.key.trim();
      return !!name && !isValidHeaderName(name);
    })
    .map(({ row, index }) =>
      t('toolkitWorkbench.invalidHeaderRow', { index: index + 1, name: row.key.trim() }),
    );
}

async function activeWebTab(): Promise<chrome.tabs.Tab | undefined> {
  const currentWindowTabs = await chrome.tabs.query({ currentWindow: true });
  const isWeb = (tab: chrome.tabs.Tab) => /^https?:/i.test(String(tab.url || ''));
  const active = currentWindowTabs.find((tab) => tab.active);
  const inWindow =
    active && isWeb(active)
      ? active
      : currentWindowTabs
          .filter(isWeb)
          .sort((left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0))[0];
  if (inWindow) return inWindow;
  return (await chrome.tabs.query({})).filter(isWeb)[0];
}

/**
 * HackerBar-style preview: navigate the target tab to the request URL (address
 * bar/history become that URL) while CDP fulfils the navigation with the exact
 * response produced by the workbench request, so custom method/headers/body
 * are still the ones the server processed.
 */
async function openResponsePage(result: WorkbenchResponse | null, target: string): Promise<void> {
  try {
    const request = lastRequest.value || {
      method: method.value,
      url: target,
      headers: headerObject(),
      body: ['GET', 'HEAD'].includes(method.value) ? '' : body.value,
    };
    let tab = await activeWebTab();
    if (!tab || typeof tab.id !== 'number') {
      tab = await chrome.tabs.create({ url: 'about:blank' });
    }
    if (typeof tab.id !== 'number') throw new Error(t('toolkitWorkbench.noUsableTab'));
    if (!result) {
      // No captured response (timeout/unreachable): the plugin must not invent
      // an error page. Navigate honestly and let the browser show the result.
      await chrome.tabs.update(tab.id, { url: request.url, active: true });
      return;
    }
    const reply = await chrome.runtime.sendMessage({
      type: 'tk_workbench_preview',
      tabId: tab.id,
      url: request.url,
      response: {
        status: result.status,
        statusText: result.statusText,
        headers: result.headers,
        body: result.body,
        rawBase64: result.rawBase64,
        binary: result.binary,
      },
    });
    if (!reply?.success) throw new Error(reply?.error || t('toolkitWorkbench.previewFailed'));
    if (reply.fallback) {
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.previewInjectFallback', {
        reason: reply.error || (() => t('toolkitWorkbench.debuggerUnavailable')),
      });
    }
  } catch (err: any) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.openResponsePageFailed', {
      error: String(err?.message || err),
    });
  }
}

function responseTarget(): string {
  try {
    return requestUrl();
  } catch {
    return url.value;
  }
}

/**
 * Basic→raw must show the fields the user is looking at, not whatever raw text
 * happened to be generated by an earlier load/import. Also keeps `rawText` in
 * sync while editing basic fields so the live preview and raw editor agree.
 */
function regenerateRawText(): void {
  rawText.value = liveRawRequest.value;
}

// Only basic mode is generated from fields; raw mode remains editable/source
// of truth, so editing raw text or fields while in raw mode never rewrites it.
watch(
  [liveRawRequest, mode],
  ([nextRaw, currentMode]) => {
    if (currentMode !== 'basic') return;
    if (rawText.value !== nextRaw) rawText.value = nextRaw;
  },
  { immediate: true },
);

function setMode(next: 'basic' | 'raw'): void {
  if (mode.value === next) return;
  regenerateRawText();
  mode.value = next;
}

async function send(): Promise<void> {
  error.clear();
  notice.clear();
  if (sending.value) return;
  const variables = environmentVariables.value;
  const unresolved: string[] = [];
  const unresolvedSeen = new Set<string>();
  const mergeUnresolved = (names: string[]) => {
    for (const name of names) {
      if (unresolvedSeen.has(name)) continue;
      unresolvedSeen.add(name);
      unresolved.push(name);
    }
  };
  if (mode.value === 'raw') {
    // Yakit-style: the raw message is the request source; parse it before
    // sending instead of silently using stale basic-mode fields. The textarea
    // normalized the paste to LF, so rebuild the wire form (CRLF + corrected
    // Content-Length) before parsing/sending. Environment variables are applied
    // to the raw text first so `Host: {{host}}` / full `{{base}}` URLs parse.
    let rawSource = rawText.value;
    if (!bodyBinary.value) {
      const substituted = substituteText(rawSource, variables);
      rawSource = substituted.text;
      mergeUnresolved(substituted.unresolved);
    }
    const parsed = parseRawWithScheme(toWireRawMessage(rawSource));
    if (!parsed.ok) {
      if (unresolved.length) {
        error.set('toolkitWorkbench.rawHasUnresolvedVars', {
          names: unresolved.join(t('toolkitNetwork.common.listSeparator')),
          error: parsed.error,
        });
      } else {
        error.setRaw(parsed.error);
      }
      return;
    }
    applyParsedRequest(parsed, false);
  }
  response.value = null;
  if (['TRACE', 'TRACK', 'CONNECT'].includes(method.value.toUpperCase())) {
    error.set('toolkitWorkbench.methodUnsupported', {
      method: method.value.toUpperCase(),
    });
    return;
  }
  const invalidHeaders = invalidHeaderRows();
  if (invalidHeaders.length) {
    error.set('toolkitWorkbench.invalidHeaderNames', {
      names: invalidHeaders.join(t('toolkitNetwork.common.listSeparator')),
    });
    return;
  }

  // Apply {{variables}} to a snapshot so the composer keeps its template text.
  const effective = buildEffectiveWorkbenchRequest({
    method: method.value,
    url: url.value,
    useHttps: useHttps.value,
    params: params.map((row) => ({ key: row.key, value: row.value })),
    headers: headers.map((row) => ({ key: row.key, value: row.value })),
    body: body.value,
    bodyBinary: bodyBinary.value,
    variables,
  });
  mergeUnresolved(effective.unresolved);
  const sendBody = effective.body;
  if (sendBody.trim() && ['GET', 'HEAD'].includes(method.value)) {
    error.set('toolkitWorkbench.bodyNotSentForMethod', { method: method.value });
    return;
  }

  const warnings: LiveSegment[] = [];
  const duplicates = duplicateHeaderNames();
  if (duplicates.length) {
    warnings.push(
      liveSegment('toolkitWorkbench.duplicateHeaders', {
        names: duplicates.join(t('toolkitNetwork.common.listSeparator')),
      }),
    );
  }
  if (unresolved.length) {
    warnings.push(
      liveSegment('toolkitWorkbench.unresolvedEnvVarsSentAsIs', {
        names: unresolved.join(t('toolkitNetwork.common.listSeparator')),
      }),
    );
  }

  let target = '';
  if (!effective.urlValid) {
    if (unresolved.length) {
      error.set('toolkitWorkbench.urlHasUnresolvedVars', {
        names: unresolved.join(t('toolkitNetwork.common.listSeparator')),
      });
    } else {
      error.set('toolkitWorkbench.invalidUrl');
    }
    return;
  }
  target = effective.url;
  const requestPayload = {
    method: method.value,
    url: target,
    headers: headerObjectFrom(effective.headers, sendBody),
    body: ['GET', 'HEAD'].includes(method.value) ? '' : sendBody,
  };
  lastRequest.value = requestPayload;
  if (warnings.length) {
    noticeKind.value = 'warn';
    notice.setSegments(warnings, ' ');
  }
  const historySnapshot = {
    method: requestPayload.method,
    headers: Object.entries(requestPayload.headers).map(([key, value]) => ({ key, value })),
    body: requestPayload.body,
    followRedirects: followRedirects.value,
    timeout: timeout.value,
  };
  sending.value = true;
  sendingId.value =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;
  try {
    const reply = await chrome.runtime.sendMessage({
      type: 'tk_workbench_send',
      requestId: sendingId.value,
      request: {
        ...requestPayload,
        followRedirects: followRedirects.value,
        timeoutMs: timeout.value * 1000,
      },
    });
    if (!reply?.success) throw new Error(reply?.error || t('toolkitWorkbench.requestFailed'));
    response.value = reply.result as WorkbenchResponse;
    respTab.value = 'raw';
    pushHistory(target, undefined, historySnapshot);
    if (renderResponse.value) await openResponsePage(response.value, target);
  } catch (err: any) {
    response.value = null;
    const message = String(err?.message || err);
    if (message.includes('请求已取消')) {
      noticeKind.value = 'ok';
      notice.set('toolkitWorkbench.requestCancelled');
    } else if (/failed to fetch|networkerror|load failed/i.test(message)) {
      // The browser/network layer failed (offline, timeout, DNS). Do not surface
      // the raw fetch error as the plugin's verdict; the page itself is the
      // source of truth when opened.
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.noResponseInPage');
    } else {
      error.setRaw(message);
    }
    if (target) {
      pushHistory(target, 0, historySnapshot);
      if (renderResponse.value) await openResponsePage(null, target);
    }
  } finally {
    sending.value = false;
    sendingId.value = '';
  }
}

async function cancelSend(): Promise<void> {
  if (!sendingId.value) return;
  try {
    await chrome.runtime.sendMessage({
      type: 'tk_workbench_cancel',
      requestId: sendingId.value,
    });
  } catch {
    // The request may already have completed.
  }
}

async function loadCurrent(): Promise<boolean> {
  // Clear first so a failed read can never leave stale method/body/headers that
  // the next send would silently reuse.
  lastRequest.value = null;
  response.value = null;
  error.clear();
  notice.clear();
  method.value = 'GET';
  body.value = '';
  bodyBinary.value = false;
  params.splice(0);
  headers.splice(0, headers.length);
  rawText.value = '';
  try {
    // The side panel is not a tab, but when sidepanel.html is opened as a tab
    // (or in a separate window) the active tab is the panel itself. Pick the
    // active web tab first, then fall back to the most recently used one.
    const isWeb = (tab: chrome.tabs.Tab) => /^https?:/i.test(String(tab.url || ''));
    const currentWindowTabs = await chrome.tabs.query({ currentWindow: true });
    const active = currentWindowTabs.find((tab) => tab.active);
    let tab: chrome.tabs.Tab | undefined =
      active && isWeb(active)
        ? active
        : currentWindowTabs
            .filter(isWeb)
            .sort((left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0))[0];
    let fallback = false;
    if (!tab) {
      const allTabs = await chrome.tabs.query({});
      tab = allTabs
        .filter(isWeb)
        .sort((left, right) => (right.lastAccessed || 0) - (left.lastAccessed || 0))[0];
      fallback = !!tab;
    }
    if (!tab) {
      error.set('toolkitWorkbench.noReadableTab');
      return false;
    }
    let loadedUrl = String(tab.url || '');
    let loadedParams = 0;
    let captured: any = null;
    try {
      captured = await chrome.runtime.sendMessage({
        type: 'tk_workbench_read_page',
        tabId: typeof tab.id === 'number' ? tab.id : undefined,
        url: loadedUrl,
      });
    } catch {
      captured = null;
    }
    const pageRequest = captured?.success ? captured.request : null;
    const captureError = captured?.success === false ? String(captured.error || '') : '';
    const urlMatched = captured?.urlMatched !== false;
    const captureActive = captured?.success === true && captured?.captureActive === true;
    const captureSeconds = Math.max(1, Math.round(Number(captured?.captureTtlMs || 60_000) / 1000));
    // SPA: same document but the address bar now has a different query. The
    // current tab URL wins; headers/body still belong to the document load.
    if (pageRequest && urlMatched) {
      loadedUrl = String(pageRequest.url || loadedUrl);
    }
    if (pageRequest) {
      method.value = String(pageRequest.method || 'GET').toUpperCase();
      body.value = pageRequest.binary ? '' : String(pageRequest.bodyText || '');
      bodyBinary.value = pageRequest.binary === true;
    }
    const requestFullUrl = (() => {
      try {
        const parsed = new URL(loadedUrl);
        parsed.hash = '';
        return parsed.toString();
      } catch {
        return loadedUrl;
      }
    })();
    try {
      const parsed = new URL(loadedUrl);
      parsed.hash = '';
      params.splice(0);
      parsed.searchParams.forEach((value, key) => {
        addParam(key, value);
        loadedParams += 1;
      });
      parsed.search = '';
      loadedUrl = parsed.toString();
    } catch {
      params.splice(0);
    }
    url.value = loadedUrl;
    // Fill the actual headers sent by the browser when available.
    if (pageRequest && Array.isArray(pageRequest.headers) && pageRequest.headers.length) {
      for (const header of pageRequest.headers) {
        const name = String(header.name || '');
        const value = String(header.value ?? '');
        addHeader(name, value);
      }
    }
    // webRequest does not expose Host/Content-Length; add them so the raw
    // message is closer to what actually went on the wire.
    const headerNames = new Set(headers.map((row) => row.key.trim().toLowerCase()));
    try {
      const target = new URL(requestFullUrl);
      if (!headerNames.has('host')) addHeader('Host', target.host);
    } catch {
      // ignore
    }
    if (body.value && !headerNames.has('content-length')) {
      addHeader('Content-Length', String(new TextEncoder().encode(body.value).byteLength));
    }
    // Request line + headers + body are projected from the fields, so the live
    // preview and raw mode stay in sync with the captured request.
    let specialNotice: LiveSegment | null = null;
    if (pageRequest?.binary) {
      specialNotice = liveSegment('toolkitWorkbench.binaryBodyNotice');
    } else if (pageRequest && !urlMatched) {
      specialNotice = liveSegment('toolkitWorkbench.spaRouteNotice');
    }
    const switched = mode.value === 'raw';
    if (switched) mode.value = 'basic';
    regenerateRawText();
    if (!pageRequest) {
      noticeKind.value = 'warn';
      if (captureError) notice.setRaw(captureError);
      else if (captureActive) {
        notice.set('toolkitWorkbench.captureActiveNotice', { seconds: captureSeconds });
      } else {
        notice.set('toolkitWorkbench.captureInactiveNotice', { seconds: captureSeconds });
      }
    } else {
      noticeKind.value = specialNotice ? 'warn' : 'ok';
      const title = String(tab.title || tab.url);
      const parts: LiveSegment[] = [];
      if (specialNotice) parts.push(specialNotice);
      else if (fallback) parts.push(liveSegment('toolkitWorkbench.loadedFallbackPage', { title }));
      else parts.push(liveSegment('toolkitWorkbench.loadedCurrentPage', { title }));
      if (switched) parts.push(liveSegment('toolkitWorkbench.switchedToBasic'));
      if (loadedParams) {
        parts.push(liveSegment('toolkitWorkbench.splitParamsSuffix', { count: loadedParams }));
      }
      parts.push(
        body.value
          ? liveSegment('toolkitWorkbench.filledWithBody', { count: headers.length })
          : liveSegment('toolkitWorkbench.filledWithoutBody', { count: headers.length }),
      );
      notice.setSegments(parts);
    }
    return true;
  } catch (err: any) {
    error.setRaw(err?.message || err);
    return false;
  }
}

/** POST/PUT (and other state-changing verbs) need explicit confirmation. */
function needsReplayConfirmation(methodValue: string): boolean {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(methodValue.trim().toUpperCase());
}

/**
 * Read the current page request, then send it — only after the user clicks
 * this button and confirms state-changing methods. Never auto-sends.
 */
async function loadCurrentAndReplay(): Promise<void> {
  if (sending.value) return;
  const loaded = await loadCurrent();
  if (!loaded) return;
  if (needsReplayConfirmation(method.value)) {
    const confirmed = await confirmDialog({
      title: msg('common.confirmAction'),
      message: msg('toolkitWorkbench.replayConfirm', { method: method.value, url: url.value }),
      tone: 'danger',
    });
    if (!confirmed) {
      noticeKind.value = 'ok';
      notice.set('toolkitWorkbench.replayCancelled');
      return;
    }
  }
  await send();
}

function splitParams(): void {
  if (mode.value === 'raw') {
    mode.value = 'basic';
    noticeKind.value = 'ok';
    notice.set('toolkitWorkbench.switchedBasicForSplit');
  }
  try {
    const target = new URL(normalizedTarget());
    params.splice(0);
    target.searchParams.forEach((value, key) => addParam(key, value));
    target.search = '';
    url.value = target.toString();
    response.value = null;
  } catch {
    error.set('toolkitWorkbench.splitInvalidUrl');
  }
}

function applyParsedRequest(
  parsed: Extract<ReturnType<typeof parseRawHttpRequest>, { ok: true }>,
  switchMode: boolean,
): void {
  method.value = parsed.request.method;
  url.value = parsed.request.url;
  try {
    useHttps.value = new URL(parsed.request.url).protocol === 'https:';
  } catch {
    // keep the current toggle
  }
  params.splice(0);
  headers.splice(
    0,
    headers.length,
    ...parsed.request.headers.map((row) => makeRow(row.name, row.value)),
  );
  body.value = parsed.request.body;
  if (switchMode) mode.value = 'basic';
  error.clear();
  response.value = null;
}

function parseRaw(): void {
  const parsed = parseRawWithScheme(rawText.value);
  if (!parsed.ok) {
    error.setRaw(parsed.error);
    return;
  }
  applyParsedRequest(parsed, true);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function copyCurl(): void {
  let target = '';
  let curlMethod = method.value;
  let headersForCurl: Array<{ name: string; value: string }> = [];
  let bodyForCurl = body.value;
  if (mode.value === 'raw') {
    // cURL export mirrors what the raw send path would put on the wire,
    // including environment-variable substitution for text requests.
    let rawSource = rawText.value;
    if (!bodyBinary.value) {
      rawSource = substituteText(rawSource, environmentVariables.value).text;
    }
    const parsed = parseRawWithScheme(toWireRawMessage(rawSource));
    if (!parsed.ok) {
      error.setRaw(parsed.error);
      return;
    }
    target = parsed.request.url;
    curlMethod = parsed.request.method;
    headersForCurl = parsed.request.headers;
    bodyForCurl = parsed.request.body;
  } else {
    const effective = buildEffectiveWorkbenchRequest({
      method: method.value,
      url: url.value,
      useHttps: useHttps.value,
      params: params.map((row) => ({ key: row.key, value: row.value })),
      headers: headers.map((row) => ({ key: row.key, value: row.value })),
      body: body.value,
      bodyBinary: bodyBinary.value,
      variables: environmentVariables.value,
    });
    target = effective.url || url.value;
    headersForCurl = Object.entries(headerObjectFrom(effective.headers, effective.body)).map(
      ([name, value]) => ({ name, value }),
    );
    bodyForCurl = effective.body;
  }
  const lines = [`curl ${shellQuote(target)}`];
  if (curlMethod !== 'GET') lines.push(`-X ${curlMethod}`);
  for (const header of headersForCurl) {
    lines.push(`-H ${shellQuote(`${header.name}: ${header.value}`)}`);
  }
  if (followRedirects.value) lines.push('-L');
  if (timeout.value !== 15) lines.push(`--max-time ${timeout.value}`);
  if (bodyForCurl && !['GET', 'HEAD'].includes(curlMethod)) {
    lines.push(`--data-raw ${shellQuote(bodyForCurl)}`);
  }
  curlText.value = lines.join(' \\\n  ');
  curlOpen.value = true;
  void copyText(curlText.value, 'curl');
}

function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote = '';
  let escape = false;
  // Track whether an argument started, so `-d ''` yields an empty token
  // instead of swallowing the following URL as the option's value.
  let started = false;
  for (const ch of command) {
    if (escape) {
      current += ch;
      escape = false;
      started = true;
    } else if (ch === '\\' && quote !== "'") {
      escape = true;
    } else if (quote) {
      if (ch === quote) quote = '';
      else {
        current += ch;
        started = true;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) tokens.push(current);
  return tokens;
}

/** Common curl long options that take no value. */
const CURL_BOOLEAN_OPTIONS = new Set([
  '--compressed',
  '--insecure',
  '--proxy-insecure',
  '--fail',
  '--fail-with-body',
  '--fail-early',
  '--silent',
  '--show-error',
  '--verbose',
  '--head',
  '--get',
  '--location',
  '--remote-name',
  '--remote-header-name',
  '--remote-time',
  '--include',
  '--http1.0',
  '--http1.1',
  '--http2',
  '--http2-prior-knowledge',
  '--http3',
  '--http3-only',
  '--ipv4',
  '--ipv6',
  '--globoff',
  '--no-progress-meter',
  '--progress-bar',
  '--raw',
  '--tr-encoding',
  '--tcp-nodelay',
  '--tcp-fastopen',
  '--keepalive',
  '--no-keepalive',
  '--path-as-is',
  '--post301',
  '--post302',
  '--post303',
  '--proxy-anyauth',
  '--proxy-basic',
  '--proxy-digest',
  '--proxy-ntlm',
  '--proxy-negotiate',
  '--proxy-ssl-allow-beast',
  '--ssl',
  '--ssl-reqd',
  '--ssl-allow-beast',
  '--ssl-no-revoke',
  '--cert-status',
  '--ca-native',
  '--proxy-http2',
  '--proxy-tlsv1',
  '--tlsv1',
  '--tlsv1.0',
  '--tlsv1.1',
  '--tlsv1.2',
  '--tlsv1.3',
  '--no-sessionid',
  '--sessionid',
  '--create-dirs',
  '--remove-on-error',
  '--no-clobber',
  '--retry-connrefused',
  '--retry-all-errors',
  '--styled-output',
  '--no-styled-output',
  '--sasl-ir',
  '--negotiate',
  '--ntlm',
  '--digest',
  '--anyauth',
  '--basic',
  '--disable',
  '--help',
  '--manual',
  '--version',
  '--trace-time',
  '--xattr',
  '--no-buffer',
  '--buffer',
  '--clobber',
  '--no-alpn',
  '--alpn',
  '--no-npn',
  '--npn',
  '--parallel',
  '--parallel-immediate',
  '--no-parallel',
  '--haproxy-protocol',
  '--no-haproxy-protocol',
  '--location-trusted',
  '--netrc',
  '--netrc-optional',
  '--proxytunnel',
  '--no-proxytunnel',
  '--http0.9',
  '--show-headers',
  '--ignore-content-length',
  '--junk-session-cookies',
  '--remote-name-all',
  '--no-remote-name',
  '--no-remote-time',
  '--no-include',
  '--no-location',
  '--no-raw',
  '--no-tr-encoding',
  '--no-tcp-nodelay',
  '--no-globoff',
  '--no-xattr',
  '--no-clobber',
  '--list-only',
  '--no-list-only',
  '--ftp-pasv',
  '--ftp-pret',
  '--ftp-skip-pasv-ip',
  '--ftp-ssl-ccc',
  '--ftp-ssl-control',
  '--no-ftp-pasv',
  '--ntlm-wb',
  '--no-ntlm-wb',
  '--no-alpn',
  '--no-npn',
  '--no-sessionid',
  '--no-buffer',
  '--no-keepalive',
  '--no-parallel',
  '--no-styled-output',
]);

const CURL_GLUED_OPTIONS = new Set([
  'X',
  'H',
  'd',
  'u',
  'b',
  'A',
  'e',
  'm',
  'o',
  'x',
  'T',
  'F',
  'r',
  'w',
  'c',
  'E',
  'D',
  'K',
  'z',
  'C',
]);

/** Split `--opt=value` and glued short options (`-XPOST`, `-H'X: 1'`). */
function normalizeCurlTokens(tokens: string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const long = /^(--[^=]+)=(.*)$/.exec(token);
    if (long) {
      out.push(long[1], long[2]);
      continue;
    }
    if (CURL_OPTIONS_WITH_VALUE.has(token)) {
      out.push(token);
      if (index + 1 < tokens.length) out.push(tokens[++index]);
      continue;
    }
    if (/^-[A-Za-z].+/.test(token) && !token.startsWith('--')) {
      const option = token.slice(0, 2);
      if (CURL_GLUED_OPTIONS.has(option.slice(1))) {
        out.push(option, token.slice(2));
        continue;
      }
      // Boolean clusters such as -sSL / -kL: expand so -L is not swallowed.
      out.push(
        ...token
          .slice(1)
          .split('')
          .map((letter) => `-${letter}`),
      );
      continue;
    }
    out.push(token);
  }
  return out;
}

const CURL_VALUE_OPTIONS = new Set([
  '-o',
  '--output',
  '-x',
  '--proxy',
  '-U',
  '--proxy-user',
  '-m',
  '--max-time',
  '--connect-timeout',
  '-w',
  '--write-out',
  '-c',
  '--cookie-jar',
  '-E',
  '--cert',
  '--key',
  '--cacert',
  '--resolve',
  '-T',
  '--upload-file',
  '-F',
  '--form',
  '-e',
  '--referer',
  '--retry',
  '--retry-delay',
  '--limit-rate',
  '--interface',
  '-r',
  '--range',
  '--json',
  '--oauth2-bearer',
  '--url-query',
  '--proxy-header',
  '--form-string',
  '--request-target',
  '--unix-socket',
  '--abstract-unix-socket',
  '-D',
  '--dump-header',
  '-K',
  '--config',
  '-z',
  '--time-cond',
  '-C',
  '--continue-at',
  '--max-redirs',
  '--max-filesize',
  '--socks4',
  '--socks4a',
  '--socks5',
  '--socks5-hostname',
  '--socks5-gssapi-service',
  '--preproxy',
  '--noproxy',
  '--connect-to',
  '--cert-type',
  '--key-type',
  '--pass',
  '--proto',
  '--proto-redir',
  '--proto-default',
  '--ciphers',
  '--tls-max',
  '--tls13-ciphers',
  '--pinnedpubkey',
  '--capath',
  '--crlfile',
  '--engine',
  '--egd-file',
  '--random-file',
  '--hostpubmd5',
  '--hostpubsha256',
  '--tlsuser',
  '--tlspassword',
  '--tlsauthtype',
  '--aws-sigv4',
  '--login-options',
  '--netrc-file',
  '--local-port',
  '--dns-interface',
  '--dns-ipv4-addr',
  '--dns-ipv6-addr',
  '--dns-servers',
  '--keepalive-time',
  '--expect100-timeout',
  '--happy-eyeballs-timeout-ms',
  '--retry-max-time',
  '--speed-limit',
  '--speed-time',
  '--stderr',
  '--trace',
  '--trace-ascii',
  '--etag-save',
  '--etag-compare',
  '--proxy-pass',
  '--proxy-cert',
  '--proxy-key',
  '--proxy-cacert',
  '--proxy-capath',
  '--proxy-cert-type',
  '--proxy-key-type',
  '--delegation',
  '--krb',
  '--libcurl',
  '--output-dir',
  '--expand-url',
  '--variable',
  '--create-file-mode',
  '--proxy-tls13-ciphers',
  '--alt-svc',
  '--hsts',
  '--trace-config',
  '--expand-header',
  '--expand-data',
  '--mail-from',
  '--mail-rcpt',
  '--mail-auth',
  '--service-name',
  '--proxy-tlsuser',
  '--proxy-tlspassword',
  '--proxy-tlsauthtype',
  '--proxy1.0',
  '--sasl-authzid',
  '--doh-url',
  '--proxy-crlfile',
  '--proxy-pinnedpubkey',
  '--ssl-sessions',
  '--knownhosts',
  '--haproxy-clientip',
  '--proxy-ciphers',
  '--proxy-service-name',
  '--rate',
  '--curves',
  '--ech',
  '--pubkey',
  '--ftp-port',
  '--quote',
  '--telnet-option',
  '--tftp-blksize',
  '--sigalgs',
  '--parallel-max',
  '--parallel-max-host',
  '--keepalive-cnt',
  '--ip-tos',
  '--vlan-priority',
  '--upload-flags',
  '--ftp-account',
  '--ftp-alternative-to-user',
  '--ftp-method',
  '--ftp-ssl-ccc-mode',
  '--ipfs-gateway',
]);

const CURL_OPTIONS_WITH_VALUE = new Set([
  ...CURL_VALUE_OPTIONS,
  '-X',
  '--request',
  '-H',
  '--header',
  '-d',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-ascii',
  '--data-urlencode',
  '-u',
  '--user',
  '-b',
  '--cookie',
  '-A',
  '--user-agent',
  '-m',
  '--max-time',
]);

/**
 * Look ahead for a real URL token, skipping the values of known value-taking
 * options (e.g. `-o out.txt`) so they are not mistaken for the target URL.
 */
function findLaterUrlCandidate(tokens: string[], start: number): boolean {
  for (let k = start; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.startsWith('-')) {
      if (CURL_OPTIONS_WITH_VALUE.has(token) && k + 1 < tokens.length) k += 1;
      continue;
    }
    if (urlScore(token) > 0) return true;
  }
  return false;
}

function urlScore(value: string): number {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return 4;
  if (/^(localhost|127\.|\[?::1\]?)/i.test(value)) return 3;
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/|$)/.test(value)) return 3;
  if (/^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(value)) return 2;
  return 0;
}

function importCurl(): void {
  const tokens = normalizeCurlTokens(tokenize(curlText.value.replace(/\\\r?\n/g, ' ')));
  let index = 0;
  if (tokens[index]?.toLowerCase() === 'curl') index += 1;
  let importedMethod = '';
  let customMethod = '';
  let methodExplicit = false;
  let importedUrl = '';
  let importedBody = '';
  let importedQuery = '';
  let authScheme = '';
  let userCredentials = '';
  let authHeaderExplicit = false;
  let authHeaderRemoved = false;
  let bearerToken = '';
  let useGet = false;
  const unsupported: LiveSegment[] = [];
  notice.clear();
  const previousHeaders = headers.map((row) => ({ key: row.key, value: row.value }));
  const previousParams = params.map((row) => ({ key: row.key, value: row.value }));
  const previousFollow = followRedirects.value;
  const previousTimeout = timeout.value;
  const restoreImportState = () => {
    headers.splice(0, headers.length, ...previousHeaders.map((row) => makeRow(row.key, row.value)));
    params.splice(0, params.length, ...previousParams.map((row) => makeRow(row.key, row.value)));
    followRedirects.value = previousFollow;
    timeout.value = previousTimeout;
  };
  followRedirects.value = false;
  timeout.value = 15;
  headers.splice(0);
  params.splice(0);
  const addHeaderText = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    // curl: `Name;` sends an empty-value header, `Name:` / `Name: ` removes it.
    if (!trimmed.includes(':') && trimmed.endsWith(';')) {
      const name = trimmed.slice(0, -1).trim();
      if (name.toLowerCase() === 'authorization') authHeaderExplicit = true;
      addHeader(name, '');
      return;
    }
    const colon = trimmed.indexOf(':');
    if (colon <= 0) return;
    const name = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1);
    if (!name) return;
    if (value.trim() === '') {
      // curl's `Name:` removes the header; remember it for Authorization so
      // -u / URL credentials do not resurrect it.
      if (name.toLowerCase() === 'authorization') authHeaderRemoved = true;
      return;
    }
    if (name.toLowerCase() === 'authorization') authHeaderExplicit = true;
    addHeader(name, value.trim());
  };
  const appendBody = (value: string, separator = '&') => {
    importedBody = importedBody ? `${importedBody}${separator}${value}` : value;
  };
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '-X' || token === '--request') {
      customMethod = (tokens[++index] || '').toUpperCase();
      importedMethod = customMethod;
      methodExplicit = true;
    } else if (token === '-H' || token === '--header') addHeaderText(tokens[++index] || '');
    else if (token === '-I' || token === '--head') {
      // curl's --request overrides --head regardless of order.
      if (!customMethod) importedMethod = 'HEAD';
      methodExplicit = true;
    } else if (token === '-L' || token === '--location') followRedirects.value = true;
    else if (token === '-G' || token === '--get') useGet = true;
    else if (token === '-m' || token === '--max-time') {
      const seconds = Number(tokens[++index]);
      if (Number.isFinite(seconds) && seconds >= 0) {
        timeout.value = seconds === 0 ? 0 : Math.min(120, Math.max(1, Math.round(seconds)));
      }
    } else if (
      token === '-d' ||
      token === '--data' ||
      token === '--data-raw' ||
      token === '--data-binary' ||
      token === '--data-ascii'
    ) {
      const dataValue = tokens[++index] || '';
      if (dataValue.startsWith('@')) {
        unsupported.push(
          liveSegment('toolkitWorkbench.curl.dataFileLiteral', { value: dataValue }),
        );
      }
      appendBody(dataValue);
      if (!importedMethod) importedMethod = 'POST';
    } else if (token === '--data-urlencode') {
      const pair = tokens[++index] || '';
      if (pair.indexOf('=') < 0 && pair.indexOf('@') >= 0) {
        unsupported.push(liveSegment('toolkitWorkbench.curl.dataUrlencodeFile', { value: pair }));
      } else {
        const eq = pair.indexOf('=');
        if (eq < 0) appendBody(curlUrlEncode(pair));
        else if (eq === 0) appendBody(curlUrlEncode(pair.slice(1)));
        else appendBody(`${pair.slice(0, eq)}=${curlUrlEncode(pair.slice(eq + 1))}`);
      }
      if (!importedMethod) importedMethod = 'POST';
    } else if (token === '--json') {
      const jsonBody = tokens[++index] || '';
      if (jsonBody.startsWith('@')) {
        unsupported.push(liveSegment('toolkitWorkbench.curl.jsonFileLiteral', { value: jsonBody }));
      }
      appendBody(jsonBody);
      if (!importedMethod) importedMethod = 'POST';
      addHeader('Content-Type', 'application/json');
      addHeader('Accept', 'application/json');
    } else if (token === '--oauth2-bearer') {
      bearerToken = tokens[++index] || '';
      authScheme = 'bearer';
    } else if (token === '--url-query') {
      const query = tokens[++index] || '';
      if (query) {
        let encoded = '';
        if (query.startsWith('+')) {
          // `+` prefix means the value is already encoded; append verbatim.
          encoded = query.slice(1);
        } else if (query.indexOf('=') < 0 && query.indexOf('@') >= 0) {
          // curl only treats `@file` / `name@file` (no `=`) as a file read.
          unsupported.push(liveSegment('toolkitWorkbench.curl.urlQueryFile', { value: query }));
        } else {
          // curl encodes only the content after the first `=`; the name is
          // appended verbatim (so `a%20b=1` stays `a%20b=1`, `a&b=1` looks
          // like two parameters).
          const eq = query.indexOf('=');
          if (eq < 0) encoded = curlUrlEncode(query);
          else if (eq === 0) encoded = curlUrlEncode(query.slice(1));
          else encoded = `${query.slice(0, eq)}=${curlUrlEncode(query.slice(eq + 1))}`;
        }
        if (encoded) importedQuery = importedQuery ? `${importedQuery}&${encoded}` : encoded;
      }
    } else if (token === '--request-target' || token === '--unix-socket') {
      const value = tokens[++index] || '';
      unsupported.push(
        liveSegment('toolkitWorkbench.curl.optionUnsupportedSimple', { token, value }),
      );
    } else if (token === '-F' || token === '--form' || token === '--form-string') {
      const formValue = tokens[++index] || '';
      unsupported.push(
        liveSegment('toolkitWorkbench.curl.multipartForm', { value: formValue || token }),
      );
    } else if (token === '-T' || token === '--upload-file') {
      const upload = tokens[++index] || '';
      unsupported.push(liveSegment('toolkitWorkbench.curl.fileUpload', { value: upload || token }));
    } else if (token === '-u' || token === '--user') {
      userCredentials = tokens[++index] || '';
    } else if (
      token === '--digest' ||
      token === '--ntlm' ||
      token === '--negotiate' ||
      token === '--anyauth' ||
      token === '--basic'
    ) {
      authScheme = token.slice(2);
    } else if (token === '--url') importedUrl = tokens[++index] || '';
    else if (token === '-A' || token === '--user-agent')
      addHeader('User-Agent', tokens[++index] || '');
    else if (token === '-r' || token === '--range') {
      const range = tokens[++index] || '';
      if (range) addHeader('Range', `bytes=${range}`);
    } else if (token === '-e' || token === '--referer') {
      const referer = tokens[++index] || '';
      if (referer) addHeader('Referer', referer);
    } else if (token === '--retry' || token === '--connect-timeout' || token === '--limit-rate') {
      const value = tokens[++index] || '';
      unsupported.push(
        liveSegment('toolkitWorkbench.curl.optionUnsupportedWithValue', { token, value }),
      );
    } else if (token === '-b' || token === '--cookie') {
      const cookieValue = tokens[++index] || '';
      // curl treats a value without `=` as a cookie-jar filename, not a
      // Cookie header. Never send the filename as cookie data.
      if (cookieValue && !cookieValue.includes('=')) {
        unsupported.push(
          liveSegment('toolkitWorkbench.curl.cookieFile', { token, value: cookieValue }),
        );
      } else if (cookieValue) {
        addHeader('Cookie', cookieValue);
      }
    } else if (
      token === '-k' ||
      token === '--insecure' ||
      token === '--proxy-insecure' ||
      token === '--cert-status' ||
      token === '--ssl-no-revoke' ||
      token === '--ca-native'
    ) {
      unsupported.push(liveSegment('toolkitWorkbench.curl.tlsPolicy', { token }));
    } else if (
      token === '--cacert' ||
      token === '--capath' ||
      token === '--cert-type' ||
      token === '--key-type' ||
      token === '--ciphers' ||
      token === '--tls-max' ||
      token === '--tls13-ciphers' ||
      token === '--pinnedpubkey' ||
      token === '--crlfile' ||
      token === '--proxy-cacert' ||
      token === '--proxy-capath'
    ) {
      const value = tokens[++index] || '';
      unsupported.push(liveSegment('toolkitWorkbench.curl.tlsCustom', { token, value }));
    } else if (token === '--aws-sigv4') {
      const value = tokens[++index] || '';
      authScheme = 'aws-sigv4';
      unsupported.push(liveSegment('toolkitWorkbench.curl.awsSigv4', { value }));
    } else if (
      token === '--doh-url' ||
      token === '--proxy-crlfile' ||
      token === '--proxy-pinnedpubkey' ||
      token === '--ssl-sessions' ||
      token === '--knownhosts' ||
      token === '--haproxy-clientip' ||
      token === '--proxy-ciphers' ||
      token === '--proxy-service-name' ||
      token === '--rate' ||
      token === '--curves' ||
      token === '--ech' ||
      token === '--ipfs-gateway'
    ) {
      const value = tokens[++index] || '';
      unsupported.push(
        liveSegment('toolkitWorkbench.curl.optionUnsupportedWithValue', { token, value }),
      );
    } else if (
      token === '-x' ||
      token === '--proxy' ||
      token === '--socks4' ||
      token === '--socks4a' ||
      token === '--socks5' ||
      token === '--socks5-hostname' ||
      token === '--preproxy' ||
      token === '--proxy-user' ||
      token === '-U' ||
      token === '-E' ||
      token === '--cert' ||
      token === '--key' ||
      token === '--proxy-cert' ||
      token === '--proxy-key' ||
      token === '--interface' ||
      token === '--local-port' ||
      token === '--resolve' ||
      token === '--connect-to' ||
      token === '--dns-servers' ||
      token === '--dns-interface' ||
      token === '--dns-ipv4-addr' ||
      token === '--dns-ipv6-addr' ||
      token === '--abstract-unix-socket'
    ) {
      const value = tokens[++index] || '';
      unsupported.push(liveSegment('toolkitWorkbench.curl.browserOwnNetwork', { token, value }));
    } else if (CURL_VALUE_OPTIONS.has(token)) index += 1;
    else if (token.startsWith('--') && !CURL_BOOLEAN_OPTIONS.has(token)) {
      // Unknown long option: consume the next token as its value only when a
      // later token remains (i.e. this is not the URL itself). This keeps the
      // long tail of curl options from hijacking the target URL.
      const value = tokens[index + 1];
      const valueIsUrl = !!value && /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
      const following = tokens[index + 2];
      // Only treat the next token as this option's value when another
      // non-option token follows it (i.e. the real URL still exists).
      const laterUrlCandidate =
        !!value && !value.startsWith('-') && findLaterUrlCandidate(tokens, index + 2);
      const valueFollowedByOption = !following || following.startsWith('-');
      if (
        value &&
        !value.startsWith('-') &&
        !valueIsUrl &&
        (!valueFollowedByOption || laterUrlCandidate)
      ) {
        index += 1;
        unsupported.push(
          liveSegment('toolkitWorkbench.curl.optionUnsupportedWithValue', { token, value }),
        );
      } else {
        unsupported.push(liveSegment('toolkitWorkbench.curl.optionUnsupportedNoValue', { token }));
      }
    } else if (!token.startsWith('-')) {
      // Prefer the token that looks most like a real URL; on a tie take the
      // later one (curl options can precede or follow the URL).
      const score = urlScore(token);
      if (!importedUrl) importedUrl = token;
      else if (score > 0 && score >= urlScore(importedUrl)) {
        importedUrl = token;
      }
    }
  }
  // fetch() rejects URLs with embedded credentials; strip the userinfo and use
  // it with the same authentication-scheme rules as -u.
  let urlCredentials = '';
  try {
    const parsedUrl = new URL(normalizedTarget(importedUrl));
    if (parsedUrl.username || parsedUrl.password) {
      const user = decodeURIComponent(parsedUrl.username);
      const pass = decodeURIComponent(parsedUrl.password);
      urlCredentials = `${user}:${pass}`;
      parsedUrl.username = '';
      parsedUrl.password = '';
      importedUrl = parsedUrl.toString();
    }
  } catch {
    // URL validation below reports invalid input.
  }
  // An explicit/removed Authorization header wins over --oauth2-bearer,
  // regardless of the order in the command line.
  if (bearerToken && !authHeaderRemoved && !authHeaderExplicit) {
    addHeader('Authorization', `Bearer ${bearerToken}`);
  }
  const credentials = userCredentials || urlCredentials;
  if (credentials) {
    if (authHeaderRemoved) {
      // `-H 'Authorization:'` explicitly disables authentication.
    } else if (authHeaderExplicit) {
      unsupported.push(liveSegment('toolkitWorkbench.curl.explicitAuthHeader'));
    } else if (!authScheme || authScheme === 'basic') {
      if (credentials.includes(':')) {
        addHeader('Authorization', `Basic ${btoa(unescape(encodeURIComponent(credentials)))}`);
      }
    } else {
      // Digest/NTLM/Negotiate/Bearer/SigV4 cannot be reproduced; never
      // downgrade the credential to a Basic header.
      const label = userCredentials
        ? liveSegment('toolkitWorkbench.curl.uCredentials')
        : liveSegment('toolkitWorkbench.curl.urlCredentials');
      const reason =
        authScheme === 'bearer'
          ? liveSegment('toolkitWorkbench.curl.bearerUsed')
          : liveSegment('toolkitWorkbench.curl.authSchemeUnsupported', { scheme: authScheme });
      unsupported.push(liveSegment('toolkitWorkbench.curl.credentialsIgnored', { label, reason }));
    }
  }
  if (!importedUrl) {
    restoreImportState();
    error.set('toolkitWorkbench.curl.noUrl');
    return;
  }
  const extraQuery = useGet
    ? [importedQuery, importedBody].filter(Boolean).join('&')
    : importedQuery;
  if (useGet) importedBody = '';
  if (extraQuery) {
    try {
      const target = new URL(normalizedTarget(importedUrl));
      target.search = target.search ? `${target.search}&${extraQuery}` : `?${extraQuery}`;
      importedUrl = target.toString();
    } catch {
      restoreImportState();
      error.set('toolkitWorkbench.curl.invalidUrlForOption', {
        option: useGet ? '-G' : '--url-query',
      });
      return;
    }
  }
  if (useGet && !methodExplicit) importedMethod = 'GET';
  url.value = importedUrl;
  method.value = importedMethod || 'GET';
  body.value = importedBody.replace(/&$/, '');
  mode.value = 'basic';
  regenerateRawText();
  // Keep the cURL panel open so the parsed command can be inspected/exported.
  error.clear();
  if (unsupported.length) {
    notice.set('toolkitWorkbench.curl.unsupportedSummary', {
      items: unsupported,
    });
  }
}

function prettyBody(value: WorkbenchResponse): string {
  const type = String(value.headers['content-type'] || '').toLowerCase();
  if (type.includes('json') || /^[\s]*[[{]/.test(value.body)) {
    try {
      return JSON.stringify(JSON.parse(value.body), null, 2);
    } catch {
      return value.body;
    }
  }
  return value.body;
}

const responseBody = computed(() => (response.value ? prettyBody(response.value) : ''));
const localizedResponseWarnings = computed(() =>
  (response.value?.warnings ?? [])
    .filter(Boolean)
    .map((warning) => localizeToolkitMessage(warning, t))
    .join(' '),
);
const rawResponse = computed(() => {
  const current = response.value;
  if (!current) return '';
  const headers = Object.entries(current.headers || {})
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n');
  const body =
    current.binary || current.body.length > 2 * 1024 * 1024 ? current.body : current.body;
  return `HTTP/1.1 ${current.status} ${current.statusText}\n${headers}\n\n${body}`;
});
const responseHeaders = computed(() =>
  response.value
    ? Object.entries(response.value.headers)
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n')
    : '',
);
const responseContentType = computed(() => {
  const current = response.value;
  if (!current) return '';
  if (current.contentType) return current.contentType;
  const entry = Object.entries(current.headers || {}).find(
    ([name]) => name.toLowerCase() === 'content-type',
  );
  return entry ? String(entry[1] || '') : '';
});
const statusClass = computed(() => {
  const status = response.value?.status ?? 0;
  return status >= 200 && status < 300 ? 'ok' : status >= 400 ? 'err' : 'warn';
});

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = label;
    setTimeout(() => {
      if (copied.value === label) copied.value = '';
    }, 1500);
  } catch {
    error.set('toolkitWorkbench.copyFailed');
  }
}

function responseExtension(contentType: string): string {
  const type = contentType.toLowerCase();
  if (type.includes('json')) return 'json';
  if (type.includes('html')) return 'html';
  if (type.includes('xml')) return 'xml';
  if (type.includes('css')) return 'css';
  if (type.includes('javascript')) return 'js';
  if (type.includes('pdf')) return 'pdf';
  if (type.includes('png')) return 'png';
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
  if (type.includes('gif')) return 'gif';
  if (type.includes('svg')) return 'svg';
  if (type.startsWith('text/')) return 'txt';
  return 'bin';
}

async function saveResponse(): Promise<void> {
  if (!response.value) return;
  const current = response.value;
  // Preserve the original bytes (binary responses) and the original text
  // (JSON is only pretty-printed for display).
  const bytes = current.rawBase64
    ? base64ToBytes(current.rawBase64)
    : new TextEncoder().encode(current.body);
  const mime = current.contentType || 'application/octet-stream';
  // BlobPart is a TypeScript DOM type, not a runtime identifier.
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const objectUrl = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    await chrome.downloads.download({
      url: objectUrl,
      filename: `workbench-response-${stamp}${
        current.truncated ? '-partial' : ''
      }.${responseExtension(mime)}`,
    });
    if (current.truncated) {
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.responseTruncatedDownload');
    }
  } catch {
    error.set('toolkitWorkbench.saveFailed');
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }
}

function normalizeHistoryEntry(raw: any): HistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const target = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!target) return null;
  const headerRows = Array.isArray(raw.headers)
    ? raw.headers
        .filter((row: any) => row && typeof row === 'object')
        .map((row: any) => ({ key: String(row.key ?? ''), value: String(row.value ?? '') }))
    : [];
  const time = Number.isFinite(raw.time) ? raw.time : 0;
  const rawResponse = raw.response && typeof raw.response === 'object' ? raw.response : null;
  const response: HistoryResponse | undefined = rawResponse
    ? {
        status: Number.isFinite(rawResponse.status) ? rawResponse.status : 0,
        statusText: String(rawResponse.statusText ?? ''),
        headers:
          rawResponse.headers && typeof rawResponse.headers === 'object'
            ? Object.fromEntries(
                Object.entries(rawResponse.headers).map(([key, value]) => [
                  key,
                  String(value ?? ''),
                ]),
              )
            : {},
        contentType: String(rawResponse.contentType ?? ''),
        body: typeof rawResponse.body === 'string' ? rawResponse.body : '',
        binary: rawResponse.binary === true,
        size: Number.isFinite(rawResponse.size) ? rawResponse.size : 0,
        elapsedMs: Number.isFinite(rawResponse.elapsedMs) ? rawResponse.elapsedMs : 0,
        finalUrl: String(rawResponse.finalUrl ?? target),
        truncated: rawResponse.truncated === true,
        warnings: Array.isArray(rawResponse.warnings)
          ? rawResponse.warnings.map((item: unknown) => String(item ?? ''))
          : [],
        bodyTruncated: rawResponse.bodyTruncated === true,
      }
    : undefined;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `h${time}`,
    time,
    method: typeof raw.method === 'string' && raw.method ? raw.method : 'GET',
    url: target,
    status: Number.isFinite(raw.status) ? raw.status : 0,
    elapsedMs: Number.isFinite(raw.elapsedMs) ? raw.elapsedMs : 0,
    headers: headerRows,
    body: typeof raw.body === 'string' ? raw.body : '',
    bodyTruncated: raw.bodyTruncated === true,
    followRedirects: raw.followRedirects !== false,
    timeout: Number.isFinite(raw.timeout) ? raw.timeout : 15,
    response,
  };
}

async function loadHistory(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    const list = stored[HISTORY_KEY];
    const raw = Array.isArray(list)
      ? list
      : list && typeof list === 'object'
        ? Object.values(list as Record<string, unknown>)
        : [];
    // Session storage can contain damaged entries (old shape, null slots,
    // partial writes); drop what cannot render instead of breaking the panel.
    history.value = raw
      .map((entry) => normalizeHistoryEntry(entry))
      .filter((entry): entry is HistoryEntry => entry !== null)
      .sort((left, right) => right.time - left.time)
      .slice(0, MAX_HISTORY);
  } catch {
    history.value = [];
  }
}

async function saveHistory(): Promise<void> {
  try {
    const plain = history.value.map((entry) => {
      const tooBig = entry.body.length > 64 * 1024;
      return {
        ...entry,
        headers: entry.headers.slice(0, 100).map((row) => ({ ...row })),
        // Cap stored bodies so 50 entries cannot exhaust storage.local; mark it
        // so a restore never silently sends a truncated body.
        body: tooBig ? entry.body.slice(0, 64 * 1024) : entry.body,
        bodyTruncated: entry.bodyTruncated === true || tooBig,
        response: entry.response
          ? {
              ...entry.response,
              body:
                entry.response.body.length > 128 * 1024
                  ? entry.response.body.slice(0, 128 * 1024)
                  : entry.response.body,
              bodyTruncated:
                entry.response.bodyTruncated === true || entry.response.body.length > 128 * 1024,
            }
          : undefined,
      };
    });
    await chrome.storage.local.set({ [HISTORY_KEY]: plain });
  } catch {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.historySaveFailed');
  }
}

interface HistorySnapshot {
  method: string;
  headers: Array<{ key: string; value: string }>;
  body: string;
  followRedirects: boolean;
  timeout: number;
}

function pushHistory(target: string, statusOverride?: number, snapshot?: HistorySnapshot): void {
  const entry: HistoryEntry = {
    id: `h${Date.now()}`,
    time: Date.now(),
    method: snapshot?.method ?? method.value,
    url: target,
    status: statusOverride ?? response.value?.status ?? 0,
    elapsedMs: response.value?.elapsedMs ?? 0,
    headers: snapshot
      ? snapshot.headers.map((row) => ({ ...row }))
      : headers.map((row) => ({ key: row.key, value: row.value })),
    body: snapshot ? snapshot.body : body.value,
    followRedirects: snapshot ? snapshot.followRedirects : followRedirects.value,
    timeout: snapshot ? snapshot.timeout : timeout.value,
    response: response.value
      ? {
          status: response.value.status,
          statusText: response.value.statusText,
          headers: { ...response.value.headers },
          contentType: response.value.contentType || '',
          body: response.value.body.slice(0, 128 * 1024),
          binary: response.value.binary === true,
          size: response.value.size,
          elapsedMs: response.value.elapsedMs,
          finalUrl: response.value.finalUrl,
          truncated: response.value.truncated,
          warnings: Array.from(response.value.warnings || []),
          bodyTruncated: response.value.body.length > 128 * 1024,
        }
      : undefined,
  };
  history.value = [entry, ...history.value].slice(0, MAX_HISTORY);
  void saveHistory();
}

function restoreHistory(entry: HistoryEntry): void {
  // The response/request belong to the history entry, not the last send.
  lastRequest.value = null;
  method.value = entry.method || 'GET';
  url.value = entry.url || '';
  body.value = typeof entry.body === 'string' ? entry.body : '';
  bodyBinary.value = false;
  headers.splice(
    0,
    headers.length,
    ...(Array.isArray(entry.headers) ? entry.headers : []).map((row) =>
      makeRow(String(row?.key ?? ''), String(row?.value ?? '')),
    ),
  );
  params.splice(0);
  followRedirects.value = entry.followRedirects !== false;
  timeout.value = entry.timeout !== undefined ? entry.timeout : 15;
  mode.value = 'basic';
  error.clear();
  // Regenerate from the loaded fields (including current environment vars).
  regenerateRawText();
  response.value = entry.response
    ? {
        ok: entry.response.status >= 200 && entry.response.status < 400,
        status: entry.response.status,
        statusText: entry.response.statusText,
        headers: { ...entry.response.headers },
        contentType: entry.response.contentType,
        body: entry.response.body,
        binary: entry.response.binary,
        size: entry.response.size,
        elapsedMs: entry.response.elapsedMs,
        finalUrl: entry.response.finalUrl || entry.url,
        truncated: entry.response.truncated,
        warnings: Array.isArray(entry.response.warnings) ? entry.response.warnings : [],
      }
    : null;
  respTab.value = 'raw';
  if (entry.bodyTruncated || entry.response?.bodyTruncated) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.historyTruncatedNotice');
  } else {
    notice.clear();
  }
}

/** Load a history entry and, when asked, replay it after confirmation. */
async function replayHistory(entry: HistoryEntry, sendNow: boolean): Promise<void> {
  restoreHistory(entry);
  if (!sendNow) return;
  if (needsReplayConfirmation(entry.method)) {
    const confirmed = await confirmDialog({
      title: msg('common.confirmAction'),
      message: msg('toolkitWorkbench.replayConfirm', { method: entry.method, url: entry.url }),
      tone: 'danger',
    });
    if (!confirmed) {
      noticeKind.value = 'ok';
      notice.set('toolkitWorkbench.replayCancelled');
      return;
    }
  }
  await send();
}

function isHistorySelected(id: string): boolean {
  return selectedHistoryIds.value.includes(id);
}

function toggleHistoryCompare(id: string, checked: boolean, event?: Event): void {
  if (checked) {
    if (selectedHistoryIds.value.length >= 2) {
      if (event?.target) (event.target as HTMLInputElement).checked = false;
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.historyCompareMax');
      return;
    }
    selectedHistoryIds.value = [...selectedHistoryIds.value, id];
  } else {
    selectedHistoryIds.value = selectedHistoryIds.value.filter((item) => item !== id);
  }
}

function clearHistorySelection(): void {
  selectedHistoryIds.value = [];
}

function historyDiffSide(entry: HistoryEntry): DiffSide {
  const current = entry.response;
  return {
    label: `${entry.method} ${entry.url} · ${historyTime(entry.time)}`,
    status: current?.status ?? entry.status,
    statusText: current?.statusText ?? '',
    headers: current ? { ...current.headers } : {},
    body: current?.body ?? '',
    contentType: current?.contentType || current?.headers?.['content-type'] || '',
    truncated: current?.truncated === true || current?.bodyTruncated === true,
  };
}

function currentDiffSide(): DiffSide | null {
  const current = response.value;
  if (!current) return null;
  return {
    get label() {
      return t('toolkitWorkbench.currentResponse');
    },
    status: current.status,
    statusText: current.statusText,
    headers: { ...current.headers },
    body: current.body,
    contentType: current.contentType || current.headers?.['content-type'] || '',
    truncated: current.truncated,
  };
}

/** Compare the two selected history responses (older entry on the left). */
function compareSelectedHistory(): void {
  const entries = selectedHistoryEntries.value;
  if (entries.length !== 2) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.selectTwoHistory');
    return;
  }
  const ordered = [...entries].sort((left, right) => left.time - right.time);
  if (!ordered[0].response || !ordered[1].response) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.historyMissingResponse');
    return;
  }
  diffLeft.value = historyDiffSide(ordered[0]);
  diffRight.value = historyDiffSide(ordered[1]);
  diffOpen.value = true;
  error.clear();
  notice.clear();
}

/** Compare the current response with the single selected history entry. */
function compareCurrentWithHistory(): void {
  const entries = selectedHistoryEntries.value;
  if (entries.length !== 1) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.selectOneHistory');
    return;
  }
  const current = currentDiffSide();
  if (!current) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.noCurrentResponse');
    return;
  }
  if (!entries[0].response) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.historyMissingResponse');
    return;
  }
  diffLeft.value = historyDiffSide(entries[0]);
  diffRight.value = current;
  diffOpen.value = true;
  error.clear();
  notice.clear();
}

async function clearHistory(): Promise<void> {
  if (
    !(await confirmDialog({
      title: msg('toolkitWorkbench.confirmClearHistory'),
      tone: 'danger',
    }))
  )
    return;
  history.value = [];
  selectedHistoryIds.value = [];
  diffOpen.value = false;
  await saveHistory();
}

const harFileInput = ref<HTMLInputElement | null>(null);

function triggerHarImport(): void {
  harFileInput.value?.click();
}

/** Export the displayed history as HAR 1.2. */
async function exportHistoryHar(): Promise<void> {
  if (!history.value.length) return;
  try {
    const built = historyEntriesToHar(history.value, {
      maxEntries: MAX_HISTORY,
    });
    const blob = new Blob([JSON.stringify(built.har, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      await chrome.downloads.download({
        url,
        filename: `workbench-history-${stamp}.har`,
      });
      noticeKind.value = 'ok';
      notice.set('toolkitWorkbench.historyExportedHar', { count: built.entries });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  } catch (err: any) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.historyExportHarFailed', {
      error: String(err?.message || err),
    });
  }
}

async function onHarFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.harTooLarge');
    return;
  }
  try {
    const text = await file.text();
    const parsed = parseHar(text);
    const imported = harToWorkbenchHistory(parsed, MAX_HISTORY) as HistoryEntry[];
    history.value = [...imported, ...history.value].slice(0, MAX_HISTORY);
    await saveHistory();
    noticeKind.value = 'ok';
    notice.set('toolkitWorkbench.harImported', { count: imported.length });
  } catch (err: any) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.harImportFailed', {
      error: String(err?.message || err),
    });
  }
}

// --- Collections -----------------------------------------------------------

type NoticeInput = LiveSegment | string | null | undefined;

function errorMessage(err: unknown): string {
  if (err instanceof WorkbenchCollectionError || err instanceof WorkbenchEnvironmentError) {
    return err.message;
  }
  return String((err as Error)?.message || err);
}

/** Persist a complete next state; only assign it after storage accepts it. */
async function commitCollections(
  next: WorkbenchCollection[],
  successMessage: NoticeInput,
): Promise<boolean> {
  if (collectionsBusy.value) return false;
  collectionsBusy.value = true;
  try {
    await saveCollections(next);
    collections.value = next;
    if (successMessage) {
      noticeKind.value = 'ok';
      if (typeof successMessage === 'string') notice.setRaw(successMessage);
      else notice.set(successMessage.key, successMessage.params);
    }
    return true;
  } catch (err) {
    noticeKind.value = 'warn';
    notice.setRaw(errorMessage(err));
    return false;
  } finally {
    collectionsBusy.value = false;
  }
}

function defaultRequestName(): string {
  let path = url.value;
  try {
    const parsed = new URL(normalizedTarget());
    path = `${parsed.host}${parsed.pathname}`;
  } catch {
    // Keep the raw URL (possibly still containing {{templates}}).
  }
  return `${method.value} ${path}`.slice(0, 120);
}

function openSaveCollectionDialog(): void {
  if (!url.value.trim()) {
    error.set('toolkitWorkbench.needUrlBeforeSave');
    return;
  }
  collectionDialogError.clear();
  collectionForm.collectionId = collections.value[0]?.id ?? '__new';
  collectionForm.newCollectionName = '';
  collectionForm.name = defaultRequestName();
  collectionForm.folder = '';
  collectionForm.tags = '';
  collectionDialog.value = 'save';
}

function openCreateCollectionDialog(): void {
  collectionDialogError.clear();
  collectionForm.collectionId = '';
  collectionForm.name = '';
  collectionDialog.value = 'create';
}

function openRenameCollectionDialog(collection: WorkbenchCollection): void {
  collectionDialogError.clear();
  collectionForm.collectionId = collection.id;
  collectionForm.name = collection.name;
  collectionDialog.value = 'rename';
}

function closeCollectionDialog(): void {
  collectionDialog.value = '';
  collectionDialogError.clear();
}

function parseTagText(value: string): string[] {
  return value
    .split(/[,，\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

async function submitCollectionDialog(): Promise<void> {
  const name = collectionForm.name.trim();
  if (collectionDialog.value === 'create') {
    if (!name) {
      collectionDialogError.set('toolkitWorkbench.collectionNameRequired');
      return;
    }
    if (collections.value.length >= MAX_COLLECTIONS) {
      collectionDialogError.set('toolkitWorkbench.collectionLimitReached', {
        max: MAX_COLLECTIONS,
      });
      return;
    }
    const collection = makeCollection(name);
    if (
      await commitCollections(
        [...collections.value, collection],
        liveSegment('toolkitWorkbench.collectionCreated', { name }),
      )
    ) {
      closeCollectionDialog();
    }
    return;
  }
  if (collectionDialog.value === 'rename') {
    const target = collections.value.find((item) => item.id === collectionForm.collectionId);
    if (!target) {
      collectionDialogError.set('toolkitWorkbench.collectionNotFound');
      return;
    }
    if (!name) {
      collectionDialogError.set('toolkitWorkbench.newCollectionNameRequired');
      return;
    }
    const next = collections.value.map((item) =>
      item.id === target.id ? { ...item, name, updatedAt: Date.now() } : item,
    );
    if (
      await commitCollections(next, liveSegment('toolkitWorkbench.collectionRenamed', { name }))
    ) {
      closeCollectionDialog();
    }
    return;
  }
  if (collectionDialog.value === 'save') {
    if (!url.value.trim()) {
      collectionDialogError.set('toolkitWorkbench.requestUrlEmpty');
      return;
    }
    if (!name) {
      collectionDialogError.set('toolkitWorkbench.requestNameRequired');
      return;
    }
    if (new TextEncoder().encode(body.value).byteLength > MAX_ITEM_BODY_BYTES) {
      collectionDialogError.set('toolkitWorkbench.bodyTooLargeForCollection', {
        kb: Math.round(MAX_ITEM_BODY_BYTES / 1024),
      });
      return;
    }
    const existing = collections.value.find((item) => item.id === collectionForm.collectionId);
    let target = existing;
    let next: WorkbenchCollection[];
    const now = Date.now();
    const saved = makeSavedRequest(
      {
        name,
        method: method.value,
        url: url.value,
        params: params.map((row) => ({ key: row.key, value: row.value })),
        headers: headers.map((row) => ({ key: row.key, value: row.value })),
        body: body.value,
        folder: collectionForm.folder,
        tags: parseTagText(collectionForm.tags),
        followRedirects: followRedirects.value,
        timeout: timeout.value,
      },
      now,
    );
    if (!target) {
      if (collections.value.length >= MAX_COLLECTIONS) {
        collectionDialogError.set('toolkitWorkbench.collectionLimitReached', {
          max: MAX_COLLECTIONS,
        });
        return;
      }
      target = makeCollection(
        collectionForm.newCollectionName.trim() || t('toolkitWorkbench.defaultCollectionName'),
        now,
      );
      next = [...collections.value, { ...target, items: [saved] }];
    } else {
      next = collections.value.map((item) =>
        item.id === target!.id ? { ...item, items: [...item.items, saved], updatedAt: now } : item,
      );
    }
    if (
      await commitCollections(
        next,
        liveSegment('toolkitWorkbench.savedToCollection', { name, collection: target.name }),
      )
    ) {
      closeCollectionDialog();
      collectionsOpen.value = true;
    }
  }
}

async function deleteCollection(collection: WorkbenchCollection): Promise<void> {
  if (
    !(await confirmDialog({
      title: msg('toolkitWorkbench.confirmDeleteCollection', {
        name: collection.name,
        count: collection.items.length,
      }),
      tone: 'danger',
    }))
  )
    return;
  const next = collections.value.filter((item) => item.id !== collection.id);
  await commitCollections(
    next,
    liveSegment('toolkitWorkbench.collectionDeleted', { name: collection.name }),
  );
}

function loadSavedRequest(collection: WorkbenchCollection, item: SavedRequest): void {
  lastRequest.value = null;
  response.value = null;
  error.clear();
  method.value = item.method || 'GET';
  url.value = item.url || '';
  body.value = typeof item.body === 'string' ? item.body : '';
  bodyBinary.value = false;
  params.splice(0, params.length, ...item.params.map((row) => makeRow(row.key, row.value)));
  headers.splice(0, headers.length, ...item.headers.map((row) => makeRow(row.key, row.value)));
  followRedirects.value = item.followRedirects !== false;
  timeout.value = Number.isFinite(item.timeout) ? Number(item.timeout) : 15;
  mode.value = 'basic';
  respTab.value = 'raw';
  regenerateRawText();
  noticeKind.value = 'ok';
  notice.set('toolkitWorkbench.savedRequestLoaded', {
    item: item.name,
    collection: collection.name,
  });
}

async function renameSavedRequest(
  collection: WorkbenchCollection,
  item: SavedRequest,
): Promise<void> {
  const name = await promptDialog({
    title: msg('toolkitWorkbench.renameRequestPrompt'),
    defaultValue: item.name,
    placeholder: item.name,
    confirmLabel: msg('common.confirm'),
  });
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed || trimmed === item.name) return;
  const next = collections.value.map((entry) =>
    entry.id === collection.id
      ? {
          ...entry,
          updatedAt: Date.now(),
          items: entry.items.map((saved) =>
            saved.id === item.id ? { ...saved, name: trimmed, updatedAt: Date.now() } : saved,
          ),
        }
      : entry,
  );
  await commitCollections(next, liveSegment('toolkitWorkbench.requestRenamed', { name: trimmed }));
}

async function deleteSavedRequest(
  collection: WorkbenchCollection,
  item: SavedRequest,
): Promise<void> {
  if (
    !(await confirmDialog({
      title: msg('toolkitWorkbench.confirmDeleteRequest', {
        collection: collection.name,
        item: item.name,
      }),
      tone: 'danger',
    }))
  )
    return;
  const next = collections.value.map((entry) =>
    entry.id === collection.id
      ? {
          ...entry,
          updatedAt: Date.now(),
          items: entry.items.filter((saved) => saved.id !== item.id),
        }
      : entry,
  );
  await commitCollections(
    next,
    liveSegment('toolkitWorkbench.requestDeleted', { name: item.name }),
  );
}

async function downloadTextFile(text: string, filename: string, type: string): Promise<void> {
  const blob = new Blob([text], { type });
  const objectUrl = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url: objectUrl, filename });
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }
}

async function exportCollectionsJson(): Promise<void> {
  if (!collections.value.length) return;
  try {
    const result = exportCollections(collections.value);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await downloadTextFile(
      JSON.stringify(result.document, null, 2),
      `workbench-collections-${stamp}.json`,
      'application/json',
    );
    noticeKind.value = 'ok';
    notice.set('toolkitWorkbench.collectionsExported', {
      count: collections.value.length,
    });
  } catch (err) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.exportCollectionsFailed', {
      error: errorMessage(err),
    });
  }
}

function triggerCollectionsImport(): void {
  collectionImportInput.value?.click();
}

async function onCollectionsFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const result = parseCollectionsDocument(text);
    if (collections.value.length + result.collections.length > MAX_COLLECTIONS) {
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.importWouldExceed', { max: MAX_COLLECTIONS });
      return;
    }
    const merged = normalizeCollections([...collections.value, ...result.collections]);
    const message = result.warnings.join(' ');
    if (await commitCollections(merged, message)) collectionsOpen.value = true;
  } catch (err) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.importCollectionsFailed', {
      error: errorMessage(err),
    });
  }
}

// --- Environments ----------------------------------------------------------

async function persistEnvironments(successMessage: NoticeInput = ''): Promise<boolean> {
  try {
    await saveEnvironmentState({
      environments: environments.value,
      activeId: activeEnvId.value,
    });
    if (successMessage) {
      noticeKind.value = 'ok';
      if (typeof successMessage === 'string') notice.setRaw(successMessage);
      else notice.set(successMessage.key, successMessage.params);
    }
    return true;
  } catch (err) {
    noticeKind.value = 'warn';
    notice.setRaw(errorMessage(err));
    return false;
  }
}

function onActiveEnvChange(): void {
  void persistEnvironments();
}

function createEnvironment(): void {
  if (environments.value.length >= MAX_ENVIRONMENTS) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.envLimitReached', { max: MAX_ENVIRONMENTS });
    return;
  }
  const environment = makeEnvironment(
    t('toolkitWorkbench.environmentDefaultName', { index: environments.value.length + 1 }),
  );
  environments.value = [...environments.value, environment];
  activeEnvId.value = environment.id;
  environmentsOpen.value = true;
  void persistEnvironments(liveSegment('toolkitWorkbench.environmentCreated'));
}

async function deleteEnvironment(): Promise<void> {
  const target = activeEnvironment.value;
  if (!target) return;
  if (
    !(await confirmDialog({
      title: msg('toolkitWorkbench.confirmDeleteEnv', { name: envLabel(target.name) }),
      tone: 'danger',
    }))
  )
    return;
  const next = environments.value.filter((environment) => environment.id !== target.id);
  environments.value = next;
  activeEnvId.value = next[0]?.id ?? '';
  void persistEnvironments(
    liveSegment('toolkitWorkbench.environmentDeleted', { name: envLabel(target.name) }),
  );
}

function addEnvironmentVariable(): void {
  const target = activeEnvironment.value;
  if (!target) return;
  if (target.vars.length >= MAX_ENV_VARS) {
    noticeKind.value = 'warn';
    notice.set('toolkitWorkbench.envVarLimitReached', { max: MAX_ENV_VARS });
    return;
  }
  target.vars.push(makeEnvironmentVariable());
  void persistEnvironments();
}

function removeEnvironmentVariable(id: string): void {
  const target = activeEnvironment.value;
  if (!target) return;
  target.vars = target.vars.filter((variable) => variable.id !== id);
  void persistEnvironments();
}

function onEnvironmentEdited(): void {
  const target = activeEnvironment.value;
  if (target) target.updatedAt = Date.now();
  void persistEnvironments();
}

function envLabel(name: string | undefined): string {
  return localizeToolkitDataLabel(name || '', t);
}

const activeEnvNameDisplay = computed({
  get: () => envLabel(activeEnvironment.value?.name),
  set: (value: string) => {
    if (activeEnvironment.value) activeEnvironment.value.name = value;
  },
});

function historyTime(time: number): string {
  return new Date(time).toLocaleTimeString(locale.value);
}

onMounted(() => {
  addHeader('Accept', '*/*');
  void loadHistory();
  void loadCollections().then((list) => {
    collections.value = list;
    const state = getCollectionsLoadState();
    if (state.status === 'error') {
      noticeKind.value = 'warn';
      notice.set('toolkitWorkbench.collectionsLoadFailed', {
        error: state.error || t('toolkitWorkbench.unknownError'),
      });
    }
  });
  void loadEnvironmentState().then((state) => {
    environments.value = state.environments;
    activeEnvId.value = state.activeId;
  });
});
</script>

<template>
  <div class="tk-form" @keydown.ctrl.enter.prevent="send" @keydown.meta.enter.prevent="send">
    <section class="tk-section">
      <div class="wb-bar">
        <select v-model="method" :aria-label="t('toolkitWorkbench.requestMethodAria')">
          <option
            v-for="item in ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']"
            :key="item"
          >
            {{ item }}
          </option>
          <option
            v-if="!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)"
            :value="method"
          >
            {{ method }}
          </option>
        </select>
        <button
          class="tk-btn small wb-scheme"
          :class="{ 'wb-scheme-on': useHttps }"
          type="button"
          :aria-pressed="useHttps"
          :title="t('toolkitWorkbench.schemeToggleTitle', { scheme: useHttps ? 'HTTPS' : 'HTTP' })"
          @click="toggleScheme"
        >
          {{ useHttps ? 'HTTPS' : 'HTTP' }}
        </button>
        <input
          v-model.trim="url"
          placeholder="https://example.com/api?id=1"
          :aria-label="t('toolkitWorkbench.requestUrlAria')"
        />
        <button class="tk-btn primary small" type="button" :disabled="sending" @click="send">
          {{ sending ? t('toolkitWorkbench.sending') : t('toolkitWorkbench.send') }}
        </button>
        <button v-if="sending" class="tk-btn small danger" type="button" @click="cancelSend">
          {{ t('toolkitWorkbench.cancel') }}
        </button>
      </div>
      <div class="wb-bar secondary">
        <button class="tk-btn small ghost" type="button" @click="loadCurrent">
          {{ t('toolkitWorkbench.readCurrentPage') }}
        </button>
        <button
          class="tk-btn small ghost"
          type="button"
          :disabled="sending"
          :title="t('toolkitWorkbench.replayTooltip')"
          @click="loadCurrentAndReplay"
        >
          {{ t('toolkitWorkbench.readAndReplay') }}
        </button>
        <button class="tk-btn small ghost" type="button" @click="splitParams">
          {{ t('toolkitWorkbench.splitParams') }}
        </button>
        <label class="tk-switch wb-render-toggle">
          <input v-model="renderResponse" type="checkbox" />
          {{ t('toolkitWorkbench.openInPageToggle') }}
        </label>
        <button class="tk-btn small ghost" type="button" @click="openSaveCollectionDialog">
          {{ t('toolkitWorkbench.saveToCollection') }}
        </button>
        <button class="tk-btn small ghost" type="button" @click="curlOpen = !curlOpen">
          {{
            curlOpen ? t('toolkitWorkbench.curlCollapse') : t('toolkitWorkbench.curlImportExport')
          }}
        </button>
        <div
          class="tk-seg"
          style="margin-left: auto"
          role="group"
          :aria-label="t('toolkitWorkbench.requestEditModeAria')"
        >
          <button
            :class="{ active: mode === 'basic' }"
            :aria-pressed="mode === 'basic'"
            type="button"
            @click="setMode('basic')"
            >{{ t('toolkitWorkbench.modeBasic') }}</button
          >
          <button
            :class="{ active: mode === 'raw' }"
            :aria-pressed="mode === 'raw'"
            type="button"
            @click="setMode('raw')"
            >{{ t('toolkitWorkbench.modeRaw') }}</button
          >
        </div>
      </div>

      <div v-if="curlOpen" class="wb-field">
        <label>{{ t('toolkitWorkbench.curlCommandLabel') }}</label>
        <textarea
          v-model="curlText"
          rows="4"
          class="wb-area"
          spellcheck="false"
          :aria-label="t('toolkitWorkbench.curlCommandAria')"
        ></textarea>
        <div class="wb-actions">
          <button class="tk-btn small" type="button" @click="importCurl">
            {{ t('toolkitWorkbench.import') }}
          </button>
          <button class="tk-btn small ghost" type="button" @click="copyCurl">
            {{ t('toolkitWorkbench.copyCurl') }}
          </button>
        </div>
      </div>

      <template v-if="mode === 'raw'">
        <div class="wb-field">
          <label>{{ t('toolkitWorkbench.rawHttpLabel') }}</label>
          <HttpMessageEditor
            v-model="rawText"
            mode="http"
            :rows="8"
            :aria-label="t('toolkitWorkbench.rawHttpLabel')"
            placeholder="GET /api HTTP/1.1&#10;Host: example.com&#10;Accept: application/json&#10;&#10;"
          />
        </div>
        <div class="wb-actions">
          <button class="tk-btn small" type="button" @click="parseRaw">
            {{ t('toolkitWorkbench.parseToBasic') }}
          </button>
        </div>
        <p class="tk-hint">
          {{ t('toolkitWorkbench.rawModeHint') }}
        </p>
      </template>

      <template v-else>
        <div class="wb-field">
          <div class="wb-field-head">
            <label>{{ t('toolkitWorkbench.paramsLabel') }}</label>
            <button class="tk-btn small ghost" type="button" @click="addParam()">
              {{ t('toolkitWorkbench.addParam') }}
            </button>
          </div>
          <div v-if="params.length" class="wb-pairs">
            <div v-for="row in params" :key="row.id" class="wb-pair">
              <input
                v-model="row.key"
                :placeholder="t('toolkitWorkbench.keyPlaceholder')"
                :aria-label="t('toolkitWorkbench.paramKeyAria')"
              />
              <input
                v-model="row.value"
                :placeholder="t('toolkitWorkbench.valuePlaceholder')"
                :aria-label="t('toolkitWorkbench.paramValueAria')"
              />
              <button
                class="wb-del"
                type="button"
                :aria-label="t('toolkitWorkbench.deleteParamAria')"
                @click="removeRow(params, row)"
              >
                ×
              </button>
            </div>
          </div>
          <p v-else class="tk-hint">{{ t('toolkitWorkbench.noParamsHint') }}</p>
        </div>

        <div class="wb-field">
          <div class="wb-field-head">
            <label>{{ t('toolkitWorkbench.headersLabel') }}</label>
            <button class="tk-btn small ghost" type="button" @click="addHeader()">
              {{ t('toolkitWorkbench.addHeader') }}
            </button>
          </div>
          <div v-if="headers.length" class="wb-pairs">
            <div v-for="row in headers" :key="row.id" class="wb-pair">
              <input
                v-model="row.key"
                :placeholder="t('toolkitWorkbench.keyPlaceholder')"
                :aria-label="t('toolkitWorkbench.headerKeyAria')"
              />
              <input
                v-model="row.value"
                :placeholder="t('toolkitWorkbench.valuePlaceholder')"
                :aria-label="t('toolkitWorkbench.headerValueAria')"
              />
              <button
                class="wb-del"
                type="button"
                :aria-label="t('toolkitWorkbench.deleteHeaderAria')"
                @click="removeRow(headers, row)"
              >
                ×
              </button>
            </div>
          </div>
          <p v-else class="tk-hint">{{ t('toolkitWorkbench.noHeadersHint') }}</p>
        </div>

        <div class="wb-field">
          <label>{{ t('toolkitWorkbench.bodyLabel') }}</label>
          <HttpMessageEditor
            :model-value="body"
            mode="body"
            :content-type="requestBodyContentType"
            :rows="5"
            :aria-label="t('toolkitWorkbench.bodyAria')"
            placeholder='{"id":1}'
            @update:model-value="onBodyInput"
          />
        </div>

        <div class="wb-field">
          <label>{{ t('toolkitWorkbench.rawPreviewLabel') }}</label>
          <HttpMessageEditor
            :model-value="liveRawRequest"
            mode="http"
            :content-type="requestBodyContentType"
            :rows="6"
            :aria-label="t('toolkitWorkbench.rawHttpLabel')"
            readonly
          />
          <p class="tk-hint">
            {{ t('toolkitWorkbench.liveRawHint') }}
          </p>
        </div>
      </template>

      <div class="wb-opts">
        <label class="tk-switch">
          <input v-model="followRedirects" type="checkbox" />
          {{ t('toolkitWorkbench.followRedirects') }}
        </label>
        <label class="wb-timeout">
          {{ t('toolkitWorkbench.timeout') }}
          <select v-model.number="timeout" :aria-label="t('toolkitWorkbench.timeoutAria')">
            <option :value="5">5s</option>
            <option :value="15">15s</option>
            <option :value="30">30s</option>
            <option :value="60">60s</option>
            <option :value="0">{{ t('toolkitWorkbench.timeoutUnlimited') }}</option>
            <option v-if="timeout !== 0 && ![5, 15, 30, 60].includes(timeout)" :value="timeout">
              {{ timeout }}s
            </option>
          </select>
        </label>
      </div>

      <div class="wb-envbar">
        <label class="wb-env-label" for="wb-env-select">
          {{ t('toolkitWorkbench.environmentLabel') }}
        </label>
        <select
          id="wb-env-select"
          v-model="activeEnvId"
          :aria-label="t('toolkitWorkbench.envSelectAria')"
          @change="onActiveEnvChange"
        >
          <option value="">{{ t('toolkitWorkbench.noEnvironment') }}</option>
          <option v-for="environment in environments" :key="environment.id" :value="environment.id">
            {{ envLabel(environment.name) }}
          </option>
        </select>
        <button
          class="tk-btn small ghost"
          type="button"
          :aria-expanded="environmentsOpen"
          @click="environmentsOpen = !environmentsOpen"
        >
          {{
            environmentsOpen
              ? t('toolkitWorkbench.collapseEnvironments')
              : t('toolkitWorkbench.manageEnvironments')
          }}
        </button>
        <button class="tk-btn small ghost" type="button" @click="createEnvironment">
          {{ t('toolkitWorkbench.new') }}
        </button>
      </div>
      <p v-if="unresolvedPreview.length" class="tk-warn" role="status">
        {{
          t('toolkitWorkbench.unresolvedPreview', {
            names: unresolvedPreview.join(t('toolkitNetwork.common.listSeparator')),
          })
        }}
      </p>
      <p v-else-if="activeEnvironment" class="tk-hint">
        {{
          t('toolkitWorkbench.activeEnvHintPrefix', {
            name: envLabel(activeEnvironment.name),
            count: activeEnvironment.vars.length,
          })
        }}
        <code>&#123;&#123;var&#125;&#125;</code>{{ t('toolkitWorkbench.activeEnvHintSuffix') }}
      </p>

      <div v-if="environmentsOpen" class="wb-env-editor">
        <template v-if="activeEnvironment">
          <div class="wb-field">
            <label :for="'wb-env-name'">{{ t('toolkitWorkbench.envNameLabel') }}</label>
            <input
              id="wb-env-name"
              v-model="activeEnvNameDisplay"
              maxlength="80"
              @change="onEnvironmentEdited"
            />
          </div>
          <div class="wb-field-head">
            <label>{{ t('toolkitWorkbench.variablesLabel') }}</label>
            <button
              class="tk-btn small ghost"
              type="button"
              :disabled="activeEnvironment.vars.length >= MAX_ENV_VARS"
              @click="addEnvironmentVariable"
            >
              {{ t('toolkitWorkbench.addVariable') }}
            </button>
          </div>
          <div v-if="activeEnvironment.vars.length" class="wb-pairs">
            <div v-for="variable in activeEnvironment.vars" :key="variable.id" class="wb-pair">
              <input
                v-model="variable.key"
                :placeholder="t('toolkitWorkbench.envVarNamePlaceholder')"
                :aria-label="t('toolkitWorkbench.envVarNameAria')"
                maxlength="120"
                @change="onEnvironmentEdited"
              />
              <input
                v-model="variable.value"
                :placeholder="t('toolkitWorkbench.envVarValuePlaceholder')"
                :aria-label="t('toolkitWorkbench.envVarValueAria')"
                maxlength="8192"
                @change="onEnvironmentEdited"
              />
              <button
                class="wb-del"
                type="button"
                :aria-label="t('toolkitWorkbench.deleteEnvVarAria')"
                @click="removeEnvironmentVariable(variable.id)"
              >
                ×
              </button>
            </div>
          </div>
          <p v-else class="tk-hint">
            {{ t('toolkitWorkbench.noVarsPrefix') }}
            <code>{{ t('toolkitWorkbench.variableExample') }}</code>{{
              t('toolkitWorkbench.noVarsSuffix')
            }}
          </p>
          <div class="wb-actions">
            <button class="tk-btn small danger" type="button" @click="deleteEnvironment">
              {{ t('toolkitWorkbench.deleteCurrentEnv') }}
            </button>
          </div>
        </template>
        <p v-else class="tk-hint">
          {{ t('toolkitWorkbench.noEnvPrefix') }}
          <code>{{ t('toolkitWorkbench.variableExample') }}</code>{{
            t('toolkitWorkbench.noEnvSuffix')
          }}
        </p>
      </div>

      <p v-if="error" class="tk-warn" role="alert">{{ error }}</p>
      <p
        v-if="notice"
        :class="noticeKind === 'ok' ? 'tk-hint' : 'tk-warn'"
        role="status"
        aria-live="polite"
        >{{ notice }}</p
      >
    </section>

    <section class="tk-section">
      <div class="tk-row wb-response-head">
        <h3 style="margin: 0">{{ t('toolkitWorkbench.response') }}</h3>
        <span
          v-if="response"
          class="wb-status"
          :class="statusClass"
          role="status"
          aria-live="polite"
        >
          {{ response.status }} {{ response.statusText }}
        </span>
        <span v-if="response" class="tk-hint">
          {{ response.elapsedMs }}ms · {{ response.size }} B
          <template v-if="response.truncated">
            · {{ t('toolkitWorkbench.responseTruncated') }}</template
          >
        </span>
        <div class="wb-response-actions">
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="!url"
            @click="openResponsePage(response, responseTarget())"
          >
            {{ t('toolkitWorkbench.openResponseInPage') }}
          </button>
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="!response || selectedHistoryIds.length !== 1"
            :title="t('toolkitWorkbench.compareCurrentTooltip')"
            @click="compareCurrentWithHistory"
          >
            {{ t('toolkitWorkbench.compareCurrent') }}
          </button>
        </div>
      </div>
      <p v-if="response?.warnings?.length" class="tk-warn" role="alert">
        {{ localizedResponseWarnings }}
      </p>
      <template v-if="response">
        <div class="wb-tabs">
          <div
            class="wb-tablist"
            role="tablist"
            :aria-label="t('toolkitWorkbench.responseViewAria')"
            @keydown="onResponseTabKeydown"
          >
            <button
              id="wb-resp-tab-raw"
              :class="{ active: respTab === 'raw' }"
              role="tab"
              :aria-selected="respTab === 'raw'"
              :aria-controls="'wb-resp-panel-raw'"
              :tabindex="respTab === 'raw' ? 0 : -1"
              type="button"
              @click="respTab = 'raw'"
            >
              {{ t('toolkitWorkbench.tabRaw') }}
            </button>
            <button
              id="wb-resp-tab-body"
              :class="{ active: respTab === 'body' }"
              role="tab"
              :aria-selected="respTab === 'body'"
              :aria-controls="'wb-resp-panel-body'"
              :tabindex="respTab === 'body' ? 0 : -1"
              type="button"
              @click="respTab = 'body'"
            >
              {{ t('toolkitWorkbench.tabBody') }}
            </button>
            <button
              id="wb-resp-tab-headers"
              :class="{ active: respTab === 'headers' }"
              role="tab"
              :aria-selected="respTab === 'headers'"
              :aria-controls="'wb-resp-panel-headers'"
              :tabindex="respTab === 'headers' ? 0 : -1"
              type="button"
              @click="respTab = 'headers'"
            >
              {{ t('toolkitWorkbench.tabHeaders') }}
            </button>
          </div>
          <button
            class="tk-btn small ghost"
            type="button"
            @click="
              copyText(
                respTab === 'raw'
                  ? rawResponse
                  : respTab === 'body'
                    ? response?.body || ''
                    : responseHeaders,
                'resp',
              )
            "
          >
            {{ copied === 'resp' ? t('toolkitWorkbench.copied') : t('toolkitWorkbench.copy') }}
          </button>
          <button class="tk-btn small ghost" type="button" @click="saveResponse">
            {{ t('toolkitWorkbench.saveAs') }}
          </button>
        </div>
        <div
          class="wb-tabpanel"
          role="tabpanel"
          :id="`wb-resp-panel-${respTab}`"
          :aria-labelledby="`wb-resp-tab-${respTab}`"
          tabindex="0"
        >
          <HttpMessageEditor
            v-if="respTab === 'raw'"
            :model-value="rawResponse"
            mode="http"
            :content-type="responseContentType"
            :rows="18"
            :aria-label="t('toolkitWorkbench.fullResponseAria')"
            readonly
          />
          <HttpMessageEditor
            v-else-if="respTab === 'body'"
            :model-value="responseBody"
            mode="body"
            :content-type="responseContentType"
            :rows="18"
            :aria-label="t('toolkitWorkbench.responseBodyAria')"
            readonly
          />
          <template v-else>
            <p class="tk-hint">{{ t('toolkitWorkbench.responseHeadersHint') }}</p>
            <HttpMessageEditor
              :model-value="responseHeaders"
              mode="headers"
              :rows="18"
              :aria-label="t('toolkitWorkbench.responseHeadersAria')"
              readonly
            />
          </template>
        </div>
      </template>
      <div v-else class="tk-empty-inline">{{ t('toolkitWorkbench.notSent') }}</div>
    </section>

    <section v-if="diffOpen && diffLeft && diffRight" class="tk-section">
      <ResponseDiff :left="diffLeft" :right="diffRight" @close="diffOpen = false" />
    </section>

    <section class="tk-section">
      <div class="tk-row">
        <h3 style="margin: 0">
          {{ t('toolkitWorkbench.collections') }}
          <span class="tk-hint">
            {{
              t('toolkitWorkbench.collectionsCount', {
                count: collections.length,
                max: MAX_COLLECTIONS,
              })
            }}
          </span>
        </h3>
        <button
          class="tk-btn small ghost"
          type="button"
          :aria-expanded="collectionsOpen"
          @click="collectionsOpen = !collectionsOpen"
        >
          {{ collectionsOpen ? t('toolkitWorkbench.collapse') : t('toolkitWorkbench.expand') }}
        </button>
      </div>
      <div class="wb-collection-toolbar">
        <button class="tk-btn small primary" type="button" @click="openSaveCollectionDialog">
          {{ t('toolkitWorkbench.saveCurrentRequest') }}
        </button>
        <button class="tk-btn small ghost" type="button" @click="openCreateCollectionDialog">
          {{ t('toolkitWorkbench.newCollection') }}
        </button>
        <button class="tk-btn small ghost" type="button" @click="triggerCollectionsImport">
          {{ t('toolkitWorkbench.import') }}
        </button>
        <button
          class="tk-btn small ghost"
          type="button"
          :disabled="!collections.length"
          @click="exportCollectionsJson"
        >
          {{ t('toolkitWorkbench.export') }}
        </button>
        <input
          ref="collectionImportInput"
          type="file"
          accept=".json,application/json"
          style="display: none"
          @change="onCollectionsFileSelected"
        />
      </div>
      <p class="tk-hint">{{ t('toolkitWorkbench.collectionsExportHint') }}</p>
      <div v-if="collectionsOpen" class="wb-collections">
        <p v-if="!collections.length" class="tk-empty-inline">
          {{ t('toolkitWorkbench.noCollections') }}
        </p>
        <div v-for="collection in collections" :key="collection.id" class="wb-collection">
          <div class="wb-collection-head">
            <b class="wb-collection-name" :title="collection.name">{{ collection.name }}</b>
            <span class="wb-collection-count">
              {{ t('toolkitWorkbench.collectionItemsCount', { count: collection.items.length }) }}
            </span>
            <button
              class="tk-btn small ghost"
              type="button"
              @click="openRenameCollectionDialog(collection)"
            >
              {{ t('toolkitWorkbench.rename') }}
            </button>
            <button class="tk-btn small danger" type="button" @click="deleteCollection(collection)">
              {{ t('toolkitWorkbench.delete') }}
            </button>
          </div>
          <div v-if="collection.items.length" class="wb-saved-list">
            <div v-for="item in collection.items" :key="item.id" class="wb-saved-item">
              <button
                class="wb-saved-main"
                type="button"
                :aria-label="
                  t('toolkitWorkbench.loadRequestAria', { method: item.method, name: item.name })
                "
                @click="loadSavedRequest(collection, item)"
              >
                <b>{{ item.method }}</b>
                <span class="wb-saved-name" :title="item.name">{{ item.name }}</span>
                <em :title="item.url">{{ item.url }}</em>
                <span v-if="item.folder || item.tags.length" class="wb-saved-meta">
                  <span v-if="item.folder">
                    {{ t('toolkitWorkbench.folderPrefix') }}{{ item.folder }}
                  </span>
                  <span v-for="tag in item.tags" :key="tag" class="wb-tag">#{{ tag }}</span>
                </span>
              </button>
              <div class="wb-saved-actions">
                <button
                  class="tk-btn small ghost"
                  type="button"
                  @click="renameSavedRequest(collection, item)"
                >
                  {{ t('toolkitWorkbench.renameShort') }}
                </button>
                <button
                  class="tk-btn small ghost"
                  type="button"
                  @click="deleteSavedRequest(collection, item)"
                >
                  {{ t('toolkitWorkbench.delete') }}
                </button>
              </div>
            </div>
          </div>
          <p v-else class="tk-hint">{{ t('toolkitWorkbench.collectionEmpty') }}</p>
        </div>
      </div>
    </section>

    <section class="tk-section">
      <div class="tk-row">
        <h3 style="margin: 0">{{ t('toolkitWorkbench.history') }}</h3>
        <div style="display: flex; gap: 6px; flex-wrap: wrap">
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="selectedHistoryIds.length !== 2"
            @click="compareSelectedHistory"
          >
            {{ t('toolkitWorkbench.compareSelected', { selected: selectedHistoryIds.length }) }}
          </button>
          <button
            v-if="selectedHistoryIds.length"
            class="tk-btn small ghost"
            type="button"
            @click="clearHistorySelection"
          >
            {{ t('toolkitWorkbench.clearSelection') }}
          </button>
          <button class="tk-btn small ghost" type="button" @click="triggerHarImport">
            {{ t('toolkitWorkbench.importHar') }}
          </button>
          <button
            class="tk-btn small ghost"
            type="button"
            :disabled="!history.length"
            @click="exportHistoryHar"
          >
            {{ t('toolkitWorkbench.exportHar') }}
          </button>
          <button
            v-if="history.length"
            class="tk-btn small ghost"
            type="button"
            @click="clearHistory"
          >
            {{ t('toolkitWorkbench.clearHistory') }}
          </button>
        </div>
        <input
          ref="harFileInput"
          type="file"
          accept=".har,application/json"
          style="display: none"
          @change="onHarFileSelected"
        />
      </div>
      <div v-if="history.length" class="wb-history">
        <div v-for="entry in history" :key="entry.id" class="wb-history-row">
          <label class="wb-compare" :title="t('toolkitWorkbench.selectCompareTitle')">
            <input
              type="checkbox"
              :checked="isHistorySelected(entry.id)"
              :aria-label="
                t('toolkitWorkbench.selectCompareAria', { method: entry.method, url: entry.url })
              "
              @change="
                toggleHistoryCompare(entry.id, ($event.target as HTMLInputElement).checked, $event)
              "
            />
          </label>
          <button
            class="wb-history-main"
            type="button"
            :aria-label="
              t('toolkitWorkbench.loadRequestAria', { method: entry.method, name: entry.url })
            "
            @click="restoreHistory(entry)"
          >
            <b>{{ entry.method }}</b>
            <span :title="entry.url">{{ entry.url }}</span>
            <em>{{ entry.status }} · {{ entry.elapsedMs }}ms · {{ historyTime(entry.time) }}</em>
          </button>
          <button
            class="tk-btn small ghost wb-replay"
            type="button"
            :disabled="sending"
            :title="t('toolkitWorkbench.replayEntryTitle', { method: entry.method })"
            @click="replayHistory(entry, true)"
          >
            {{ t('toolkitWorkbench.replay') }}
          </button>
        </div>
      </div>
      <div v-else class="tk-empty-inline">{{ t('toolkitWorkbench.noHistory') }}</div>
    </section>

    <!-- Teleport inside the theme root so dialogs inherit --ac-* tokens. -->

    <Teleport to=".agent-theme">
      <div v-if="collectionDialog" class="wb-dialog-backdrop" @click.self="closeCollectionDialog">
        <div
          class="wb-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wb-collection-dialog-title"
          @keydown.esc="closeCollectionDialog"
        >
          <h3 id="wb-collection-dialog-title">
            {{
              collectionDialog === 'save'
                ? t('toolkitWorkbench.dialogTitleSave')
                : collectionDialog === 'create'
                  ? t('toolkitWorkbench.dialogTitleCreate')
                  : t('toolkitWorkbench.dialogTitleRename')
            }}
          </h3>
          <template v-if="collectionDialog === 'save'">
            <label class="wb-dialog-field">
              {{ t('toolkitWorkbench.requestNameLabel') }}
              <input v-model="collectionForm.name" maxlength="200" autofocus />
            </label>
            <label class="wb-dialog-field">
              {{ t('toolkitWorkbench.collectionLabel') }}
              <select v-model="collectionForm.collectionId">
                <option
                  v-for="collection in collections"
                  :key="collection.id"
                  :value="collection.id"
                >
                  {{ collection.name }}
                </option>
                <option value="__new">{{ t('toolkitWorkbench.newCollectionOption') }}</option>
              </select>
            </label>
            <label v-if="collectionForm.collectionId === '__new'" class="wb-dialog-field">
              {{ t('toolkitWorkbench.newCollectionNameLabel') }}
              <input
                v-model="collectionForm.newCollectionName"
                :placeholder="t('toolkitWorkbench.defaultCollectionName')"
                maxlength="120"
              />
            </label>
            <label class="wb-dialog-field">
              {{ t('toolkitWorkbench.folderOptional') }}
              <input
                v-model="collectionForm.folder"
                :placeholder="t('toolkitWorkbench.folderPlaceholder')"
                maxlength="120"
              />
            </label>
            <label class="wb-dialog-field">
              {{ t('toolkitWorkbench.tagsOptional') }}
              <input
                v-model="collectionForm.tags"
                :placeholder="t('toolkitWorkbench.tagsPlaceholder')"
                maxlength="300"
              />
            </label>
          </template>
          <label v-else class="wb-dialog-field">
            {{ t('toolkitWorkbench.nameLabel') }}
            <input
              v-model="collectionForm.name"
              maxlength="120"
              autofocus
              @keydown.enter.prevent="submitCollectionDialog"
            />
          </label>
          <p v-if="collectionDialogError" class="tk-warn" role="alert">
            {{ collectionDialogError }}
          </p>
          <div class="wb-dialog-actions">
            <button class="tk-btn small ghost" type="button" @click="closeCollectionDialog">
              {{ t('toolkitWorkbench.cancel') }}
            </button>
            <button
              class="tk-btn small primary"
              type="button"
              :disabled="collectionsBusy"
              @click="submitCollectionDialog"
            >
              {{
                collectionDialog === 'rename'
                  ? t('toolkitWorkbench.rename')
                  : t('toolkitWorkbench.save')
              }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.wb-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.wb-bar > select {
  flex: none;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
}
.wb-scheme {
  flex: none;
  min-width: 56px;
  height: 32px;
  padding: 0 10px;
  font-variant-numeric: tabular-nums;
}

.wb-scheme-on {
  border-color: var(--ac-success, #1b7046);
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}

.wb-bar > input {
  flex: 1 1 180px;
  min-width: 0;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
}
.wb-bar.secondary {
  margin-top: 8px;
}
.wb-bar.secondary .tk-btn {
  flex: none;
  white-space: nowrap;
}
.wb-field {
  margin-top: 10px;
}
.wb-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.wb-field > label,
.wb-field-head > label {
  display: block;
  color: var(--ac-text-muted, #5d574d);
  font-size: 11px;
  margin-bottom: 4px;
}
.wb-pairs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.wb-pair {
  display: flex;
  align-items: center;
  gap: 4px;
}
.wb-pair input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 11.5px;
}
.wb-del {
  flex: none;
  width: 26px;
  height: 26px;
  border: 0;
  background: transparent;
  color: var(--ac-text-muted, #5d574d);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  border-radius: var(--ac-radius-xs, 4px);
}
.wb-del:hover {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.wb-area {
  width: 100%;
  padding: 8px 9px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font:
    11.5px/1.55 ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace;
  resize: vertical;
  box-sizing: border-box;
}
.wb-opts {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--ac-border, #e2ddd2);
}
.wb-timeout {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-timeout select {
  height: 28px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
}
.wb-status {
  padding: 1px 8px;
  border-radius: var(--ac-radius-pill, 999px);
  font-size: 11px;
  font-weight: 700;
  background: var(--ac-surface-muted, #efebe3);
  color: var(--ac-text-muted, #5d574d);
}
.wb-status.ok {
  background: var(--ac-success-bg, #e3f2e9);
  color: var(--ac-success, #1b7046);
}
.wb-status.warn {
  background: var(--ac-warning-bg, #f7eed8);
  color: var(--ac-warning, #85560f);
}
.wb-status.err {
  background: var(--ac-danger-bg, #f9e6e3);
  color: var(--ac-danger, #b23a35);
}
.wb-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.wb-tablist {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-right: auto;
}
.wb-tablist > button {
  height: 28px;
  padding: 0 11px;
  white-space: nowrap;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text-muted, #5d574d);
  font-size: 11.5px;
  cursor: pointer;
}
.wb-tablist > button.active {
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  border-color: var(--ac-accent, #ac4d2f);
  color: var(--ac-accent, #ac4d2f);
}
.wb-tablist > button:focus-visible,
.wb-history-main:focus-visible,
.wb-saved-main:focus-visible,
.wb-compare input:focus-visible,
.wb-del:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
}
/* The history list is a flush scroll container; keep rings inside its rows. */
.wb-history-main:focus-visible,
.wb-history .wb-del:focus-visible,
.wb-history .wb-compare input:focus-visible {
  outline-offset: -2px;
}
.wb-tabpanel {
  margin-top: 8px;
}
.wb-tabpanel:focus-visible {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: 2px;
  border-radius: var(--ac-radius-inner, 8px);
}
.wb-pane {
  margin: 8px 0 0;
  background: var(--ac-surface-inset, #f4f1ea);
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 9px 10px;
  max-height: 320px;
  overflow: auto;
  font:
    11.5px/1.55 ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace;
  white-space: pre-wrap;
  word-break: break-all;
}
.wb-history {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  max-height: 220px;
  overflow-y: auto;
}
.wb-history-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border: 0;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
  background: transparent;
  color: inherit;
  min-width: 0;
}
.wb-history-row:hover {
  background: var(--ac-hover-bg, #f9fafb);
}
.wb-compare {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  min-height: 32px;
  cursor: pointer;
}
.wb-compare input {
  width: 15px;
  height: 15px;
  accent-color: var(--ac-accent, #ac4d2f);
}
.wb-history-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  padding: 2px 2px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
  border-radius: var(--ac-radius-xs, 4px);
  min-height: 32px;
}
.wb-history-main b {
  flex: none;
  font-size: 10.5px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-history-main span {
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
.wb-history-main em {
  flex: none;
  font-style: normal;
  font-size: 10px;
  color: var(--ac-text-subtle, #6f685c);
}
.wb-replay {
  flex: none;
  min-height: 30px;
  padding: 2px 6px;
}
.wb-envbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.wb-env-label {
  flex: none;
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-envbar > select {
  flex: 1 1 120px;
  min-width: 0;
  height: 30px;
  padding: 0 7px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
}
.wb-env-editor {
  margin-top: 8px;
  padding: 8px;
  border: 1px dashed var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
}
.wb-env-editor > .wb-field > input {
  width: 100%;
  box-sizing: border-box;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 11.5px;
}
.wb-collection-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.wb-raw-toggle {
  font-size: 11px;
  min-height: 28px;
}
.wb-collections {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.wb-collection {
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  padding: 8px;
}
.wb-collection-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.wb-collection-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.wb-collection-count {
  flex: none;
  font-size: 10.5px;
  color: var(--ac-text-subtle, #6f685c);
}
.wb-saved-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
}
.wb-saved-item {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  border-bottom: 1px solid var(--ac-border, #e2ddd2);
  padding-bottom: 4px;
}
.wb-saved-item:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.wb-saved-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 5px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
  border-radius: var(--ac-radius-inner, 8px);
}
.wb-saved-main:hover {
  background: var(--ac-hover-bg, #f9fafb);
}
.wb-saved-main b {
  font-size: 10.5px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-saved-name {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wb-saved-main em {
  font-style: normal;
  font-size: 10px;
  color: var(--ac-text-subtle, #6f685c);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wb-saved-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 10px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-tag {
  padding: 0 5px;
  border-radius: var(--ac-radius-pill, 999px);
  background: var(--ac-accent-subtle, rgba(172, 77, 47, 0.12));
  color: color-mix(in srgb, var(--ac-accent) 45%, var(--ac-text, #211f1b));
}
.wb-saved-actions {
  flex: none;
  display: flex;
  gap: 0;
}
.wb-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--ac-scrim, rgba(33, 28, 20, 0.36));
}
.wb-dialog {
  width: min(420px, 100%);
  max-height: 86vh;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 14px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-card, 12px);
  background: var(--ac-surface, #fffefb);
  box-shadow: var(--ac-shadow-float, 0 12px 32px rgba(0, 0, 0, 0.35));
}
.wb-dialog h3 {
  margin: 0 0 10px;
  font-size: 13px;
}
.wb-dialog-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 9px;
  font-size: 11px;
  color: var(--ac-text-muted, #5d574d);
}
.wb-dialog-field input,
.wb-dialog-field select {
  width: 100%;
  box-sizing: border-box;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--ac-border, #e2ddd2);
  border-radius: var(--ac-radius-inner, 8px);
  background: var(--ac-surface-inset, #f4f1ea);
  color: var(--ac-text, #211f1b);
  font-size: 12px;
}
.wb-dialog-field input:focus,
.wb-dialog-field select:focus {
  outline: 2px solid var(--ac-focus-color, #ac4d2f);
  outline-offset: -1px;
}
.wb-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
.wb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
  margin-top: 6px;
}
.wb-actions .tk-btn {
  flex: none;
}
.wb-response-head {
  row-gap: 6px;
}
.wb-response-head > .tk-hint {
  flex: 1 1 auto;
}
.wb-response-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-left: auto;
  min-width: 0;
  max-width: 100%;
}
.wb-response-actions .tk-btn {
  flex: none;
  white-space: nowrap;
}
@media (max-width: 340px) {
  .wb-scheme {
    flex: none;
    min-width: 56px;
    height: 32px;
    padding: 0 10px;
    font-variant-numeric: tabular-nums;
  }

  .wb-scheme-on {
    border-color: var(--ac-success, #1b7046);
    background: var(--ac-success-bg, #e3f2e9);
    color: var(--ac-success, #1b7046);
  }

  .wb-bar > input {
    flex-basis: 100%;
  }
  .wb-history-main em {
    display: none;
  }
  .wb-saved-main em {
    display: none;
  }
  .wb-saved-actions {
    flex-direction: column;
  }
}
</style>
