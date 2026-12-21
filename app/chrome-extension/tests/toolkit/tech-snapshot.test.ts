import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { TechDb } from '@/common/toolkit/tech-matcher';
import {
  mergeTechSnapshots,
  normalizeJsProbePath,
  type TechSnapshotRecord,
} from '@/entrypoints/background/toolkit/tech';
import type { TechDetection } from 'chromabridge-shared';

function detection(
  name: string,
  confidence: number,
  version?: string,
  categories: string[] = [],
): TechDetection {
  return { name, confidence, version, categories };
}

function snapshot(overrides: Partial<TechSnapshotRecord> = {}): TechSnapshotRecord {
  return {
    tabId: 1,
    url: 'https://example.test/',
    time: 1,
    detections: [],
    ...overrides,
  };
}

function rulesDb(): Pick<TechDb, 'technologies'> {
  return {
    technologies: {
      Strong: { cats: [59], excludes: ['Weak'] },
      Weak: { cats: [59], excludes: ['Strong'] },
      RequiresHelper: { cats: [59], requires: ['Helper'] },
      Helper: { cats: [59] },
      RequiresCategory: { cats: [59], requiresCategory: 10 },
      Analytics: { cats: [10] },
    },
  };
}

describe('mergeTechSnapshots', () => {
  it('preserves the previous version when the newer scan has none', () => {
    const merged = mergeTechSnapshots(
      snapshot({ documentId: 'doc-1', detections: [detection('Next.js', 50, '14.2.0')] }),
      snapshot({ documentId: 'doc-1', detections: [detection('Next.js', 90)] }),
    );
    expect(merged.detections).toEqual([
      expect.objectContaining({ name: 'Next.js', confidence: 90, version: '14.2.0' }),
    ]);
  });

  it('keeps an earlier detection when a later follow-up scan misses it', () => {
    const merged = mergeTechSnapshots(
      snapshot({ documentId: 'doc-1', detections: [detection('React', 80)] }),
      snapshot({ documentId: 'doc-1', detections: [detection('Vue', 70)] }),
    );
    expect(merged.detections.map((item) => item.name).sort()).toEqual(['React', 'Vue']);
  });

  it('does not merge results from a different document, even at the same URL', () => {
    const merged = mergeTechSnapshots(
      snapshot({ documentId: 'doc-old', detections: [detection('Stale Tech', 100)] }),
      snapshot({ documentId: 'doc-new', detections: [detection('Fresh Tech', 60)] }),
    );
    expect(merged.detections.map((item) => item.name)).toEqual(['Fresh Tech']);
  });

  it('does not merge results across URLs', () => {
    const merged = mergeTechSnapshots(
      snapshot({ url: 'https://a.test/', detections: [detection('A', 100)] }),
      snapshot({ url: 'https://b.test/', detections: [detection('B', 60)] }),
    );
    expect(merged.detections.map((item) => item.name)).toEqual(['B']);
  });

  it('caps merged detections at 200 and sorts by confidence', () => {
    const next = snapshot({
      detections: Array.from({ length: 250 }, (_, index) =>
        detection(`Tech ${index}`, (index % 100) + 1),
      ),
    });
    const merged = mergeTechSnapshots(null, next);
    expect(merged.detections).toHaveLength(200);
    for (let index = 1; index < merged.detections.length; index += 1) {
      expect(merged.detections[index - 1].confidence).toBeGreaterThanOrEqual(
        merged.detections[index].confidence,
      );
    }
  });

  it('re-applies excludes with the confidence guard', () => {
    const merged = mergeTechSnapshots(
      snapshot({ detections: [detection('Strong', 90)] }),
      snapshot({ detections: [detection('Strong', 90), detection('Weak', 50)] }),
      rulesDb(),
    );
    expect(merged.detections.map((item) => item.name)).toContain('Strong');
    expect(merged.detections.map((item) => item.name)).not.toContain('Weak');
  });

  it('keeps an excluded peer when it has the stronger signal', () => {
    const merged = mergeTechSnapshots(
      snapshot({ detections: [detection('Strong', 40)] }),
      snapshot({ detections: [detection('Strong', 40), detection('Weak', 80)] }),
      rulesDb(),
    );
    expect(merged.detections.map((item) => item.name)).toContain('Weak');
  });

  it('re-applies requires / requiresCategory invariants', () => {
    const withDependency = mergeTechSnapshots(
      snapshot({ detections: [detection('RequiresHelper', 80), detection('Helper', 50)] }),
      snapshot({ detections: [detection('RequiresHelper', 80), detection('Helper', 50)] }),
      rulesDb(),
    );
    expect(withDependency.detections.map((item) => item.name)).toContain('RequiresHelper');

    const withoutDependency = mergeTechSnapshots(
      snapshot({ detections: [detection('RequiresHelper', 80)] }),
      snapshot({ detections: [detection('RequiresHelper', 80)] }),
      rulesDb(),
    );
    expect(withoutDependency.detections.map((item) => item.name)).not.toContain('RequiresHelper');

    const withoutCategory = mergeTechSnapshots(
      null,
      snapshot({ detections: [detection('RequiresCategory', 80)] }),
      rulesDb(),
    );
    expect(withoutCategory.detections).toHaveLength(0);

    const withCategory = mergeTechSnapshots(
      null,
      snapshot({
        detections: [detection('RequiresCategory', 80), detection('Analytics', 50)],
      }),
      rulesDb(),
    );
    expect(withCategory.detections.map((item) => item.name)).toContain('RequiresCategory');
  });
});

