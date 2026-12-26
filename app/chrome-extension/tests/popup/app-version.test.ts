import { describe, expect, it } from 'vitest';

import { resolveAppVersion } from '@/utils/app-version';

describe('resolveAppVersion', () => {
  it('prefers a non-empty version_name over the numeric version', () => {
    expect(resolveAppVersion({ version: '1.0.2', version_name: '1.0.2(33dedef)' })).toBe(
      '1.0.2(33dedef)',
    );
  });

  it('trims version_name before using it', () => {
    expect(resolveAppVersion({ version: '1.0.2', version_name: '  1.0.2(33dedef)  ' })).toBe(
      '1.0.2(33dedef)',
    );
  });

  it('falls back to version when version_name is missing or blank', () => {
    expect(resolveAppVersion({ version: '1.0.2' })).toBe('1.0.2');
    expect(resolveAppVersion({ version: '1.0.2', version_name: '' })).toBe('1.0.2');
    expect(resolveAppVersion({ version: '1.0.2', version_name: '   ' })).toBe('1.0.2');
  });
});
