import { afterEach, describe, expect, it, vi } from 'vitest';

import { getMessage, isI18nAvailable } from '@/utils/i18n';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getMessage fallback substitution', () => {
  it('replaces every occurrence of a placeholder in one pass', () => {
    vi.stubGlobal('chrome', undefined);

    expect(getMessage('missing {0} and {0}', ['value'])).toBe('missing value and value');
  });

  it('inserts substitution values literally (no `$` replacement patterns)', () => {
    vi.stubGlobal('chrome', undefined);

    expect(getMessage('serviceRunningStatus', ['$&'])).toBe('Service Running (Port: $&)');
    expect(getMessage('missing {0} {1}', ['$1', '$`'])).toBe('missing $1 $`');
  });

  it('does not re-expand placeholders introduced by a substitution value', () => {
    vi.stubGlobal('chrome', undefined);

    expect(getMessage('missing {0} {1}', ['{1}', 'second'])).toBe('missing {1} second');
  });

  it('reports chrome i18n availability based on the runtime API', () => {
    vi.stubGlobal('chrome', undefined);
    expect(isI18nAvailable()).toBe(false);

    vi.stubGlobal('chrome', { i18n: { getMessage: vi.fn() } });
    expect(isI18nAvailable()).toBe(true);
  });
});