describe('normalizeJsProbePath', () => {
  it('accepts the database keys the old strict regex rejected', () => {
    for (const [path, expected] of [
      ['.__NEXT_DATA__.autoExport', ['__NEXT_DATA__', 'autoExport']],
      ['.__NEXT_DATA__.gsp', ['__NEXT_DATA__', 'gsp']],
      ['__core-js_shared__.versions.0.version', ['__core-js_shared__', 'versions', '0', 'version']],
      ['pmg-mail-tracker', ['pmg-mail-tracker']],
      ['pmg-spam-archive', ['pmg-spam-archive']],
      ['flb.botId ', ['flb', 'botId']],
      ['webpackJsonpget-jenny', ['webpackJsonpget-jenny']],
      ['sessionStorage.sveltekit:scroll', ['sessionStorage', 'sveltekit:scroll']],
      ['window.React', ['React']],
    ] as const) {
      expect(normalizeJsProbePath(path)).toEqual(expected);
    }
  });

  it('rejects prototype-poisoning and empty paths', () => {
    expect(normalizeJsProbePath('__proto__')).toBeNull();
    expect(normalizeJsProbePath('a.__proto__.b')).toBeNull();
    expect(normalizeJsProbePath('a.constructor')).toBeNull();
    expect(normalizeJsProbePath('a.prototype')).toBeNull();
    expect(normalizeJsProbePath('')).toBeNull();
    expect(normalizeJsProbePath('a..b')).toBeNull();
  });

  it('accepts every safe JS path shipped in the dataset', () => {
    const db = JSON.parse(
      fs.readFileSync(path.resolve('public/toolkit/tech/db.json'), 'utf8'),
    ) as TechDb;
    const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
    for (const [name, tech] of Object.entries(db.technologies)) {
      for (const jsPath of Object.keys(tech.js || {})) {
        const segments = jsPath.trim().replace(/^\.+/, '').split('.');
        // Prototype-walking paths are rejected on purpose; everything else the
        // dataset ships (hyphens, colons, numeric segments, leading dots) must
        // be probeable.
        if (segments.some((segment) => unsafe.has(segment))) continue;
        expect(normalizeJsProbePath(jsPath), `${name}: ${jsPath}`).not.toBeNull();
      }
    }
  });
});
