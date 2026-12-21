import type { WebToolkitSettings } from 'chromabridge-shared';

const UA_MAIN_ID = 'cmp-tk-ua-main';
const UA_RELAY_ID = 'cmp-tk-ua-relay';
const UA_MAIN_FILE = 'content-scripts/toolkit-ua-main.js';
const UA_RELAY_FILE = 'content-scripts/toolkit-ua-relay.js';

export interface UaStatus {
  enabled: boolean;
  groupCount: number;
  patchNavigator: boolean;
  registered: number;
  /** A network request-header User-Agent is present and wins over this section. */
  blockedByNetwork: boolean;
  /** Set when the last registration attempt failed; the scripts may be missing. */
  registrationError?: string;
  note: string;
}

/** Last content-script registration failure, surfaced in the status. */
let lastRegistrationError = '';

function activeProfile(settings: WebToolkitSettings) {
  if (!settings.network.enabled || settings.core.pauseAll) return undefined;
  return settings.network.profiles.find(
    (profile) => profile.id === settings.network.activeProfileId && profile.enabled,
  );
}

function networkUaHeader(settings: WebToolkitSettings) {
  const profile = activeProfile(settings);
  return profile?.request.find((op) => op.enabled && op.name.trim().toLowerCase() === 'user-agent');
}

function hasNetworkUaHeader(settings: WebToolkitSettings): boolean {
  return !!networkUaHeader(settings);
}

function desiredUaRegistrations(): chrome.scripting.RegisteredContentScript[] {
  return [
    {
      id: UA_MAIN_ID,
      js: [UA_MAIN_FILE],
      matches: ['<all_urls>'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true,
      persistAcrossSessions: true,
    },
    {
      id: UA_RELAY_ID,
      js: [UA_RELAY_FILE],
      matches: ['<all_urls>'],
      runAt: 'document_start',
      allFrames: true,
      persistAcrossSessions: true,
    },
  ];
}

function sameRegistration(
  left: chrome.scripting.RegisteredContentScript,
  right: chrome.scripting.RegisteredContentScript,
): boolean {
  const list = (value?: string[]) => JSON.stringify(value ?? []);
  return (
    left.id === right.id &&
    list(left.js) === list(right.js) &&
    list(left.matches) === list(right.matches) &&
    list(left.excludeMatches) === list(right.excludeMatches) &&
    left.runAt === right.runAt &&
    left.world === right.world &&
    left.allFrames === right.allFrames &&
    left.persistAcrossSessions === right.persistAcrossSessions
  );
}

export async function getUaStatus(settings: WebToolkitSettings): Promise<UaStatus> {
  let registered = 0;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [UA_MAIN_ID, UA_RELAY_ID],
    });
    registered = existing.length;
  } catch {
    registered = 0;
  }
  const op = networkUaHeader(settings);
  const blockedByNetwork = !!op;
  const patchNavigator = settings.ua.patchNavigator !== false;
  const limits = '（受排除项 / localhost / 资源类型 / URL 过滤限制）';
  let note = '';
  if (op) {
    if (op.operation === 'remove') {
      note = `网络配置会移除命中请求的 User-Agent 请求头${limits}；命中页面不应用本区域 UA，navigator 保持原生。`;
    } else if (patchNavigator) {
      note = `网络 UA 请求头在命中站点优先${limits}；navigator 同步使用该值，${
        settings.ua.enabled ? '范围外继续使用本区域 UA。' : '范围外使用原生 UA（本区域未启用）。'
      }`;
    } else {
      note = `网络 UA 请求头在命中站点优先${limits}；未开启 navigator 覆盖，navigator 保持原生。`;
    }
  } else if (settings.ua.enabled) {
    note = '请求头对后续请求生效；navigator 覆盖在页面加载后生效，首个内联脚本可能仍读到原生值。';
  }
  return {
    enabled: settings.ua.enabled && !settings.core.pauseAll,
    groupCount: settings.ua.groups.filter((group) => group.enabled && group.targets.length).length,
    patchNavigator: settings.ua.patchNavigator,
    registered,
    blockedByNetwork,
    registrationError: lastRegistrationError || undefined,
    note: [note, lastRegistrationError ? `UA 脚本注册失败：${lastRegistrationError}` : '']
      .filter(Boolean)
      .join(' '),
  };
}

export async function applyUaScripts(settings: WebToolkitSettings): Promise<UaStatus> {
  // Keep the scripts registered even when a network UA header exists; the relay
  // chooses the effective UA per host so the navigator matches the wire.
  const wanted = (settings.ua.enabled || hasNetworkUaHeader(settings)) && !settings.core.pauseAll;
  const desired = wanted ? desiredUaRegistrations() : [];
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [UA_MAIN_ID, UA_RELAY_ID],
    });
    // Re-registering unchanged scripts would briefly unregister them and can
    // race a page load; skip when the desired set is already in place.
    const unchanged =
      existing.length === desired.length &&
      desired.every((item) => existing.some((old) => sameRegistration(old, item)));
    if (!unchanged) {
      if (existing.length) {
        await chrome.scripting.unregisterContentScripts({
          ids: existing.map((script) => script.id),
        });
      }
      if (desired.length) await chrome.scripting.registerContentScripts(desired);
    }
    lastRegistrationError = '';
  } catch (error: any) {
    lastRegistrationError = String(error?.message || error);
    console.warn('[Toolkit] UA script registration:', error?.message || error);
  }
  return getUaStatus(settings);
}
