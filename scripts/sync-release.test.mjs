import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkRelease,
  expectedChecksumFiles,
  main,
  parseArgs,
  requiredSourcePaths,
  runSync,
  updateReadmeText,
  validateVersion,
  verifyChecksums,
} from './sync-release.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '9.8.7';

function write(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function fixtureReadme() {
  return [
    '# 霁桥 ChromaBridge — Releases',
    '',
    '> 发布要求说明。',
    '',
    '## v1.0.0（最新；旧版）',
    '',
    '> 旧版说明。',
    '',
    '| 文件 | 说明 |',
    '| --- | --- |',
    '| old | old |',
    '',
    '- 体积：扩展 zip 1 B（1 个 zip 条目；解包 1 B / 1 文件），转发器 1 B。',
    '',
    '## 历史版本',
    '',
    '### v0.9.0',
    '',
  ].join('\n');
}

function makeFixture({ readme = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'chromabridge-sync-release-'));
  write(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version: VERSION }, null, 2)}\n`,
  );
  write(
    join(dir, 'CHANGELOG.md'),
    `# Changelog\n\n## [${VERSION}] - 2026-01-01\n\n- fixture change\n`,
  );
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  for (const script of ['extract-release-notes.mjs', 'release-checksums.mjs']) {
    copyFileSync(join(repoRoot, 'scripts', script), join(dir, 'scripts', script));
  }
  write(
    join(dir, `app/chrome-extension/.output/chromabridge-extension-v${VERSION}.zip`),
    Buffer.from('PK-fake-zip-fixture'),
  );
  write(
    join(dir, 'app/native-server/dist-standalone/chromabridge-bridge.mjs'),
    '// bridge fixture\n',
  );
  for (const [rel, content] of [
    ['docs/INSTALL_zh.md', '# install\n'],
    ['docs/USERSCRIPT_GUIDE_zh.md', '# userscript guide\n'],
    ['docs/TOOLS.md', '# tools\n'],
    ['docs/mcp-config.example.json', '{"mcpServers":{}}\n'],
    ['SECURITY.md', '# security\n'],
    ['THIRD_PARTY_NOTICES.md', '# notices\n'],
    ['LICENSE', 'MIT\n'],
    ['LICENSES/GPL-3.0.txt', 'GPL-3.0\n'],
    ['LICENSES/MPL-2.0.txt', 'MPL-2.0\n'],
  ]) {
    write(join(dir, rel), content);
  }
  if (readme) write(join(dir, 'releases/README.md'), fixtureReadme());
  return dir;
}

test('parseArgs validates --version and rejects path traversal or option-like values', () => {
  assert.deepEqual(parseArgs([]), { check: false, readme: true, version: undefined });
  assert.deepEqual(parseArgs(['--version', 'v9.8.7', '--check', '--no-readme']), {
    check: true,
    readme: false,
    version: '9.8.7',
  });
  assert.equal(validateVersion('1.2.3'), '1.2.3');
  assert.throws(() => validateVersion('../..'), /invalid version/);
  assert.throws(() => validateVersion('v1.2.3/../../x'), /invalid version/);
  assert.throws(() => parseArgs(['--version', '../..']), /invalid version/);
  assert.throws(() => parseArgs(['--version', '--check']), /invalid version/);
  assert.throws(() => parseArgs(['--version']), /requires a value/);
});

