/**
 * Deterministic minification for `inject-scripts/*.js`.
 *
 * These files are classic scripts injected with `chrome.scripting.executeScript`
 * (ISOLATED world) or loaded as a MAIN-world file/web-accessible resource. They
 * are not ES modules, and several rely on `window.__*` guard properties and on
 * named globals assigned to `window` (e.g. `__generateAccessibilityTree`).
 *
 * Safety settings:
 * - `minifyWhitespace` / `minifySyntax` / `minifyIdentifiers` only.
 * - `toplevel` is deliberately NOT used (and the `transform` API does not accept
 *   it): top-level `var` / `let` / `const` / `function` / `class` names are kept
 *   by esbuild, so globals shared between classic scripts are never renamed.
 * - Property names are never mangled by esbuild, so `window.__*` guards survive.
 * - `target: chrome116` matches the extension baseline and avoids downleveling.
 * - `legalComments: none` + `charset: utf8` keep output small and deterministic.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { transform } from 'esbuild';

export const INJECT_SCRIPTS_DIRNAME = 'inject-scripts';

export const INJECT_SCRIPT_MINIFY_OPTIONS = {
  loader: 'js',
  target: 'chrome116',
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: true,
  legalComments: 'none',
  charset: 'utf8',
} as const;

export interface InjectScriptSize {
  file: string;
  sourceBytes: number;
  minifiedBytes: number;
}

export interface InjectScriptsMinifyReport {
  files: InjectScriptSize[];
  sourceBytes: number;
  minifiedBytes: number;
}

/** Sorted list of `.js` files directly inside `dir` (deterministic order). */
export async function listInjectScripts(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
}

/** Minify one classic inject script. Deterministic for identical input. */
export async function minifyInjectScript(source: string, file: string): Promise<string> {
  const result = await transform(source, {
    ...INJECT_SCRIPT_MINIFY_OPTIONS,
    sourcefile: file,
  });
  return result.code;
}

/**
 * Throws when `output` is not a syntactically valid, actually-minified version
 * of `source`. Used by the build plugin and by tests.
 */
