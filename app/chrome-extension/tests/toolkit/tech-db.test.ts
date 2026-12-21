import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compilePattern } from '@/common/toolkit/tech-matcher';

const db = JSON.parse(fs.readFileSync(path.resolve('public/toolkit/tech/db.json'), 'utf8')) as {
  technologies: Record<string, Record<string, unknown>>;
};

const PATTERN_FIELDS = [
  'html',
  'scriptSrc',
  'scripts',
  'text',
  'url',
  'xhr',
  'css',
  'robots',
  'resource',
] as const;
const MAP_FIELDS = ['meta', 'headers'] as const;

const fieldCount = (field: string): number =>
  Object.values(db.technologies).filter((tech) => tech[field] !== undefined).length;

describe('technology fingerprint database', () => {
  it('ships the expanded community dataset', () => {
    expect(Object.keys(db.technologies).length).toBeGreaterThanOrEqual(7600);
  });

  it('documents which evidence fields the matcher now covers', () => {
    // CSS, same-origin probe, robots and generic resource evidence are matched
    // by tech-matcher.ts; the dataset already carries rules for the first three.
    expect(fieldCount('css')).toBeGreaterThanOrEqual(22);
    expect(fieldCount('probe')).toBeGreaterThanOrEqual(3);
    expect(fieldCount('robots')).toBeGreaterThanOrEqual(1);
    // The `resource` matcher is supported for custom/updated datasets, but the
    // shipped snapshot has no rules using it yet: XHR-specific rules live in
    // `xhr`, and script resources are merged into `scriptSrc`.
    expect(fieldCount('resource')).toBe(0);
    // Deliberately deferred for privacy/scope: DNS/DoH and certificate lookup.
    expect(fieldCount('dns')).toBeGreaterThan(0);
    expect(fieldCount('certIssuer')).toBeGreaterThan(0);
  });

  it('keeps our Tencent/Chinese-stack fingerprints', () => {
    for (const name of [
      'Aegis',
      'Tencent Beacon',
      'Tencent EWP',
      'Tencent Analytics',
      'Tencent Galileo',
      'Huawei Cloud WAF',
      'Alibaba Cloud WAF',
      'Yunjiasu',
    ]) {
      expect(db.technologies[name], name).toBeTruthy();
    }
    expect(db.technologies.Aegis.scriptSrc).toEqual(
      expect.arrayContaining(['aegis\\.cdn-go\\.cn/']),
    );
    expect(db.technologies['Tencent EWP'].xhr).toEqual(
      expect.arrayContaining(['ewp\\.cloud\\.tencent\\.com/']),
    );
  });

  it('augments Google conversion/analytics rules with resource evidence', () => {
    expect(db.technologies['Google Ads Conversion Tracking'].xhr).toEqual(
      expect.arrayContaining(['googleads\\.g\\.doubleclick\\.net/pagead/viewthroughconversion/']),
    );
    expect(db.technologies['Google Analytics'].xhr).toBeTruthy();
  });

  it('keeps the Pocket meta key free of the trailing apostrophe typo', () => {
    const pocket = db.technologies.Pocket as { meta?: Record<string, string> };
    expect(pocket.meta).toHaveProperty('pocket-site-verification');
    expect(pocket.meta).not.toHaveProperty("pocket-site-verification'");
  });

  it('compiles every string pattern in the dataset', () => {
    let count = 0;
    const failures: Array<{ where: string; pattern: string }> = [];

    const check = (where: string, raw: unknown) => {
      if (typeof raw !== 'string') return;
      count += 1;
      if (!compilePattern(raw)) failures.push({ where, pattern: raw });
    };

    for (const [name, tech] of Object.entries(db.technologies)) {
      for (const field of PATTERN_FIELDS) {
        const value = tech[field];
        for (const [index, pattern] of (Array.isArray(value) ? value : [value]).entries()) {
          check(`${name}.${field}[${index}]`, pattern);
        }
      }
      for (const field of MAP_FIELDS) {
        const value = tech[field];
        if (!value || typeof value !== 'object') continue;
        for (const [key, patterns] of Object.entries(value as Record<string, unknown>)) {
          for (const [index, pattern] of (Array.isArray(patterns)
            ? patterns
            : [patterns]
          ).entries()) {
            check(`${name}.${field}.${key}[${index}]`, pattern);
          }
        }
      }
      const cookies = tech.cookies;
      if (cookies && typeof cookies === 'object') {
        for (const [key, patterns] of Object.entries(cookies as Record<string, unknown>)) {
          // Cookie names are regexes too, including `(?i)ltpatoken`.
          check(`${name}.cookies.name`, key);
          for (const [index, pattern] of (Array.isArray(patterns)
            ? patterns
            : [patterns]
          ).entries()) {
            check(`${name}.cookies.${key}[${index}]`, pattern);
          }
        }
      }
      const js = tech.js;
      if (js && typeof js === 'object') {
        for (const [key, pattern] of Object.entries(js as Record<string, unknown>)) {
          check(`${name}.js.${key}`, pattern);
        }
      }
      const probe = tech.probe;
      if (probe && typeof probe === 'object') {
        for (const [path, pattern] of Object.entries(probe as Record<string, unknown>)) {
          check(`${name}.probe.${path}`, pattern);
        }
      }
      const dom = tech.dom;
      if (dom && typeof dom === 'object' && !Array.isArray(dom)) {
        for (const [selector, descriptor] of Object.entries(dom as Record<string, unknown>)) {
          if (!descriptor || typeof descriptor !== 'object') continue;
          const record = descriptor as Record<string, unknown>;
          if ('exists' in record) check(`${name}.dom.${selector}.exists`, record.exists);
          if ('text' in record) check(`${name}.dom.${selector}.text`, record.text);
          for (const field of ['attributes', 'properties'] as const) {
            const map = record[field];
            if (!map || typeof map !== 'object') continue;
            for (const [key, pattern] of Object.entries(map as Record<string, unknown>)) {
              check(`${name}.dom.${selector}.${field}.${key}`, pattern);
            }
          }
        }
      }
    }

    console.log(`[tech-db] compiled ${count} string patterns`);
    expect(failures).toEqual([]);
    expect(count).toBeGreaterThan(1000);
  });
});
