import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'install-agent-guide.mjs');
const BEGIN = '<!-- chromabridge:begin -->';
const END = '<!-- chromabridge:end -->';
const LEGACY_BEGIN = '<!-- chrome-mcp-plus:begin -->';
const LEGACY_END = '<!-- chrome-mcp-plus:end -->';

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'cmp-agent-guide-'));
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture","private":true}\n');
  return dir;
}

function count(text, needle) {
  return text.split(needle).length - 1;
}

function mkdirSyncForTest(dir) {
  mkdirSync(join(dir, '.claude'), { recursive: true });
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test('writes the guide and inserts one block into CLAUDE.md and AGENTS.md', () => {
  const dir = makeProject();
  try {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n\nKeep this line.\n');
    writeFileSync(join(dir, 'AGENTS.md'), '# Agents\n\nKeep this too.\n');

    const result = run(['--dir', dir]);
    assert.equal(result.status, 0, result.stderr);

    const guidePath = join(dir, '.claude', 'chromabridge.md');
    assert.ok(existsSync(guidePath), 'guide file should exist');
    const guide = readFileSync(guidePath, 'utf8');
    assert.match(guide, /^# ChromaBridge agent guide/m);
    assert.ok(guide.length > 3000, 'guide should be a real guide');
    assert.match(guide, /Always use `chrome_screenshot` for page, element, and full-page/);
    assert.match(guide, /Never script page JavaScript\s+canvas\/blob\/data-URL downloads/);
    assert.match(guide, /`savePng:true` is opt-in/);

    for (const name of ['CLAUDE.md', 'AGENTS.md']) {
      const text = readFileSync(join(dir, name), 'utf8');
      assert.equal(count(text, BEGIN), 1, `${name} should have one begin marker`);
      assert.equal(count(text, END), 1, `${name} should have one end marker`);
      assert.match(text, /Keep th/, `${name} outside text should be preserved`);
      assert.match(text, /chromabridge/, `${name} should mention the server`);
      assert.match(text, /chrome_screenshot/, `${name} should route screenshots`);
      assert.match(text, /canvas\/blob\/data-URL downloads/, `${name} should forbid JS captures`);
      assert.ok(text.endsWith('\n'), `${name} should keep a trailing newline`);
    }
  } finally {
    cleanup(dir);
  }
});

test('re-running is byte-idempotent', () => {
  const dir = makeProject();
  try {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n');
    writeFileSync(join(dir, 'AGENTS.md'), '# Agents\n');
    const files = ['CLAUDE.md', 'AGENTS.md', '.claude/chromabridge.md'];

    assert.equal(run(['--dir', dir]).status, 0);
    const first = files.map((file) => readFileSync(join(dir, file)));

    const secondRun = run(['--dir', dir]);
    assert.equal(secondRun.status, 0, secondRun.stderr);
    const second = files.map((file) => readFileSync(join(dir, file)));

    assert.deepEqual(second, first);
    assert.equal(count(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), BEGIN), 1);
  } finally {
    cleanup(dir);
  }
});

test('refuses the home directory and bare non-project directories', () => {
  const home = run(['--dir', homedir()]);
  assert.notEqual(home.status, 0);
  assert.match(home.stderr, /home directory/i);

  const dir = mkdtempSync(join(tmpdir(), 'cmp-agent-guide-bare-'));
  try {
    const bare = run(['--dir', dir]);
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr, /Not a project root/i);
    assert.equal(existsSync(join(dir, '.claude')), false);

    const forced = run(['--dir', dir, '--force']);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(existsSync(join(dir, '.claude', 'chromabridge.md')));
  } finally {
    cleanup(dir);
  }
});

