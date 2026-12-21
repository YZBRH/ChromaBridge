import {
  applyDocumentLocale,
  onUiLocaleChanged,
  setStoredUiLocale,
  translate,
  type MessageParams,
  type UiLocale,
} from '@/common/i18n';
import { preloadUiLocale } from '../shared/composables/useUiLocale';
import { localizeToolkitMessage } from '@/entrypoints/sidepanel/components/toolkit/toolkit-message-rules';
import { safeTopLevelMime } from './safe-mime';

interface RenderPayload {
  url?: string;
  status?: number;
  statusText?: string;
  contentType?: string;
  body?: string;
  rawBase64?: string;
  binary?: boolean;
  size?: number;
  elapsedMs?: number;
  headers?: Record<string, string>;
  warnings?: string[];
  truncated?: boolean;
}

const KEY = 'cmp.wb.render';

let locale: UiLocale = 'zh-CN';
let renderActiveView: (() => void) | null = null;
let currentPayload: RenderPayload = {};

const STATIC_TEXT_KEYS: ReadonlyArray<[string, string]> = [
  ['copy', 'pages.responseViewer.copy'],
  ['headers', 'pages.responseViewer.headers'],
  ['source', 'pages.responseViewer.source'],
  ['rendered', 'pages.responseViewer.rendered'],
  ['open', 'pages.responseViewer.openNewTab'],
];

function t(key: string, params?: MessageParams): string {
  return translate(locale, key, params);
}

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function applyStaticTexts(langButton: HTMLButtonElement): void {
  document.title = t('pages.responseViewer.title');
  for (const [id, key] of STATIC_TEXT_KEYS) {
    const button = document.getElementById(id);
    if (button) button.textContent = t(key);
  }

  const currentLabel = locale === 'en' ? t('common.languageEnglish') : t('common.languageChinese');
  const nextLabel = locale === 'en' ? t('common.languageChinese') : t('common.languageEnglish');
  const ariaLabel = t('common.switchLanguageTo', { language: nextLabel });
  langButton.textContent = currentLabel;
  langButton.title = ariaLabel;
  langButton.setAttribute('aria-label', ariaLabel);
}

function renderBadges(payload: RenderPayload): void {
  const badges = el('badges');
  badges.replaceChildren();
  if (payload.status) {
    const status = document.createElement('span');
    status.className = `chip status${payload.status >= 400 ? ' bad' : ''}`;
    status.textContent = `${payload.status} ${payload.statusText || ''}`.trim();
    badges.appendChild(status);
  }
  const addChip = (text: string, className = '') => {
    if (!text) return;
    const chip = document.createElement('span');
    chip.className = `chip ${className}`.trim();
    chip.textContent = text;
    badges.appendChild(chip);
  };
  addChip(formatBytes(payload.size));
  addChip(payload.elapsedMs ? `${payload.elapsedMs}ms` : '');
  addChip(String(payload.contentType ?? '').split(';')[0]);
  if (payload.truncated) addChip(t('pages.responseViewer.truncatedChip'), 'warn');
}

