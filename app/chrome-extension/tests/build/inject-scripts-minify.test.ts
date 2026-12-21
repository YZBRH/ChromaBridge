// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import {
  assertMinified,
  listInjectScripts,
  minifyInjectScript,
  minifyInjectScriptsInDir,
  verifyMinifiedInjectScripts,
} from '../../build/inject-scripts-minify';

const extensionRoot = fileURLToPath(new URL('../..', import.meta.url));
const sourceDir = join(extensionRoot, 'inject-scripts');
const productionOutputDir = join(extensionRoot, '.output', 'chrome-mv3', 'inject-scripts');
// Budget covers every injected helper. The form engine (labels, custom widgets,
// probe/dryRun) added ~22 KiB minified; keep a small allowance above the current
// total (≈269 KiB) so unrelated changes do not fail, while still catching runaway
// growth.
const MAX_TOTAL_MINIFIED_BYTES = 272 * 1024;
// The production-output guard compares against a build artifact, so it is only
// meaningful right after a build. Normal runs skip it; CI sets this flag after
// `pnpm build:standalone`, and when the flag is set a missing `.output` is a
// hard failure rather than a silent skip.
const verifyProductionOutput = process.env.CHROME_MCP_VERIFY_PRODUCTION_OUTPUT === '1';

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function nodeCheck(file: string): void {
  // Throws with the compiler diagnostics in `stderr` on failure.
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

describe('inject-scripts source', () => {
  it('every source file passes `node --check`', async () => {
    const files = await listInjectScripts(sourceDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(() => nodeCheck(join(sourceDir, file)), file).not.toThrow();
    }
  });

  it('every source file shrinks, becomes single-line, and passes syntax check', async () => {
    const files = await listInjectScripts(sourceDir);
    for (const file of files) {
      const source = await readFile(join(sourceDir, file), 'utf8');
      const minified = await minifyInjectScript(source, file);

      assertMinified(file, source, minified);
      // Verify the exact shipped artifact parses with Node, not just vm.Script.
      const outDir = await makeTempDir('inject-min-');
      const outFile = join(outDir, file);
      await writeFile(outFile, minified, 'utf8');
      expect(() => nodeCheck(outFile), file).not.toThrow();
    }
  });

  it('preserves window.__* guards and window property names', async () => {
    const files = await listInjectScripts(sourceDir);
    for (const file of files) {
      const source = await readFile(join(sourceDir, file), 'utf8');
      const minified = await minifyInjectScript(source, file);

      const windowProps = new Set(
        [...source.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]),
      );
      expect(windowProps.size, file).toBeGreaterThan(0);
      for (const prop of windowProps) {
        expect(minified, `${file} dropped/renamed window.${prop}`).toContain(prop);
      }
    }
  });

  it('total minified size stays within the 272 KiB target', async () => {
    const files = await listInjectScripts(sourceDir);
    let minifiedBytes = 0;
    let sourceBytes = 0;

    for (const file of files) {
      const source = await readFile(join(sourceDir, file), 'utf8');
      const minified = await minifyInjectScript(source, file);
      sourceBytes += Buffer.byteLength(source, 'utf8');
      minifiedBytes += Buffer.byteLength(minified, 'utf8');
    }

    expect(
      minifiedBytes,
      `${sourceBytes} B -> ${minifiedBytes} B (${(minifiedBytes / 1024).toFixed(1)} KiB)`,
    ).toBeLessThanOrEqual(MAX_TOTAL_MINIFIED_BYTES);
  });

  it('minification only writes to the output directory', async () => {
    const before = await Promise.all(
      (await listInjectScripts(sourceDir)).map(async (file) => ({
        file,
        content: await readFile(join(sourceDir, file), 'utf8'),
      })),
    );

    const outDir = await makeTempDir('inject-out-');
    const report = await minifyInjectScriptsInDir(sourceDir, outDir);
    expect(report.minifiedBytes).toBeLessThan(report.sourceBytes);

    for (const { file, content } of before) {
      expect(await readFile(join(sourceDir, file), 'utf8'), file).toBe(content);
    }
  });
});

describe('inject-scripts build guard', () => {
  it('rejects an output directory that still contains verbatim sources', async () => {
    const outDir = await makeTempDir('inject-unminified-');
    // Simulate a build where the copy step ran but minification did not.
    await cp(sourceDir, outDir, { recursive: true });

    await expect(verifyMinifiedInjectScripts(sourceDir, outDir)).rejects.toThrow(
      /not the expected minified output/,
    );
  });

  it('rejects unminified files without a source counterpart', async () => {
    const outDir = await makeTempDir('inject-unknown-');
    const files = await listInjectScripts(sourceDir);
    const source = await readFile(join(sourceDir, files[0]), 'utf8');
    const minified = await minifyInjectScript(source, files[0]);
    await writeFile(join(outDir, files[0]), minified, 'utf8');
    await writeFile(join(outDir, 'stray-unminified.js'), source, 'utf8');

    await expect(minifyInjectScriptsInDir(sourceDir, outDir)).rejects.toThrow(
      /unexpected unminified file/,
    );
  });

  it.runIf(verifyProductionOutput)(
    'production output exists and is the deterministic minified artifact',
    async () => {
      expect(
        existsSync(productionOutputDir),
        `production output missing: ${productionOutputDir}. Run ` +
          '`pnpm build:standalone` before setting CHROME_MCP_VERIFY_PRODUCTION_OUTPUT=1.',
      ).toBe(true);

      const report = await verifyMinifiedInjectScripts(sourceDir, productionOutputDir);
      expect(report.minifiedBytes).toBeLessThanOrEqual(MAX_TOTAL_MINIFIED_BYTES);

      for (const file of await listInjectScripts(productionOutputDir)) {
        expect(() => nodeCheck(join(productionOutputDir, file)), file).not.toThrow();
      }
    },
  );
});
