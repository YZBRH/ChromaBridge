import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import {
  defaultWebToolkitSettings,
  hostMatchesTargets,
  makeNetworkProfile,
  makeProxyProfile,
  makeProxyRule,
  makeUaGroup,
  normalizeToolkitHost,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import { TOOL_NAMES } from 'chromabridge-shared';
import { getToolkitSettings, loadToolkitSettings } from '@/entrypoints/background/toolkit/settings';
import {
  saveToolkitSettings,
  scheduleToolkitApply,
  type ToolkitStatus,
} from '@/entrypoints/background/toolkit';
import { getDnrStatus } from '@/entrypoints/background/toolkit/dnr';
import { proxyStatus, testProxy } from '@/entrypoints/background/toolkit/proxy';
import { webrtcStatus } from '@/entrypoints/background/toolkit/webrtc';
import { clearTechSnapshot, getTechSnapshot, scanTab } from '@/entrypoints/background/toolkit/tech';

function json(payload: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: true, ...payload }) }],
    isError: false,
  };
}

function projectTechDetections(
  detections: Array<Record<string, unknown>>,
  detail: 'summary' | 'full',
): Array<Record<string, unknown>> {
  if (detail === 'full') return detections;
  return detections.map((item) => {
    const projected: Record<string, unknown> = {
      name: item.name,
      confidence: item.confidence,
      categories: item.categories || [],
    };
    if (item.version !== undefined) projected.version = item.version;
    return projected;
  });
}

/** Snapshot metadata without the detections array (returned once at top level). */
function snapshotMetaWithoutDetections(snapshot: any): Record<string, unknown> | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const { detections: _detections, ...meta } = snapshot;
  return meta;
}

/** Ensure a catch-all default rule exists (legacy defaultAction/mode aliases). */
function ensureProxyDefaultRule(
  proxy: WebToolkitSettings['proxy'],
  action: 'direct' | 'proxy',
): void {
  const existing = proxy.rules.find((rule) => rule.targets.includes('*'));
  if (existing) {
    existing.enabled = true;
    existing.action = action;
    if (action === 'proxy' && !existing.profileId) existing.profileId = proxy.activeProfileId;
    return;
  }
  proxy.rules.push(
    makeProxyRule({
      name: '默认',
      targets: ['*'],
      action,
      profileId: action === 'proxy' ? proxy.activeProfileId : null,
    }),
  );
}

async function activeTabId(tabId?: number): Promise<number | null> {
  if (typeof tabId === 'number' && Number.isInteger(tabId)) return tabId;
  const [tab] = await chrome.tabs
    .query({ active: true, currentWindow: true })
    .catch(() => [] as chrome.tabs.Tab[]);
  return typeof tab?.id === 'number' ? tab.id : null;
}

async function activeTabHost(): Promise<string> {
  const tabId = await activeTabId();
  if (tabId === null) return '';
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  try {
    return tab?.url ? new URL(tab.url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

async function mutateSettings(
  mutator: (settings: WebToolkitSettings) => void,
): Promise<{ settings: WebToolkitSettings; status: ToolkitStatus }> {
  const settings = await loadToolkitSettings();
  mutator(settings);
  const status = await saveToolkitSettings(settings);
  return { settings: getToolkitSettings(), status };
}

class HttpRulesTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.HTTP_RULES as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || '');
    if (!['list', 'upsert', 'delete', 'activate', 'set_enabled', 'clear'].includes(action)) {
      return createErrorResponse(
        'action must be one of: list, upsert, delete, activate, set_enabled, clear',
      );
    }
    try {
      if (action === 'list') {
        const settings = await loadToolkitSettings();
        return json({
          enabled: settings.network.enabled,
          activeProfileId: settings.network.activeProfileId,
          profiles: settings.network.profiles,
          status: getDnrStatus(),
          loopbackExcluded: !settings.network.profiles.some((profile) => profile.includeLocalhost),
        });
      }
      if (action === 'upsert') {
        const payload = args?.profile && typeof args.profile === 'object' ? args.profile : null;
        if (!payload) return createErrorResponse('profile is required for upsert');
        const { settings, status } = await mutateSettings((draft) => {
          const existing = payload.id
            ? draft.network.profiles.find((profile) => profile.id === payload.id)
            : undefined;
          if (existing) {
            Object.assign(
              existing,
              makeNetworkProfile({ ...existing, ...payload, id: existing.id }),
            );
          } else {
            const next = makeNetworkProfile(payload);
            draft.network.profiles.push(next);
            draft.network.activeProfileId = next.id;
          }
        });
        return json({
          profileId: settings.network.activeProfileId,
          profiles: settings.network.profiles,
          status,
        });
      }
      if (action === 'delete') {
        const profileId = String(args?.profileId || '');
        const { settings, status } = await mutateSettings((draft) => {
          draft.network.profiles = draft.network.profiles.filter(
            (profile) => profile.id !== profileId,
          );
          if (draft.network.activeProfileId === profileId) {
            draft.network.activeProfileId = draft.network.profiles[0]?.id ?? null;
          }
        });
        return json({ profiles: settings.network.profiles, status });
      }
      if (action === 'activate') {
        const profileId = String(args?.profileId || '');
        const { settings, status } = await mutateSettings((draft) => {
          if (draft.network.profiles.some((profile) => profile.id === profileId)) {
            draft.network.activeProfileId = profileId;
          }
        });
        return json({
          activeProfileId: settings.network.activeProfileId,
          profiles: settings.network.profiles,
          status,
        });
      }
      if (action === 'set_enabled') {
        const { settings, status } = await mutateSettings((draft) => {
          draft.network.enabled = args?.enabled === true;
        });
        return json({ enabled: settings.network.enabled, status });
      }
      const { settings, status } = await mutateSettings((draft) => {
        draft.network = defaultWebToolkitSettings().network;
      });
      return json({ profiles: settings.network.profiles, status });
    } catch (error: any) {
      return createErrorResponse(`HTTP rules failed: ${error?.message || error}`);
    }
  }
}

class UserAgentTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.USER_AGENT as any;

  private async presets(): Promise<Array<Record<string, unknown>>> {
    const response = await fetch(chrome.runtime.getURL('toolkit/ua/catalog.json'));
    const list = await response.json();
    return Array.isArray(list) ? list : [];
  }

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || '');
    if (!['get', 'set', 'clear', 'list_presets'].includes(action)) {
      return createErrorResponse('action must be one of: get, set, clear, list_presets');
    }
    try {
      if (action === 'list_presets') {
        const query = String(args?.query || '').toLowerCase();
        const platform = String(args?.platform || '').toLowerCase();
        const limit = Math.min(200, Math.max(1, Number(args?.limit) || 50));
        const offset = Math.max(0, Number(args?.offset) || 0);
        const all = await this.presets();
        const filtered = all.filter((preset) => {
          const label = String(preset.label || '').toLowerCase();
          const ua = String(preset.ua || '').toLowerCase();
          const presetPlatform = String(preset.platform || '').toLowerCase();
          if (platform && presetPlatform !== platform) return false;
          return !query || label.includes(query) || ua.includes(query);
        });
        return json({
          total: filtered.length,
          presets: filtered.slice(offset, offset + limit),
        });
      }
      if (action === 'get') {
        const settings = await loadToolkitSettings();
        const host = String(args?.host || (await activeTabHost())).toLowerCase();
        const group = settings.ua.groups.find(
          (item) => item.enabled && item.ua && hostMatchesTargets(host, item.targets),
        );
        const effectiveUa = (group?.ua || settings.ua.globalUa) as string;
        return json({
          enabled: settings.ua.enabled,
          globalUa: settings.ua.globalUa,
          groups: settings.ua.groups,
          host,
          matchedGroup: group ? { id: group.id, name: group.name } : null,
          effectiveUa,
          patchNavigator: settings.ua.patchNavigator,
          reloadRequired: true,
        });
      }
      if (action === 'clear') {
        const scope = args?.scope === 'site' ? 'site' : 'global';
        const host = normalizeToolkitHost(
          String(args?.host || (await activeTabHost())).toLowerCase(),
        );
        const groupId = String(args?.groupId || '');
        const { settings } = await mutateSettings((draft) => {
          if (scope === 'site' && groupId) {
            draft.ua.groups = draft.ua.groups.filter((item) => item.id !== groupId);
          } else if (scope === 'site' && host) {
            draft.ua.groups = draft.ua.groups
              .map((item) => ({
                ...item,
                targets: item.targets.filter((target) => target !== host),
              }))
              .filter((item) => item.targets.length > 0);
          } else {
            draft.ua.enabled = false;
            draft.ua.groups = [];
          }
        });
        return json({
          enabled: settings.ua.enabled,
          groups: settings.ua.groups,
          reloadRequired: true,
        });
      }
      const scope = args?.scope === 'site' ? 'site' : 'global';
      const host = normalizeToolkitHost(
        String(args?.host || (await activeTabHost())).toLowerCase(),
      );
      let ua = typeof args?.ua === 'string' ? args.ua.trim().slice(0, 1024) : '';
      if (!ua && args?.presetId) {
        const preset = (await this.presets()).find((item) => item.id === args.presetId);
        ua = String(preset?.ua || '');
      }
      if (!ua) return createErrorResponse('ua or a valid presetId is required');
      if (scope === 'site' && !host)
        return createErrorResponse('host is required for scope="site"');
      const { settings } = await mutateSettings((draft) => {
        draft.ua.enabled = true;
        if (typeof args?.patchNavigator === 'boolean')
          draft.ua.patchNavigator = args.patchNavigator;
        if (scope === 'site') {
          draft.ua.groups = draft.ua.groups
            .map((item) => ({
              ...item,
              targets: item.targets.filter((target) => target !== host),
            }))
            .filter((item) => item.targets.length > 0);
          draft.ua.groups.unshift(
            makeUaGroup({
              name: String(args?.groupName || host).slice(0, 80),
              targets: [host],
              ua,
            }),
          );
        } else {
          draft.ua.globalUa = ua;
        }
      });
      return json({
        enabled: settings.ua.enabled,
        globalUa: settings.ua.globalUa,
        groups: settings.ua.groups,
        host,
        ua,
        patchNavigator: settings.ua.patchNavigator,
        reloadRequired: true,
      });
    } catch (error: any) {
      return createErrorResponse(`User-Agent failed: ${error?.message || error}`);
    }
  }
}

class DetectTechTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.DETECT_TECH as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || '');
    if (!['get', 'detect', 'settings_get', 'settings_set', 'clear'].includes(action)) {
      return createErrorResponse(
        'action must be one of: get, detect, settings_get, settings_set, clear',
      );
    }
    try {
      if (action === 'settings_get') {
        const settings = await loadToolkitSettings();
        return json({ tech: settings.tech });
      }
      if (action === 'settings_set') {
        const { settings, status } = await mutateSettings((draft) => {
          if (typeof args?.enabled === 'boolean') draft.tech.enabled = args.enabled;
          if (Array.isArray(args?.disabledHosts)) {
            draft.tech.disabledHosts = args.disabledHosts.map(String).slice(0, 200);
          }
        });
        return json({ tech: settings.tech, status: status.tech });
      }
      const tabId = await activeTabId(args?.tabId);
      if (tabId === null) return createErrorResponse('No active tab');
      const detail = args?.detail === 'full' ? 'full' : 'summary';
      if (action === 'clear') {
        // Snapshots are document-scoped (`tk-tech:<tabId>:<documentId>`), so
        // removing only the bare tab key is a no-op. Let the toolkit module
        // clear every snapshot/header key for the tab.
        await clearTechSnapshot(tabId);
        return json({ tabId, cleared: true });
      }
      if (action === 'detect') {
        const settings = await loadToolkitSettings();
        const result = await scanTab(tabId, settings, true);
        if (!result.started) return createErrorResponse(result.reason || 'Scan not started');
        let snapshot = null;
        for (let i = 0; i < 24; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          const current = await getTechSnapshot(tabId);
          if (current && current.time >= Date.now() - 15_000) {
            snapshot = current;
            break;
          }
        }
        const detections = projectTechDetections(
          (snapshot?.detections ?? []) as unknown as Array<Record<string, unknown>>,
          detail,
        );
        return json({
          tabId,
          url: snapshot?.url ?? null,
          time: snapshot?.time ?? null,
          snapshot: snapshotMetaWithoutDetections(snapshot),
          detections,
          detail,
          pending: !snapshot,
          via: result.via,
        });
      }
      const snapshot = await getTechSnapshot(tabId);
      const detections = projectTechDetections(
        (snapshot?.detections ?? []) as unknown as Array<Record<string, unknown>>,
        detail,
      );
      return json({
        tabId,
        url: snapshot?.url ?? null,
        time: snapshot?.time ?? null,
        snapshot: snapshotMetaWithoutDetections(snapshot),
        detections,
        detail,
      });
    } catch (error: any) {
      return createErrorResponse(`Tech detection failed: ${error?.message || error}`);
    }
  }
}

class ProxyTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PROXY as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || '');
    if (!['status', 'set', 'clear', 'test'].includes(action)) {
      return createErrorResponse('action must be one of: status, set, clear, test');
    }
    try {
      if (action === 'status') {
        const settings = await loadToolkitSettings();
        const payload: Record<string, unknown> = {
          status: await proxyStatus(),
          enabled: settings.proxy.enabled,
          activeProfileId: settings.proxy.activeProfileId,
          activePoolId: settings.proxy.activePoolId,
          counts: {
            profiles: settings.proxy.profiles.length,
            rules: settings.proxy.rules.length,
            chains: settings.proxy.chains.length,
            pools: settings.proxy.pools.length,
          },
          bridgeProtected: true,
        };
        if (args?.includeSettings === true) {
          payload.settings = {
            enabled: settings.proxy.enabled,
            activeProfileId: settings.proxy.activeProfileId,
            profiles: settings.proxy.profiles,
            rules: settings.proxy.rules,
            chains: settings.proxy.chains,
            activePoolId: settings.proxy.activePoolId,
            pools: settings.proxy.pools,
            bridgeProtected: true,
          };
        }
        return json(payload);
      }
      if (action === 'test') {
        const settings = await loadToolkitSettings();
        return json({ result: await testProxy(settings) });
      }
      if (action === 'clear') {
        const { settings } = await mutateSettings((draft) => {
          draft.proxy.enabled = false;
        });
        const status = await scheduleToolkitApply();
        return json({
          status,
          proxy: {
            enabled: settings.proxy.enabled,
            ruleCount: settings.proxy.rules.length,
          },
        });
      }
      const { settings } = await mutateSettings((draft) => {
        draft.proxy.enabled = args?.enabled !== false;
        // Legacy aliases kept for older MCP clients: defaultAction/mode now map
        // to a catch-all rule instead of a separate setting.
        let fallbackAction: 'direct' | 'proxy' | null = null;
        if (args?.defaultAction === 'direct' || args?.defaultAction === 'proxy') {
          fallbackAction = args.defaultAction;
        }
        const legacyMode = String(args?.mode || '');
        if (legacyMode === 'direct') fallbackAction = 'direct';
        if (legacyMode === 'fixed') fallbackAction = 'proxy';
        if (legacyMode === 'system' || legacyMode === 'pac') draft.proxy.enabled = false;
        if (args?.profile && typeof args.profile === 'object') {
          const existing = args.profile.id
            ? draft.proxy.profiles.find((profile) => profile.id === args.profile.id)
            : undefined;
          if (existing) {
            Object.assign(
              existing,
              makeProxyProfile({ ...existing, ...args.profile, id: existing.id }),
            );
          } else {
            const next = makeProxyProfile(args.profile);
            draft.proxy.profiles.push(next);
            draft.proxy.activeProfileId = next.id;
          }
        } else if (args?.profileId) {
          draft.proxy.activeProfileId = String(args.profileId);
        }
        if (Array.isArray(args?.rules)) {
          draft.proxy.rules = args.rules
            .slice(0, 100)
            .map((rule: Record<string, unknown>) => makeProxyRule(rule));
        } else if (legacyMode === 'patterns') {
          draft.proxy.rules = [];
          if (Array.isArray(args?.exclude) && args.exclude.length) {
            draft.proxy.rules.push(
              makeProxyRule({ name: '直连列表', targets: args.exclude, action: 'direct' }),
            );
          }
          if (Array.isArray(args?.include) && args.include.length) {
            draft.proxy.rules.push(
              makeProxyRule({
                name: '代理列表',
                targets: args.include,
                action: 'proxy',
                profileId: draft.proxy.activeProfileId,
              }),
            );
          }
          fallbackAction = 'direct';
        }
        if (!Array.isArray(args?.rules) && fallbackAction) {
          ensureProxyDefaultRule(draft.proxy, fallbackAction);
        }
      });
      const status = await scheduleToolkitApply();
      return json({
        status,
        proxy: {
          enabled: settings.proxy.enabled,
          activeProfileId: settings.proxy.activeProfileId,
          ruleCount: settings.proxy.rules.length,
          bridgeProtected: true,
        },
      });
    } catch (error: any) {
      return createErrorResponse(`Proxy failed: ${error?.message || error}`);
    }
  }
}

class WebRtcTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.WEBRTC as any;

  async execute(args: any): Promise<ToolResult> {
    const action = String(args?.action || '');
    if (!['status', 'set'].includes(action)) {
      return createErrorResponse('action must be one of: status, set');
    }
    try {
      if (action === 'status') {
        const settings = await loadToolkitSettings();
        return json({
          status: await webrtcStatus(),
          settings: settings.webrtc,
        });
      }
      const { settings } = await mutateSettings((draft) => {
        if (typeof args?.enabled === 'boolean') draft.webrtc.enabled = args.enabled;
        if (args?.policy) draft.webrtc.policy = args.policy;
        if (typeof args?.blockSupport === 'boolean') {
          draft.webrtc.blockSupport = args.blockSupport;
        }
        if (typeof args?.blockEnumeration === 'boolean') {
          draft.webrtc.blockEnumeration = args.blockEnumeration;
        }
        if (typeof args?.blockAdditional === 'boolean') {
          draft.webrtc.blockAdditional = args.blockAdditional;
        }
      });
      const status = await scheduleToolkitApply();
      return json({ settings: settings.webrtc, status: status.webrtc, reloadRequired: true });
    } catch (error: any) {
      return createErrorResponse(`WebRTC failed: ${error?.message || error}`);
    }
  }
}

export const httpRulesTool = new HttpRulesTool();
export const userAgentTool = new UserAgentTool();
export const detectTechTool = new DetectTechTool();
export const proxyTool = new ProxyTool();
export const webrtcTool = new WebRtcTool();
