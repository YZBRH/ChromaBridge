import { describe, expect, it } from 'vitest';

import {
  DEVICE_PRESETS,
  DEVICE_PRESET_IDS,
  getDevicePreset,
  resolveDevicePreset,
} from 'chromabridge-shared';

describe('device preset table', () => {
  it('ships at least 12 presets with stable unique ids and labels', () => {
    expect(DEVICE_PRESETS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(DEVICE_PRESET_IDS).size).toBe(DEVICE_PRESETS.length);
    expect(new Set(DEVICE_PRESETS.map((preset) => preset.label)).size).toBe(DEVICE_PRESETS.length);
    expect(DEVICE_PRESET_IDS).toEqual(DEVICE_PRESETS.map((preset) => preset.id));
  });

  it('couples viewport, DPR, mobile, touch and UA in every preset', () => {
    for (const preset of DEVICE_PRESETS) {
      expect(preset.width).toBeGreaterThan(0);
      expect(preset.height).toBeGreaterThan(0);
      expect(preset.deviceScaleFactor).toBeGreaterThan(0);
      expect(typeof preset.mobile).toBe('boolean');
      expect(typeof preset.touch).toBe('boolean');
      expect(preset.userAgent.length).toBeGreaterThan(20);
    }
  });

  it('matches the documented devices', () => {
    expect(getDevicePreset('iphone-se')).toMatchObject({
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      mobile: true,
      touch: true,
    });
    expect(getDevicePreset('iphone-14')).toMatchObject({
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
    });
    expect(getDevicePreset('iphone-15-pro-max')).toMatchObject({
      width: 430,
      height: 932,
      deviceScaleFactor: 3,
      mobile: true,
      touch: true,
    });
    expect(getDevicePreset('pixel-7')).toMatchObject({
      width: 412,
      height: 915,
      deviceScaleFactor: 2.625,
      mobile: true,
      touch: true,
    });
    expect(getDevicePreset('pixel-8')?.userAgent).toContain('Pixel 8');
    expect(getDevicePreset('galaxy-s23')).toMatchObject({
      width: 360,
      height: 780,
      deviceScaleFactor: 3,
    });
    expect(getDevicePreset('ipad-mini')).toMatchObject({ width: 768, height: 1024 });
    expect(getDevicePreset('ipad-air')).toMatchObject({ width: 820, height: 1180 });
    expect(getDevicePreset('surface-pro-7')).toMatchObject({
      width: 912,
      height: 1368,
      mobile: false,
      touch: true,
    });
    expect(getDevicePreset('desktop-1280')).toMatchObject({
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
      touch: false,
    });
    expect(getDevicePreset('desktop-1440')).toMatchObject({
      width: 1440,
      height: 900,
      mobile: false,
    });
  });

  it('uses mobile user agents for phones and tablets only', () => {
    for (const preset of DEVICE_PRESETS) {
      if (preset.mobile) {
        expect(preset.userAgent).toMatch(/Mobile|iPhone|iPad/);
      } else {
        expect(preset.userAgent).not.toMatch(/Mobile Safari/);
      }
    }
  });
});

describe('resolveDevicePreset', () => {
  it('returns the preset for a known id', () => {
    expect(resolveDevicePreset('pixel-8')?.label).toBe('Pixel 8');
  });

  it('returns undefined for empty input', () => {
    expect(resolveDevicePreset(undefined)).toBeUndefined();
    expect(resolveDevicePreset('')).toBeUndefined();
  });

  it('throws with the valid id list for an unknown preset', () => {
    expect(() => resolveDevicePreset('iphone-99')).toThrow(/Unknown device preset/);
    expect(() => resolveDevicePreset('iphone-99')).toThrow(/iphone-15-pro-max/);
  });
});
