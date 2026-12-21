import { describe, expect, it } from 'vitest';
import {
  FAMILY_FILTERS,
  filterUaPresets,
  groupUaPresets,
  uaFamilyKey,
  uaPlatformGroup,
} from '@/common/toolkit/ua-groups';

const presets = [
  {
    id: '1',
    label: 'Chrome 120 · Windows',
    ua: 'ua-chrome-win',
    platform: 'Windows',
    mobile: false,
    browser: 'Chrome',
  },
  {
    id: '2',
    label: 'Mobile Chrome 120 · Android',
    ua: 'ua-mobile-chrome',
    platform: 'Android',
    mobile: true,
    browser: 'Mobile Chrome',
  },
  {
    id: '3',
    label: 'Firefox 121 · Linux',
    ua: 'ua-firefox',
    platform: 'Linux',
    mobile: false,
    browser: 'Firefox',
  },
  {
    id: '4',
    label: 'Safari 17 · macOS',
    ua: 'ua-safari',
    platform: 'Mac OS',
    mobile: false,
    browser: 'Safari',
  },
  {
    id: '5',
    label: 'Edge 120 · Windows',
    ua: 'ua-edge',
    platform: 'Windows',
    mobile: false,
    browser: 'Edge',
  },
  {
    id: '6',
    label: 'Opera 105',
    ua: 'ua-opera',
    platform: 'Windows',
    mobile: false,
    browser: 'Opera',
  },
  {
    id: '7',
    label: 'Brave 1.6',
    ua: 'ua-brave',
    platform: 'Linux',
    mobile: false,
    browser: 'Brave',
  },
];

describe('UA grouping', () => {
  it('normalizes browser families', () => {
    expect(uaFamilyKey('Mobile Chrome')).toBe('chrome');
    expect(uaFamilyKey('Brave')).toBe('chrome');
    expect(uaFamilyKey('Microsoft Edge')).toBe('edge');
    expect(uaFamilyKey('Iceweasel')).toBe('firefox');
    expect(uaFamilyKey('Mobile Safari')).toBe('safari');
    expect(uaFamilyKey('Opera Mini')).toBe('opera');
    expect(uaFamilyKey('Konqueror')).toBe('other');
  });

  it('groups platforms', () => {
    expect(uaPlatformGroup('Android')).toBe('android');
    expect(uaPlatformGroup('Debian')).toBe('linux');
    expect(uaPlatformGroup('Mac OS')).toBe('macos');
    expect(uaPlatformGroup('iPhone')).toBe('ios');
    expect(uaPlatformGroup('NetBSD')).toBe('bsd');
    expect(uaPlatformGroup('')).toBe('other');
  });

  it('filters by family, platform, mobile and query', () => {
    expect(
      filterUaPresets(presets, { family: 'chrome', platform: 'all', mobileOnly: false, query: '' }),
    ).toHaveLength(3);
    expect(
      filterUaPresets(presets, {
        family: 'all',
        platform: 'windows',
        mobileOnly: false,
        query: '',
      }),
    ).toHaveLength(3);
    expect(
      filterUaPresets(presets, { family: 'all', platform: 'all', mobileOnly: true, query: '' }),
    ).toHaveLength(1);
    expect(
      filterUaPresets(presets, {
        family: 'all',
        platform: 'all',
        mobileOnly: false,
        query: 'firefox',
      }),
    ).toHaveLength(1);
  });

  it('groups in family order with counts', () => {
    const groups = groupUaPresets(presets);
    expect(groups.map((group) => group.key)).toEqual([
      'chrome',
      'edge',
      'firefox',
      'safari',
      'opera',
    ]);
    expect(groups[0].items.map((item) => item.id).sort()).toEqual(['1', '2', '7']);
  });

  it('exposes the filter labels used by the UI', () => {
    expect(FAMILY_FILTERS.map((item) => item.id)).toEqual([
      'all',
      'chrome',
      'edge',
      'firefox',
      'safari',
      'opera',
      'other',
    ]);
  });
});
