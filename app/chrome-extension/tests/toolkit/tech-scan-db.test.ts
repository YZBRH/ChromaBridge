// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectTechnologies, type TechDb, type TechEvidence } from '@/common/toolkit/tech-matcher';

const fullPath = path.resolve('public/toolkit/tech/db.json');
const scanPath = path.resolve('public/toolkit/tech/db.scan.json');

const fullDb = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as TechDb;
const scanDb = JSON.parse(fs.readFileSync(scanPath, 'utf8')) as TechDb;

/** Fields detectTechnologies() reads, plus `cats` (categories/requiresCategory). */
const EVIDENCE_FIELDS = [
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
] as const;

/** Descriptive metadata intentionally absent from the scan-only copy. */
const STRIPPED_FIELDS = [
  'description',
  'website',
  'icon',
  'cpe',
  'saas',
  'pricing',
  'oss',
  'dns',
  'certIssuer',
] as const;

function evidence(overrides: Partial<TechEvidence> = {}): TechEvidence {
  return {
    url: 'https://shop.example/wordpress-page',
    html:
      '<html><head>' +
      '<link rel="stylesheet" href="/wp-content/themes/demo/style.css">' +
      '<meta name="generator" content="WordPress 6.5.2">' +
      '</head><body><div id="react-root"></div></body></html>',
    meta: { generator: 'WordPress 6.5.2' },
    scriptSrcs: [
      'https://www.googletagmanager.com/gtm.js?id=GTM-ABC',
      'https://www.google-analytics.com/analytics.js',
      'https://code.jquery.com/jquery-3.7.1.min.js',
      'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js',
      'https://shop.example/wp-content/themes/demo/app.js',
    ],
    inlineScripts: ["gtag('config', 'G-ABC123');", 'window.wp = window.wp || {};'],
    text: 'Powered by WordPress',
    cookies: {
      _ga: 'GA1.2.123.456',
      PHPSESSID: 'abc123',
      __cfduid: 'd123',
      _shopify_s: 'abc',
    },
    headers: {
      server: 'nginx/1.24.0',
      'x-powered-by': 'PHP/8.3.1',
      'cf-ray': '8a1b2c3d4e5f-SJC',
      'x-pingback': 'https://shop.example/xmlrpc.php',
    },
    js: {
      React: 'function',
      'jQuery.fn.jquery': '3.7.1',
      Vue: '[object]',
      __NEXT_DATA__: '[object]',
      'wp.ajax': 'function',
      Shopify: '[object]',
      google_tag_manager: '[object]',
    },
    xhr: ['https://www.google-analytics.com/g/collect?v=2'],
    css: ['.vue-notification-group { display: block; }'],
    probe: { '/magento_version': 'magento' },
    robots: ['# Powered by Shoporama'],
    resource: [],
    ...overrides,
  };
}

function comparable(db: TechDb, ev: TechEvidence) {
  return detectTechnologies(db, ev).map(({ name, confidence, version, categories }) => ({
    name,
    confidence,
    version,
    categories,
  }));
}

beforeAll(() => {
  document.head.innerHTML =
    '<link rel="stylesheet" href="/wp-content/themes/demo/style.css">' +
    '<style>.vue-notification-group { display: block; }</style>';
  document.body.innerHTML = '<div id="react-root"></div><a class="fa fa-star" href="#"></a>';
});

describe('scan-only technology database', () => {
  it('is at least 25% smaller than the full database', () => {
    const fullBytes = fs.statSync(fullPath).size;
    const scanBytes = fs.statSync(scanPath).size;
    expect(scanBytes).toBeLessThanOrEqual(fullBytes * 0.75);
  });

  it('keeps every technology in the same order', () => {
    expect(Object.keys(scanDb.technologies)).toEqual(Object.keys(fullDb.technologies));
  });

  it('preserves every field the matcher reads', () => {
    for (const [name, full] of Object.entries(fullDb.technologies)) {
      const scan = scanDb.technologies[name];
      expect(scan, name).toBeTruthy();
      for (const field of EVIDENCE_FIELDS) {
        expect(scan[field], `${name}.${field}`).toEqual(full[field]);
      }
    }
  });

  it('drops only descriptive metadata', () => {
    for (const [name, scan] of Object.entries(scanDb.technologies)) {
      for (const field of STRIPPED_FIELDS) {
        expect((scan as Record<string, unknown>)[field], `${name}.${field}`).toBeUndefined();
      }
      for (const field of Object.keys(scan)) {
        expect(EVIDENCE_FIELDS as readonly string[], `${name}.${field}`).toContain(field);
      }
    }
  });

  it('keeps category and group names', () => {
    expect(scanDb.categories).toEqual(fullDb.categories);
    expect(scanDb.groups).toEqual(fullDb.groups);
  });

  it('produces identical detections on a representative page fixture', () => {
    const ev = evidence();
    const full = comparable(fullDb, ev);
    const scan = comparable(scanDb, ev);
    expect(scan).toEqual(full);
    // The fixture must actually exercise a non-trivial number of technologies.
    expect(full.length).toBeGreaterThanOrEqual(8);
    const names = full.map((item) => item.name);
    expect(names).toEqual(
      expect.arrayContaining(['Nginx', 'PHP', 'jQuery', 'Google Tag Manager', 'WordPress']),
    );
  });

  it('keeps the checked-in scan database in sync with db.json', () => {
    const script = path.resolve('../../scripts/build-tech-scan-db.mjs');
    expect(() =>
      execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});
