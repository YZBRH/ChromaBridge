#!/usr/bin/env node
/**
 * Extract a release-notes section from CHANGELOG.md.
 *
 *   node scripts/extract-release-notes.mjs [--version <x.y.z>] [--out <file>]
 *
 * Reads the `## [<version>] ...` section (or `## <version> ...`) from
 * CHANGELOG.md. Writes to --out when given, otherwise prints to stdout.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = String(argOf('--version') || pkg.version).replace(/^v/, '');
const out = argOf('--out');
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const heading = new RegExp(`^##\\s+\\[?${escaped}\\]?(?:\\s|$|[-—(])`);

const lines = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
const start = lines.findIndex((line) => heading.test(line));
if (start < 0) {
  console.error(`[release-notes] version ${version} not found in CHANGELOG.md`);
  process.exit(1);
}
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^##\s/.test(lines[i])) {
    end = i;
    break;
  }
}
const body = `${lines.slice(start, end).join('\n').trimEnd()}\n`;
if (out) {
  writeFileSync(out, body);
  console.log(`[release-notes] wrote ${out} (${version})`);
} else {
  process.stdout.write(body);
}