function renderWarnings(payload: RenderPayload): void {
  const warnbar = el('warnbar');
  const warnings = Array.isArray(payload.warnings) ? payload.warnings.filter(Boolean) : [];
  if (!warnings.length) {
    warnbar.classList.add('hidden');
    warnbar.textContent = '';
    return;
  }
  warnbar.classList.remove('hidden');
  warnbar.textContent = warnings.map((warning) => localizeToolkitMessage(warning, t)).join(' ');
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function hexPreview(bytes: Uint8Array, limit = 64 * 1024): string {
  const slice = bytes.subarray(0, limit);
  const lines: string[] = [];
  for (let offset = 0; offset < slice.length; offset += 16) {
    const chunk = slice.subarray(offset, offset + 16);
    const hex = [...chunk].map((value) => value.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...chunk]
      .map((value) => (value >= 32 && value < 127 ? String.fromCharCode(value) : '.'))
      .join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return `${lines.join('\n')}${bytes.length > limit ? `\n${t('pages.responseViewer.hexTruncated')}` : ''}`;
}

function formatBytes(size?: number): string {
  if (!size) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function injectBase(html: string, url: string): string {
  if (!url) return html;
  const base = `<base href="${url.replace(/"/g, '&quot;')}">`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head([^>]*)>/i, `<head$1>${base}`);
  return `${base}${html}`;
}

async function load(): Promise<void> {
  const stored = await chrome.storage.session.get(KEY);
  const payload = (stored?.[KEY] || {}) as RenderPayload;
  const body = String(payload.body ?? '');
  const contentType = String(payload.contentType ?? '');
  const isHtml =
    /text\/html|application\/xhtml/i.test(contentType) || /^\s*<!doctype html/i.test(body);
  const isJson = /json/i.test(contentType) || /^\s*[[{]/.test(body);
  const bytes = payload.rawBase64 ? base64ToBytes(payload.rawBase64) : null;
  // rawBase64 is always present now, so it cannot decide hex vs text: the
  // background's binary classification is authoritative.
  const binary = payload.binary === true;

  el('url').textContent = payload.url || '';
  el('url').title = payload.url || '';
  currentPayload = payload;
  renderBadges(payload);
  renderWarnings(payload);

  const main = el('main');
  const sourceBtn = el<HTMLButtonElement>('source');
  const renderedBtn = el<HTMLButtonElement>('rendered');
  const copyBtn = el<HTMLButtonElement>('copy');
  const headersBtn = el<HTMLButtonElement>('headers');
  const openBtn = el<HTMLButtonElement>('open');

  const showSource = () => {
    renderActiveView = showSource;
    main.replaceChildren();
    const pre = document.createElement('pre');
    if (binary && bytes) {
      pre.textContent = hexPreview(bytes);
    } else {
      pre.textContent = body;
    }
    main.appendChild(pre);
  };

  const showRendered = () => {
    renderActiveView = showRendered;
    main.replaceChildren();
    if (isHtml) {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
      frame.srcdoc = injectBase(body, payload.url || '');
      main.appendChild(frame);
      return;
    }
    if (isJson) {
      const pre = document.createElement('pre');
      pre.textContent = prettyJson(body);
      main.appendChild(pre);
      return;
    }
    showSource();
  };

  const showHeaders = () => {
    renderActiveView = showHeaders;
    main.replaceChildren();
    const pre = document.createElement('pre');
    const entries = Object.entries(payload.headers || {});
    const note = entries.some(([name]) => /^set-cookie$/i.test(name))
      ? ''
      : `\n\n${t('pages.responseViewer.setCookieNote')}`;
    pre.textContent = entries.length
      ? `${entries.map(([name, value]) => `${name}: ${value}`).join('\n')}${note}`
      : `${t('pages.responseViewer.noHeaders')}${note}`;
    main.appendChild(pre);
  };

  const showEmpty = () => {
    renderActiveView = showEmpty;
    main.replaceChildren();
    const empty = document.createElement('div');
    empty.className = 'notice';
    empty.textContent = payload.status
      ? t('pages.responseViewer.emptyBody')
      : t('pages.responseViewer.nothingToDisplay');
    main.appendChild(empty);
  };

  if (!body && !(binary && bytes?.length)) {
    showEmpty();
  } else if (!binary && isHtml) {
    showRendered();
  } else if (!binary && isJson) {
    showRendered();
  } else {
    showSource();
  }

  sourceBtn.classList.toggle('hidden', binary || (!isHtml && !isJson));
  renderedBtn.classList.toggle('hidden', binary || (!isHtml && !isJson));

  headersBtn.addEventListener('click', showHeaders);
  sourceBtn.addEventListener('click', showSource);
  renderedBtn.addEventListener('click', showRendered);
  copyBtn.addEventListener('click', () => {
    const text = binary && bytes ? hexPreview(bytes) : body;
    void navigator.clipboard.writeText(text).then(
      () => (copyBtn.textContent = t('pages.responseViewer.copied')),
      () => (copyBtn.textContent = t('pages.responseViewer.copyFailed')),
    );
    setTimeout(() => (copyBtn.textContent = t('pages.responseViewer.copy')), 1500);
  });
  openBtn.addEventListener('click', () => {
    // Never use the response's Content-Type for a top-level navigation: a
    // blob: URL inherits this extension's origin, so text/html would execute
    // untrusted script with access to extension APIs.
    const mime = safeTopLevelMime(binary);
    const blob = bytes
      ? new Blob([bytes as BlobPart], { type: mime })
      : new Blob([body], { type: mime });
    const url = URL.createObjectURL(blob);
    void chrome.tabs.create({ url });
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  });
}

async function init(): Promise<void> {
  locale = await preloadUiLocale();
  const langButton = el<HTMLButtonElement>('lang');
  applyStaticTexts(langButton);

  const refreshLocaleChrome = (): void => {
    applyStaticTexts(langButton);
    renderBadges(currentPayload);
    renderWarnings(currentPayload);
    renderActiveView?.();
  };

  langButton.addEventListener('click', () => {
    locale = locale === 'zh-CN' ? 'en' : 'zh-CN';
    applyDocumentLocale(locale);
    void setStoredUiLocale(locale);
    refreshLocaleChrome();
  });

  onUiLocaleChanged((next) => {
    if (next === locale) return;
    locale = next;
    applyDocumentLocale(locale);
    refreshLocaleChrome();
  });

  await load();
}

void init();
