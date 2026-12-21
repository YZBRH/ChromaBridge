/**
 * Responsive device presets shared by chrome_emulate and chrome_screenshot.
 *
 * Every preset couples the viewport size, device pixel ratio, mobile flag,
 * touch support and user agent so one id reproduces a real device instead of
 * a viewport-only approximation. Ids are stable API values; labels are for
 * display and may change.
 */

export interface DevicePreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly mobile: boolean;
  readonly touch: boolean;
  readonly userAgent: string;
}

const IOS_PHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IOS_TABLET_UA =
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_PIXEL_7_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_PIXEL_8_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const ANDROID_S23_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const WINDOWS_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MAC_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const DEVICE_PRESETS = [
  {
    id: 'iphone-se',
    label: 'iPhone SE (2nd/3rd gen)',
    width: 375,
    height: 667,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IOS_PHONE_UA,
  },
  {
    id: 'iphone-14',
    label: 'iPhone 14',
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: IOS_PHONE_UA,
  },
  {
    id: 'iphone-15-pro-max',
    label: 'iPhone 15 Pro Max',
    width: 430,
    height: 932,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: IOS_PHONE_UA,
  },
  {
    id: 'pixel-7',
    label: 'Pixel 7',
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    touch: true,
    userAgent: ANDROID_PIXEL_7_UA,
  },
  {
    id: 'pixel-8',
    label: 'Pixel 8',
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    touch: true,
    userAgent: ANDROID_PIXEL_8_UA,
  },
  {
    id: 'galaxy-s23',
    label: 'Galaxy S23',
    width: 360,
    height: 780,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: ANDROID_S23_UA,
  },
  {
    id: 'ipad-mini',
    label: 'iPad mini',
    width: 768,
    height: 1024,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IOS_TABLET_UA,
  },
  {
    id: 'ipad-air',
    label: 'iPad Air',
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IOS_TABLET_UA,
  },
  {
    id: 'ipad-pro-12',
    label: 'iPad Pro 12.9"',
    width: 1024,
    height: 1366,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IOS_TABLET_UA,
  },
  {
    id: 'surface-pro-7',
    label: 'Surface Pro 7',
    width: 912,
    height: 1368,
    deviceScaleFactor: 2,
    mobile: false,
    touch: true,
    userAgent: WINDOWS_DESKTOP_UA,
  },
  {
    id: 'desktop-1280',
    label: 'Desktop 1280x800',
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent: WINDOWS_DESKTOP_UA,
  },
  {
    id: 'desktop-1440',
    label: 'Desktop 1440x900',
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent: WINDOWS_DESKTOP_UA,
  },
  {
    id: 'desktop-1920',
    label: 'Desktop 1920x1080',
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent: WINDOWS_DESKTOP_UA,
  },
  {
    id: 'macbook-air-13',
    label: 'MacBook Air 13"',
    width: 1512,
    height: 982,
    deviceScaleFactor: 2,
    mobile: false,
    touch: false,
    userAgent: MAC_DESKTOP_UA,
  },
] as const satisfies readonly DevicePreset[];

export type DevicePresetId = (typeof DEVICE_PRESETS)[number]['id'];

export const DEVICE_PRESET_IDS: readonly DevicePresetId[] = DEVICE_PRESETS.map(
  (preset) => preset.id,
);

const DEVICE_PRESET_MAP: ReadonlyMap<string, DevicePreset> = new Map(
  DEVICE_PRESETS.map((preset) => [preset.id, preset]),
);

/** Look up a preset without throwing; returns undefined for unknown ids. */
export function getDevicePreset(id: string | null | undefined): DevicePreset | undefined {
  if (id === undefined || id === null || id === '') return undefined;
  return DEVICE_PRESET_MAP.get(id);
}

/**
 * Resolve a preset id, throwing a descriptive error for unknown ids so tool
 * callers see the valid list instead of a silent no-op.
 */
export function resolveDevicePreset(id: string | null | undefined): DevicePreset | undefined {
  if (id === undefined || id === null || id === '') return undefined;
  const preset = DEVICE_PRESET_MAP.get(id);
  if (!preset) {
    throw new Error(
      `Unknown device preset "${id}". Valid presets: ${DEVICE_PRESET_IDS.join(', ')}`,
    );
  }
  return preset;
}
