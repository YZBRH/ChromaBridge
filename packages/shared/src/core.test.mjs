import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RR_STEP_TYPES,
  STEP_TYPES,
  makeProxyPoolMember,
  mapNodeToStep,
  normalizeWebToolkitSettings,
  parseUserScriptFile,
  topoOrder,
  userScriptFromParsedFile,
} from '../dist/index.mjs';

test('topoOrder ignores edges that reference missing nodes', () => {
  const nodes = [
    { id: 'a', type: 'navigate', config: { url: 'https://a.test' } },
    { id: 'b', type: 'wait', config: {} },
  ];
  const edges = [
    { id: 'bad-from', from: 'missing', to: 'a' },
    { id: 'bad-to', from: 'b', to: 'missing' },
    { id: 'ok', from: 'a', to: 'b' },
  ];
  assert.deepEqual(
    topoOrder(nodes, edges).map((node) => node.id),
    ['a', 'b'],
  );
});

test('mapNodeToStep keeps the delay -> wait.sleep mapping', () => {
  assert.deepEqual(mapNodeToStep({ id: 'n1', type: 'delay', config: { ms: 25 } }), {
    id: 'n1',
    type: 'wait',
    condition: { sleep: 25 },
  });
  assert.equal(RR_STEP_TYPES.CLICK, STEP_TYPES.CLICK);
  assert.equal(RR_STEP_TYPES.HANDLE_DOWNLOAD, STEP_TYPES.HANDLE_DOWNLOAD);
});

test('normalizeWebToolkitSettings selects the fallback network profile when the list is empty', () => {
  const settings = normalizeWebToolkitSettings({ network: { profiles: [] } });
  assert.equal(settings.network.profiles.length, 1);
  assert.equal(settings.network.activeProfileId, settings.network.profiles[0].id);
});

test('makeProxyPoolMember preserves password-only credentials', () => {
  assert.equal(
    makeProxyPoolMember({ url: 'http://:secret@1.2.3.4:8080' }).url,
    'http://:secret@1.2.3.4:8080',
  );
});

test('userScriptFromParsedFile fails closed to manual when no rule compiles', () => {
  const parsed = parseUserScriptFile(
    '// ==UserScript==\n// @name Bad Include\n// @include /[/\n// ==/UserScript==\nrun();',
  );
  const script = userScriptFromParsedFile(parsed, { id: 'bad-include' });
  assert.equal(script.matchType, 'manual');

  const valid = parseUserScriptFile(
    '// ==UserScript==\n// @name Valid\n// @match https://example.com/*\n// ==/UserScript==\nrun();',
  );
  assert.equal(userScriptFromParsedFile(valid, { id: 'valid' }).matchType, 'pattern');
});
