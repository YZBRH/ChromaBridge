/**
 * Browser instance identity shared by the extension and the bridge.
 *
 * Every Chrome profile that loads the extension gets a random UUID and an
 * optional user alias. The bridge keeps all authenticated instances connected
 * and routes tool calls by `instanceId` when one is supplied.
 */

export interface BrowserActiveTab {
  id: number;
  title: string;
  url: string;
}

export interface BrowserInstanceInfo {
  instanceId: string;
  alias: string;
  extensionVersion: string;
  browserName: string;
  browserVersion: string;
  userAgent: string;
  platform: string;
  os: string;
  arch: string;
  language: string;
  languages: string[];
  incognito: boolean;
  /** True for the silent headless instance launched by the bridge. */
  background: boolean;
  windowCount: number;
  focusedWindowId: number | null;
  tabCount: number;
  activeTab: BrowserActiveTab | null;
  reportedAt: number;
}

export interface BrowserInstanceSummary extends BrowserInstanceInfo {
  /** Newest authenticated instance; receives tool calls without `instanceId`. */
  active: boolean;
  connected: boolean;
  connectedAt: number;
  lastSeenAt: number;
}

export const BROWSER_INSTANCE_LIMITS = {
  MAX_ALIAS_LENGTH: 64,
} as const;

/** Accept any non-empty string id; the extension generates UUIDs. */
export function isBrowserInstanceId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}

export function normalizeBrowserInstanceInfo(input: any): BrowserInstanceInfo | null {
  if (!input || typeof input !== 'object' || !isBrowserInstanceId(input.instanceId)) return null;
  const str = (v: unknown, fallback = ''): string =>
    typeof v === 'string' ? v.slice(0, 2048) : fallback;
  const num = (v: unknown, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const activeTab =
    input.activeTab && typeof input.activeTab === 'object' && Number.isFinite(input.activeTab.id)
      ? {
          id: Number(input.activeTab.id),
          title: str(input.activeTab.title),
          url: str(input.activeTab.url),
        }
      : null;
  return {
    instanceId: String(input.instanceId),
    alias: str(input.alias).slice(0, BROWSER_INSTANCE_LIMITS.MAX_ALIAS_LENGTH),
    extensionVersion: str(input.extensionVersion),
    browserName: str(input.browserName, 'Chrome') || 'Chrome',
    browserVersion: str(input.browserVersion),
    userAgent: str(input.userAgent),
    platform: str(input.platform),
    os: str(input.os),
    arch: str(input.arch),
    language: str(input.language),
    languages: Array.isArray(input.languages)
      ? input.languages.filter((x: unknown) => typeof x === 'string').slice(0, 16)
      : [],
    incognito: input.incognito === true,
    background: input.background === true,
    windowCount: Math.max(0, Math.floor(num(input.windowCount))),
    focusedWindowId:
      input.focusedWindowId === null || input.focusedWindowId === undefined
        ? null
        : Math.floor(num(input.focusedWindowId)),
    tabCount: Math.max(0, Math.floor(num(input.tabCount))),
    activeTab,
    reportedAt: Math.floor(num(input.reportedAt, Date.now())),
  };
}
