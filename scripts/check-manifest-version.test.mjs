import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkManifestVersion } from './check-manifest-version.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'check-manifest-version.mjs');

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function makeFixture(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cmp-version-check-'));
  const version = options.version ?? '9.8.7';
  writeJson(join(root, 'package.json'), { name: 'fixture', version });
  writeJson(join(root, 'app/chrome-extension/package.json'), {
    name: 'extension',
    version: options.extensionVersion ?? version,
  });
  writeJson(join(root, 'app/native-server/package.json'), {
    name: 'bridge',
    version: options.nativeVersion ?? version,
  });
  writeJson(join(root, 'packages/shared/package.json'), {
    name: 'shared',
    version: options.sharedVersion ?? version,
  });
  const manifestPath = join(root, 'app/chrome-extension/.output/chrome-mv3/manifest.json');
  writeJson(manifestPath, { manifest_version: 3, version: options.manifestVersion ?? version });
  mkdirSync(join(root, 'app/native-server/src/constant'), { recursive: true });
  writeFileSync(
    join(root, 'app/native-server/src/constant/index.ts'),
    `export enum NATIVE_MESSAGE_TYPE {}\n\nexport const PRODUCT_VERSION = '${options.productVersion ?? version}';\n`,
  );
  writeFileSync(
    join(root, 'CHANGELOG.md'),
    `# Changelog\n\n## [${options.changelogVersion ?? version}] - 2026-01-01\n\n- noted\n\n## [0.0.1] - 2025-01-01\n`,
  );
  return { root, manifestPath };
}

test('passes when root, packages, manifest, PRODUCT_VERSION and CHANGELOG agree', () => {
  const fixture = makeFixture();
  try {
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, true);
    assert.deepEqual(result.mismatches, []);
    assert.equal(result.expected, '9.8.7');
    assert.equal(result.mismatches.length, 0);

    const run = spawnSync(
      process.execPath,
      [script, '--root', fixture.root, '--manifest', fixture.manifestPath],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /9\.8\.7/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports a shared package version mismatch', () => {
  const fixture = makeFixture({ sharedVersion: '9.8.6' });
  try {
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, false);
    assert.ok(
      result.mismatches.some((item) => item === 'shared package: 9.8.6'),
      JSON.stringify(result.mismatches),
    );

    const run = spawnSync(
      process.execPath,
      [script, '--root', fixture.root, '--manifest', fixture.manifestPath],
      { encoding: 'utf8' },
    );
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /shared package: 9\.8\.6/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports extension, native and manifest mismatches', () => {
  const fixture = makeFixture({
    extensionVersion: '1.0.0',
    nativeVersion: '1.0.1',
    manifestVersion: '1.0.2',
  });
  try {
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, false);
    assert.deepEqual(result.mismatches, [
      'extension package: 1.0.0',
      'native package: 1.0.1',
      'manifest: 1.0.2',
    ]);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports a missing manifest path', () => {
  const fixture = makeFixture();
  try {
    const result = checkManifestVersion({
      root: fixture.root,
      manifestPath: join(fixture.root, 'does-not-exist/manifest.json'),
    });
    assert.equal(result.ok, false);
    assert.equal(result.missingManifest, true);

    const run = spawnSync(
      process.execPath,
      [script, '--root', fixture.root, '--manifest', join(fixture.root, 'missing.json')],
      { encoding: 'utf8' },
    );
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /manifest not found/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports a PRODUCT_VERSION constant mismatch', () => {
  const fixture = makeFixture({ productVersion: '9.8.0' });
  try {
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, false);
    assert.ok(
      result.mismatches.some((item) => item === 'native PRODUCT_VERSION: 9.8.0'),
      JSON.stringify(result.mismatches),
    );

    const run = spawnSync(
      process.execPath,
      [script, '--root', fixture.root, '--manifest', fixture.manifestPath],
      { encoding: 'utf8' },
    );
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /native PRODUCT_VERSION: 9\.8\.0/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports a CHANGELOG latest-version mismatch', () => {
  const fixture = makeFixture({ changelogVersion: '9.8.1' });
  try {
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, false);
    assert.ok(
      result.mismatches.some((item) => item === 'changelog latest: 9.8.1'),
      JSON.stringify(result.mismatches),
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('reports missing PRODUCT_VERSION and CHANGELOG sources', () => {
  const fixture = makeFixture();
  try {
    rmSync(join(fixture.root, 'CHANGELOG.md'));
    writeFileSync(join(fixture.root, 'app/native-server/src/constant/index.ts'), 'export {};\n');
    const result = checkManifestVersion(fixture);
    assert.equal(result.ok, false);
    assert.ok(
      result.mismatches.some((item) => item === 'native PRODUCT_VERSION: (missing)'),
      JSON.stringify(result.mismatches),
    );
    assert.ok(
      result.mismatches.some((item) => item.startsWith('changelog latest: missing')),
      JSON.stringify(result.mismatches),
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('repository packages and built manifest agree when the build exists', () => {
  const repoRoot = resolve(here, '..');
  const manifestPath = join(repoRoot, 'app/chrome-extension/.output/chrome-mv3/manifest.json');
  const result = checkManifestVersion({ root: repoRoot, manifestPath });
  if (result.missingManifest) return; // clean checkout without a build: covered by CI build step
  assert.equal(result.ok, true, JSON.stringify(result.mismatches));
});
