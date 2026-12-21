import type { NetworkRuleProfile } from 'chromabridge-shared';
import { makeHeaderOp, makeRedirectOp } from 'chromabridge-shared';
import { translate, type UiLocale } from '@/common/i18n';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';

function resolveLocale(locale?: UiLocale): UiLocale {
  return locale ?? useUiLocale().locale.value;
}

/** Localized preset name/description helper (reactive to the shared locale). */
export function networkPresetText(key: string, locale?: UiLocale): string {
  return translate(resolveLocale(locale), key);
}

export interface NetworkPreset {
  id: string;
  name: string;
  description: string;
  /** Which direction the preset touches, for the UI badge. */
  kind: 'request' | 'response' | 'redirect' | 'mixed';
  request?: Array<{ name: string; value: string; operation?: 'set' | 'append' | 'remove' }>;
  response?: Array<{ name: string; value: string; operation?: 'set' | 'append' | 'remove' }>;
  redirects?: Array<{ pattern: string; replacement: string }>;
}

export interface PresetApplyResult {
  added: number;
  skipped: number;
}

const SECURITY_HEADERS = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'x-content-type-options',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
];

export const NETWORK_PRESETS: NetworkPreset[] = [
  {
    id: 'remove-security',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.removeSecurity.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.removeSecurity.description');
    },
    kind: 'response',
    response: SECURITY_HEADERS.map((name) => ({ name, value: '', operation: 'remove' })),
  },
  {
    id: 'cors-open',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.corsOpen.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.corsOpen.description');
    },
    kind: 'response',
    response: [
      { name: 'Access-Control-Allow-Origin', value: '*' },
      { name: 'Access-Control-Allow-Methods', value: '*' },
      { name: 'Access-Control-Allow-Headers', value: '*' },
      { name: 'Access-Control-Expose-Headers', value: '*' },
    ],
  },
  {
    id: 'no-cache',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.noCache.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.noCache.description');
    },
    kind: 'mixed',
    request: [
      { name: 'Cache-Control', value: 'no-store' },
      { name: 'Pragma', value: 'no-cache' },
    ],
    response: [
      { name: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
      { name: 'Pragma', value: 'no-cache' },
      { name: 'Expires', value: '0' },
    ],
  },
  {
    id: 'spoof-origin',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.spoofOrigin.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.spoofOrigin.description');
    },
    kind: 'request',
    request: [
      { name: 'X-Forwarded-For', value: '127.0.0.1' },
      { name: 'X-Real-IP', value: '127.0.0.1' },
      { name: 'X-Forwarded-Host', value: 'localhost' },
      { name: 'Referer', value: 'http://localhost/' },
    ],
  },
  {
    id: 'harden-headers',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.hardenHeaders.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.hardenHeaders.description');
    },
    kind: 'response',
    response: [
      {
        name: 'Content-Security-Policy',
        value: "default-src 'self'; script-src 'self'; object-src 'none'",
      },
      { name: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      { name: 'X-Frame-Options', value: 'DENY' },
      { name: 'X-Content-Type-Options', value: 'nosniff' },
      { name: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ],
  },
  {
    id: 'force-https',
    get name() {
      return networkPresetText('toolkitWorkbench.preset.forceHttps.name');
    },
    get description() {
      return networkPresetText('toolkitWorkbench.preset.forceHttps.description');
    },
    kind: 'redirect',
    redirects: [{ pattern: '^http://([^/]+)(/.*)?$', replacement: 'https://\\1\\2' }],
  },
];

function mergeHeaderOps(
  target: NetworkRuleProfile['request'],
  ops: NetworkPreset['request'],
): PresetApplyResult {
  let added = 0;
  let skipped = 0;
  const existing = new Set(target.map((op) => op.name.trim().toLowerCase()));
  for (const op of ops ?? []) {
    const key = op.name.trim().toLowerCase();
    if (!key || existing.has(key)) {
      skipped += 1;
      continue;
    }
    existing.add(key);
    target.push(makeHeaderOp({ name: op.name, value: op.value, operation: op.operation ?? 'set' }));
    added += 1;
  }
  return { added, skipped };
}

/** Deduplicate and append a preset to a network profile in place. */
export function applyNetworkPreset(
  profile: NetworkRuleProfile,
  preset: NetworkPreset,
): PresetApplyResult {
  let added = 0;
  let skipped = 0;
  if (preset.request) {
    const result = mergeHeaderOps(profile.request, preset.request);
    added += result.added;
    skipped += result.skipped;
  }
  if (preset.response) {
    const result = mergeHeaderOps(profile.response, preset.response);
    added += result.added;
    skipped += result.skipped;
  }
  if (preset.redirects) {
    const patterns = new Set(profile.redirects.map((rule) => rule.pattern));
    for (const rule of preset.redirects) {
      if (patterns.has(rule.pattern)) {
        skipped += 1;
        continue;
      }
      patterns.add(rule.pattern);
      profile.redirects.push(makeRedirectOp(rule));
      added += 1;
    }
  }
  return { added, skipped };
}
