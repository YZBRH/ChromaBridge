import {
  collectDomRoots,
  collectJsPaths,
  detectTechnologiesAsync,
  type DomMatchCache,
  type TechDb,
  type TechEvidence,
} from '@/common/toolkit/tech-matcher';

const MAX_HTML = 1_500_000;
const MAX_INLINE = 700_000;
/** Total inline-script bytes fed to the matcher (later scripts included). */
const MAX_INLINE_TOTAL = 2_000_000;
const MAX_TEXT = 250_000;
const MESSAGE_TIMEOUT_MS = 5000;
const MAX_MUTATION_RESCANS = 5;
const MUTATION_MIN_INTERVAL_MS = 4000;

/** CSSOM ingestion bounds; a single heavy page must not pin megabytes. */
export const MAX_CSS_CHARS = 1_000_000;
export const MAX_CSS_RULES = 50_000;
export const MAX_CSS_SHEETS = 500;
/** Network evidence bounds. Probes are capped, same-origin and short-lived. */
export const MAX_PROBES = 3;
export const MAX_PROBE_BYTES = 64 * 1024;
export const MAX_ROBOTS_BYTES = 64 * 1024;
export const NETWORK_PROBE_TIMEOUT_MS = 2000;

export interface NetworkProbeGate {
  /** False until the background has sent authoritative settings for this tab. */
  controlsKnown: boolean;
  techEnabled: boolean;
  excluded: boolean;
  topFrame: boolean;
  protocol: string;
}

/**
 * Active probes (dataset `probe`/`robots`) may only run when technology
 * detection is enabled for this document, the host is not excluded, the frame
 * is the top frame, and the page is http(s). Forced rescans intentionally do
 * not bypass this gate. `controlsKnown` keeps an automatically injected script
 * from probing before the user's saved enable/exclude state is known.
 */
export function canRunNetworkProbes(gate: NetworkProbeGate): boolean {
  return (
    gate.controlsKnown &&
    gate.techEnabled &&
    !gate.excluded &&
    gate.topFrame &&
    /^https?:$/.test(gate.protocol)
  );
}

/**
 * Resolve a dataset probe path against the page and require the result to stay
 * on the page's origin. Protocol-relative (`//host`) and absolute cross-origin
 * inputs are rejected, as are non-http(s) schemes.
 */
export function sameOriginProbeUrl(rawPath: string, baseHref: string): string | null {
  try {
    const base = new URL(baseHref);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
    const target = new URL(String(rawPath), base);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
    if (target.origin !== base.origin) return null;
    return target.href;
  } catch {
    return null;
  }
}

export interface FetchTextOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch | null;
}

/** Read at most `maxBytes` from a response body, cancelling the rest. */
async function readCappedText(response: Response, maxBytes: number): Promise<string | null> {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const remaining = maxBytes - received;
        if (remaining <= 0) break;
        const truncated = value.byteLength > remaining;
        const slice = truncated ? value.subarray(0, remaining) : value;
        chunks.push(decoder.decode(slice, { stream: !truncated }));
        received += slice.byteLength;
        if (received >= maxBytes) break;
      }
      chunks.push(decoder.decode());
      return chunks.join('');
    } catch {
      // A body truncated by the timeout still cannot be trusted as complete.
      return null;
    } finally {
      try {
        await reader.cancel();
      } catch {
        // already closed
      }
      try {
        reader.releaseLock?.();
      } catch {
        // ignore
      }
    }
  }
  const text = await response.text();
  return text.length > maxBytes ? text.slice(0, maxBytes) : text;
}

/**
 * Fetch same-origin text evidence with a hard wall-clock timeout and byte cap.
 * Same-origin credentials are the browser default; no cookies are added for
 * other origins and cross-origin redirects fail because `mode` is same-origin.
 * All failures (network, abort, non-2xx, oversized) collapse to `null`.
 */
