import type { WebRtcPolicy, WebToolkitSettings } from 'chromabridge-shared';

const RTC_SCRIPTS = {
  support: {
    id: 'cmp-tk-rtc-support',
    file: 'content-scripts/toolkit-webrtc-support.js',
  },
  enumeration: {
    id: 'cmp-tk-rtc',
    file: 'content-scripts/toolkit-webrtc.js',
  },
  additional: {
    id: 'cmp-tk-rtc-additional',
    file: 'content-scripts/toolkit-webrtc-additional.js',
  },
} as const;

export interface WebRtcStatus {
  available: boolean;
  levelOfControl: string;
  policy: string;
  enabled: boolean;
  blockSupport: boolean;
  blockEnumeration: boolean;
  blockAdditional: boolean;
}

function policyValue(settings: WebToolkitSettings): WebRtcPolicy {
  return settings.webrtc.enabled && !settings.core.pauseAll ? settings.webrtc.policy : 'default';
}

export async function webrtcStatus(): Promise<WebRtcStatus> {
  const setting = chrome.privacy?.network?.webRTCIPHandlingPolicy;
  if (!setting) {
    return {
      available: false,
      levelOfControl: 'unavailable',
      policy: 'default',
      enabled: false,
      blockSupport: false,
      blockEnumeration: false,
      blockAdditional: false,
    };
  }
  try {
    const value = await setting.get({});
    return {
      available: true,
      levelOfControl: value.levelOfControl,
      policy: String(value.value ?? 'default'),
      enabled: false,
      blockSupport: false,
      blockEnumeration: false,
      blockAdditional: false,
    };
  } catch {
    return {
      available: false,
      levelOfControl: 'error',
      policy: 'default',
      enabled: false,
      blockSupport: false,
      blockEnumeration: false,
      blockAdditional: false,
    };
  }
}

export async function applyWebRtc(settings: WebToolkitSettings): Promise<WebRtcStatus> {
  const setting = chrome.privacy?.network?.webRTCIPHandlingPolicy;
  if (setting) {
    try {
      await setting.set({ value: policyValue(settings), scope: 'regular' });
    } catch {
      // Enterprise policy may lock the setting; status reports the real value.
    }
  }
  const active = settings.webrtc.enabled && !settings.core.pauseAll;
  await syncRtcScript('support', active && settings.webrtc.blockSupport);
  await syncRtcScript('enumeration', active && settings.webrtc.blockEnumeration);
  await syncRtcScript('additional', active && settings.webrtc.blockAdditional);
  const status = await webrtcStatus();
  return {
    ...status,
    enabled: active,
    blockSupport: active && settings.webrtc.blockSupport,
    blockEnumeration: active && settings.webrtc.blockEnumeration,
    blockAdditional: active && settings.webrtc.blockAdditional,
  };
}

async function syncRtcScript(kind: keyof typeof RTC_SCRIPTS, wanted: boolean): Promise<void> {
  const script = RTC_SCRIPTS[kind];
  let registered = false;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [script.id] });
    registered = existing.length > 0;
    if (wanted && !registered) {
      await chrome.scripting.registerContentScripts([
        {
          id: script.id,
          js: [script.file],
          matches: ['<all_urls>'],
          runAt: 'document_start',
          world: 'MAIN',
          allFrames: true,
          persistAcrossSessions: true,
        },
      ]);
    } else if (!wanted && registered) {
      await chrome.scripting.unregisterContentScripts({ ids: [script.id] });
    }
  } catch (error: any) {
    console.warn(`[Toolkit] WebRTC ${kind} script:`, error?.message || error);
  }
}
