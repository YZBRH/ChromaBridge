/**
 * Per-profile browser instance identity.
 *
 * The id is a random UUID persisted in chrome.storage.local, so reinstalling or
 * opening another profile yields a distinct instance that the bridge can list
 * and route to.
 */
import type { BrowserInstanceInfo } from 'chromabridge-shared';
import { BROWSER_INSTANCE_LIMITS } from 'chromabridge-shared';
import { STORAGE_KEYS } from './constants';

function randomUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let cachedInstanceId: string | null = null;

/**
 * Identity/platform fields barely change, but instance reports fire on every
 * window/tab event. Cache them and invalidate through storage.onChanged so a
 * report costs one storage read instead of four.
 */
interface CachedInstanceMeta {
  instanceId: string;
  alias: string;
  os: string;
  arch: string;
  background: boolean;
}

const META_STORAGE_KEYS = [
  STORAGE_KEYS.BROWSER_INSTANCE_ID,
  STORAGE_KEYS.BROWSER_INSTANCE_ALIAS,
  STORAGE_KEYS.BROWSER_INSTANCE_BACKGROUND,
];

let cachedMeta: CachedInstanceMeta | null = null;
let metaPromise: Promise<CachedInstanceMeta> | null = null;

try {
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (META_STORAGE_KEYS.some((key) => key in changes)) cachedMeta = null;
  });
} catch {
  // Storage events are unavailable outside the extension runtime.
}

export async function getOrCreateInstanceId(): Promise<string> {
  return (await loadInstanceMeta()).instanceId;
}

/** True for the bridge-launched headless instance (no window to disturb). */
export async function isBackgroundInstance(): Promise<boolean> {
  return (await loadInstanceMeta()).background;
}

export async function getInstanceAlias(): Promise<string> {
  return (await loadInstanceMeta()).alias;
}

async function loadInstanceMeta(): Promise<CachedInstanceMeta> {
  if (cachedMeta) return cachedMeta;
  if (metaPromise) return metaPromise;
  metaPromise = (async () => {
    let stored: Record<string, unknown> = {};
    try {
      stored = await chrome.storage.local.get(META_STORAGE_KEYS);
    } catch {
      // storage unavailable; fall back to an in-memory id
    }

    let instanceId: string | null = null;
    const existingId = stored[STORAGE_KEYS.BROWSER_INSTANCE_ID];
    if (typeof existingId === 'string' && existingId.trim()) instanceId = existingId.trim();
    if (!instanceId) {
      instanceId = cachedInstanceId ?? randomUuid();
      cachedInstanceId = instanceId;
      try {
        await chrome.storage.local.set({ [STORAGE_KEYS.BROWSER_INSTANCE_ID]: instanceId });
      } catch {
        // best effort
      }
    }
    cachedInstanceId = instanceId;

    const rawAlias = stored[STORAGE_KEYS.BROWSER_INSTANCE_ALIAS];
    const alias =
      typeof rawAlias === 'string'
        ? rawAlias.slice(0, BROWSER_INSTANCE_LIMITS.MAX_ALIAS_LENGTH)
        : '';
    const platformInfo = await getPlatform();
    const meta: CachedInstanceMeta = {
      instanceId,
      alias,
      os: platformInfo.os,
      arch: platformInfo.arch,
      background: stored[STORAGE_KEYS.BROWSER_INSTANCE_BACKGROUND] === true,
    };
    cachedMeta = meta;
    return meta;
  })().finally(() => {
    metaPromise = null;
  });
  return metaPromise;
}

export async function setInstanceAlias(alias: string): Promise<string> {
  const normalized = alias.trim().slice(0, BROWSER_INSTANCE_LIMITS.MAX_ALIAS_LENGTH);
  await chrome.storage.local.set({ [STORAGE_KEYS.BROWSER_INSTANCE_ALIAS]: normalized });
  if (cachedMeta) cachedMeta = { ...cachedMeta, alias: normalized };
  return normalized;
}

function parseBrowserVersion(userAgent: string): string {
  const chrome = userAgent.match(/(?:Chrome|Chromium)\/([\d.]+)/);
  if (chrome) return chrome[1];
  const edge = userAgent.match(/Edg\/([\d.]+)/);
  return edge ? edge[1] : '';
}

function parseBrowserName(userAgent: string): string {
  if (/Edg\//.test(userAgent)) return 'Edge';
  if (/OPR\//.test(userAgent)) return 'Opera';
  if (/Chrome\//.test(userAgent)) return 'Chrome';
  return 'Chromium';
}

async function getPlatform(): Promise<{ os: string; arch: string }> {
  try {
    const info = await chrome.runtime.getPlatformInfo();
    return { os: info.os, arch: info.arch };
  } catch {
    return { os: '', arch: '' };
  }
}

export async function collectInstanceInfo(): Promise<BrowserInstanceInfo> {
  const [meta, windows, tabs, activeTabs, focusedWindow] = await Promise.all([
    loadInstanceMeta(),
    chrome.windows.getAll().catch(() => [] as chrome.windows.Window[]),
    chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]),
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .catch(() => [] as chrome.tabs.Tab[]),
    chrome.windows.getLastFocused().catch(() => null),
  ]);

  const focusedWindowId =
    focusedWindow && typeof focusedWindow.id === 'number' ? focusedWindow.id : null;
  const active = activeTabs[0];
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';

  return {
    instanceId: meta.instanceId,
    alias: meta.alias,
    extensionVersion: chrome.runtime.getManifest().version,
    browserName: parseBrowserName(userAgent),
    browserVersion: parseBrowserVersion(userAgent),
    userAgent,
    platform: typeof navigator !== 'undefined' ? navigator.platform : '',
    os: meta.os,
    arch: meta.arch,
    language: typeof navigator !== 'undefined' ? navigator.language : '',
    languages:
      typeof navigator !== 'undefined' && Array.isArray(navigator.languages)
        ? [...navigator.languages]
        : [],
    incognito: chrome.extension?.inIncognitoContext === true,
    background: meta.background,
    windowCount: windows.length,
    focusedWindowId,
    tabCount: tabs.length,
    activeTab: active
      ? {
          id: active.id ?? -1,
          title: active.title ?? '',
          url: active.url ?? '',
        }
      : null,
    reportedAt: Date.now(),
  };
}