export function assertMinified(file: string, source: string, output: string): void {
  if (output === source) {
    throw new Error(`[inject-scripts] ${file} was not minified (output is identical to source)`);
  }

  const sourceBytes = Buffer.byteLength(source, 'utf8');
  const outputBytes = Buffer.byteLength(output, 'utf8');
  if (outputBytes >= sourceBytes) {
    throw new Error(
      `[inject-scripts] ${file} did not shrink: ${sourceBytes} B -> ${outputBytes} B`,
    );
  }

  // Newlines inside template/string literals are legal after minification, so
  // compare line counts instead of requiring a single physical line.
  const sourceLines = source.split('\n').length;
  const outputLines = output.split('\n').length;
  if (sourceLines > 1 && outputLines >= sourceLines) {
    throw new Error(
      `[inject-scripts] ${file} still has ${outputLines} line(s) (source: ${sourceLines}); not minified`,
    );
  }

  // Classic-script syntax check (same grammar as `node --check` for these files).
  try {
    new Script(output, { filename: file });
  } catch (error) {
    throw new Error(
      `[inject-scripts] ${file} minified output failed syntax check: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * Minifies every `inject-scripts/*.js` from `sourceDir` into `outputDir`.
 * Only the build output is written; source files are never modified.
 */
export async function minifyInjectScriptsInDir(
  sourceDir: string,
  outputDir: string,
): Promise<InjectScriptsMinifyReport> {
  const files = await listInjectScripts(sourceDir);
  if (files.length === 0) {
    throw new Error(`[inject-scripts] no .js files found in ${sourceDir}`);
  }

  await mkdir(outputDir, { recursive: true });

  // Any JS already in the output that has no source counterpart is either stale
  // or was copied verbatim by another step; both are unsafe to ship.
  const outputFiles = await listInjectScripts(outputDir);
  const knownFiles = new Set(files);
  const unknown = outputFiles.filter((file) => !knownFiles.has(file));
  if (unknown.length > 0) {
    throw new Error(
      `[inject-scripts] unexpected unminified file(s) in ${outputDir}: ${unknown.join(', ')}`,
    );
  }

  const report: InjectScriptsMinifyReport = { files: [], sourceBytes: 0, minifiedBytes: 0 };

  for (const file of files) {
    const source = await readFile(join(sourceDir, file), 'utf8');
    const minified = await minifyInjectScript(source, file);
    assertMinified(file, source, minified);

    const outputPath = join(outputDir, file);
    const previous = await readFile(outputPath, 'utf8').catch(() => null);
    if (previous !== minified) {
      await writeFile(outputPath, minified, 'utf8');
    }

    const sourceBytes = Buffer.byteLength(source, 'utf8');
    const minifiedBytes = Buffer.byteLength(minified, 'utf8');
    report.files.push({ file, sourceBytes, minifiedBytes });
    report.sourceBytes += sourceBytes;
    report.minifiedBytes += minifiedBytes;
  }

  return report;
}

/**
 * Verifies an existing build output: every file must equal a fresh deterministic
 * minification of its source, be smaller, and pass a classic-script syntax check.
 */
export async function verifyMinifiedInjectScripts(
  sourceDir: string,
  outputDir: string,
): Promise<InjectScriptsMinifyReport> {
  const files = await listInjectScripts(sourceDir);
  if (files.length === 0) {
    throw new Error(`[inject-scripts] no .js files found in ${sourceDir}`);
  }

  const outputFiles = await listInjectScripts(outputDir);
  const knownFiles = new Set(files);
  const missing = files.filter((file) => !outputFiles.includes(file));
  const unknown = outputFiles.filter((file) => !knownFiles.has(file));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `[inject-scripts] output/source mismatch in ${outputDir}. ` +
        `missing: ${missing.join(', ') || '(none)'}; unexpected: ${unknown.join(', ') || '(none)'}`,
    );
  }

  const report: InjectScriptsMinifyReport = { files: [], sourceBytes: 0, minifiedBytes: 0 };

  for (const file of files) {
    const source = await readFile(join(sourceDir, file), 'utf8');
    const expected = await minifyInjectScript(source, file);
    const actual = await readFile(join(outputDir, file), 'utf8');

    if (actual !== expected) {
      throw new Error(
        `[inject-scripts] ${file} in ${outputDir} is not the expected minified output ` +
          `(${Buffer.byteLength(actual, 'utf8')} B vs expected ${Buffer.byteLength(expected, 'utf8')} B); ` +
          'rebuild the extension or check for a copy step that overwrote it',
      );
    }
    assertMinified(file, source, actual);

    report.files.push({
      file,
      sourceBytes: Buffer.byteLength(source, 'utf8'),
      minifiedBytes: Buffer.byteLength(actual, 'utf8'),
    });
    report.sourceBytes += report.files[report.files.length - 1].sourceBytes;
    report.minifiedBytes += report.files[report.files.length - 1].minifiedBytes;
  }

  return report;
}

const loggedOutputDirs = new Set<string>();

/**
 * WXT calls the `vite` config factory once per build pass (background, content
 * scripts, pages), so the plugin instance is recreated several times. Keep the
 * size report to one line per output directory per process.
 */
export function shouldLogInjectScriptsReport(outputDir: string): boolean {
  if (loggedOutputDirs.has(outputDir)) return false;
  loggedOutputDirs.add(outputDir);
  return true;
}

/** Human-readable one-line summary used by the Vite plugin log. */
export function formatInjectScriptsReport(report: InjectScriptsMinifyReport): string {
  const pct =
    report.sourceBytes === 0
      ? '0.0'
      : ((1 - report.minifiedBytes / report.sourceBytes) * 100).toFixed(1);
  return (
    `[inject-scripts] minified ${report.files.length} files: ` +
    `${formatBytes(report.sourceBytes)} -> ${formatBytes(report.minifiedBytes)} (${pct}% smaller)`
  );
}

export function formatBytes(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} B (${(bytes / 1024).toFixed(1)} KiB)`;
}

/** Resolves the default source and output directories for the extension. */
export function resolveInjectScriptDirs(projectRoot: string, outDir: string) {
  return {
    sourceDir: resolve(projectRoot, INJECT_SCRIPTS_DIRNAME),
    outputDir: resolve(outDir, INJECT_SCRIPTS_DIRNAME),
  };
}