export async function fetchTextWithCap(
  url: string,
  options: FetchTextOptions = {},
): Promise<string | null> {
  const {
    timeoutMs = NETWORK_PROBE_TIMEOUT_MS,
    maxBytes = MAX_PROBE_BYTES,
    fetchImpl = typeof fetch === 'function' ? fetch : null,
  } = options;
  if (!fetchImpl) return null;
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(url).origin;
  } catch {
    return null;
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(
      () => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
        resolve(null);
      },
      Math.max(1, timeoutMs),
    );
  });

  const task = (async (): Promise<string | null> => {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'follow',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      if (!response || !response.ok) return null;
      // A same-origin redirect normally stays visible; verify defensively.
      if (response.url) {
        try {
          if (new URL(response.url).origin !== expectedOrigin) return null;
        } catch {
          return null;
        }
      }
      const declared = Number(response.headers?.get?.('content-length') ?? '');
      if (Number.isFinite(declared) && declared > maxBytes) return null;
      return await readCappedText(response, maxBytes);
    } catch {
      return null;
    }
  })();

  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Per-document memoisation so follow-up scans never re-request the same URL. */
export function fetchCachedText(
  url: string,
  cache: Map<string, Promise<string | null>>,
  options: FetchTextOptions = {},
): Promise<string | null> {
  const hit = cache.get(url);
  if (hit) return hit;
  const pending = fetchTextWithCap(url, options);
  cache.set(url, pending);
  return pending;
}

/** Unique dataset probe paths, bounded before any request is made. */
export function collectProbePaths(db: TechDb, limit = MAX_PROBES): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const tech of Object.values(db.technologies)) {
    if (tech.hidden || !tech.probe) continue;
    for (const path of Object.keys(tech.probe)) {
      if (seen.has(path)) continue;
      seen.add(path);
      paths.push(path);
      if (paths.length >= limit) return paths;
    }
  }
  return paths;
}

/** True when at least one visible technology has a robots.txt rule. */
export function dbHasRobotsRules(db: TechDb): boolean {
  return Object.values(db.technologies).some((tech) => {
    if (!tech.robots) return false;
    return Array.isArray(tech.robots) ? tech.robots.length > 0 : true;
  });
}

/**
 * Collect CSS evidence from same-document and open shadow-root style sheets,
 * including constructable (`adoptedStyleSheets`) sheets. Accessing `cssRules`
 * of a cross-origin sheet throws `SecurityError`; that sheet is skipped while
 * the rest continue.
 */
export function collectCssText(
  roots: Array<Document | ShadowRoot>,
  maxChars = MAX_CSS_CHARS,
): string[] {
  const out: string[] = [];
  let total = 0;
  let rulesSeen = 0;
  let sheetsSeen = 0;
  const add = (text: string): void => {
    if (!text || total >= maxChars) return;
    const slice = text.slice(0, maxChars - total);
    if (!slice) return;
    out.push(slice);
    total += slice.length;
  };
  const visitRules = (rules: CSSRuleList, depth: number): void => {
    if (depth > 6) return;
    for (
      let index = 0;
      index < rules.length && total < maxChars && rulesSeen < MAX_CSS_RULES;
      index += 1
    ) {
      let rule: CSSRule | null = null;
      try {
        rule = rules.item(index);
      } catch {
        continue;
      }
      if (!rule) continue;
      rulesSeen += 1;
      try {
        add(rule.cssText);
      } catch {
        // Ignore individual unreadable rules.
      }
      let nested: CSSRuleList | undefined;
      try {
        nested = (rule as CSSGroupingRule).cssRules;
      } catch {
        nested = undefined;
      }
      if (nested && nested.length) visitRules(nested, depth + 1);
    }
  };
  const visitSheet = (sheet: CSSStyleSheet | null | undefined): void => {
    if (!sheet || sheet.disabled || sheetsSeen >= MAX_CSS_SHEETS) return;
    sheetsSeen += 1;
    let rules: CSSRuleList | undefined;
    try {
      rules = sheet.cssRules;
    } catch {
      // SecurityError: cross-origin stylesheet.
      return;
    }
    if (rules) visitRules(rules, 0);
  };

  for (const root of roots) {
    let sheets: ArrayLike<CSSStyleSheet> | undefined;
    try {
      sheets = (root as Document).styleSheets;
    } catch {
      sheets = undefined;
    }
    if (sheets) {
      for (let index = 0; index < sheets.length && total < maxChars; index += 1) {
        visitSheet(sheets[index]);
      }
    }
    let adopted: ArrayLike<CSSStyleSheet> | undefined;
    try {
      adopted = (root as ShadowRoot).adoptedStyleSheets ?? (root as Document).adoptedStyleSheets;
    } catch {
      adopted = undefined;
    }
    if (adopted) {
      for (let index = 0; index < adopted.length && total < maxChars; index += 1) {
        visitSheet(adopted[index]);
      }
    }
    if (total >= maxChars) break;
  }
  return out;
}

