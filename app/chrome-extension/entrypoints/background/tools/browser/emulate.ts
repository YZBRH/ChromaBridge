import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES, resolveDevicePreset } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import {
  applyTouch,
  clearEmulationSnapshot,
  rememberEmulation,
  type EmulatedViewport,
} from './device-emulation';

// Re-exported so tests and other tools can resolve preset ids without reaching
// into the shared package directly.
export { resolveDevicePreset };

interface EmulateParams {
  tabId?: number;
  windowId?: number;
  reset?: boolean;
  device?: string;
  viewport?: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
    mobile?: boolean;
    touch?: boolean;
  };
  userAgent?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number } | null;
  timezone?: string;
  colorScheme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
  forcedColors?: 'active' | 'none';
  contrast?: 'more' | 'less' | 'no-preference' | 'custom';
  cpuThrottlingRate?: number;
  cpuProfile?: CpuProfile;
  extraHeaders?: Record<string, string>;
  networkProfile?: NetworkProfile;
  network?: {
    offline?: boolean;
    latencyMs?: number;
    downloadKbps?: number;
    uploadKbps?: number;
  } | null;
}

export type NetworkProfile = 'slow3g' | 'fast3g' | '4g' | 'offline' | 'cable';
export type CpuProfile = 'none' | '4x' | '6x' | '10x';

/**
 * Named throttling presets. Values follow the DevTools/Lighthouse presets and
 * are expressed as kbit/s plus added latency.
 */
export const NETWORK_PROFILES: Record<
  NetworkProfile,
  { offline: boolean; latencyMs: number; downloadKbps: number; uploadKbps: number }
> = {
  slow3g: { offline: false, latencyMs: 400, downloadKbps: 400, uploadKbps: 400 },
  fast3g: { offline: false, latencyMs: 150, downloadKbps: 1600, uploadKbps: 750 },
  '4g': { offline: false, latencyMs: 20, downloadKbps: 4000, uploadKbps: 3000 },
  offline: { offline: true, latencyMs: 0, downloadKbps: 0, uploadKbps: 0 },
  cable: { offline: false, latencyMs: 28, downloadKbps: 5000, uploadKbps: 1000 },
};

export const CPU_PROFILES: Record<CpuProfile, number> = {
  none: 1,
  '4x': 4,
  '6x': 6,
  '10x': 10,
};

/** Merge a named profile with explicit network fields (explicit wins). */
export function resolveNetworkConditions(
  profile: NetworkProfile | undefined,
  network: EmulateParams['network'],
): { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number } {
  const base = profile ? NETWORK_PROFILES[profile] : undefined;
  const offline = network?.offline ?? base?.offline ?? false;
  const latencyMs = network?.latencyMs ?? base?.latencyMs ?? 0;
  const downloadKbps = network?.downloadKbps ?? base?.downloadKbps;
  const uploadKbps = network?.uploadKbps ?? base?.uploadKbps;
  return {
    offline: offline === true,
    latency: Math.max(0, latencyMs),
    downloadThroughput: offline ? 0 : kbpsToBytesPerSecond(downloadKbps),
    uploadThroughput: offline ? 0 : kbpsToBytesPerSecond(uploadKbps),
  };
}

function assertValidProfiles(params: EmulateParams): void {
  if (
    params.networkProfile !== undefined &&
    !Object.prototype.hasOwnProperty.call(NETWORK_PROFILES, params.networkProfile)
  ) {
    throw new Error(`networkProfile must be one of: ${Object.keys(NETWORK_PROFILES).join(', ')}`);
  }
  if (
    params.cpuProfile !== undefined &&
    !Object.prototype.hasOwnProperty.call(CPU_PROFILES, params.cpuProfile)
  ) {
    throw new Error(`cpuProfile must be one of: ${Object.keys(CPU_PROFILES).join(', ')}`);
  }
}

/** Original user agent per tab, captured before the first override. */
const originalUserAgents = new Map<number, string>();

/**
 * Tabs with an active emulation session.
 *
 * Emulation overrides are owned by the CDP session that set them. Detaching
 * between tool calls makes them impossible to clear, so the debugger stays
 * attached until the caller resets the emulation.
 */
const emulatingTabs = new Set<number>();

function kbpsToBytesPerSecond(kbps: number | undefined): number {
  if (!kbps || kbps <= 0) return -1;
  return Math.floor((kbps * 1024) / 8);
}

class EmulateTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.EMULATE;

  async execute(args: EmulateParams): Promise<ToolResult> {
    const params = args || {};
    try {
      assertValidProfiles(params);
      const preset = resolveDevicePreset(params.device);
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow(params.windowId));
      if (!tab.id) return createErrorResponse('Target tab has no ID');
      const tabId = tab.id;
      const applied: string[] = [];
      const warnings: string[] = [];

      if (params.reset) {
        // Ensure we own a session so the overrides can be cleared.
        if (!emulatingTabs.has(tabId)) {
          await cdpSessionManager.attach(tabId, 'emulate');
        }
        {
          await cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride');
          await cdpSessionManager.sendCommand(tabId, 'Emulation.clearGeolocationOverride');
          await cdpSessionManager
            .sendCommand(tabId, 'Emulation.setTimezoneOverride', { timezoneId: '' })
            .catch(() => undefined);
          await cdpSessionManager
            .sendCommand(tabId, 'Emulation.setEmulatedMedia', { media: '', features: [] })
            .catch(() => undefined);
          await cdpSessionManager
            .sendCommand(tabId, 'Emulation.setCPUThrottlingRate', { rate: 1 })
            .catch(() => undefined);
          await cdpSessionManager
            .sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false })
            .catch(() => undefined);
          await cdpSessionManager
            .sendCommand(tabId, 'Network.setExtraHTTPHeaders', { headers: {} })
            .catch(() => undefined);
          await cdpSessionManager
            .sendCommand(tabId, 'Network.emulateNetworkConditions', {
              offline: false,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            })
            .catch(() => undefined);

          const originalUa = originalUserAgents.get(tabId);
          if (originalUa) {
            await cdpSessionManager
              .sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent: originalUa })
              .catch(() => undefined);
            originalUserAgents.delete(tabId);
          }
          applied.push('reset');
        }
        await cdpSessionManager.detach(tabId, 'emulate');
        emulatingTabs.delete(tabId);
        clearEmulationSnapshot(tabId);
      }

      if (!params.reset) {
        await cdpSessionManager.attach(tabId, 'emulate');
        emulatingTabs.add(tabId);

        let deviceViewport: EmulatedViewport | undefined;
        if (preset) {
          deviceViewport = {
            width: params.viewport?.width ?? preset.width,
            height: params.viewport?.height ?? preset.height,
            deviceScaleFactor: params.viewport?.deviceScaleFactor ?? preset.deviceScaleFactor,
            mobile: params.viewport?.mobile ?? preset.mobile,
          };
        } else if (params.viewport) {
          deviceViewport = {
            width: params.viewport.width,
            height: params.viewport.height,
            deviceScaleFactor: params.viewport.deviceScaleFactor ?? 1,
            mobile: params.viewport.mobile ?? false,
          };
        }
        if (deviceViewport) {
          await cdpSessionManager.sendCommand(
            tabId,
            'Emulation.setDeviceMetricsOverride',
            deviceViewport,
          );
          applied.push(
            preset
              ? `device=${preset.id} viewport ${deviceViewport.width}x${deviceViewport.height}`
              : `viewport ${deviceViewport.width}x${deviceViewport.height}`,
          );
        }

        const touch = params.viewport?.touch ?? preset?.touch;
        if (touch !== undefined) {
          try {
            await applyTouch(tabId, touch);
            applied.push(`touch=${touch}`);
          } catch (error: any) {
            warnings.push(`touch emulation failed: ${error?.message || String(error)}`);
          }
        }

        const userAgent =
          typeof params.userAgent === 'string' ? params.userAgent : preset?.userAgent;
        if (typeof userAgent === 'string') {
          if (!originalUserAgents.has(tabId)) {
            try {
              const res: any = await cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
                expression: 'navigator.userAgent',
                returnByValue: true,
              });
              const ua = res?.result?.value;
              if (typeof ua === 'string') originalUserAgents.set(tabId, ua);
            } catch {
              // Best effort.
            }
          }
          try {
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setUserAgentOverride', {
              userAgent,
            });
            // Overrides can land only after a reload in some Chrome versions.
            // Verify and tell the caller instead of silently claiming success.
            try {
              const check: any = await cdpSessionManager.sendCommand(tabId, 'Runtime.evaluate', {
                expression: 'navigator.userAgent',
                returnByValue: true,
              });
              if (check?.result?.value !== userAgent) {
                warnings.push(
                  'userAgent override accepted but navigator.userAgent still reports the old value; reload the page to apply it.',
                );
              }
            } catch {
              // Verification is best effort.
            }
            applied.push('userAgent');
          } catch (error: any) {
            warnings.push(`userAgent override failed: ${error?.message || String(error)}`);
          }
        }

        if (params.geolocation === null) {
          await cdpSessionManager.sendCommand(tabId, 'Emulation.clearGeolocationOverride');
          applied.push('geolocation cleared');
        } else if (params.geolocation) {
          await cdpSessionManager.sendCommand(tabId, 'Emulation.setGeolocationOverride', {
            latitude: params.geolocation.latitude,
            longitude: params.geolocation.longitude,
            accuracy: params.geolocation.accuracy ?? 0,
          });
          applied.push('geolocation');
        }

        if (typeof params.timezone === 'string') {
          try {
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setTimezoneOverride', {
              timezoneId: params.timezone,
            });
            applied.push(`timezone=${params.timezone}`);
          } catch (error: any) {
            // Chrome restricts timezone overrides to trusted clients; extensions
            // are rejected. Keep the rest of the emulation working.
            warnings.push(`timezone override unavailable: ${error?.message || String(error)}`);
          }
        }

        const mediaFeatures: Array<{ name: string; value: string }> = [];
        if (params.colorScheme) {
          mediaFeatures.push({ name: 'prefers-color-scheme', value: params.colorScheme });
        }
        if (params.reducedMotion) {
          mediaFeatures.push({ name: 'prefers-reduced-motion', value: params.reducedMotion });
        }
        if (params.forcedColors) {
          mediaFeatures.push({ name: 'forced-colors', value: params.forcedColors });
        }
        if (params.contrast) {
          mediaFeatures.push({ name: 'prefers-contrast', value: params.contrast });
        }
        if (mediaFeatures.length > 0) {
          try {
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setEmulatedMedia', {
              media: '',
              features: mediaFeatures,
            });
            applied.push(...mediaFeatures.map((f) => `${f.name}=${f.value}`));
          } catch (error: any) {
            warnings.push(`media emulation failed: ${error?.message || String(error)}`);
          }
        }

        let cpuRate: number | undefined;
        if (typeof params.cpuThrottlingRate === 'number') {
          cpuRate = params.cpuThrottlingRate;
        } else if (params.cpuProfile !== undefined) {
          cpuRate = CPU_PROFILES[params.cpuProfile];
        }
        if (cpuRate !== undefined) {
          const rate = Math.max(1, Math.min(cpuRate, 20));
          try {
            await cdpSessionManager.sendCommand(tabId, 'Emulation.setCPUThrottlingRate', {
              rate,
            });
            applied.push(`cpuThrottlingRate=${rate}`);
          } catch (error: any) {
            warnings.push(`CPU throttling failed: ${error?.message || String(error)}`);
          }
        }

        if (params.extraHeaders && typeof params.extraHeaders === 'object') {
          try {
            await cdpSessionManager.sendCommand(tabId, 'Network.enable');
            await cdpSessionManager.sendCommand(tabId, 'Network.setExtraHTTPHeaders', {
              headers: params.extraHeaders,
            });
            applied.push(`extraHeaders=${Object.keys(params.extraHeaders).length}`);
          } catch (error: any) {
            warnings.push(`extra headers failed: ${error?.message || String(error)}`);
          }
        }

        if (params.network === null) {
          await cdpSessionManager.sendCommand(tabId, 'Network.enable');
          await cdpSessionManager.sendCommand(tabId, 'Network.emulateNetworkConditions', {
            offline: false,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1,
          });
          applied.push('network reset');
        } else if (params.network || params.networkProfile !== undefined) {
          await cdpSessionManager.sendCommand(tabId, 'Network.enable');
          await cdpSessionManager.sendCommand(
            tabId,
            'Network.emulateNetworkConditions',
            resolveNetworkConditions(params.networkProfile, params.network),
          );
          applied.push(
            params.networkProfile !== undefined
              ? `networkProfile=${params.networkProfile}`
              : 'network',
          );
        }

        // Record what this call applied so chrome_screenshot can restore it
        // after a temporary device preset. Unapplied fields stay untouched.
        rememberEmulation(tabId, {
          ...(deviceViewport ? { viewport: deviceViewport } : {}),
          ...(typeof userAgent === 'string' ? { userAgent } : {}),
          ...(touch !== undefined ? { touch } : {}),
        });
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, tabId, applied, warnings }),
          },
        ],
        isError: false,
      };
    } catch (error) {
      return createErrorResponse(
        `Emulation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export const emulateTool = new EmulateTool();
