// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  defaultWebToolkitSettings,
  makeProxyPool,
  makeProxyPoolMember,
  makeProxyProfile,
} from 'chromabridge-shared';
import { registerProxyAuth } from '@/entrypoints/background/toolkit/proxy';

const settings = defaultWebToolkitSettings();
vi.mock('@/entrypoints/background/toolkit/settings', () => ({
  getToolkitSettings: () => settings,
}));

describe('password-only proxy authentication', () => {
  const host = 'proxy.test';
  const port = 8080;
  let listener: (details: unknown, resolve: (value: unknown) => void) => void;
  const addListener = (fn: typeof listener) => {
    listener = fn;
  };
  const value = {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: 'http', host, port },
      bypassList: ['localhost', '127.0.0.1', '::1'],
    },
  };
  vi.stubGlobal('chrome', {
    proxy: {
      settings: { get: async () => ({ levelOfControl: 'controlled_by_this_extension', value }) },
    },
    webRequest: { onAuthRequired: { addListener } },
  });
  afterAll(() => vi.unstubAllGlobals());
  registerProxyAuth();
  const ask = (challengePort: number) =>
    new Promise((resolve) =>
      listener({ isProxy: true, challenger: { host, port: challengePort } }, resolve),
    );
  it.each(['profile', 'pool'])('returns an empty username for a %s', async (source) => {
    const profile = makeProxyProfile({
      id: 'p_test',
      type: 'http',
      host,
      port,
      username: '',
      password: source === 'profile' ? 'test!' : '',
    });
    settings.proxy.enabled = true;
    settings.proxy.profiles = [profile];
    settings.proxy.activeProfileId = profile.id;
    settings.proxy.pools =
      source === 'pool'
        ? [
            makeProxyPool({
              members: [makeProxyPoolMember({ url: 'http://:test%21@proxy.test:8080' })],
            }),
          ]
        : [];
    await expect(ask(port + 1)).resolves.toEqual({});
    await expect(ask(port)).resolves.toEqual({
      authCredentials: { username: '', password: 'test!' },
    });
  });
});
