import { describe, expect, it } from 'vitest';
import { makeNetworkProfile } from 'chromabridge-shared';
import { NETWORK_PRESETS, applyNetworkPreset } from '@/common/toolkit/http-presets';

describe('network presets', () => {
  it('appends preset headers and deduplicates by name', () => {
    const profile = makeNetworkProfile({ name: 'p' });
    const cors = NETWORK_PRESETS.find((preset) => preset.id === 'cors-open')!;
    const first = applyNetworkPreset(profile, cors);
    expect(first.added).toBe(4);
    const second = applyNetworkPreset(profile, cors);
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(4);
    expect(profile.response.filter((op) => op.name === 'Access-Control-Allow-Origin')).toHaveLength(
      1,
    );
  });

  it('never combines ACAO * with credentialed CORS', () => {
    const cors = NETWORK_PRESETS.find((preset) => preset.id === 'cors-open')!;
    const names = (cors.response ?? []).map((op) => op.name.toLowerCase());
    expect(names).toContain('access-control-allow-origin');
    // ACAO:* + credentials is invalid per the Fetch/CORS spec and is silently
    // rejected by browsers, so the preset must not emit it.
    expect(names).not.toContain('access-control-allow-credentials');
  });

  it('supports remove operations and redirects', () => {
    const profile = makeNetworkProfile({ name: 'p' });
    applyNetworkPreset(
      profile,
      NETWORK_PRESETS.find((preset) => preset.id === 'remove-security')!,
    );
    const removed = profile.response.filter((op) => op.operation === 'remove');
    expect(removed.map((op) => op.name)).toContain('content-security-policy');
    const forceHttps = NETWORK_PRESETS.find((preset) => preset.id === 'force-https')!;
    applyNetworkPreset(profile, forceHttps);
    expect(profile.redirects).toHaveLength(1);
    expect(profile.redirects[0].replacement).toContain('https://');
  });

  it('exposes stable preset ids', () => {
    const ids = NETWORK_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(['remove-security', 'cors-open', 'no-cache', 'force-https']),
    );
  });
});
