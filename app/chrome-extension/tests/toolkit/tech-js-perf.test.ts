// @vitest-environment node
/**
 * JS-evidence scaling regression guard.
 *
 * `testJsMap` used to rebuild the normalized globals map from
 * `Object.entries(evidence.js)` for every technology. With the real dataset
 * (3,364 technologies carrying `js` rules over 5,642 unique globals) that made
 * one scan quadratic: ~11.5s at 5,642 globals versus ~30ms once the map is
 * built once per scan. These thresholds are far above the measured cost but far
 * below the regression, so they stay stable on shared CI without letting the
 * quadratic rebuild return.
 *
 * Numbers from the run that introduced this guard (median of 5, node):
 *   0 globals: ~14ms, 100: ~12ms, 500: ~16ms, 1000: ~16ms, 5642: ~33ms.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectTechnologies,
  detectTechnologiesAsync,
  normalizeJsEvidence,
  type TechDb,
  type TechDetection,
  type TechEvidence,
} from '@/common/toolkit/tech-matcher';

const db = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/toolkit/tech/db.scan.json'), 'utf8'),
) as TechDb;

/** Unique `js` rule keys in dataset order: the globals a hostile page can expose. */
const jsKeys: string[] = [];
{
  const seen = new Set<string>();
  for (const tech of Object.values(db.technologies)) {
    if (!tech.js) continue;
    for (const key of Object.keys(tech.js)) {
      if (seen.has(key)) continue;
      seen.add(key);
      jsKeys.push(key);
    }
  }
}

function evidenceWithGlobals(count: number): TechEvidence {
  const js: Record<string, string> = {};
  for (let index = 0; index < count; index += 1) js[jsKeys[index]] = 'object';
  return {
    url: 'https://example.test/',
    html: '',
    meta: {},
    scriptSrcs: [],
    inlineScripts: [],
    text: '',
    cookies: {},
    headers: {},
    js,
    xhr: [],
    css: [],
    resource: [],
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measure(count: number, runs = 5): number {
  const samples: number[] = [];
  for (let index = 0; index < runs; index += 1) {
    const start = performance.now();
    detectTechnologies(db, evidenceWithGlobals(count));
    samples.push(performance.now() - start);
  }
  return median(samples);
}

function pick(detections: TechDetection[]) {
  return detections.map((item) => ({
    name: item.name,
    confidence: item.confidence,
    version: item.version ?? '',
  }));
}

describe('JS evidence scaling', () => {
  it('builds the normalized globals map once per scan', () => {
    // Reproduce the reported 5,642-global page.
    expect(jsKeys.length).toBeGreaterThanOrEqual(5_000);

    // Warm the regex cache and V8 feedback before timing.
    detectTechnologies(db, evidenceWithGlobals(0));
    detectTechnologies(db, evidenceWithGlobals(100));

    const zero = measure(0);
    const hundred = measure(100);
    const fiveHundred = measure(500);
    const thousand = measure(1_000);
    const full = measure(jsKeys.length);

    console.log(
      JSON.stringify({
        globals: jsKeys.length,
        zeroMs: Number(zero.toFixed(2)),
        hundredMs: Number(hundred.toFixed(2)),
        fiveHundredMs: Number(fiveHundred.toFixed(2)),
        thousandMs: Number(thousand.toFixed(2)),
        fullMs: Number(full.toFixed(2)),
      }),
    );

    // A per-technology rebuild made this ~11.5s. Keep a wide margin for shared
    // CI while still failing hard on any return to quadratic behavior. The
    // measured cost is ~30ms; the target is <50ms on a quiet machine.
    expect(full).toBeLessThan(250);
  }, 120_000);

  it('accepts a precomputed normalized map without changing detections', () => {
    const evidence = evidenceWithGlobals(jsKeys.length);
    const baseline = detectTechnologies(db, evidence);
    const precomputed = detectTechnologies(db, evidence, {
      jsEvidence: normalizeJsEvidence(evidence.js),
    });
    expect(pick(precomputed)).toEqual(pick(baseline));
    expect(precomputed.length).toBeGreaterThan(0);
  });

  it('yields in small slices and matches the synchronous result', async () => {
    const evidence = evidenceWithGlobals(jsKeys.length);
    const sync = detectTechnologies(db, evidence);

    let yields = 0;
    let maxSliceMs = 0;
    let last = performance.now();
    const asyncResult = await detectTechnologiesAsync(db, evidence, {
      batchSize: 250,
      yieldToMain: async () => {
        const now = performance.now();
        maxSliceMs = Math.max(maxSliceMs, now - last);
        last = now;
        yields += 1;
      },
    });

    expect(pick(asyncResult)).toEqual(pick(sync));
    expect(yields).toBeGreaterThan(0);
    // Pre-fix, a 250-technology batch took ~370ms; now a whole scan is ~30ms.
    expect(maxSliceMs).toBeLessThan(100);
  }, 120_000);
});
