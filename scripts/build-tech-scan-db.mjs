#!/usr/bin/env node
/**
 * Build the scan-only technology fingerprint database.
 *
 * The content script only needs fields that participate in detection. Panel
 * enrichment (description/website/icon/...) is applied by the background, which
 * keeps loading the full db.json. Stripping the metadata from the scan copy cuts
 * the bytes transferred and JSON.parse() time on every page scan.
 *
 * Usage (from the repo root):
 *   node scripts/build-tech-scan-db.mjs
 *   node scripts/build-tech-scan-db.mjs --check   # fail if the file is stale
 *
 * The output is deterministic: technologies keep their source order (the
 * matcher uses that order as a tie-break) and only known fields are copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

export const DEFAULT_INPUT = path.join(
  repoRoot,
  'app/chrome-extension/public/toolkit/tech/db.json',
);
export const DEFAULT_OUTPUT = path.join(
  repoRoot,
  'app/chrome-extension/public/toolkit/tech/db.scan.json',
);

/**
 * Every TechDef field the matcher reads (directly or through the detection
 * result), plus `cats` which drives category names and `requiresCategory`.
 */
export const ALLOWED_TECH_FIELDS = new Set([
  'cats',
  'html',
  'meta',
  'scriptSrc',
  'scripts',
  'js',
  'dom',
  'headers',
  'cookies',
  'text',
  'url',
  'xhr',
  'css',
  'probe',
  'robots',
  'resource',
  'implies',
  'excludes',
  'requires',
  'requiresCategory',
  'hidden',
]);

/**
 * Descriptive metadata only. Dropped from the scan copy; the background's
 * full-dataset enrichment restores description/website/icon for the panel.
 */
export const STRIPPED_TECH_FIELDS = new Set([
  'description',
  'website',
  'icon',
  'cpe',
  'saas',
  'pricing',
  'oss',
  'dns',
  'certIssuer',
]);

/**
 * Build the scan-only database object from a parsed full database.
 * Throws on an unknown per-technology field so a future dataset update fails
 * the build instead of silently dropping evidence.
 */
export function buildScanDb(full) {
  if (!full || typeof full !== 'object' || !full.technologies) {
    throw new Error('input database has no `technologies` object');
  }
  const technologies = {};
  for (const [name, def] of Object.entries(full.technologies)) {
    if (!def || typeof def !== 'object') {
      throw new Error(`technology "${name}" is not an object`);
    }
    const kept = {};
    for (const key of Object.keys(def)) {
      if (ALLOWED_TECH_FIELDS.has(key)) {
        kept[key] = def[key];
      } else if (!STRIPPED_TECH_FIELDS.has(key)) {
        throw new Error(
          `unknown TechDef field "${key}" on "${name}"; update ALLOWED_TECH_FIELDS or ` +
            'STRIPPED_TECH_FIELDS in scripts/build-tech-scan-db.mjs',
        );
      }
    }
    technologies[name] = kept;
  }
  const out = {
    technologies,
    categories: full.categories ?? {},
  };
  // `groups` is not read by the matcher, but it is tiny and keeps the scan DB
  // shape-compatible with TechDb.
  if (full.groups !== undefined) out.groups = full.groups;
  return out;
}

export function serializeScanDb(scanDb) {
  return JSON.stringify(scanDb);
}

function parseArgs(argv) {
  const options = { input: DEFAULT_INPUT, output: DEFAULT_OUTPUT, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') options.check = true;
    else if (arg === '--input' || arg === '--output') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) throw new Error(`${arg} requires a value`);
      index += 1;
      options[arg === '--input' ? 'input' : 'output'] = path.resolve(value);
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      'Usage: node scripts/build-tech-scan-db.mjs [--check] [--input <db.json>] [--output <db.scan.json>]\n',
    );
    return;
  }

  const fullRaw = fs.readFileSync(options.input, 'utf8');
  const full = JSON.parse(fullRaw);
  const output = serializeScanDb(buildScanDb(full));

  if (options.check) {
    let current = '';
    try {
      current = fs.readFileSync(options.output, 'utf8');
    } catch {
      // Missing output is stale.
    }
    if (current !== output) {
      console.error(`[tech-scan-db] ${options.output} is stale; regenerate it.`);
      process.exitCode = 1;
      return;
    }
    console.log(`[tech-scan-db] up to date (${Buffer.byteLength(output)} bytes)`);
    return;
  }

  fs.writeFileSync(options.output, output);
  const before = Buffer.byteLength(fullRaw);
  const after = Buffer.byteLength(output);
  const reduction = ((1 - after / before) * 100).toFixed(1);
  const count = Object.keys(full.technologies).length;
  console.log(
    `[tech-scan-db] ${count} technologies: ${before.toLocaleString()} B -> ` +
      `${after.toLocaleString()} B (-${reduction}%)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(`[tech-scan-db] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
