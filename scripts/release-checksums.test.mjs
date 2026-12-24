import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'release-checksums.mjs');

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('checksums only current release artifacts and ignores stale ASCII doc names', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chromabridge-checksums-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'LICENSES'));
  for (const name of [
    'chromabridge-extension-v9.8.7.zip',
    'chromabridge-bridge-v9.8.7.mjs',
    '使用说明.md',
    '插件编写手册.md',
    'TOOLS.md',
    'mcp-config.example.json',
    'RELEASE_NOTES.md',
    'SECURITY.md',
    'THIRD_PARTY_NOTICES.md',
    'LICENSE',
    'LICENSES/GPL-3.0.txt',
    'LICENSES/MPL-2.0.txt',
    'INSTALL_zh.md',
    'USERSCRIPT_GUIDE_zh.md',
  ]) {
    writeFileSync(join(dir, name), `${name}\n`);
  }

  const result = run(['--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const sums = readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8');
  const names = sums
    .trim()
    .split('\n')
    .map((line) => line.slice(66));
  assert.equal(names.length, 12);
  assert.ok(!names.includes('INSTALL_zh.md'));
  assert.ok(!names.includes('USERSCRIPT_GUIDE_zh.md'));
  assert.ok(names.includes('使用说明.md'));
  assert.ok(names.includes('插件编写手册.md'));
});

test('rejects a missing --dir value instead of touching the default release directory', () => {
  const result = run(['--dir']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--dir requires a value/);
});
