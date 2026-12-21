/** Stable colour tones and localized labels for technology categories. */

import { normalizeToolkitHost } from 'chromabridge-shared';
import { hasMessage, translate, type UiLocale } from '@/common/i18n';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';

export type TechTone =
  'purple' | 'blue' | 'green' | 'orange' | 'yellow' | 'teal' | 'pink' | 'red' | 'gray';

interface Rule {
  tone: TechTone;
  pattern: RegExp;
}

const RULES: Rule[] = [
  { tone: 'red', pattern: /security|waf|firewall|authentication|authorization|bot protection/i },
  { tone: 'pink', pattern: /database|search engine|search|messaging/i },
  { tone: 'purple', pattern: /cms|blog|e-?commerce|wiki|forum|issue tracker|documentation/i },
  {
    tone: 'blue',
    pattern: /javascript|js framework|js librar|ui framework|frontend|framework|library/i,
  },
  { tone: 'green', pattern: /web server|reverse proxy|proxy|load balancer|server/i },
  { tone: 'orange', pattern: /cdn|edge network|hosting|paas|cloud|infrastructure/i },
  {
    tone: 'yellow',
    pattern: /analytics|tag manager|advertising|marketing|personalisation|customer data/i,
  },
  { tone: 'teal', pattern: /programming language|runtime|language|compiler|os|operating system/i },
];

function resolveLocale(locale?: UiLocale): UiLocale {
  return locale ?? useUiLocale().locale.value;
}

/**
 * Localized label for a Wappalyzer category. Unknown categories are returned
 * as-is; the empty category falls back to the localized "uncategorized" label.
 * Reads the shared reactive locale when `locale` is omitted so templates
 * re-render on language switches.
 */
export function techCategoryLabel(category: string, locale?: UiLocale): string {
  const value = String(category ?? '').trim();
  const resolved = resolveLocale(locale);
  if (!value) return translate(resolved, 'toolkitWorkbench.techCategory.uncategorized');
  const key = `toolkitWorkbench.techCategory.${value}`;
  if (!hasMessage('zh-CN', key)) return value;
  return translate(resolved, key);
}

export function techTone(category: string): TechTone {
  const value = String(category ?? '');
  for (const rule of RULES) {
    if (rule.pattern.test(value)) return rule.tone;
  }
  return 'gray';
}

export function techToneClass(category: string): string {
  return `tone-${techTone(category)}`;
}

export function techConfidencePercent(confidence: number | undefined): number {
  const value = Number(confidence);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export const MAX_TECH_EXCLUDES = 200;

/**
 * Parse the single textarea used by the exclude list. Accepts one domain/IP per
 * line (spaces, commas and semicolons also work), strips schemes/ports/paths
 * and de-duplicates. `*.example.com` is stored as `example.com` because the
 * scanner already treats an entry as covering its subdomains.
 */
export function parseTechExcludeEntries(value: string): string[] {
  const out: string[] = [];
  for (const token of String(value ?? '').split(/[\s,;]+/)) {
    const host = normalizeToolkitHost(token);
    if (host && !out.includes(host)) out.push(host);
    if (out.length >= MAX_TECH_EXCLUDES) break;
  }
  return out;
}