test('CLI rejects a malicious --version before touching the filesystem', () => {
  const result = spawnSync(
    process.execPath,
    [join(repoRoot, 'scripts/sync-release.mjs'), '--version', '../..', '--check'],
    { encoding: 'utf8' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid version/);
});

test('sync + check succeed on a clean fixture and checksum list has the 12 expected entries', (t) => {
  const dir = makeFixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.ok(requiredSourcePaths(VERSION).includes('docs/USERSCRIPT_GUIDE_zh.md'));
  const count = runSync(dir, VERSION);
  assert.equal(count, 12);
  assert.equal(expectedChecksumFiles(VERSION).length, 12);
  const targetDir = join(dir, 'releases', `v${VERSION}`);
  assert.equal(readFileSync(join(targetDir, '使用说明.md'), 'utf8'), '# install\n');
  assert.equal(readFileSync(join(targetDir, '插件编写手册.md'), 'utf8'), '# userscript guide\n');
  assert.ok(!existsSync(join(targetDir, 'USERSCRIPT_GUIDE_zh.md')));
  assert.deepEqual(checkRelease(dir, VERSION), []);
  assert.equal(main(['--version', VERSION, '--check'], dir), 0);
});

test('sync inserts a new version above the previous latest and demotes its marker', (t) => {
  const dir = makeFixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  runSync(dir, VERSION);
  const readme = readFileSync(join(dir, 'releases/README.md'), 'utf8');
  const newIndex = readme.indexOf(`## v${VERSION}（最新；本地同步）`);
  const oldIndex = readme.indexOf('## v1.0.0（旧版）');
  assert.ok(newIndex >= 0, 'new version heading should be present');
  assert.ok(oldIndex > newIndex, 'new version should be inserted before the previous version');
  assert.ok(readme.includes(`<!-- sync-release:v${VERSION} -->`));
  assert.ok(!readme.includes('## v1.0.0（最新；旧版）'));
  assert.ok(readme.includes('57 个工具'));

  // Re-rendering the same version is idempotent.
  assert.equal(
    updateReadmeText(
      join(dir, 'releases/README.md'),
      VERSION,
      join(dir, 'releases', `v${VERSION}`),
    ),
    readme,
  );
});

test('sync creates releases/README.md when missing; check reports a missing README', (t) => {
  const dir = makeFixture({ readme: false });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  runSync(dir, VERSION);
  assert.ok(readFileSync(join(dir, 'releases/README.md'), 'utf8').includes(`## v${VERSION}`));
  assert.deepEqual(checkRelease(dir, VERSION), []);

  unlinkSync(join(dir, 'releases/README.md'));
  assert.deepEqual(checkRelease(dir, VERSION), ['missing releases/README.md']);
});

test('check reports missing release files', (t) => {
  const dir = makeFixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  runSync(dir, VERSION);
  unlinkSync(join(dir, 'releases', `v${VERSION}`, 'LICENSE'));
  const problems = checkRelease(dir, VERSION);
  assert.ok(problems.includes('out of date: LICENSE'));
  assert.ok(problems.some((problem) => problem.includes('checksum target missing: LICENSE')));
});

test('verifyChecksums rejects extra lines, missing entries, unexpected names and truncated hashes', (t) => {
  const dir = makeFixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  runSync(dir, VERSION);
  const targetDir = join(dir, 'releases', `v${VERSION}`);
  const sumsPath = join(targetDir, 'SHA256SUMS.txt');
  const original = readFileSync(sumsPath, 'utf8');

  writeFileSync(sumsPath, `${original}${'a'.repeat(64)}  EXTRA.txt\n`);
  assert.throws(() => verifyChecksums(targetDir, VERSION), /has 13 entries, expected 12/);

  const withoutLicense = original
    .split('\n')
    .filter((line) => line && !line.endsWith('  LICENSE'))
    .join('\n');
  writeFileSync(sumsPath, `${withoutLicense}\n`);
  assert.throws(() => verifyChecksums(targetDir, VERSION), /has 11 entries, expected 12/);

  writeFileSync(sumsPath, original.replace(/[ ]{2}LICENSE$/m, '  EXTRA.txt'));
  assert.throws(() => verifyChecksums(targetDir, VERSION), /unexpected checksum entry: EXTRA\.txt/);

  writeFileSync(sumsPath, original.replace(/^[0-9a-f]{64}/m, 'abc123'));
  assert.throws(() => verifyChecksums(targetDir, VERSION), /invalid checksum line/);
});
