import { describe, expect, test } from '@jest/globals';
import { decideHubReuse } from './hub-reuse';

describe('hub reuse decisions', () => {
  test('hub mode never reuses an alive hub', () => {
    expect(decideHubReuse({ stdio: false, reuseHub: false, policyFlags: [] })).toEqual({
      reuse: false,
      kind: 'non-stdio',
      flags: [],
    });
  });

  test('hub mode rejects even when --reuse-hub is present', () => {
    expect(decideHubReuse({ stdio: false, reuseHub: true, policyFlags: [] })).toEqual({
      reuse: false,
      kind: 'non-stdio',
      flags: [],
    });
  });

  test('stdio mode reuses when no policy flags were supplied', () => {
    expect(decideHubReuse({ stdio: true, reuseHub: false, policyFlags: [] })).toEqual({
      reuse: true,
    });
  });

  test('stdio mode refuses to drop supplied policy flags', () => {
    const decision = decideHubReuse({
      stdio: true,
      reuseHub: false,
      policyFlags: ['--read-only', '--allow-origin', '--background-mode'],
    });
    expect(decision).toEqual({
      reuse: false,
      kind: 'policy',
      flags: ['--read-only', '--allow-origin', '--background-mode'],
    });
  });

  test('--reuse-hub explicitly accepts the running hub policy', () => {
    expect(decideHubReuse({ stdio: true, reuseHub: true, policyFlags: ['--read-only'] })).toEqual({
      reuse: true,
    });
  });

  test('duplicate policy flags are reported once', () => {
    const decision = decideHubReuse({
      stdio: true,
      reuseHub: false,
      policyFlags: ['--disable-tool', '--disable-tool'],
    });
    expect(decision).toEqual({ reuse: false, kind: 'policy', flags: ['--disable-tool'] });
  });
});