export interface TechDbLoadResult {
  db: TechDb | null;
  source: 'scan' | 'full' | 'none';
}

/** Fetch and shape-check one dataset; any failure collapses to `null`. */
async function fetchTechDb(
  path: string,
  getUrl: (path: string) => string,
  fetchImpl: typeof fetch,
): Promise<TechDb | null> {
  try {
    const response = await fetchImpl(getUrl(path));
    if (!response.ok) return null;
    const parsed = (await response.json()) as TechDb | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.technologies) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Load the scan-only dataset, falling back to the full dataset when it is
 * missing or unparseable. Detection never reads the stripped metadata fields,
 * but an older package or a damaged scan copy must not disable the scanner.
 */
export async function loadTechDbWithFallback(
  getUrl: (path: string) => string,
  fetchImpl: typeof fetch,
): Promise<TechDbLoadResult> {
  const scan = await fetchTechDb('toolkit/tech/db.scan.json', getUrl, fetchImpl);
  if (scan) return { db: scan, source: 'scan' };
  const full = await fetchTechDb('toolkit/tech/db.json', getUrl, fetchImpl);
  return { db: full, source: full ? 'full' : 'none' };
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  allFrames: false,
  registration: 'runtime',
  main() {
    const state = window as unknown as { __cmpTkTechInstalled?: boolean };
    if (state.__cmpTkTechInstalled) return;
    state.__cmpTkTechInstalled = true;

    let running = false;
    let lastRun = 0;
    // Optimistic until the background broadcasts the current setting.
    let autoEnabled = true;
    /** User setting only; `autoEnabled` additionally folds in exclusion/pause. */
    let techEnabled = true;
    let excludedHere = false;
    /** The background has sent authoritative settings at least once. */
    let controlsKnown = false;
    let forcedUntil = 0;
    let mutationRescans = 0;
    let lastMutationRun = 0;
    let mutationTimer: ReturnType<typeof setTimeout> | null = null;
    const timers = new Set<ReturnType<typeof setTimeout>>();

    try {
      performance.setResourceTimingBufferSize?.(2000);
    } catch {
      // unsupported in some contexts
    }

    let dbPromise: Promise<TechDb | null> | null = null;
    const debug: Record<string, unknown> = ((window as any).__cmpTkTechDebug = {
      stage: 'idle',
      at: Date.now(),
    });

    /**
     * Load the scan-only copy (no descriptive metadata). The background
     * re-hydrates description/website/icon from the full db.json for the panel.
     * `loadTechDbWithFallback` transparently falls back to the full copy.
     */
    const loadDb = (): Promise<TechDb | null> => {
      if (!dbPromise) {
        dbPromise = loadTechDbWithFallback(
          (path) => chrome.runtime.getURL(path),
          (input, init) => fetch(input, init),
        ).then(({ db, source }) => {
          (debug as Record<string, unknown>).dbSource = source;
          return db;
        });
      }
      return dbPromise;
    };

    // Per-document caches: a follow-up scan never re-fetches probe/robots URLs.
    const probeCache = new Map<string, Promise<string | null>>();
    const robotsCache = new Map<string, Promise<string | null>>();
    /**
     * DOM-rule results are valid while the document is unchanged. A
     * MutationObserver batch clears this map so a late SPA render is rescanned
     * with fresh queries, while follow-up scans of a quiet page skip the
     * ~1,800 selector queries entirely.
     */
    const domCache: DomMatchCache = new Map();
    /** Bumped on every MutationObserver batch; guards mid-scan prefiltering. */
    let domRevision = 0;
    const MUTATION_OPTIONS: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    };
    /** Set once the main MutationObserver exists; observes late shadow roots too. */
    let observeMutationRoot: ((root: Node) => void) | null = null;

    /**
     * Fetch active evidence only when the gate allows it. Probe paths are
     * resolved against this document and rejected unless same-origin; robots
     * is a single bounded same-origin request. Failures are simply absent from
     * the evidence, so one blocked resource never fails the whole scan.
     */
    const collectNetworkEvidence = async (
      db: TechDb,
    ): Promise<{ probe: Record<string, string>; robots: string[] }> => {
      const probe: Record<string, string> = {};
      const robots: string[] = [];
      if (
        !canRunNetworkProbes({
          controlsKnown,
          techEnabled,
          excluded: excludedHere,
          topFrame: window.top === window,
          protocol: location.protocol,
        })
      ) {
        return { probe, robots };
      }
      const jobs: Promise<void>[] = [];
      for (const path of collectProbePaths(db)) {
        const url = sameOriginProbeUrl(path, location.href);
        if (!url) continue;
        jobs.push(
          fetchCachedText(url, probeCache).then((text) => {
            if (text !== null) probe[path] = text;
          }),
        );
      }
      if (dbHasRobotsRules(db)) {
        const url = sameOriginProbeUrl('/robots.txt', location.href);
        if (url) {
          jobs.push(
            fetchCachedText(url, robotsCache, { maxBytes: MAX_ROBOTS_BYTES }).then((text) => {
              if (text !== null) robots.push(text);
            }),
          );
        }
      }
      await Promise.all(jobs);
      return { probe, robots };
    };

    const collectMeta = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const meta of Array.from(document.querySelectorAll('meta'))) {
        const content = meta.getAttribute('content');
        if (content === null) continue;
        const name = meta.getAttribute('name');
        const property = meta.getAttribute('property');
        const httpEquiv = meta.getAttribute('http-equiv');
        const keys: string[] = [];
        if (name) keys.push(name.toLowerCase());
        if (property && property.toLowerCase() !== name?.toLowerCase()) {
          keys.push(property.toLowerCase());
        }
        if (httpEquiv) {
          const equiv = httpEquiv.toLowerCase();
          // The dataset uses both spellings; keep both so either matches.
          keys.push(`http-equiv.${equiv}`);
          keys.push(equiv);
        }
        for (const key of keys) {
          if (key && out[key] === undefined) out[key] = content;
        }
      }
      return out;
    };

    const collectCookies = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const part of document.cookie.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        const name = part.slice(0, index).trim().toLowerCase();
        if (name) out[name] = part.slice(index + 1).trim();
      }
      return out;
    };

    // Resource timing keeps only the most recent entries. Keep our own bounded
    // log (fed by an observer) so later scans do not silently lose evidence,
    // and react to buffer-full so the page's buffer never freezes for good.
    interface ResourceRecord {
      name: string;
      initiatorType: string;
    }
    const resourceLog: ResourceRecord[] = [];
    const resourceSeen = new Set<string>();
    const rememberResource = (entry: PerformanceEntry): void => {
      const timing = entry as PerformanceResourceTiming;
      const name = String(timing.name || '');
      if (!name || resourceSeen.has(name)) return;
      resourceLog.push({ name, initiatorType: String(timing.initiatorType || '') });
      resourceSeen.add(name);
      if (resourceLog.length > 2000) {
        const removed = resourceLog.shift();
        if (removed) resourceSeen.delete(removed.name);
      }
    };
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) rememberResource(entry);
      });
      observer.observe({ type: 'resource', buffered: true });
    } catch {
      // PerformanceObserver may be unavailable; getEntriesByType still works.
    }
    try {
      (performance as any).addEventListener?.('resourcetimingbufferfull', () => {
        // Our own log already captured the entries; clear the page buffer so
        // new resources keep being recorded instead of being dropped.
        try {
          performance.clearResourceTimings();
          performance.setResourceTimingBufferSize?.(2000);
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
    const collectResources = (): ResourceRecord[] => {
      try {
        for (const entry of performance.getEntriesByType('resource')) rememberResource(entry);
      } catch {
        // ignore
      }
      return resourceLog.slice(-2000);
    };

    const withTimeout = async <T>(
      promise: Promise<T>,
      fallback: T,
      timeoutMs = MESSAGE_TIMEOUT_MS,
    ): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<T>((resolve) => {
            timer = setTimeout(() => resolve(fallback), timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const message = <T>(payload: Record<string, unknown>): Promise<T | null> => {
      const send = async (): Promise<T | null> => {
        try {
          const reply = await chrome.runtime.sendMessage(payload);
          return (reply?.data as T) ?? null;
        } catch {
          return null;
        }
      };
      return withTimeout(send(), null);
    };

    const collectInlineScripts = (): string[] => {
      const inlineScripts: string[] = [];
      let total = 0;
      // Iterate in document order and stop on a byte budget instead of taking
      // the first N scripts (which dropped later analytics/tag-manager code).
      for (const script of Array.from(document.scripts)) {
        if (script.src) continue;
        const text = script.textContent;
        if (!text) continue;
        if (total >= MAX_INLINE_TOTAL) break;
        const slice = text.slice(0, MAX_INLINE);
        inlineScripts.push(slice);
        total += slice.length;
      }
      return inlineScripts;
    };

    const scan = async (force = false): Promise<void> => {
      if (running || !/^https?:/.test(location.protocol)) return;
      if (window.top !== window) return;
      const forced = force || Date.now() < forcedUntil;
      if (!forced) {
        if (!autoEnabled) return;
        // Hidden/background tabs do not need to burn main-thread time.
        if (document.visibilityState !== 'visible') return;
      }
      const now = Date.now();
      if (now - lastRun < 800) return;
      running = true;
      lastRun = now;
      debug.stage = 'start';
      try {
        const db = await loadDb();
        debug.stage = 'db';
        if (!db) return;
        const paths = collectJsPaths(db);
        // Every active read (response headers, cookies, page globals) shares
        // the same gate as network probes. Passive DOM/CSS/timing evidence is
        // still collected, so a forced scan on a disabled/excluded host cannot
        // execute scripts in the page or read credential stores.
        const activeAllowed = controlsKnown && techEnabled && !excludedHere;
        const networkPromise = collectNetworkEvidence(db);
        const [headers, js, httpCookies, network] = await Promise.all([
          activeAllowed
            ? message<Record<string, string>>({ type: 'tk_tech_headers' })
            : Promise.resolve({}),
          activeAllowed && paths.length
            ? message<Record<string, string>>({ type: 'tk_tech_probe', paths })
            : Promise.resolve({}),
          activeAllowed
            ? message<Record<string, string>>({ type: 'tk_tech_cookies' })
            : Promise.resolve({}),
          networkPromise,
        ]);
        const resources = collectResources();
        const resourceNames = resources.map((entry) => entry.name);
        const resourceScripts = resources
          .filter((entry) => entry.initiatorType === 'script')
          .map((entry) => entry.name);
        const xhrResources = resources
          .filter(
            (entry) =>
              entry.initiatorType === 'fetch' ||
              entry.initiatorType === 'xmlhttprequest' ||
              entry.initiatorType === 'beacon',
          )
          .map((entry) => entry.name);
        const scriptSrcs = Array.from(
          new Set([
            ...Array.from(document.scripts)
              .map((script) => script.src)
              .filter(Boolean),
            // Script-initiated resource timing entries catch lazily injected
            // bundles that are no longer represented in document.scripts.
            ...resourceScripts,
          ]),
        ).slice(0, 2000);
        const domRootsForScan = collectDomRoots();
        // Open shadow roots discovered in this pass must also invalidate the
        // DOM cache when they mutate; light-DOM observation cannot see them.
        for (const root of domRootsForScan) {
          if (root !== document) observeMutationRoot?.(root as ShadowRoot);
        }
        const evidence: TechEvidence = {
          url: location.href,
          html: document.documentElement?.outerHTML?.slice(0, MAX_HTML) || '',
          meta: collectMeta(),
          scriptSrcs,
          inlineScripts: collectInlineScripts(),
          text: (document.body?.innerText || '').slice(0, MAX_TEXT),
          cookies: { ...collectCookies(), ...(httpCookies ?? {}) },
          headers: headers ?? {},
          js: js ?? {},
          // XHR fingerprints are only meaningful for network requests, not
          // images/fonts/stylesheets.
          xhr: xhrResources,
          resource: resourceNames,
          css: collectCssText(domRootsForScan),
          probe: network.probe,
          robots: network.robots,
        };
        debug.stage = 'evidence';
        // Async so the matcher can yield between technology batches: a scan of
        // the full dataset no longer blocks the main thread in one long task.
        const detections = await detectTechnologiesAsync(db, evidence, {
          domCache,
          domRevision: () => domRevision,
        });
        debug.stage = 'detected';
        debug.count = detections.length;
        await chrome.runtime
          .sendMessage({
            type: 'tk_tech_result',
            url: location.href,
            detections,
            force: forced,
          })
          .catch(() => undefined);
        debug.stage = 'sent';
      } catch (error) {
        debug.stage = 'error';
        debug.error = String((error as any)?.message || error);
        console.warn('[Toolkit] tech scan failed', error);
      } finally {
        running = false;
      }
    };

    const clearTimers = (): void => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (mutationTimer) {
        clearTimeout(mutationTimer);
        mutationTimer = null;
      }
    };

    const schedule = (delay = 700): void => {
      if (window.top !== window) return;
      const forced = Date.now() < forcedUntil;
      if (!forced && (!autoEnabled || document.visibilityState !== 'visible')) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        void scan();
      }, delay);
      timers.add(timer);
    };

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'tk_tech_scan_now') {
        const force = msg.force === true;
        if (force) forcedUntil = Date.now() + 20_000;
        lastRun = 0;
        void scan(force);
        // Tag managers/SPAs may expose globals a few seconds after the user
        // asks for a rescan; one bounded follow-up is enough.
        schedule(2500);
        schedule(7000);
        sendResponse({ ok: true, scanner: true, stage: debug.stage });
        return false;
      }
      if (msg?.type === 'tk_tech_control') {
        controlsKnown = true;
        techEnabled = msg.enabled !== false && msg.paused !== true;
        excludedHere = msg.excluded === true;
        const next = techEnabled && !excludedHere;
        const resumed = next && !autoEnabled;
        autoEnabled = next;
        if (!autoEnabled) clearTimers();
        else if (resumed) schedule(500);
        sendResponse({ ok: true, scanner: true, enabled: autoEnabled });
        return false;
      }
      return false;
    });

    // Primary scan plus two bounded follow-ups. The previous six-scan storm
    // produced long tasks on heavy pages.
    schedule();
    schedule(3000);
    schedule(9000);
    window.addEventListener('load', () => schedule(1200), { once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') {
        // Cancel queued per-document work while hidden.
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        return;
      }
      if (Date.now() - lastRun > 3000) schedule(1500);
    });

    const observer = new MutationObserver((records) => {
      // Any DOM/class/style/text change can affect a `dom` rule. Invalidate
      // before the policy checks below: mutations while hidden or while tech
      // detection is off must still prevent a stale cache from being reused
      // when the scanner is enabled again.
      if (records.length) {
        domRevision += 1;
        domCache.clear();
      }
      if (!autoEnabled || document.visibilityState !== 'visible') return;
      if (mutationRescans >= MAX_MUTATION_RESCANS) return;
      const relevant = records.some((record) =>
        Array.from(record.addedNodes).some((node) => {
          if (!(node instanceof Element)) return false;
          return ['SCRIPT', 'LINK', 'META', 'IFRAME'].includes(node.tagName);
        }),
      );
      if (!relevant) return;
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => {
        mutationTimer = null;
        if (mutationRescans >= MAX_MUTATION_RESCANS) return;
        if (Date.now() - lastMutationRun < MUTATION_MIN_INTERVAL_MS) return;
        mutationRescans += 1;
        lastMutationRun = Date.now();
        schedule(400);
      }, 1500);
    });
    observeMutationRoot = (root) => observer.observe(root, MUTATION_OPTIONS);
    if (document.documentElement) {
      observeMutationRoot(document.documentElement);
    }
  },
});
