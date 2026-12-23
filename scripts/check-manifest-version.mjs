#!/usr/bin/env node
/**
 * Verify that the version stamped into source, package metadata, built artifacts
 * and the changelog agrees with the root package.json version.
 *
 *   node scripts/check-manifest-version.mjs [--manifest <path>] [--root <dir>]
 *
 * Defaults:
 *   root     = repository root
 *   manifest = app/chrome-extension/.output/chrome-mv3/manifest.json
 *              (WXT runs with the extension package as its working directory)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/** Parse `export const PRODUCT_VERSION = '1.2.3';` from the native constant file. */
function readProductVersion(filePath) {
  const source = readFileSync(filePath, 'utf8');
  const match = source.match(/export\s+const\s+PRODUCT_VERSION\s*=\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

/** Parse the first `## [x.y.z] ...` heading from CHANGELOG.md. */
function readLatestChangelogVersion(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const match = text.match(/^##\s+\[?v?(\d+\.\d+\.\d+(?:[-+][^\s\]]+)?)\]?(?:\s|$|[-—(])/m);
  return match ? match[1] : null;
}

/**
 * Compare the root package version with every workspace package, the built
 * extension manifest, the native PRODUCT_VERSION constant and the latest
 * CHANGELOG entry. Returns a structured result instead of exiting so the same
 * logic can be covered by tests.
 */
export function checkManifestVersion(options = {}) {
  const root = resolve(options.root ?? scriptRoot);
  const manifestPath = resolve(
    options.manifestPath ?? join(root, 'app/chrome-extension/.output/chrome-mv3/manifest.json'),
  );
  if (!existsSync(manifestPath)) {
    return { ok: false, missingManifest: true, manifestPath, root, mismatches: [] };
  }

  const rootPkg = readJson(join(root, 'package.json'));
  const targets = [
    ['extension package', join(root, 'app/chrome-extension/package.json')],
    ['native package', join(root, 'app/native-server/package.json')],
    ['shared package', join(root, 'packages/shared/package.json')],
    ['manifest', manifestPath],
  ];
  const expected = rootPkg.version;
  const mismatches = [];
  for (const [label, filePath] of targets) {
    if (!existsSync(filePath)) {
      mismatches.push(`${label}: missing (${filePath})`);
      continue;
    }
    const actual = readJson(filePath).version;
    if (actual !== expected) {
      mismatches.push(`${label}: ${actual ?? '(missing)'}`);
    }
  }

  const constantPath = join(root, 'app/native-server/src/constant/index.ts');
  if (!existsSync(constantPath)) {
    mismatches.push(`native PRODUCT_VERSION: missing (${constantPath})`);
  } else {
    const actual = readProductVersion(constantPath);
    if (actual !== expected) {
      mismatches.push(`native PRODUCT_VERSION: ${actual ?? '(missing)'}`);
    }
  }

  const changelogPath = join(root, 'CHANGELOG.md');
  if (!existsSync(changelogPath)) {
    mismatches.push(`changelog latest: missing (${changelogPath})`);
  } else {
    const actual = readLatestChangelogVersion(changelogPath);
    if (actual !== expected) {
      mismatches.push(`changelog latest: ${actual ?? '(missing)'}`);
    }
  }

  return { ok: mismatches.length === 0, expected, root, manifestPath, mismatches };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--manifest') {
      const value = argv[i + 1];
      if (!value) throw new Error('--manifest requires a path');
      options.manifestPath = value;
      i += 1;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value) throw new Error('--root requires a directory');
      options.root = value;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[version-check] ${error.message}`);
    process.exit(2);
  }
  if (options.help) {
    console.log(
      'Usage: node scripts/check-manifest-version.mjs [--manifest <path>] [--root <dir>]',
    );
    return;
  }
  const result = checkManifestVersion(options);
  if (result.missingManifest) {
    console.error(`[version-check] manifest not found: ${result.manifestPath}`);
    process.exit(1);
  }
  if (!result.ok) {
    console.error(`[version-check] expected ${result.expected}, got:`);
    for (const item of result.mismatches) console.error(`  - ${item}`);
    process.exit(1);
  }
  console.log(
    `[version-check] ${result.expected} matches package.json, workspace packages, built manifest, PRODUCT_VERSION and CHANGELOG`,
  );
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === resolve(fileURLToPath(import.meta.url))) {
  main();
}
