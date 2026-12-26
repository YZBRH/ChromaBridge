import { describe, expect, test } from '@jest/globals';
import { PRODUCT_DISPLAY_VERSION, PRODUCT_VERSION, resolveDisplayVersion } from './index';

describe('PRODUCT_DISPLAY_VERSION', () => {
  test('keeps PRODUCT_VERSION intact and falls back when no build version was compiled in', () => {
    expect(PRODUCT_VERSION).toBe('1.0.2');
    expect(PRODUCT_DISPLAY_VERSION).toBe(PRODUCT_VERSION);
  });

  test('prefers a non-empty trimmed compiled build version', () => {
    expect(resolveDisplayVersion('1.0.2(test123)')).toBe('1.0.2(test123)');
    expect(resolveDisplayVersion('  1.0.2(test123)  ')).toBe('1.0.2(test123)');
  });

  test('falls back for missing or blank build versions', () => {
    expect(resolveDisplayVersion(undefined)).toBe(PRODUCT_VERSION);
    expect(resolveDisplayVersion('')).toBe(PRODUCT_VERSION);
    expect(resolveDisplayVersion('   ')).toBe(PRODUCT_VERSION);
  });
});
