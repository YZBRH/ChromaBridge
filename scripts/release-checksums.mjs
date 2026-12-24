#!/usr/bin/env node
/**
 * Generate a sha256sum-compatible checksum file for a release directory.
 *
 *   node scripts/release-checksums.mjs [--dir <release-dir>] [--out <file>]
 *
 * Defaults to releases/v<package version>/SHA256SUMS.txt. Includes the extension
 * zip, the standalone bridge bundle, and the release docs/config when present.
 * Verify with: (cd <release-dir> && sha256sum -c SHA256SUMS.txt)
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let dirArg;
let outArg;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--dir' || arg === '--out') {
    const value = args[index + 1];
    if (!value || value.startsWith('-')) {
      console.error(`[checksums] ${arg} requires a value`);
      process.exit(2);
    }
    if (arg === '--dir') dirArg = value;
    else outArg = value;
    index += 1;
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node scripts/release-checksums.mjs [--dir <release-dir>] [--out <file>]');
    process.exit(0);
  } else {
    console.error(`[checksums] unknown option: ${arg}`);
    process.exit(2);
  }
}

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const dir = dirArg || join(root, 'releases', `v${version}`);
const out = outArg || join(dir, 'SHA256SUMS.txt');

if (!existsSync(dir) || !statSync(dir).isDirectory()) {
  console.error(`[checksums] release directory not found: ${dir}`);
  process.exit(1);
}

const DOCS = [
  '使用说明.md',
  '插件编写手册.md',
  'mcp-config.example.json',
  'RELEASE_NOTES.md',
  'SECURITY.md',
  'TOOLS.md',
  // The extension zip bundles the GPL-3.0 Wappalyzer dataset and MPL-2.0
  // axe-core; ship the third-party notices, project license and full license
  // texts alongside it.
  'THIRD_PARTY_NOTICES.md',
  'LICENSE',
];
const NESTED_DOCS = ['LICENSES/GPL-3.0.txt', 'LICENSES/MPL-2.0.txt'];
const flatEntries = readdirSync(dir)
  .filter((name) => name !== basename(out) && !name.startsWith('.'))
  .filter((name) => /\.(zip|mjs)$/.test(name) || DOCS.includes(name));
const nestedEntries = NESTED_DOCS.filter((name) => existsSync(join(dir, name)));
const entries = [...flatEntries, ...nestedEntries].sort((a, b) => {
  const rank = (name) => (/\.zip$/.test(name) ? 0 : /\.mjs$/.test(name) ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b, 'en');
});

if (!entries.length) {
  console.error(`[checksums] no release artifacts found in ${dir}`);
  process.exit(1);
}

const lines = entries.map((name) => {
  const hash = createHash('sha256')
    .update(readFileSync(join(dir, name)))
    .digest('hex');
  return `${hash}  ${name}`;
});

writeFileSync(out, lines.join('\n') + '\n');
console.log(`[checksums] wrote ${out} (${entries.length} files)`);
for (const line of lines) console.log(`  ${line}`);