test('--print writes nothing and prints the guide', () => {
  const dir = makeProject();
  try {
    const result = run(['--dir', dir, '--print']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^# ChromaBridge agent guide/m);
    assert.match(result.stdout, /Tool profiles/);
    assert.match(result.stdout, /Always use `chrome_screenshot`/);
    assert.equal(existsSync(join(dir, '.claude')), false);
  } finally {
    cleanup(dir);
  }
});

test('accepts a bare -- separator forwarded by package managers', () => {
  const dir = makeProject();
  try {
    const result = run(['--', '--dir', dir, '--print']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^# ChromaBridge agent guide/m);
    assert.equal(existsSync(join(dir, '.claude')), false);
  } finally {
    cleanup(dir);
  }
});

test('--no-claude leaves agent files alone and prints the block', () => {
  const dir = makeProject();
  try {
    const claudePath = join(dir, 'CLAUDE.md');
    const before = '# Rules\n\nDo not touch.\n';
    writeFileSync(claudePath, before);

    const result = run(['--dir', dir, '--no-claude']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /<!-- chromabridge:begin -->/);
    assert.match(result.stdout, /<!-- chromabridge:end -->/);
    assert.match(result.stdout, /always use `chrome_screenshot`/i);
    assert.match(result.stdout, /canvas\/blob\/data-URL downloads/);
    assert.equal(readFileSync(claudePath, 'utf8'), before);
    assert.ok(existsSync(join(dir, '.claude', 'chromabridge.md')));
  } finally {
    cleanup(dir);
  }
});

test('--init creates CLAUDE.md when absent', () => {
  const dir = makeProject();
  try {
    const result = run(['--dir', dir, '--init']);
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
    assert.equal(count(text, BEGIN), 1);
    assert.equal(count(text, END), 1);
  } finally {
    cleanup(dir);
  }
});

test('collapses duplicate marker blocks and preserves outside text', () => {
  const dir = makeProject();
  try {
    const claudePath = join(dir, 'CLAUDE.md');
    const oldBlock = `${BEGIN}\nold content\n${END}`;
    writeFileSync(claudePath, `top\n\n${oldBlock}\n\nmiddle\n\n${oldBlock}\n\nbottom\n`);

    const result = run(['--dir', dir]);
    assert.equal(result.status, 0, result.stderr);

    const text = readFileSync(claudePath, 'utf8');
    assert.equal(count(text, BEGIN), 1);
    assert.equal(count(text, END), 1);
    assert.match(text, /^top\n/);
    assert.match(text, /middle/);
    assert.ok(text.endsWith('bottom\n'));
    assert.doesNotMatch(text, /old content/);
  } finally {
    cleanup(dir);
  }
});

test('refuses an --out path outside the project', () => {
  const dir = makeProject();
  const outside = resolve(dir, '..', `cmp-agent-guide-escape-${basename(dir)}.md`);
  try {
    const result = run(['--dir', dir, '--out', `../${basename(outside)}`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /outside the project/i);
    assert.equal(existsSync(outside), false);
  } finally {
    cleanup(dir);
    rmSync(outside, { force: true });
  }
});

test('migrates a legacy guide file and legacy marker blocks', () => {
  const dir = makeProject();
  try {
    const legacyGuidePath = join(dir, '.claude', 'chrome-mcp-plus.md');
    const claudePath = join(dir, 'CLAUDE.md');
    const legacyBlock = `${LEGACY_BEGIN}\nlegacy content\n${LEGACY_END}`;
    writeFileSync(claudePath, `# Rules\n\n${legacyBlock}\n\nKeep this line.\n`, {
      encoding: 'utf8',
    });
    mkdirSyncForTest(dir);
    writeFileSync(legacyGuidePath, '# legacy guide\n');

    const result = run(['--dir', dir]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Removed legacy guide/);

    const guidePath = join(dir, '.claude', 'chromabridge.md');
    assert.ok(existsSync(guidePath), 'new guide file should exist');
    assert.equal(existsSync(legacyGuidePath), false, 'legacy guide should be removed');

    const text = readFileSync(claudePath, 'utf8');
    assert.equal(count(text, BEGIN), 1);
    assert.equal(count(text, END), 1);
    assert.equal(count(text, LEGACY_BEGIN), 0);
    assert.equal(count(text, LEGACY_END), 0);
    assert.match(text, /Keep this line\./);
    assert.doesNotMatch(text, /legacy content/);
    assert.match(text, /chromabridge/);

    const again = run(['--dir', dir]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readFileSync(claudePath, 'utf8'), text, 're-run should be idempotent');
  } finally {
    cleanup(dir);
  }
});

test('replaces legacy markers when new markers also exist', () => {
  const dir = makeProject();
  try {
    mkdirSyncForTest(dir);
    const legacyGuidePath = join(dir, '.claude', 'chrome-mcp-plus.md');
    writeFileSync(legacyGuidePath, '# legacy guide\n');
    const claudePath = join(dir, 'CLAUDE.md');
    writeFileSync(
      claudePath,
      `${BEGIN}\nold new block\n${END}\n\nmiddle\n\n${LEGACY_BEGIN}\nold legacy block\n${LEGACY_END}\n`,
    );

    const result = run(['--dir', dir]);
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(claudePath, 'utf8');
    assert.equal(count(text, BEGIN), 1);
    assert.equal(count(text, LEGACY_BEGIN), 0);
    assert.match(text, /middle/);
    assert.doesNotMatch(text, /old new block|old legacy block/);
  } finally {
    cleanup(dir);
  }
});

test('refuses an unmatched legacy end marker', () => {
  const dir = makeProject();
  try {
    const claudePath = join(dir, 'CLAUDE.md');
    writeFileSync(claudePath, `# Rules\n\n${LEGACY_END}\n`);
    const result = run(['--dir', dir]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /without a preceding/);
  } finally {
    cleanup(dir);
  }
});
