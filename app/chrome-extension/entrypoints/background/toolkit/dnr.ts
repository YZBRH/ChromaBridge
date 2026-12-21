import type { WebToolkitSettings } from 'chromabridge-shared';
import {
  buildProfileDnrRules,
  buildUaDnrRules,
  NETWORK_RULE_ID_BASE,
  TOOLKIT_RULE_ID_END,
  UA_RULE_ID_BASE,
} from '@/common/toolkit/network-rules';

export interface DnrStatus {
  paused: boolean;
  networkEnabled: boolean;
  uaEnabled: boolean;
  activeProfileId: string | null;
  activeProfileName: string;
  networkRules: number;
  uaRules: number;
  errors: string[];
}

let status: DnrStatus = {
  paused: false,
  networkEnabled: false,
  uaEnabled: false,
  activeProfileId: null,
  activeProfileName: '',
  networkRules: 0,
  uaRules: 0,
  errors: [],
};

export function getDnrStatus(): DnrStatus {
  return status;
}

/**
 * Reconcile the toolkit's dynamic rule ranges. Always clears the whole reserved
 * range first so rules orphaned by a service-worker restart are removed.
 */
export async function applyDnrRules(settings: WebToolkitSettings): Promise<DnrStatus> {
  const paused = settings.core.pauseAll;
  const activeProfile =
    settings.network.enabled && !paused
      ? settings.network.profiles.find((profile) => profile.id === settings.network.activeProfileId)
      : undefined;
  const networkRules = activeProfile
    ? buildProfileDnrRules(activeProfile, NETWORK_RULE_ID_BASE, { groups: settings.ua.groups })
    : [];
  const uaRules =
    settings.ua.enabled && !paused
      ? buildUaDnrRules(settings.ua, new Set<string>(), UA_RULE_ID_BASE)
      : [];
  const addRules = [...networkRules, ...uaRules];
  const errors: string[] = [];

  let existing: chrome.declarativeNetRequest.Rule[] = [];
  try {
    existing = await chrome.declarativeNetRequest.getDynamicRules();
  } catch (error: any) {
    errors.push(`读取动态规则失败：${error?.message || error}`);
  }
  const removeRuleIds = existing
    .filter((rule) => rule.id >= NETWORK_RULE_ID_BASE && rule.id < TOOLKIT_RULE_ID_END)
    .map((rule) => rule.id);

  let applied = 0;
  let appliedNetwork = 0;
  if (removeRuleIds.length || addRules.length) {
    if (addRules.length) {
      try {
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
        applied = addRules.length;
        appliedNetwork = networkRules.length;
      } catch {
        // One invalid rule rejects the whole batch; apply individually instead.
        // Header ops are split into one rule each so a single rejected op
        // (e.g. append on a custom header) does not disable the valid edits.
        if (removeRuleIds.length) {
          await chrome.declarativeNetRequest
            .updateDynamicRules({ removeRuleIds })
            .catch(() => undefined);
        }
        const fallbackRules = activeProfile
          ? [
              ...buildProfileDnrRules(activeProfile, NETWORK_RULE_ID_BASE, {
                splitHeaders: true,
                groups: settings.ua.groups,
              }),
              ...uaRules,
            ]
          : addRules;
        for (const rule of fallbackRules) {
          try {
            await chrome.declarativeNetRequest.updateDynamicRules({ addRules: [rule] });
            applied += 1;
            if (rule.id < UA_RULE_ID_BASE) appliedNetwork += 1;
          } catch (error: any) {
            const headers = [
              ...(rule.action.requestHeaders || []),
              ...(rule.action.responseHeaders || []),
            ];
            const label = headers.length
              ? `请求头 ${headers.map((h) => `${h.header}(${h.operation})`).join(', ')}`
              : rule.action.redirect?.regexSubstitution
                ? `重定向 ${rule.condition?.regexFilter || ''}`
                : `规则 ${rule.id}`;
            errors.push(`${label} 被拒绝：${error?.message || error}`);
          }
        }
      }
    } else {
      await chrome.declarativeNetRequest
        .updateDynamicRules({ removeRuleIds })
        .catch((error: any) => errors.push(`清理规则失败：${error?.message || error}`));
    }
  }

  status = {
    paused,
    // "enabled" must mean rules actually landed on the wire, not just that a
    // profile is selected: a disabled profile or an all-invalid rule set
    // applies nothing and must not be reported as active.
    networkEnabled: !!activeProfile && activeProfile.enabled && appliedNetwork > 0,
    uaEnabled: !!settings.ua.enabled && !paused,
    activeProfileId: activeProfile?.id ?? null,
    activeProfileName: activeProfile?.name ?? '',
    networkRules: appliedNetwork,
    uaRules: uaRules.length,
    errors,
  };
  return status;
}
