import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

/**
 * Local page audit: accessibility (axe-core with an axe-lite fallback),
 * deterministic DOM snapshots, snapshot diffs, iframe inventory and
 * matched-node collection.
 *
 * The page-side functions are fully self-contained (they are serialized by
 * `chrome.scripting.executeScript`) and run in the ISOLATED world. There is no
 * free-form code input: every run is a fixed function plus plain arguments.
 * The axe engine injects the extension-owned `axe-core/axe.min.js` bundle via
 * `chrome.scripting.executeScript({files})` (never caller code) and only when
 * `action:"a11y"` asks for it.
 * `a11y`/`snapshot`/`diff` never read form values; `collect` reads values only
 * when explicitly requested.
 */

type AuditAction = 'a11y' | 'report' | 'snapshot' | 'diff' | 'frames' | 'collect' | 'focus';
type AuditEngine = 'axe' | 'lite';
type IssueSeverity = 'serious' | 'moderate' | 'minor';
export type ReportFormat = 'markdown' | 'json';

interface PageAuditParams {
  action?: AuditAction;
  engine?: AuditEngine;
  format?: ReportFormat;
  scope?: string;
  maxIssues?: number;
  includeContrast?: boolean;
  maxNodes?: number;
  name?: string;
  snapshotId?: string;
  targetSnapshotId?: string;
  selector?: string;
  role?: string;
  nameContains?: string;
  within?: string;
  fields?: string[];
  /** Legacy alias for fields. */
  take?: string[];
  limit?: number;
  tabId?: number;
  frameId?: number;
}

export interface AuditIssue {
  rule: string;
  severity: IssueSeverity;
  selector: string;
  message: string;
  htmlPreview: string;
}

interface AuditSummary {
  total: number;
  found: number;
  truncated: boolean;
  bySeverity: Record<string, number>;
  byRule: Record<string, number>;
  nodesScanned: number;
  contrastSampled: number;
}

interface AuditPageResult {
  ok: boolean;
  error?: string;
  issues?: AuditIssue[];
  summary?: AuditSummary;
}

export interface SkeletonNode {
  path: string;
  tag: string;
  id?: string;
  classes?: string[];
  role?: string;
  name?: string;
  text?: string;
  children: number;
}

interface SnapshotPageResult {
  ok: boolean;
  error?: string;
  nodes?: SkeletonNode[];
  nodeCount?: number;
  truncated?: boolean;
  hash?: string;
}

export interface StoredSnapshot {
  id: string;
  name: string;
  createdAt: number;
  hash: string;
  nodeCount: number;
  truncated: boolean;
  nodes: SkeletonNode[];
}

interface DiffNode {
  selector: string;
  path: string;
  tag: string;
  id?: string;
  name?: string;
}

interface ChangedNode {
  selector: string;
  path: string;
  fields: string[];
}

export interface SnapshotDiff {
  added: DiffNode[];
  removed: DiffNode[];
  changed: ChangedNode[];
  summary: {
    added: number;
    removed: number;
    changed: number;
    total: number;
    truncated: boolean;
  };
}

export interface FrameInfo {
  path: string;
  tag: string;
  depth: number;
  src?: string;
  id?: string;
  name?: string;
  title?: string;
  width: number;
  height: number;
  visible: boolean;
  sameOrigin: boolean;
  accessible: boolean;
  children: number;
  /** Chrome numeric frame id from `chrome.webNavigation.getAllFrames` when matched. */
  frameId?: number;
  parentFrameId?: number;
  /** webNavigation reported the frame failed to load (e.g. blocked by CSP/XFO). */
  errorOccurred?: boolean;
  /**
   * True when the frame was observed in the DOM; false for synthetic entries
   * emitted from webNavigation alone (e.g. nested OOPIF subtrees whose iframe
   * elements live in a cross-origin document and cannot be inspected).
   */
  known?: boolean;
  /** Origin of the frame entry: DOM walk or webNavigation-only. */
  discoveredVia?: 'dom' | 'webNavigation';
  /** URL for webNavigation-only synthetic entries (alias of `src`). */
  url?: string;
  /**
   * Index of this frame's DOM parent in the same `frames` array, or -1 when it
   * is a direct child of the audited document. Internal to frame-id matching
   * and stripped before the tool result is returned.
   */
  parentIndex?: number;
}

/**
 * Minimal shape of a `chrome.webNavigation.getAllFrames` entry. Kept local so
 * the merge helper can run against plain objects in tests and background code.
 */
export interface WebNavigationFrameLike {
  frameId: number;
  parentFrameId: number;
  url?: string;
  errorOccurred?: boolean;
}

const ABOUT_BLANK_URL = 'about:blank';
/** Bounded fixpoint rounds for frame-id matching (exact + loose per round). */
const FRAME_MERGE_MAX_ROUNDS = 4;

function normalizeFrameUrlForMatch(raw: string | null | undefined): string {
  let value = (raw || '').trim();
  if (!value) return ABOUT_BLANK_URL;
  // webNavigation may omit userinfo; drop it before comparing URLs.
  value = value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1');
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.hash = '';
    return url.href;
  } catch {
    return value;
  }
}

function looseFrameUrlForMatch(raw: string | null | undefined): string {
  const normalized = normalizeFrameUrlForMatch(raw);
  if (normalized === ABOUT_BLANK_URL) return normalized;
  try {
    const url = new URL(normalized);
    return `${url.origin}${url.pathname}`;
  } catch {
    return normalized;
  }
}

/**
 * Merge numeric Chrome frame ids from `chrome.webNavigation.getAllFrames` into
 * the DOM-derived frame inventory. Frames are walked top-down in tree order
 * (the order produced by `pageFramesAudit`) and matched against an unused
 * webNavigation candidate whose normalized URL matches AND whose
 * `parentFrameId` equals the already-matched id of the DOM parent frame
 * (`0`/the audited frame id for direct children). This prevents duplicate-URL
 * frames at different depths from stealing each other's ids. The URL-first pass
 * ignores credentials and fragments; the origin+path fallback then requires a
 * UNIQUE unused candidate or leaves the frame unmatched, so a redirect/query
 * change cannot guess between ambiguous duplicates. Each webNavigation entry is
 * claimed at most once. Exact and loose passes are repeated to a bounded
 * fixpoint so uniquely exact children of a parent claimed only by the loose
 * pass are still assigned on the next round. The audited document itself
 * (`auditedFrameId`) is never
 * assigned to a child and candidates are restricted to the audited frame's
 * subtree: `getAllFrames` covers the whole tab, so a matching URL elsewhere in
 * the tab must not be assigned. Entries whose parent chain is broken (unknown
 * parent or a cycle) are ignored entirely. Unmatched frames keep `frameId`
 * undefined; cross-origin frames are merged the same way because the iframe
 * element URL is still known even when its document is blocked.
 */
export function mergeWebNavigationFrameIds(
  frames: FrameInfo[],
  navFrames: readonly WebNavigationFrameLike[],
  auditedFrameId: number,
  maxAppend: number = Infinity,
): { matched: number; unmatched: number } {
  const parentById = new Map<number, number>();
  for (const frame of navFrames) {
    if (!frame || !Number.isInteger(frame.frameId)) continue;
    if (!Number.isInteger(frame.parentFrameId)) continue;
    parentById.set(frame.frameId, frame.parentFrameId);
  }

  // A chain is intact when every ancestor is known and it terminates at a root
  // (`parentFrameId` of 0 or -1) or at the audited frame. Cycles and dangling
  // parents are unusable.
  const hasIntactParentChain = (frame: WebNavigationFrameLike): boolean => {
    const seen = new Set<number>([frame.frameId]);
    let parent = frame.parentFrameId;
    for (;;) {
      if (parent <= 0 || parent === auditedFrameId) return true;
      if (seen.has(parent)) return false;
      seen.add(parent);
      if (!parentById.has(parent)) return false;
      parent = parentById.get(parent) as number;
    }
  };

  // auditedFrameId 0 is the tab root, so every intact frame is in its subtree.
  // Otherwise the ancestor chain must reach the audited frame before the root.
  const isDescendantOfAuditedFrame = (frame: WebNavigationFrameLike): boolean => {
    if (auditedFrameId === 0) return true;
    const seen = new Set<number>([frame.frameId]);
    let parent = frame.parentFrameId;
    for (;;) {
      if (parent === auditedFrameId) return true;
      if (parent <= 0) return false;
      if (seen.has(parent)) return false;
      seen.add(parent);
      if (!parentById.has(parent)) return false;
      parent = parentById.get(parent) as number;
    }
  };

  const candidates = navFrames.filter(
    (frame) =>
      frame &&
      Number.isInteger(frame.frameId) &&
      frame.frameId !== auditedFrameId &&
      hasIntactParentChain(frame) &&
      isDescendantOfAuditedFrame(frame),
  );
  const used = new Set<number>();

  const claim = (info: FrameInfo, candidate: WebNavigationFrameLike): void => {
    info.frameId = candidate.frameId;
    info.parentFrameId = candidate.parentFrameId;
    if (candidate.errorOccurred) info.errorOccurred = true;
    used.add(candidate.frameId);
  };

  // Reconstruct the DOM ancestry. `pageFramesAudit` records `parentIndex`
  // directly; fall back to path/depth so hand-built inputs still work.
  const indexByPath = new Map<string, number>();
  frames.forEach((info, index) => {
    if (info.path) indexByPath.set(info.path, index);
  });
  const domParentIndex = frames.map((info, index) => {
    if (typeof info.parentIndex === 'number') return info.parentIndex;
    if (info.depth <= 0) return -1;
    const separator = info.path.lastIndexOf(' >> ');
    if (separator > 0) {
      const parent = indexByPath.get(info.path.slice(0, separator));
      if (parent !== undefined && parent < index) return parent;
    }
    return -1;
  });

  // Direct children of the audited document report `parentFrameId` 0 at the tab
  // root, or the audited frame id when auditing a subframe.
  const rootParentFrameId = auditedFrameId === 0 ? 0 : auditedFrameId;
  const expectedParent = (index: number): number | null => {
    const parentIndex = domParentIndex[index];
    if (parentIndex < 0) return rootParentFrameId;
    const parentId = frames[parentIndex]?.frameId;
    // The DOM parent was not matched, so its children cannot be identified by
    // ancestry; leave them unmatched rather than guessing.
    return parentId === undefined ? null : parentId;
  };

  // Passes repeat to a fixpoint, bounded by FRAME_MERGE_MAX_ROUNDS. A parent
  // that is only resolvable by the loose (origin+path) pass can expose uniquely
  // exact children on the next round; a single exact-then-loose sweep would
  // leave those children unmatched because their parent had no id yet.
  for (let round = 0; round < FRAME_MERGE_MAX_ROUNDS; round += 1) {
    let claimedThisRound = 0;

    // Pass 1: exact normalized URL + ancestry, walked top-down.
    for (let index = 0; index < frames.length; index += 1) {
      const info = frames[index];
      if (info.frameId !== undefined) continue;
      const parent = expectedParent(index);
      if (parent === null) continue;
      const target = normalizeFrameUrlForMatch(info.src);
      const match = candidates.find(
        (candidate) =>
          !used.has(candidate.frameId) &&
          candidate.parentFrameId === parent &&
          normalizeFrameUrlForMatch(candidate.url) === target,
      );
      if (match) {
        claim(info, match);
        claimedThisRound += 1;
      }
    }

    // Pass 2: origin+path fallback, but only when exactly one unused candidate fits.
    for (let index = 0; index < frames.length; index += 1) {
      const info = frames[index];
      if (info.frameId !== undefined) continue;
      const parent = expectedParent(index);
      if (parent === null) continue;
      const target = looseFrameUrlForMatch(info.src);
      if (!target) continue;
      const matches = candidates.filter(
        (candidate) =>
          !used.has(candidate.frameId) &&
          candidate.parentFrameId === parent &&
          looseFrameUrlForMatch(candidate.url) === target,
      );
      if (matches.length === 1) {
        claim(info, matches[0]);
        claimedThisRound += 1;
      }
    }

    if (claimedThisRound === 0) break;
  }

  const domFrameCount = frames.length;
  const matched = frames.filter((frame) => frame.frameId !== undefined).length;

  // Emit webNavigation entries that never matched a DOM iframe element. This
  // surfaces nested cross-origin (OOPIF) frames and their whole subtree: the
  // top-level cross-origin iframe is visible in the DOM, but its children live
  // in a separate process/document and are only visible to getAllFrames.
  const depthByFrameId = new Map<number, number>();
  const depthOf = (frame: WebNavigationFrameLike): number => {
    const cached = depthByFrameId.get(frame.frameId);
    if (cached !== undefined) return cached;
    const seen = new Set<number>();
    let depth = 0;
    let parent = frame.parentFrameId;
    while (parent !== rootParentFrameId && parent > 0 && parent !== auditedFrameId) {
      if (seen.has(parent)) break;
      seen.add(parent);
      if (!parentById.has(parent)) break;
      depth += 1;
      parent = parentById.get(parent) as number;
    }
    depthByFrameId.set(frame.frameId, depth);
    return depth;
  };

  const unmatchedNav = candidates
    .filter((candidate) => !used.has(candidate.frameId))
    .map((candidate) => ({ candidate, depth: depthOf(candidate) }))
    .sort((a, b) => a.depth - b.depth || a.candidate.frameId - b.candidate.frameId);

  let appended = 0;
  const pathByFrameId = new Map<number, string>();
  for (const frameInfo of frames) {
    if (frameInfo.frameId !== undefined) pathByFrameId.set(frameInfo.frameId, frameInfo.path);
  }
  for (const { candidate, depth } of unmatchedNav) {
    if (appended >= maxAppend) break;
    const parentPath = pathByFrameId.get(candidate.parentFrameId);
    const framePath = `frame[frameId=${candidate.frameId}]`;
    const path = parentPath ? `${parentPath} >> ${framePath}` : framePath;
    const childCount = candidates.filter(
      (other) => other.parentFrameId === candidate.frameId,
    ).length;
    const frameUrl = candidate.url || '';
    const entry: FrameInfo = {
      path,
      tag: 'frame',
      depth: parentPath ? Math.max(1, depth) : 0,
      ...(frameUrl ? { src: frameUrl, url: frameUrl } : {}),
      width: 0,
      height: 0,
      visible: false,
      sameOrigin: false,
      accessible: false,
      known: false,
      discoveredVia: 'webNavigation',
      children: childCount,
      frameId: candidate.frameId,
      parentFrameId: candidate.parentFrameId,
      ...(candidate.errorOccurred ? { errorOccurred: true } : {}),
    };
    frames.push(entry);
    pathByFrameId.set(candidate.frameId, path);
    appended += 1;
  }

  const result: { matched: number; unmatched: number; appended?: number; dropped?: number } = {
    matched,
    unmatched: domFrameCount - matched,
  };
  // Non-enumerable bookkeeping so existing {matched, unmatched} equality stays
  // stable while the tool can still report truncation from the maxFrames cap.
  Object.defineProperty(result, 'appended', { value: appended, enumerable: false });
  Object.defineProperty(result, 'dropped', {
    value: unmatchedNav.length - appended,
    enumerable: false,
  });
  return result;
}

interface FramesPageResult {
  ok: boolean;
  error?: string;
  frames?: FrameInfo[];
  total?: number;
  truncated?: boolean;
  errors?: string[];
}

export interface CollectedNode {
  [field: string]: unknown;
}

interface CollectPageResult {
  ok: boolean;
  error?: string;
  nodes?: CollectedNode[];
  total?: number;
  truncated?: boolean;
}

interface CollectOptions {
  selector: string | null;
  roles: string[];
  nameContains: string;
  within: string | null;
  fields: string[];
  limit: number;
  textCap: number;
}

export interface FocusIndicatorStyles {
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  boxShadow: string;
  border: string;
}

export interface FocusCandidate {
  index: number;
  tag: string;
  role?: string;
  name: string;
  selectorPath: string;
  tabIndex: number;
  indicator: boolean | 'unknown';
  focusVisible: boolean | null;
  styles: FocusIndicatorStyles;
}

export interface FocusSummary {
  total: number;
  tabbable: number;
  positiveTabIndex: number;
  missingIndicator: number;
  hiddenFocusable: number;
}

interface FocusPageResult {
  ok: boolean;
  error?: string;
  candidates?: FocusCandidate[];
  total?: number;
  truncated?: boolean;
  documentHasFocus?: boolean;
  summary?: FocusSummary;
  warnings?: string[];
}

const ACTIONS: AuditAction[] = ['a11y', 'report', 'snapshot', 'diff', 'frames', 'collect', 'focus'];
const DEFAULT_MAX_ISSUES = 200;
const MAX_ISSUES = 500;
const DEFAULT_MAX_NODES = 2000;
const MAX_NODES = 20000;
const DIFF_CAP = 200;
const DEFAULT_FRAME_LIMIT = 50;
const MAX_FRAME_LIMIT = 100;
const MAX_FRAME_DEPTH = 4;
const DEFAULT_COLLECT_LIMIT = 100;
const MAX_COLLECT_LIMIT = 500;
const MAX_COLLECT_FIELDS = 20;
const COLLECT_TEXT_CAP = 500;
const DEFAULT_FOCUS_NODES = 200;
const MAX_FOCUS_NODES = 1000;
const COLLECT_FIELDS = new Set([
  'text',
  'value',
  'name',
  'role',
  'tag',
  'selector',
  'href',
  'state',
  'geometry',
]);

export const SNAPSHOT_STORAGE_PREFIX = 'page-audit:snapshots:';
export const MAX_SNAPSHOTS_PER_TAB = 3;
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
/** Upper bounds across all tabs so session storage cannot grow without limit. */
export const MAX_SNAPSHOT_TABS = 10;
export const MAX_SNAPSHOT_TOTAL_BYTES = 6 * 1024 * 1024;
/** Snapshots older than this are treated as expired and evicted. */
export const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_INDEX_KEY = `${SNAPSHOT_STORAGE_PREFIX}index`;

interface SnapshotIndexEntry {
  tabId: number;
  updatedAt: number;
  bytes: number;
}

// ============================================================================
// axe-core engine
// ============================================================================

export const AXE_ENGINE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
export const AXE_TIMEOUT_MS = 10_000;
export const AXE_PER_RULE_NODE_CAP = 20;
const AXE_HTML_CAP = 200;
const AXE_FAILURE_CAP = 300;
const AXE_FILE = 'axe/axe.min.js';

interface AxeRunOptions {
  scope: string | null;
  maxIssues: number;
  includeContrast: boolean;
  timeoutMs: number;
  perRuleCap: number;
  htmlCap: number;
  failureCap: number;
  tags: string[];
}

export interface AxeNodeIssue {
  target: string[];
  html?: string;
  failureSummary?: string;
}

export interface AxeViolation {
  id: string;
  impact: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodes: AxeNodeIssue[];
}

export interface AxeAuditSummary {
  /** Violation nodes reported by axe (before compaction). */
  total: number;
  /** Violation node entries returned after caps. */
  returned: number;
  /** Number of distinct violation rules. */
  rules: number;
  truncated: boolean;
  byRule: Record<string, number>;
  byImpact: Record<string, number>;
}

export interface AxePageResult {
  ok: boolean;
  error?: string;
  errorCode?: 'scope' | 'inject' | 'run' | 'timeout';
  /** The isolated world has no `axe` global yet; inject the asset file. */
  needsInjection?: boolean;
  violations?: AxeViolation[];
  summary?: AxeAuditSummary;
}

// ============================================================================
// QA report rendering (pure; no page access)
// ============================================================================

type A11yRunOutcome =
  | {
      ok: true;
      engine: AuditEngine;
      fallback: boolean;
      fallbackReason?: string;
      violations: AxeViolation[];
      issues: AuditIssue[];
      summary: AxeAuditSummary | AuditSummary | undefined;
    }
  | { ok: false; error: string };

export const REPORT_RULE_CAP = 50;
export const REPORT_NODE_CAP = 3;
export const REPORT_TEXT_CAP = 200;

const IMPACT_RANK: Record<string, number> = {
  critical: 4,
  serious: 3,
  moderate: 2,
  minor: 1,
};

export interface ReportRuleNode {
  target: string[];
  failureSummary?: string;
}

export interface ReportRule {
  id: string;
  impact: string;
  help: string;
  helpUrl?: string;
  nodeCount: number;
  nodes: ReportRuleNode[];
}

export interface AuditReportSummary {
  byImpact: Record<string, number>;
  total: number;
  rules: number;
  truncated?: boolean;
}

export interface AuditReportData {
  url: string;
  title: string;
  generatedAt: string;
  engine: AuditEngine;
  fallback?: boolean;
  fallbackReason?: string;
  summary: AuditReportSummary;
  violations: ReportRule[];
}

function emptyAxeSummary(): AxeAuditSummary {
  return {
    total: 0,
    returned: 0,
    rules: 0,
    truncated: false,
    byRule: {},
    byImpact: {},
  };
}

function emptyLiteSummary(): AuditSummary {
  return {
    total: 0,
    found: 0,
    truncated: false,
    bySeverity: {},
    byRule: {},
    nodesScanned: 0,
    contrastSampled: 0,
  };
}

/** Build the bounded report model from compact axe-core results. */
export function buildReportFromAxe(args: {
  url: string;
  title: string;
  generatedAt: string;
  violations: AxeViolation[];
  summary?: AxeAuditSummary;
}): AuditReportData {
  const summary = args.summary ?? emptyAxeSummary();
  const all = args.violations.map((violation) => {
    const rule: ReportRule = {
      id: violation.id,
      impact: violation.impact || 'unknown',
      help: violation.help.slice(0, REPORT_TEXT_CAP),
      nodeCount: summary.byRule[violation.id] ?? violation.nodes.length,
      nodes: violation.nodes.slice(0, REPORT_NODE_CAP).map((node) => {
        const entry: ReportRuleNode = { target: node.target.slice(0, 4) };
        if (node.failureSummary)
          entry.failureSummary = node.failureSummary.slice(0, REPORT_TEXT_CAP);
        return entry;
      }),
    };
    if (violation.helpUrl) rule.helpUrl = violation.helpUrl;
    return rule;
  });
  const violations = all.slice(0, REPORT_RULE_CAP);
  return {
    url: args.url,
    title: args.title,
    generatedAt: args.generatedAt,
    engine: 'axe',
    summary: {
      byImpact: { ...summary.byImpact },
      total: summary.total,
      rules: summary.rules,
      ...(violations.length < all.length ? { truncated: true } : {}),
    },
    violations,
  };
}

/** Build the bounded report model from the axe-lite fallback issues. */
export function buildReportFromLite(args: {
  url: string;
  title: string;
  generatedAt: string;
  issues: AuditIssue[];
  summary?: AuditSummary;
  fallback?: boolean;
  fallbackReason?: string;
}): AuditReportData {
  const summary = args.summary ?? emptyLiteSummary();
  const groups = new Map<string, AuditIssue[]>();
  for (const issue of args.issues) {
    const list = groups.get(issue.rule) ?? [];
    list.push(issue);
    groups.set(issue.rule, list);
  }
  const all: ReportRule[] = [];
  groups.forEach((issues, id) => {
    const first = issues[0];
    if (!first) return;
    // `byRule` counts every finding, including issues dropped by the returned-
    // issue cap, so a capped report keeps the true per-rule totals.
    const reportedCount = summary.byRule[id];
    all.push({
      id,
      impact: first.severity,
      help: first.message.slice(0, REPORT_TEXT_CAP),
      nodeCount: typeof reportedCount === 'number' ? reportedCount : issues.length,
      nodes: issues.slice(0, REPORT_NODE_CAP).map((issue) => {
        const entry: ReportRuleNode = { target: [issue.selector] };
        if (issue.message) entry.failureSummary = issue.message.slice(0, REPORT_TEXT_CAP);
        return entry;
      }),
    });
  });
  const byImpact: Record<string, number> = {};
  for (const [impact, count] of Object.entries(summary.bySeverity)) {
    if (count > 0) byImpact[impact] = count;
  }
  const violations = all.slice(0, REPORT_RULE_CAP);
  const ruleCount = Object.keys(summary.byRule).length || groups.size;
  return {
    url: args.url,
    title: args.title,
    generatedAt: args.generatedAt,
    engine: 'lite',
    ...(args.fallback ? { fallback: true } : {}),
    ...(args.fallbackReason ? { fallbackReason: args.fallbackReason } : {}),
    summary: {
      byImpact,
      total: summary.found,
      rules: ruleCount,
      ...(violations.length < all.length || summary.found > args.issues.length
        ? { truncated: true }
        : {}),
    },
    violations,
  };
}

function formatImpactTotals(byImpact: Record<string, number>): string {
  const entries = Object.entries(byImpact).filter(([, count]) => count > 0);
  if (entries.length === 0) return 'none';
  entries.sort(
    ([left], [right]) =>
      (IMPACT_RANK[right.toLowerCase()] ?? 0) - (IMPACT_RANK[left.toLowerCase()] ?? 0) ||
      left.localeCompare(right),
  );
  return entries.map(([impact, count]) => `${impact}: ${count}`).join(', ');
}

/**
 * Escape page-derived text for inline Markdown contexts (headings, list items,
 * link labels). JSON report fields stay raw; this only protects the rendered
 * Markdown form from injected links/formatting.
 */
const MARKDOWN_INLINE_ESCAPE = /[\\`*_[\]()#+\-.!|<>~{}]/g;

function escapeMarkdownInline(value: string): string {
  return value.replace(MARKDOWN_INLINE_ESCAPE, '\\$&');
}

/** Render a concise, bounded QA report. Plain text only; no HTML dumps. */
export function renderReportMarkdown(report: AuditReportData): string {
  const lines: string[] = [];
  lines.push('# Accessibility QA report', '');
  lines.push(`- Title: ${escapeMarkdownInline(report.title) || '(untitled)'}`);
  lines.push(`- URL: ${escapeMarkdownInline(report.url)}`);
  lines.push(`- Engine: ${report.engine}${report.fallback ? ' (lite fallback)' : ''}`);
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push('', '## Summary', '');
  lines.push(`- Total issues: ${report.summary.total}`);
  lines.push(`- Rules: ${report.summary.rules}`);
  lines.push(`- By impact: ${formatImpactTotals(report.summary.byImpact)}`);
  if (report.fallbackReason) {
    lines.push(`- Fallback reason: ${escapeMarkdownInline(report.fallbackReason)}`);
  }
  lines.push('');
  if (report.violations.length === 0) {
    lines.push('No accessibility violations found.', '');
    return lines.join('\n');
  }
  lines.push('## Rules', '');
  const ordered = [...report.violations].sort(
    (left, right) =>
      (IMPACT_RANK[right.impact.toLowerCase()] ?? 0) -
        (IMPACT_RANK[left.impact.toLowerCase()] ?? 0) ||
      right.nodeCount - left.nodeCount ||
      left.id.localeCompare(right.id),
  );
  for (const rule of ordered) {
    lines.push(`### [${escapeMarkdownInline(rule.impact)}] ${escapeMarkdownInline(rule.id)}`, '');
    lines.push(`- Help: ${escapeMarkdownInline(rule.help)}`);
    if (rule.helpUrl) lines.push(`- Docs: ${escapeMarkdownInline(rule.helpUrl)}`);
    lines.push(`- Affected nodes: ${rule.nodeCount}`);
    for (const node of rule.nodes) {
      const target = escapeMarkdownInline(node.target.join(' > ').slice(0, REPORT_TEXT_CAP));
      const detail = node.failureSummary ? ` — ${escapeMarkdownInline(node.failureSummary)}` : '';
      lines.push(`- \`${target}\`${detail}`);
    }
    lines.push('');
  }
  if (report.summary.truncated) {
    lines.push(`_Rules truncated to ${report.violations.length}._`, '');
  }
  return lines.join('\n');
}

// ============================================================================
// Page-side functions (self-contained; serialized into the ISOLATED world)
// ============================================================================

/**
 * Run axe-core in the target frame and return a compact, bounded result.
 * The `axe` global is provided by a prior `executeScript({files})` injection
 * of the extension-owned `axe/axe.min.js` bundle. When absent, the result asks
 * the background to inject it; axe is then reused and `axe.run` re-executes
 * on every audit after page changes.
 */
export async function pageRunAxe(options: AxeRunOptions): Promise<AxePageResult> {
  const norm = (value: unknown): string =>
    (typeof value === 'string' ? value : String(value ?? '')).replace(/\s+/g, ' ').trim();

  const scope = typeof options.scope === 'string' && options.scope ? options.scope : null;
  if (scope) {
    let matched: Element | null = null;
    try {
      matched = document.querySelector(scope);
    } catch {
      return { ok: false, errorCode: 'scope', error: 'Invalid scope selector' };
    }
    if (!matched)
      return { ok: false, errorCode: 'scope', error: 'Scope selector matched no element' };
  }

  const axe = (globalThis as { axe?: { run?: (...args: any[]) => Promise<any> } }).axe;
  if (!axe || typeof axe.run !== 'function') {
    return {
      ok: false,
      errorCode: 'inject',
      needsInjection: true,
      error: 'axe-core is not loaded in this frame',
    };
  }

  const runOptions = {
    runOnly: { type: 'tag', values: options.tags },
    resultTypes: ['violations'],
    rules: { 'color-contrast': { enabled: options.includeContrast === true } },
  };

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let results: any;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('axe-core run timed out'));
      }, options.timeoutMs);
    });
    results = await Promise.race([
      Promise.resolve(axe.run(scope || document, runOptions)),
      timeout,
    ]);
  } catch (error) {
    return {
      ok: false,
      errorCode: timedOut ? 'timeout' : 'run',
      error: `axe-core run failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }

  const rawViolations: any[] = Array.isArray(results?.violations) ? results.violations : [];
  const selected = rawViolations.filter(
    (violation) =>
      violation &&
      typeof violation.id === 'string' &&
      (options.includeContrast === true || violation.id !== 'color-contrast'),
  );

  const byRule: Record<string, number> = {};
  const byImpact: Record<string, number> = {};
  let total = 0;
  for (const violation of selected) {
    const nodes: any[] = Array.isArray(violation.nodes) ? violation.nodes : [];
    total += nodes.length;
    byRule[violation.id] = (byRule[violation.id] || 0) + nodes.length;
    const impact =
      typeof violation.impact === 'string' && violation.impact ? violation.impact : 'unknown';
    byImpact[impact] = (byImpact[impact] || 0) + nodes.length;
  }

  const violations: AxeViolation[] = [];
  let returned = 0;
  let truncated = false;
  for (const violation of selected) {
    const rawNodes: any[] = Array.isArray(violation.nodes) ? violation.nodes : [];
    const nodes: AxeNodeIssue[] = [];
    for (const node of rawNodes) {
      if (nodes.length >= options.perRuleCap || returned >= options.maxIssues) {
        truncated = true;
        break;
      }
      const rawTarget = Array.isArray(node?.target)
        ? node.target
        : typeof node?.target === 'string'
          ? [node.target]
          : [];
      const target = rawTarget.slice(0, 4).map((part: unknown) => norm(part));
      const entry: AxeNodeIssue = { target };
      const html = norm(node?.html);
      if (html) entry.html = html.slice(0, options.htmlCap);
      const failureSummary = norm(node?.failureSummary);
      if (failureSummary) entry.failureSummary = failureSummary.slice(0, options.failureCap);
      nodes.push(entry);
      returned += 1;
    }
    if (nodes.length < rawNodes.length) truncated = true;
    violations.push({
      id: violation.id,
      impact:
        typeof violation.impact === 'string' && violation.impact ? violation.impact : 'unknown',
      help: norm(violation.help).slice(0, 200),
      helpUrl: norm(violation.helpUrl),
      tags: Array.isArray(violation.tags)
        ? violation.tags.slice(0, 16).map((tag: unknown) => norm(tag))
        : [],
      nodes,
    });
  }

  return {
    ok: true,
    violations,
    summary: {
      total,
      returned,
      rules: selected.length,
      truncated,
      byRule,
      byImpact,
    },
  };
}

function pageA11yAudit(
  scopeSelector: string | null,
  maxIssues: number,
  includeContrast: boolean,
): AuditPageResult {
  const issues: AuditIssue[] = [];
  const bySeverity: Record<string, number> = { serious: 0, moderate: 0, minor: 0 };
  const byRule: Record<string, number> = {};
  let found = 0;

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const escapeId = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return css.escape(id);
    return id.replace(/([^\w-])/g, '\\$1');
  };

  const selectorFor = (el: Element): string => {
    const id = el.getAttribute('id');
    if (id && document.getElementById(id) === el) return `#${escapeId(id)}`;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.documentElement) {
      const tag = node.tagName.toLowerCase();
      let part = tag;
      const parent: Element | null = node.parentElement;
      if (parent) {
        const sameTag = Array.prototype.filter.call(
          parent.children,
          (child: Element) => child.tagName === node!.tagName,
        ) as Element[];
        if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (node === document.body) break;
      node = parent;
    }
    if (parts.length === 0 || parts[0] !== 'html') parts.unshift('html');
    return parts.join(' > ');
  };

  const preview = (el: Element): string => {
    try {
      const clone = el.cloneNode(false) as Element;
      // Never leak form values through outerHTML, even if the attribute was set.
      clone.removeAttribute('value');
      return norm(clone.outerHTML).slice(0, 80);
    } catch {
      return `<${el.tagName.toLowerCase()}>`;
    }
  };

  const add = (
    rule: string,
    severity: IssueSeverity,
    el: Element | null,
    selector: string,
    message: string,
  ): void => {
    found += 1;
    // Count every finding, including ones beyond the returned-issue cap, so
    // summary totals stay accurate. Only the issue list itself is capped.
    bySeverity[severity] = (bySeverity[severity] || 0) + 1;
    byRule[rule] = (byRule[rule] || 0) + 1;
    if (issues.length >= maxIssues) return;
    issues.push({ rule, severity, selector, message, htmlPreview: el ? preview(el) : '' });
  };

  let root: ParentNode | null = null;
  if (scopeSelector) {
    try {
      root = document.querySelector(scopeSelector);
    } catch {
      return { ok: false, error: 'Invalid scope selector' };
    }
    if (!root) return { ok: false, error: 'Scope selector matched no element' };
  } else {
    root = document;
  }

  const labelledByText = (el: Element): string => {
    const ids = norm(el.getAttribute('aria-labelledby'));
    if (!ids) return '';
    return norm(
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' '),
    );
  };

  const accessibleName = (el: Element): string => {
    const aria = norm(el.getAttribute('aria-label'));
    if (aria) return aria;
    const labelled = labelledByText(el);
    if (labelled) return labelled;
    const title = norm(el.getAttribute('title'));
    if (title) return title;
    const text = norm(el.textContent);
    if (text) return text;
    const img = el.querySelector('img[alt]');
    return img ? norm(img.getAttribute('alt')) : '';
  };

  const hasLabel = (el: Element): boolean => {
    if (norm(el.getAttribute('aria-label'))) return true;
    if (norm(el.getAttribute('aria-labelledby'))) return true;
    if (norm(el.getAttribute('title'))) return true;
    if (el.closest('label')) return true;
    const id = el.getAttribute('id');
    if (!id) return false;
    const labels = document.querySelectorAll('label[for]');
    for (const label of Array.from(labels)) {
      if (label.getAttribute('for') === id) return true;
    }
    return false;
  };

  // --- Document-level checks -------------------------------------------------
  if (!norm(document.documentElement.getAttribute('lang'))) {
    add(
      'html-lang',
      'serious',
      document.documentElement,
      'html',
      'html is missing a lang attribute',
    );
  }
  if (!norm(document.title)) {
    add('document-title', 'moderate', null, 'head > title', 'Document has no title');
  }
  if (!scopeSelector && !document.querySelector('main, [role="main"]')) {
    add('landmark-main', 'moderate', null, 'body', 'No main landmark found');
  }

  // --- Images ----------------------------------------------------------------
  root.querySelectorAll('img').forEach((img) => {
    if (img.hasAttribute('alt')) return;
    const role = (img.getAttribute('role') || '').toLowerCase();
    if (role === 'presentation' || role === 'none') return;
    if (img.getAttribute('aria-hidden') === 'true') return;
    add('image-alt', 'serious', img, selectorFor(img), 'Image is missing an alt attribute');
  });

  // --- Form controls ---------------------------------------------------------
  const skipInputTypes = ['hidden', 'submit', 'reset', 'button', 'image'];
  root.querySelectorAll('input, select, textarea').forEach((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (skipInputTypes.includes(type)) return;
    }
    if (!hasLabel(el)) {
      add(
        'form-control-label',
        'serious',
        el,
        selectorFor(el),
        `${tag} has no label, aria-label, aria-labelledby or title`,
      );
    }
  });

  // --- Buttons and links -----------------------------------------------------
  const named = new Set<Element>();
  root.querySelectorAll('button, [role="button"], a[href], [role="link"]').forEach((el) => {
    if (named.has(el)) return;
    named.add(el);
    if (accessibleName(el)) return;
    const role = (
      el.getAttribute('role') || (el.tagName.toLowerCase() === 'a' ? 'link' : 'button')
    ).toLowerCase();
    const rule = role === 'link' ? 'link-name' : 'button-name';
    add(rule, 'serious', el, selectorFor(el), `${el.tagName.toLowerCase()} has no accessible name`);
  });

  // --- Duplicate ids ---------------------------------------------------------
  const idMap = new Map<string, Element[]>();
  root.querySelectorAll('[id]').forEach((el) => {
    const id = el.getAttribute('id') || '';
    if (!id) return;
    const list = idMap.get(id) || [];
    list.push(el);
    idMap.set(id, list);
  });
  idMap.forEach((elements, id) => {
    if (elements.length < 2) return;
    add(
      'duplicate-id',
      'moderate',
      elements[0],
      selectorFor(elements[0]),
      `Duplicate id "${id}" used ${elements.length} times`,
    );
  });

  // --- Headings --------------------------------------------------------------
  const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  if (!scopeSelector && !headings.some((heading) => heading.tagName === 'H1')) {
    add('heading-missing-h1', 'moderate', null, 'body', 'Page has no h1 heading');
  }
  let previousLevel = 0;
  headings.forEach((heading) => {
    const level = Number(heading.tagName.charAt(1));
    if (previousLevel > 0 && level > previousLevel + 1) {
      add(
        'heading-level-jump',
        'moderate',
        heading,
        selectorFor(heading),
        `Heading level jumps from h${previousLevel} to h${level}`,
      );
    }
    previousLevel = level;
  });

  // --- Positive tabindex -----------------------------------------------------
  root.querySelectorAll('[tabindex]').forEach((el) => {
    const value = Number.parseInt(el.getAttribute('tabindex') || '', 10);
    if (Number.isFinite(value) && value > 0) {
      add(
        'tabindex-positive',
        'moderate',
        el,
        selectorFor(el),
        `tabindex="${value}" is positive; use 0 or -1`,
      );
    }
  });

  // --- ARIA roles ------------------------------------------------------------
  const validRoles = new Set([
    'alert',
    'alertdialog',
    'application',
    'article',
    'banner',
    'blockquote',
    'button',
    'caption',
    'cell',
    'checkbox',
    'code',
    'columnheader',
    'combobox',
    'complementary',
    'contentinfo',
    'definition',
    'deletion',
    'dialog',
    'directory',
    'document',
    'emphasis',
    'feed',
    'figure',
    'form',
    'generic',
    'grid',
    'gridcell',
    'group',
    'heading',
    'img',
    'insertion',
    'link',
    'list',
    'listbox',
    'listitem',
    'log',
    'main',
    'marquee',
    'math',
    'menu',
    'menubar',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'meter',
    'navigation',
    'none',
    'note',
    'option',
    'paragraph',
    'presentation',
    'progressbar',
    'radio',
    'radiogroup',
    'region',
    'row',
    'rowgroup',
    'rowheader',
    'scrollbar',
    'search',
    'searchbox',
    'separator',
    'slider',
    'spinbutton',
    'status',
    'strong',
    'subscript',
    'superscript',
    'switch',
    'tab',
    'table',
    'tablist',
    'tabpanel',
    'term',
    'textbox',
    'time',
    'timer',
    'toolbar',
    'tooltip',
    'tree',
    'treegrid',
    'treeitem',
  ]);
  root.querySelectorAll('[role]').forEach((el) => {
    const tokens = norm(el.getAttribute('role')).split(' ').filter(Boolean);
    const unknown = tokens.filter((token) => !validRoles.has(token.toLowerCase()));
    if (unknown.length > 0) {
      add(
        'aria-role-invalid',
        'serious',
        el,
        selectorFor(el),
        `Unknown ARIA role: ${unknown.join(', ')}`,
      );
    }
  });

  // --- Frames and tables -----------------------------------------------------
  root.querySelectorAll('iframe').forEach((frame) => {
    if (!norm(frame.getAttribute('title'))) {
      add('frame-title', 'moderate', frame, selectorFor(frame), 'iframe has no title attribute');
    }
  });
  root.querySelectorAll('table').forEach((table) => {
    if (!table.querySelector('tr')) return;
    if (!table.querySelector('th, [role="columnheader"], [role="rowheader"]')) {
      add('table-headers', 'moderate', table, selectorFor(table), 'Table has no header cells');
    }
  });

  // --- Optional contrast sampling -------------------------------------------
  const nodesScanned = root.querySelectorAll('*').length;
  let contrastSampled = 0;
  if (includeContrast) {
    type Color = { r: number; g: number; b: number; a: number };
    const namedColors: Record<string, Color> = {
      white: { r: 255, g: 255, b: 255, a: 1 },
      black: { r: 0, g: 0, b: 0, a: 1 },
      gray: { r: 128, g: 128, b: 128, a: 1 },
      grey: { r: 128, g: 128, b: 128, a: 1 },
      red: { r: 255, g: 0, b: 0, a: 1 },
    };
    const parseColor = (input: string): Color | null => {
      const value = (input || '').trim().toLowerCase();
      if (!value || value === 'transparent') return null;
      if (namedColors[value]) return { ...namedColors[value] };
      const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
      if (rgb) {
        const parts = rgb[1].split(',').map((part) => part.trim());
        const r = Number.parseFloat(parts[0]);
        const g = Number.parseFloat(parts[1]);
        const b = Number.parseFloat(parts[2]);
        const alpha = parts.length > 3 ? Number.parseFloat(parts[3]) : 1;
        if ([r, g, b].some((channel) => Number.isNaN(channel))) return null;
        return { r, g, b, a: Number.isNaN(alpha) ? 1 : alpha };
      }
      const hex = /^#([0-9a-f]{3,8})$/.exec(value);
      if (hex) {
        let raw = hex[1];
        if (raw.length === 3 || raw.length === 4) {
          raw = raw
            .split('')
            .map((char) => char + char)
            .join('');
        }
        if (raw.length !== 6 && raw.length !== 8) return null;
        const r = Number.parseInt(raw.slice(0, 2), 16);
        const g = Number.parseInt(raw.slice(2, 4), 16);
        const b = Number.parseInt(raw.slice(4, 6), 16);
        const a = raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1;
        return { r, g, b, a };
      }
      return null;
    };
    const blend = (top: Color, bottom: Color): Color => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const effectiveBackground = (el: Element): Color => {
      const layers: Color[] = [];
      let node: Element | null = el;
      while (node) {
        try {
          const color = parseColor(getComputedStyle(node).backgroundColor);
          if (color && color.a > 0) layers.push(color);
        } catch {
          // Ignore detached / inaccessible nodes.
        }
        node = node.parentElement;
      }
      let background: Color = { r: 255, g: 255, b: 255, a: 1 };
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        background = blend(layers[index], background);
      }
      return background;
    };
    const channel = (value: number): number => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
    };
    const luminance = (color: Color): number =>
      0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
    const ratio = (a: Color, b: Color): number => {
      const first = luminance(a);
      const second = luminance(b);
      const high = Math.max(first, second);
      const low = Math.min(first, second);
      return (high + 0.05) / (low + 0.05);
    };
    const hasDirectText = (el: Element): boolean => {
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === 3 && (child.textContent || '').trim()) return true;
      }
      return false;
    };
    const CONTRAST_SAMPLE_CAP = 40;
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (contrastSampled >= CONTRAST_SAMPLE_CAP) break;
      if (!hasDirectText(el)) continue;
      let style: CSSStyleDeclaration;
      try {
        style = getComputedStyle(el);
      } catch {
        continue;
      }
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }
      const fontSize = Number.parseFloat(style.fontSize || '0');
      if (!fontSize) continue;
      const foreground = parseColor(style.color);
      if (!foreground) continue;
      const background = effectiveBackground(el);
      const composited =
        foreground.a < 1 ? blend({ ...foreground, a: foreground.a }, background) : foreground;
      const value = ratio(composited, background);
      contrastSampled += 1;
      const bold = Number.parseInt(style.fontWeight || '400', 10) >= 700;
      const threshold = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
      if (value < threshold - 0.005) {
        add(
          'contrast',
          'serious',
          el,
          selectorFor(el),
          `Contrast ${value.toFixed(2)}:1 is below ${threshold}:1`,
        );
      }
    }
  }

  return {
    ok: true,
    issues,
    summary: {
      total: issues.length,
      found,
      truncated: found > issues.length,
      bySeverity,
      byRule,
      nodesScanned,
      contrastSampled,
    },
  };
}

function pageCaptureSnapshot(scopeSelector: string | null, maxNodes: number): SnapshotPageResult {
  const root = scopeSelector ? document.querySelector(scopeSelector) : document.body;
  if (!root) {
    return { ok: false, error: scopeSelector ? 'Scope selector matched no element' : 'No body' };
  }

  const nodes: SkeletonNode[] = [];
  let truncated = false;
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'HEAD']);

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const escapeId = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return css.escape(id);
    return id.replace(/([^\w-])/g, '\\$1');
  };

  const stableClasses = (el: Element): string[] => {
    const result: string[] = [];
    for (const name of Array.from(el.classList || [])) {
      if (result.length >= 5) break;
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)) continue;
      // Drop build-generated hashes and CSS-in-JS prefixes.
      if (/[A-Fa-f0-9]{8,}/.test(name)) continue;
      if (/^(css|sc|jsx|svelte|emotion)-/i.test(name)) continue;
      result.push(name);
    }
    return result;
  };

  const implicitRole = (el: Element): string => {
    const explicit = norm(el.getAttribute('role')).split(' ')[0];
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'main') return 'main';
    if (tag === 'nav') return 'navigation';
    if (tag === 'header') return 'banner';
    if (tag === 'footer') return 'contentinfo';
    if (tag === 'aside') return 'complementary';
    if (tag === 'section') return 'region';
    if (tag === 'article') return 'article';
    if (tag === 'form') return 'form';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'img') return 'img';
    if (tag === 'table') return 'table';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    return '';
  };

  const nameOf = (el: Element): string => {
    const candidates = ['aria-label', 'name', 'alt', 'title'];
    for (const attribute of candidates) {
      const value = norm(el.getAttribute(attribute));
      if (value) return value.slice(0, 80);
    }
    return '';
  };

  const directText = (el: Element): string => {
    const parts: string[] = [];
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) {
        const text = norm(child.textContent);
        if (text) parts.push(text);
      }
    }
    return parts.join(' ').slice(0, 80);
  };

  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node) {
      const id = node.getAttribute('id');
      let part = node.tagName.toLowerCase();
      if (id && document.getElementById(id) === node) {
        part = `#${escapeId(id)}`;
      } else {
        const parent: Element | null = node.parentElement;
        if (parent) {
          const sameTag = Array.prototype.filter.call(
            parent.children,
            (child: Element) => child.tagName === node!.tagName,
          ) as Element[];
          if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      if (node === root) break;
      node = node.parentElement;
    }
    return parts.join(' > ');
  };

  const walk = (el: Element): void => {
    if (nodes.length >= maxNodes) {
      truncated = true;
      return;
    }
    if (skipTags.has(el.tagName)) return;
    const tag = el.tagName.toLowerCase();
    const id = el.getAttribute('id') || '';
    const node: SkeletonNode = {
      path: pathOf(el),
      tag,
      children: el.children.length,
    };
    if (id) node.id = id;
    const classes = stableClasses(el);
    if (classes.length > 0) node.classes = classes;
    const role = implicitRole(el);
    if (role) node.role = role;
    const name = nameOf(el);
    if (name) node.name = name;
    const text = directText(el);
    if (text) node.text = text;
    nodes.push(node);
    if (tag === 'svg') return;
    for (const child of Array.from(el.children)) walk(child);
  };

  walk(root);

  const hash = (() => {
    let first = 0x811c9dc5;
    let second = 0x01000193;
    const serialized = JSON.stringify(nodes);
    for (let index = 0; index < serialized.length; index += 1) {
      const code = serialized.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619) >>> 0;
      second = Math.imul(second ^ code, 2246822519) >>> 0;
    }
    return first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0');
  })();

  return { ok: true, nodes, nodeCount: nodes.length, truncated, hash };
}

/**
 * Keyboard-focus audit. Collects tabbable candidates in composed DOM order,
 * orders positive tabindex first, then natural/zero tabindex in DOM order, and
 * probes each with `focus({preventScroll:true})` to read the focus indicator.
 * Style deltas use a two-pass neutral baseline: every candidate's "before"
 * snapshot is read with nothing focused, then each candidate is focused in
 * turn, so :focus-within/sibling CSS from the previous probe cannot leak in.
 * The previous active element and scroll position are restored afterwards; no
 * click, input or other interaction event is dispatched.
 *
 * This function is serialized with `Function.prototype.toString` by
 * `chrome.scripting.executeScript({func})`, so every identifier it references
 * must be a page global/built-in or a local/parameter. Keep the cap constants
 * local: promoting them to module scope makes the minified function reference
 * an undefined free identifier in the page.
 */
export function pageFocusAudit(scopeSelector: string | null, maxNodes: number): FocusPageResult {
  const FOCUS_NAME_CAP = 120;
  const FOCUS_PATH_CAP = 200;
  // A background tab reports document.hasFocus() === false and cannot apply
  // :focus/:focus-visible. A same-origin subframe also reports false while the
  // tab is active because focus lives in the top document until we probe it,
  // so a visible subframe is still safe to probe.
  const documentHasFocus =
    document.hasFocus() || (document.visibilityState === 'visible' && window.top !== window.self);
  const root = scopeSelector ? document.querySelector(scopeSelector) : document.body;
  if (!root) {
    return { ok: false, error: scopeSelector ? 'Scope selector matched no element' : 'No body' };
  }

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const escapeId = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return css.escape(id);
    return id.replace(/([^\w-])/g, '\\$1');
  };

  const selectorPathOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== root && parts.length < 12) {
      const id = node.getAttribute('id');
      let part = node.tagName.toLowerCase();
      if (id && document.getElementById(id) === node) {
        part = `#${escapeId(id)}`;
      } else {
        const parent: Element | null = node.parentElement;
        if (parent) {
          const sameTag = Array.prototype.filter.call(
            parent.children,
            (child: Element) => child.tagName === node!.tagName,
          ) as Element[];
          if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    const path = parts.join(' > ');
    return path.length > FOCUS_PATH_CAP ? path.slice(path.length - FOCUS_PATH_CAP) : path;
  };

  const accessibleName = (el: Element): string => {
    let name = norm(el.getAttribute('aria-label'));
    if (!name) {
      const ids = norm(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
      const parts: string[] = [];
      for (const id of ids) {
        const ref = document.getElementById(id);
        const text = ref ? norm(ref.textContent) : '';
        if (text) parts.push(text);
        if (parts.join(' ').length >= FOCUS_NAME_CAP) break;
      }
      name = parts.join(' ');
    }
    if (!name) {
      const labels = (el as HTMLElement & { labels?: NodeListOf<HTMLLabelElement> }).labels;
      if (labels && labels.length > 0) {
        name = norm(
          Array.from(labels)
            .map((label) => label.textContent)
            .join(' '),
        );
      }
    }
    if (!name) {
      name = norm(
        el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder'),
      );
    }
    if (!name) name = norm(el.textContent);
    return name.slice(0, FOCUS_NAME_CAP);
  };

  const roleOf = (el: Element): string => {
    const explicit = norm(el.getAttribute('role')).split(' ')[0].toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    return '';
  };

  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'checkbox',
    'radio',
    'switch',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'option',
    'slider',
    'spinbutton',
    'combobox',
    'textbox',
    'searchbox',
    'listbox',
    'treeitem',
    'gridcell',
    'columnheader',
    'rowheader',
    'scrollbar',
  ]);

  const isDisabled = (el: Element): boolean => {
    if ((el as HTMLElement & { disabled?: boolean }).disabled === true) return true;
    try {
      if (el.matches(':disabled')) return true;
    } catch {
      /* selector unsupported */
    }
    if (norm(el.getAttribute('aria-disabled')).toLowerCase() === 'true') return true;
    let node: Element | null = el.parentElement;
    while (node) {
      if (
        (node.tagName === 'FIELDSET' || node.tagName === 'SELECT') &&
        node.hasAttribute('disabled')
      ) {
        return true;
      }
      node = node.parentElement;
    }
    return false;
  };

  const hiddenByAncestor = (el: Element): boolean => {
    let node: Element | null = el;
    while (node) {
      if (norm(node.getAttribute('aria-hidden')).toLowerCase() === 'true') return true;
      if (node.hasAttribute('inert') || node.hasAttribute('hidden')) return true;
      if (node.parentElement) {
        node = node.parentElement;
      } else {
        const rootNode: Node | null =
          typeof node.getRootNode === 'function' ? node.getRootNode() : null;
        let host: Element | null = null;
        if (rootNode && 'host' in rootNode) {
          const candidate: Element | null = (rootNode as ShadowRoot).host || null;
          host = candidate instanceof Element ? candidate : null;
        }
        node = host;
      }
    }
    return false;
  };

  const isVisible = (el: Element): boolean => {
    let style: CSSStyleDeclaration | null = null;
    try {
      style = getComputedStyle(el);
    } catch {
      style = null;
    }
    if (style) {
      if (style.display === 'none') return false;
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      // offsetParent is null for display:none and, legitimately, fixed elements.
      if (style.position !== 'fixed' && (el as HTMLElement).offsetParent === null) return false;
    }
    return true;
  };

  interface FocusableEntry {
    el: HTMLElement;
    tag: string;
    role?: string;
    name: string;
    selectorPath: string;
    tabIndex: number;
    order: number;
  }

  const entries: FocusableEntry[] = [];
  let matched = 0;
  let hiddenFocusable = 0;
  let order = 0;

  const evaluate = (el: Element): void => {
    const tag = el.tagName.toLowerCase();
    const typeAttr = (el.getAttribute('type') || '').toLowerCase();
    if (tag === 'input' && typeAttr === 'hidden') return;

    const attr = el.getAttribute('tabindex');
    const trimmed = attr === null ? '' : attr.trim();
    const hasValidAttr = trimmed !== '' && /^[+-]?\d+$/.test(trimmed);
    const attrIndex = hasValidAttr ? parseInt(trimmed, 10) : null;
    const domIndex =
      typeof (el as HTMLElement).tabIndex === 'number' ? (el as HTMLElement).tabIndex : -1;
    const contentEditableAttr = el.getAttribute('contenteditable');
    const editable = contentEditableAttr !== null && contentEditableAttr.toLowerCase() !== 'false';
    const nativeFocusable =
      (tag === 'a' && el.hasAttribute('href')) ||
      tag === 'button' ||
      tag === 'select' ||
      tag === 'textarea' ||
      tag === 'summary' ||
      (tag === 'input' && typeAttr !== 'hidden') ||
      ((tag === 'audio' || tag === 'video') && el.hasAttribute('controls')) ||
      editable;
    const tabIndex = attrIndex !== null ? attrIndex : nativeFocusable ? 0 : domIndex;
    const explicitRole = norm(el.getAttribute('role')).split(' ')[0].toLowerCase();
    const roleFocusable =
      explicitRole !== '' && INTERACTIVE_ROLES.has(explicitRole) && tabIndex >= 0;
    if (!nativeFocusable && !roleFocusable && !(attrIndex !== null && tabIndex >= 0)) return;
    if (tabIndex < 0) return;

    matched += 1;
    if (isDisabled(el)) return;
    if (hiddenByAncestor(el) || !isVisible(el)) {
      hiddenFocusable += 1;
      return;
    }

    const role = roleOf(el);
    entries.push({
      el: el as HTMLElement,
      tag,
      ...(role ? { role } : {}),
      name: accessibleName(el),
      selectorPath: selectorPathOf(el),
      tabIndex,
      order: order++,
    });
  };

  // Composed order: shadow-tree children first, then light children.
  const walk = (el: Element): void => {
    evaluate(el);
    const shadow = el.shadowRoot;
    if (shadow) {
      for (const child of Array.from(shadow.children)) walk(child);
    }
    for (const child of Array.from(el.children)) walk(child);
  };
  walk(root);

  const positives = entries
    .filter((entry) => entry.tabIndex > 0)
    .sort((a, b) => a.tabIndex - b.tabIndex || a.order - b.order);
  const natural = entries.filter((entry) => entry.tabIndex === 0);
  const ordered = positives.concat(natural);

  const total = ordered.length;
  const truncated = total > maxNodes;
  const selected = ordered.slice(0, maxNodes);
  const positiveTabIndex = positives.length;

  const previousActive =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const scrollX = typeof window.scrollX === 'number' ? window.scrollX : 0;
  const scrollY = typeof window.scrollY === 'number' ? window.scrollY : 0;
  const supportsFocusVisible = (() => {
    try {
      return (
        typeof CSS !== 'undefined' &&
        typeof CSS.supports === 'function' &&
        CSS.supports('selector(:focus-visible)')
      );
    } catch {
      return false;
    }
  })();

  // Focus-indicator detection is a delta: snapshot the properties a focus style
  // can change before focusing, then compare after. A permanent box-shadow (or
  // any static styling) no longer counts as a focus ring. The set covers ring
  // styles expressed through outlines, shadows, any border side, color,
  // decoration, filters and transforms.
  const DELTA_KEYS = [
    'outlineStyle',
    'outlineWidth',
    'outlineColor',
    'outlineOffset',
    'boxShadow',
    'borderTopStyle',
    'borderTopWidth',
    'borderTopColor',
    'borderRightStyle',
    'borderRightWidth',
    'borderRightColor',
    'borderBottomStyle',
    'borderBottomWidth',
    'borderBottomColor',
    'borderLeftStyle',
    'borderLeftWidth',
    'borderLeftColor',
    'backgroundColor',
    'color',
    'textDecorationLine',
    'filter',
    'transform',
  ];
  const readIndicatorStyle = (el: HTMLElement): Record<string, string> | null => {
    let computed: CSSStyleDeclaration | null = null;
    try {
      computed = getComputedStyle(el);
    } catch {
      return null;
    }
    if (!computed) return null;
    return {
      outlineStyle: computed.outlineStyle || '',
      outlineWidth: computed.outlineWidth || '',
      outlineColor: computed.outlineColor || '',
      outlineOffset: computed.outlineOffset || '',
      boxShadow: computed.boxShadow || '',
      borderTopStyle: computed.borderTopStyle || '',
      borderTopWidth: computed.borderTopWidth || '',
      borderTopColor: computed.borderTopColor || '',
      borderRightStyle: computed.borderRightStyle || '',
      borderRightWidth: computed.borderRightWidth || '',
      borderRightColor: computed.borderRightColor || '',
      borderBottomStyle: computed.borderBottomStyle || '',
      borderBottomWidth: computed.borderBottomWidth || '',
      borderBottomColor: computed.borderBottomColor || '',
      borderLeftStyle: computed.borderLeftStyle || '',
      borderLeftWidth: computed.borderLeftWidth || '',
      borderLeftColor: computed.borderLeftColor || '',
      backgroundColor: computed.backgroundColor || '',
      color: computed.color || '',
      textDecorationLine: computed.textDecorationLine || '',
      filter: computed.filter || '',
      transform: computed.transform || '',
    };
  };

  // Two-pass baseline: clear any pre-existing focus BEFORE reading snapshots,
  // otherwise candidate N's "before" is read while candidate N-1 still has
  // focus (or an ancestor still matches :focus-within / sibling selectors) and
  // the comparison attributes that contamination to the candidate.
  if (documentHasFocus) {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      typeof active.blur === 'function'
    ) {
      try {
        active.blur();
      } catch {
        /* best effort */
      }
    }
  }

  // Pass 1 of 2: snapshot every candidate with nothing focused.
  const beforeStyles = selected.map((entry) => readIndicatorStyle(entry.el));

  // Pass 2 of 2: focus each candidate in turn and compare against its neutral
  // baseline.
  const candidates: FocusCandidate[] = selected.map((entry, index) => {
    const before = beforeStyles[index];
    if (documentHasFocus) {
      try {
        // `focusVisible` forces :focus-visible so script focus does not miss a
        // keyboard-only style. Unknown options are ignored by older engines.
        entry.el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      } catch {
        try {
          entry.el.focus({ preventScroll: true });
        } catch {
          try {
            entry.el.focus();
          } catch {
            /* focus failed; indicator stays unknown */
          }
        }
      }
    }
    const after = readIndicatorStyle(entry.el);
    const capStyle = (value: string | undefined): string => (value || '').slice(0, 120);
    const outlineStyle = capStyle(after?.outlineStyle);
    const outlineWidth = capStyle(after?.outlineWidth);
    const outlineColor = capStyle(after?.outlineColor);
    const boxShadow = capStyle(after?.boxShadow);
    const border = after
      ? `${after.borderTopWidth || ''} ${after.borderTopStyle || ''} ${after.borderTopColor || ''}`
          .trim()
          .slice(0, 120)
      : '';
    let focusVisible: boolean | null = null;
    if (documentHasFocus && supportsFocusVisible) {
      try {
        focusVisible = entry.el.matches(':focus-visible');
      } catch {
        focusVisible = null;
      }
    }
    let changed = false;
    if (before && after) {
      for (const key of DELTA_KEYS) {
        if ((before[key] || '') !== (after[key] || '')) {
          changed = true;
          break;
        }
      }
    }
    let indicator: boolean | 'unknown';
    if (!documentHasFocus) {
      // Without document focus the browser cannot apply :focus/:focus-visible,
      // so a missing indicator here would be a false positive.
      indicator = 'unknown';
    } else if (changed) {
      // Only a focus-induced computed-style change proves an indicator exists.
      indicator = true;
    } else if (!before || !after) {
      // Computed styles unavailable; never claim a missing indicator.
      indicator = 'unknown';
    } else if (focusVisible === true) {
      // The element matches :focus-visible yet nothing changed, so it truly
      // has no visible focus indicator.
      indicator = false;
    } else {
      // Script focus may not trigger :focus-visible (pointer modality); a lack
      // of delta is not proof that the element lacks an indicator.
      indicator = 'unknown';
    }
    return {
      index,
      tag: entry.tag,
      ...(entry.role ? { role: entry.role } : {}),
      name: entry.name,
      selectorPath: entry.selectorPath,
      tabIndex: entry.tabIndex,
      indicator,
      focusVisible,
      styles: {
        outlineStyle,
        outlineWidth,
        outlineColor,
        boxShadow,
        border,
      },
    };
  });

  if (documentHasFocus) {
    let restored = false;
    if (previousActive && previousActive !== document.body && previousActive.isConnected) {
      try {
        previousActive.focus({ preventScroll: true });
        restored = true;
      } catch {
        restored = false;
      }
    }
    if (!restored) {
      // Nothing meaningful was focused before: move focus back to the body so
      // the audit does not leave the last probed element focused.
      try {
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active !== document.body &&
          typeof active.blur === 'function'
        ) {
          active.blur();
        }
      } catch {
        /* restore is best effort */
      }
    }
  }
  try {
    if (typeof window.scrollTo === 'function') window.scrollTo(scrollX, scrollY);
  } catch {
    /* restore is best effort */
  }

  const missingIndicator = candidates.filter((candidate) => candidate.indicator === false).length;
  const warnings: string[] = [];
  if (positiveTabIndex > 0) {
    warnings.push(
      `Positive tabindex on ${positiveTabIndex} element(s): tab order no longer follows DOM order.`,
    );
  }
  if (!documentHasFocus) {
    warnings.push(
      'document_not_focused: The tab is not active, so browsers do not apply :focus/:focus-visible styles. Indicator values are unknown until the tab is active; focus was not probed.',
    );
  }

  return {
    ok: true,
    candidates,
    total,
    truncated,
    documentHasFocus,
    summary: {
      total: matched,
      tabbable: total,
      positiveTabIndex,
      missingIndicator,
      hiddenFocusable,
    },
    warnings,
  };
}

function pageFramesAudit(maxFrames: number, maxDepth: number): FramesPageResult {
  const frames: FrameInfo[] = [];
  const errors: string[] = [];
  const visited = new Set<Document>();
  let total = 0;

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const escapeId = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return css.escape(id);
    return id.replace(/([^\w-])/g, '\\$1');
  };

  const pathOf = (el: Element): string => {
    const owner = el.ownerDocument;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== owner.documentElement) {
      const id = node.getAttribute('id');
      let part = node.tagName.toLowerCase();
      if (id && owner.getElementById(id) === node) {
        part = `#${escapeId(id)}`;
      } else {
        const parent = node.parentElement;
        if (parent) {
          const sameTag = Array.prototype.filter.call(
            parent.children,
            (child: Element) => child.tagName === node!.tagName,
          ) as Element[];
          if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      if (node === owner.body) break;
      node = node.parentElement;
    }
    if (parts.length === 0 || parts[0] !== 'html') parts.unshift('html');
    return parts.join(' > ');
  };

  const resolveUrl = (raw: string | null | undefined, baseUri: string): string => {
    const value = (raw || '').trim();
    if (!value) return '';
    try {
      // Resolve against the element's own document so nested frames inherit the
      // correct base, not the top document's URL.
      return new URL(value, baseUri || document.baseURI).href.slice(0, 500);
    } catch {
      return value.slice(0, 500);
    }
  };

  const walk = (doc: Document, depth: number, parentPath: string, parentIndex: number): void => {
    if (visited.has(doc)) return;
    visited.add(doc);
    let elements: Element[];
    try {
      elements = Array.from(doc.querySelectorAll('iframe, frame'));
    } catch (error) {
      if (errors.length < 20) errors.push(`frame query failed: ${String(error)}`);
      return;
    }
    for (const el of elements) {
      total += 1;
      try {
        const localPath = pathOf(el);
        const path = parentPath ? `${parentPath} >> ${localPath}` : localPath;

        let childDoc: Document | null = null;
        try {
          childDoc = (el as HTMLIFrameElement).contentDocument;
        } catch {
          // Cross-origin frames throw or return null; never guess accessibility.
          childDoc = null;
        }
        const accessible = !!childDoc;
        let children = 0;
        if (childDoc) {
          try {
            children = childDoc.querySelectorAll('iframe, frame').length;
          } catch {
            children = 0;
          }
        }

        let rect = { x: 0, y: 0, width: 0, height: 0 };
        try {
          const measured = el.getBoundingClientRect();
          rect = {
            x: Math.round(measured.x),
            y: Math.round(measured.y),
            width: Math.round(measured.width),
            height: Math.round(measured.height),
          };
        } catch {
          // Detached or restricted frame layout.
        }
        let width = rect.width;
        let height = rect.height;
        const attrWidth = Number.parseInt(el.getAttribute('width') || '', 10);
        const attrHeight = Number.parseInt(el.getAttribute('height') || '', 10);
        if (!width && Number.isFinite(attrWidth)) width = attrWidth;
        if (!height && Number.isFinite(attrHeight)) height = attrHeight;

        let display = '';
        let visibility = '';
        try {
          const style = getComputedStyle(el);
          display = style.display;
          visibility = style.visibility;
        } catch {
          // Treat unknown style as visible; geometry still decides.
        }
        const visible = display !== 'none' && visibility !== 'hidden' && width > 0 && height > 0;

        let childParentIndex = -1;
        if (frames.length < maxFrames) {
          const info: FrameInfo = {
            path,
            tag: el.tagName.toLowerCase(),
            depth,
            width,
            height,
            visible,
            sameOrigin: accessible,
            accessible,
            children,
            parentIndex,
          };
          const ownerBase = el.ownerDocument?.baseURI || document.baseURI;
          const src = resolveUrl(el.getAttribute('src'), ownerBase);
          if (src) info.src = src;
          const id = norm(el.getAttribute('id'));
          if (id) info.id = id;
          const name = norm(el.getAttribute('name'));
          if (name) info.name = name;
          const title = norm(el.getAttribute('title'));
          if (title) info.title = title;
          frames.push(info);
          childParentIndex = frames.length - 1;
        }

        if (accessible && childDoc && depth < maxDepth) {
          walk(childDoc, depth + 1, path, childParentIndex);
        }
      } catch (error) {
        if (errors.length < 20) {
          errors.push(`frame at ${el.tagName.toLowerCase()}: ${String(error)}`);
        }
      }
    }
  };

  walk(document, 0, '', -1);

  return {
    ok: true,
    frames,
    total,
    truncated: total > frames.length,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

function pageCollectNodes(options: CollectOptions): CollectPageResult {
  const selector = options && typeof options.selector === 'string' ? options.selector : null;
  const within = options && typeof options.within === 'string' ? options.within : null;
  const roles = options && Array.isArray(options.roles) ? options.roles : [];
  const nameContains =
    options && typeof options.nameContains === 'string' ? options.nameContains.toLowerCase() : '';
  const fields =
    options && Array.isArray(options.fields) && options.fields.length > 0
      ? options.fields
      : ['text'];
  const limit = Math.max(1, Math.trunc(Number(options && options.limit) || 100));
  const textCap = Math.max(50, Math.trunc(Number(options && options.textCap) || 500));
  const roleSet = new Set(roles.map((role) => String(role).toLowerCase()).filter(Boolean));

  const norm = (value: string | null | undefined): string =>
    (value || '').replace(/\s+/g, ' ').trim();

  const escapeId = (id: string): string => {
    const css = (globalThis as { CSS?: { escape?: (value: string) => string } }).CSS;
    if (css && typeof css.escape === 'function') return css.escape(id);
    return id.replace(/([^\w-])/g, '\\$1');
  };

  const pathOf = (el: Element): string => {
    const owner = el.ownerDocument;
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== owner.documentElement) {
      const id = node.getAttribute('id');
      let part = node.tagName.toLowerCase();
      if (id && owner.getElementById(id) === node) {
        part = `#${escapeId(id)}`;
      } else {
        const parent = node.parentElement;
        if (parent) {
          const sameTag = Array.prototype.filter.call(
            parent.children,
            (child: Element) => child.tagName === node!.tagName,
          ) as Element[];
          if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      if (node === owner.body) break;
      node = node.parentElement;
    }
    if (parts.length === 0 || parts[0] !== 'html') parts.unshift('html');
    return parts.join(' > ');
  };

  const explicitRoles = (el: Element): string[] =>
    norm(el.getAttribute('role'))
      .split(' ')
      .filter(Boolean)
      .map((token) => token.toLowerCase());

  const implicitRole = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'main') return 'main';
    if (tag === 'nav') return 'navigation';
    if (tag === 'header') return 'banner';
    if (tag === 'footer') return 'contentinfo';
    if (tag === 'aside') return 'complementary';
    if (tag === 'section') return 'region';
    if (tag === 'article') return 'article';
    if (tag === 'form') return 'form';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'img') return 'img';
    if (tag === 'table') return 'table';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
      return 'textbox';
    }
    return '';
  };

  const roleOf = (el: Element): string => explicitRoles(el)[0] || implicitRole(el);

  const roleMatches = (el: Element): boolean => {
    if (roleSet.size === 0) return true;
    for (const token of explicitRoles(el)) {
      if (roleSet.has(token)) return true;
    }
    const implicit = implicitRole(el);
    return implicit ? roleSet.has(implicit) : false;
  };

  const accessibleName = (el: Element): string => {
    const aria = norm(el.getAttribute('aria-label'));
    if (aria) return aria;
    const labelledBy = norm(el.getAttribute('aria-labelledby'));
    if (labelledBy) {
      const value = norm(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' '),
      );
      if (value) return value;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const id = el.getAttribute('id');
      if (id) {
        for (const label of Array.from(document.querySelectorAll('label[for]'))) {
          if (label.getAttribute('for') === id) {
            const value = norm(label.textContent);
            if (value) return value;
          }
        }
      }
      const closest = el.closest('label');
      if (closest) {
        const value = norm(closest.textContent);
        if (value) return value;
      }
    }
    const alt = norm(el.getAttribute('alt'));
    if (alt) return alt;
    const title = norm(el.getAttribute('title'));
    if (title) return title;
    const placeholder = norm(el.getAttribute('placeholder'));
    if (placeholder) return placeholder;
    return norm(el.textContent);
  };

  const valueOf = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const value = (el as HTMLInputElement).value;
      return typeof value === 'string' ? value : el.getAttribute('value') || '';
    }
    if (tag === 'textarea') return (el as HTMLTextAreaElement).value || '';
    if (tag === 'select') return (el as HTMLSelectElement).value || '';
    return '';
  };

  const hrefOf = (el: Element): string => {
    const raw = el.getAttribute('href');
    if (raw === null) return '';
    let resolved = raw;
    try {
      resolved = new URL(raw, document.baseURI).href;
    } catch {
      resolved = raw;
    }
    return resolved.slice(0, 500);
  };

  const stateOf = (el: Element): Record<string, boolean> => {
    const state: Record<string, boolean> = {};
    const ariaTrue = (name: string): boolean =>
      norm(el.getAttribute(name)).toLowerCase() === 'true';
    const propTrue = (name: string): boolean => (el as any)[name] === true;
    if (propTrue('disabled') || ariaTrue('aria-disabled')) state.disabled = true;
    if (propTrue('checked') || ariaTrue('aria-checked')) state.checked = true;
    if (propTrue('selected') || ariaTrue('aria-selected')) state.selected = true;
    if (ariaTrue('aria-expanded')) state.expanded = true;
    if (ariaTrue('aria-pressed')) state.pressed = true;
    if (propTrue('required') || ariaTrue('aria-required')) state.required = true;
    if (propTrue('readOnly') || ariaTrue('aria-readonly')) state.readonly = true;
    if (document.activeElement === el) state.focused = true;
    return state;
  };

  const geometryOf = (el: Element): { x: number; y: number; width: number; height: number } => {
    try {
      const rect = el.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    } catch {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
  };

  let root: ParentNode = document;
  if (within) {
    let found: Element | null = null;
    try {
      found = document.querySelector(within);
    } catch {
      return { ok: false, error: 'Invalid within selector' };
    }
    if (!found) return { ok: false, error: 'within selector matched no element' };
    root = found;
  }

  let candidates: Element[];
  if (selector) {
    try {
      candidates = Array.from(root.querySelectorAll(selector));
    } catch {
      return { ok: false, error: 'Invalid selector' };
    }
  } else {
    try {
      candidates = Array.from(root.querySelectorAll('*'));
    } catch {
      return { ok: false, error: 'Selector enumeration failed' };
    }
  }

  const nodes: CollectedNode[] = [];
  let total = 0;
  for (const el of candidates) {
    if (!roleMatches(el)) continue;
    if (nameContains && !accessibleName(el).toLowerCase().includes(nameContains)) continue;
    total += 1;
    if (nodes.length >= limit) continue;

    let truncated = false;
    const cap = (value: string): string => {
      if (value.length <= textCap) return value;
      truncated = true;
      return value.slice(0, textCap);
    };

    const node: CollectedNode = {};
    for (const rawField of fields) {
      const field = String(rawField).trim();
      const name = field.toLowerCase();
      if (name === 'text') {
        node.text = cap(norm(el.textContent));
      } else if (name === 'value') {
        node.value = cap(valueOf(el));
      } else if (name === 'name') {
        node.name = cap(accessibleName(el));
      } else if (name === 'role') {
        node.role = roleOf(el);
      } else if (name === 'tag') {
        node.tag = el.tagName.toLowerCase();
      } else if (name === 'selector') {
        node.selector = pathOf(el);
      } else if (name === 'href') {
        node.href = cap(hrefOf(el));
      } else if (name === 'state') {
        node.state = stateOf(el);
      } else if (name === 'geometry') {
        node.geometry = geometryOf(el);
      } else if (name.startsWith('attr:') && name.length > 5) {
        const attrName = field.slice(5).trim();
        if (!attrName) continue;
        const value = el.getAttribute(attrName);
        node[field] = value === null ? null : cap(value);
      } else if (name.startsWith('style:') && name.length > 6) {
        const property = field.slice(6).trim();
        if (!property) continue;
        let value = '';
        try {
          value = getComputedStyle(el).getPropertyValue(property);
        } catch {
          value = '';
        }
        node[field] = value.trim().slice(0, 200);
      }
    }
    if (truncated) node.truncated = true;
    nodes.push(node);
  }

  return { ok: true, nodes, total, truncated: total > nodes.length };
}

// ============================================================================
// Background-side helpers (storage + diff)
// ============================================================================

function snapshotStorageKey(tabId: number): string {
  return `${SNAPSHOT_STORAGE_PREFIX}${tabId}`;
}

function sessionArea(): chrome.storage.StorageArea {
  const area = chrome?.storage?.session;
  if (!area) throw new Error('chrome.storage.session is unavailable');
  return area;
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Keep at most {@link MAX_SNAPSHOTS_PER_TAB} snapshots (newest first) within the
 * session byte budget. Throws when a single snapshot alone exceeds the cap.
 */
export function fitSnapshots(list: StoredSnapshot[]): StoredSnapshot[] {
  const next = list.slice(0, MAX_SNAPSHOTS_PER_TAB);
  while (next.length > 1 && jsonBytes(next) > MAX_SNAPSHOT_BYTES) next.pop();
  if (next.length > 0 && jsonBytes(next) > MAX_SNAPSHOT_BYTES) {
    throw new Error(`Snapshot exceeds the ${Math.round(MAX_SNAPSHOT_BYTES / 1024)} KB session cap`);
  }
  return next;
}

export async function loadSnapshots(tabId: number): Promise<StoredSnapshot[]> {
  const key = snapshotStorageKey(tabId);
  const stored = await sessionArea().get(key);
  const raw = stored?.[key];
  if (!Array.isArray(raw)) return [];
  const cutoff = Date.now() - SNAPSHOT_TTL_MS;
  return raw.filter(
    (item): item is StoredSnapshot =>
      !!item &&
      typeof item.id === 'string' &&
      Array.isArray(item.nodes) &&
      (typeof item.createdAt !== 'number' || item.createdAt >= cutoff),
  );
}

async function loadSnapshotIndex(): Promise<SnapshotIndexEntry[]> {
  try {
    const stored = await sessionArea().get(SNAPSHOT_INDEX_KEY);
    const raw = stored?.[SNAPSHOT_INDEX_KEY];
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (entry): entry is SnapshotIndexEntry =>
        !!entry &&
        Number.isInteger((entry as any).tabId) &&
        Number.isFinite((entry as any).updatedAt) &&
        Number.isFinite((entry as any).bytes),
    );
  } catch {
    return [];
  }
}

async function saveSnapshotIndex(entries: SnapshotIndexEntry[]): Promise<void> {
  await sessionArea().set({ [SNAPSHOT_INDEX_KEY]: entries });
}

/**
 * Bound snapshot storage across tabs: evict expired entries and the
 * least-recently-updated tabs until both the tab-count and byte budgets hold.
 * The tab that just saved is protected from eviction.
 */
export async function pruneSnapshotStorage(
  protectedTabId?: number,
  now: number = Date.now(),
): Promise<{ evictedTabIds: number[] }> {
  const index = await loadSnapshotIndex();
  const cutoff = now - SNAPSHOT_TTL_MS;
  const evicted: number[] = [];
  const kept: SnapshotIndexEntry[] = [];

  for (const entry of index) {
    const protectedEntry = entry.tabId === protectedTabId;
    if (!protectedEntry && entry.updatedAt < cutoff) {
      evicted.push(entry.tabId);
      continue;
    }
    kept.push(entry);
  }

  // Newest first so eviction pops the oldest entries at the tail.
  kept.sort((a, b) => b.updatedAt - a.updatedAt);
  let totalBytes = kept.reduce((sum, entry) => sum + Math.max(0, entry.bytes), 0);
  while (kept.length > 1) {
    const overCount = kept.length > MAX_SNAPSHOT_TABS;
    const overBytes = totalBytes > MAX_SNAPSHOT_TOTAL_BYTES;
    if (!overCount && !overBytes) break;
    // Never evict the protected tab unless it is the only one left.
    let victimIndex = kept.length - 1;
    if (kept[victimIndex].tabId === protectedTabId && kept.length > 1) {
      victimIndex -= 1;
    }
    if (victimIndex < 0 || kept[victimIndex].tabId === protectedTabId) break;
    const [victim] = kept.splice(victimIndex, 1);
    totalBytes -= Math.max(0, victim.bytes);
    evicted.push(victim.tabId);
  }

  if (evicted.length > 0) {
    const keys = evicted.map((tabId) => snapshotStorageKey(tabId));
    await sessionArea().remove(keys);
  }
  await saveSnapshotIndex(kept);
  return { evictedTabIds: evicted };
}

/** Remove every stored snapshot for a closed tab and update the LRU index. */
export async function cleanupTabSnapshots(tabId: number): Promise<boolean> {
  if (!Number.isFinite(tabId)) return false;
  try {
    const index = await loadSnapshotIndex();
    const nextIndex = index.filter((entry) => entry.tabId !== tabId);
    const removedFromIndex = nextIndex.length !== index.length;
    await sessionArea().remove(snapshotStorageKey(tabId));
    if (removedFromIndex) await saveSnapshotIndex(nextIndex);
    return true;
  } catch (error) {
    console.warn('page-audit: failed to clean snapshots for tab', tabId, error);
    return false;
  }
}

export async function saveSnapshot(
  tabId: number,
  snapshot: StoredSnapshot,
): Promise<StoredSnapshot[]> {
  const existing = await loadSnapshots(tabId);
  const merged = [
    snapshot,
    ...existing.filter((item) => item.id !== snapshot.id && item.name !== snapshot.name),
  ];
  const next = fitSnapshots(merged);
  await sessionArea().set({ [snapshotStorageKey(tabId)]: next });

  // Update the bounded cross-tab LRU index and evict old tabs if needed.
  const index = (await loadSnapshotIndex()).filter((entry) => entry.tabId !== tabId);
  index.unshift({
    tabId,
    updatedAt: Date.now(),
    bytes: jsonBytes({ [snapshotStorageKey(tabId)]: next }),
  });
  await saveSnapshotIndex(index);
  await pruneSnapshotStorage(tabId);
  return next;
}

function findSnapshot(list: StoredSnapshot[], reference: string): StoredSnapshot | undefined {
  return list.find((item) => item.id === reference) || list.find((item) => item.name === reference);
}

function slimNode(node: SkeletonNode): DiffNode {
  return {
    selector: node.path,
    path: node.path,
    tag: node.tag,
    ...(node.id ? { id: node.id } : {}),
    ...(node.name ? { name: node.name } : {}),
  };
}

function changedFields(before: SkeletonNode, after: SkeletonNode): string[] {
  const fields: string[] = [];
  if (before.tag !== after.tag) fields.push('tag');
  if ((before.id || '') !== (after.id || '')) fields.push('id');
  if (JSON.stringify(before.classes || []) !== JSON.stringify(after.classes || [])) {
    fields.push('classes');
  }
  if ((before.role || '') !== (after.role || '')) fields.push('role');
  if ((before.name || '') !== (after.name || '')) fields.push('name');
  if ((before.text || '') !== (after.text || '')) fields.push('text');
  if (before.children !== after.children) fields.push('children');
  return fields;
}

/** Compare two snapshot node lists without mutating either. */
export function diffSnapshots(
  baseNodes: SkeletonNode[],
  targetNodes: SkeletonNode[],
  cap = DIFF_CAP,
): SnapshotDiff {
  const baseByPath = new Map(baseNodes.map((node) => [node.path, node]));
  const targetByPath = new Map(targetNodes.map((node) => [node.path, node]));

  const allAdded: DiffNode[] = [];
  const allChanged: ChangedNode[] = [];
  for (const node of targetNodes) {
    const before = baseByPath.get(node.path);
    if (!before) {
      allAdded.push(slimNode(node));
      continue;
    }
    const fields = changedFields(before, node);
    if (fields.length > 0) allChanged.push({ selector: node.path, path: node.path, fields });
  }
  const allRemoved: DiffNode[] = [];
  for (const node of baseNodes) {
    if (!targetByPath.has(node.path)) allRemoved.push(slimNode(node));
  }

  let remaining = Math.max(0, cap);
  const added = allAdded.slice(0, remaining);
  remaining -= added.length;
  const removed = allRemoved.slice(0, remaining);
  remaining -= removed.length;
  const changed = allChanged.slice(0, remaining);
  const total = allAdded.length + allRemoved.length + allChanged.length;

  return {
    added,
    removed,
    changed,
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      total: added.length + removed.length + changed.length,
      truncated: total > added.length + removed.length + changed.length,
    },
  };
}

// ============================================================================
// Input normalization
// ============================================================================

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.trunc(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function readScope(
  value: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: 'scope must be a string' };
  const scope = value.trim();
  if (!scope) return { ok: true, value: null };
  if (scope.length > 500) return { ok: false, error: 'scope is too long (max 500 chars)' };
  return { ok: true, value: scope };
}

function snapshotName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const printable = Array.from(value)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 0x20 || code === 0x7f ? ' ' : char;
    })
    .join('');
  return printable.replace(/\s+/g, ' ').trim().slice(0, 80);
}

function readCssParam(
  value: unknown,
  label: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${label} must be a string` };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 500) return { ok: false, error: `${label} is too long (max 500 chars)` };
  return { ok: true, value: trimmed };
}

function readRoles(value: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (typeof value !== 'string') return { ok: false, error: 'role must be a string' };
  if (value.length > 500) return { ok: false, error: 'role is too long (max 500 chars)' };
  const roles = Array.from(
    new Set(
      value
        .split(',')
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean),
    ),
  ).slice(0, 10);
  return { ok: true, value: roles };
}

function readNameContains(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: '' };
  if (typeof value !== 'string') return { ok: false, error: 'nameContains must be a string' };
  const trimmed = value.trim();
  if (trimmed.length > 200) return { ok: false, error: 'nameContains is too long (max 200 chars)' };
  return { ok: true, value: trimmed };
}

function normalizeCollectField(value: string): string | null {
  const token = value.trim();
  if (!token) return null;
  const lower = token.toLowerCase();
  if (COLLECT_FIELDS.has(lower)) return lower;
  if (lower.startsWith('attr:') && lower.length > 5) return token;
  if (lower.startsWith('style:') && lower.length > 6) return token;
  return null;
}

/**
 * Accepts `fields` (schema field) and, for compatibility, `take`. Unknown
 * tokens are dropped; an empty result defaults to `["text"]`.
 */
function readCollectFields(...values: unknown[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeCollectField(item);
      if (!normalized) continue;
      if (result.length >= MAX_COLLECT_FIELDS) break;
      result.push(normalized);
    }
    if (result.length > 0) break;
  }
  return result.length > 0 ? result : ['text'];
}

// ============================================================================
// Tool executor
// ============================================================================

class PageAuditTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.PAGE_AUDIT;

  private async runInTab<T>(
    tabId: number,
    frameId: number | undefined,
    func: (...args: any[]) => T | Promise<T>,
    args: unknown[],
  ): Promise<T> {
    const target: chrome.scripting.InjectionTarget = { tabId };
    if (typeof frameId === 'number') target.frameIds = [frameId];
    let results: chrome.scripting.InjectionResult<unknown>[];
    try {
      results = await chrome.scripting.executeScript({
        target,
        world: 'ISOLATED',
        func,
        args,
      } as chrome.scripting.ScriptInjection<unknown[], unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Cannot audit tab ${tabId}: ${message}. ` +
          'The tab may be a chrome:// page, an extension page or a cross-origin frame.',
      );
    }
    const result = results?.[0]?.result as T | undefined;
    if (!result || typeof result !== 'object') {
      throw new Error('Page audit script returned no result');
    }
    return result;
  }

  private success(payload: Record<string, unknown>): ToolResult {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: true, ...payload }) }],
      isError: false,
    };
  }

  async execute(args: PageAuditParams): Promise<ToolResult> {
    const params = args || {};
    const action = (params.action || 'a11y') as AuditAction;
    if (!ACTIONS.includes(action)) {
      return createErrorResponse(`action must be one of: ${ACTIONS.join(', ')}`);
    }
    if (
      (action === 'a11y' || action === 'report') &&
      params.engine !== undefined &&
      params.engine !== 'axe' &&
      params.engine !== 'lite'
    ) {
      return createErrorResponse("engine must be 'axe' or 'lite'");
    }
    if (
      action === 'report' &&
      params.format !== undefined &&
      params.format !== 'markdown' &&
      params.format !== 'json'
    ) {
      return createErrorResponse("format must be 'markdown' or 'json'");
    }

    const scopeResult = readScope(params.scope);
    if (!scopeResult.ok) return createErrorResponse(scopeResult.error);
    const scope = scopeResult.value;

    let tabId: number;
    let tabUrl = '';
    let tabTitle = '';
    try {
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow());
      if (!tab?.id) return createErrorResponse('Target tab has no ID');
      tabId = tab.id;
      tabUrl = tab.url || '';
      tabTitle = typeof tab.title === 'string' ? tab.title : '';
      if (!/^https?:/i.test(tabUrl)) {
        return createErrorResponse(
          `Page audit requires an http(s) tab (current URL: ${tabUrl || 'unknown'}).`,
        );
      }
    } catch (error) {
      return createErrorResponse(error instanceof Error ? error.message : String(error));
    }

    const frameId =
      typeof params.frameId === 'number' && Number.isFinite(params.frameId)
        ? params.frameId
        : undefined;

    try {
      if (action === 'a11y') return await this.runA11y(params, tabId, frameId, scope);
      if (action === 'report') {
        return await this.runReport(params, tabId, frameId, scope, tabUrl, tabTitle);
      }
      if (action === 'snapshot') return await this.runSnapshot(params, tabId, frameId, scope);
      if (action === 'diff') return await this.runDiff(params, tabId, frameId, scope);
      if (action === 'frames') return await this.runFrames(params, tabId, frameId);
      if (action === 'focus') return await this.runFocus(params, tabId, frameId, scope);
      return await this.runCollect(params, tabId, frameId, scope);
    } catch (error) {
      return createErrorResponse(
        `Page audit ${action} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async runA11y(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<ToolResult> {
    const result = await this.runA11yAudit(params, tabId, frameId, scope);
    if (!result.ok) return createErrorResponse(result.error);
    return this.success({
      action: 'a11y',
      engine: result.engine,
      ...(result.fallback ? { fallback: true, fallbackReason: result.fallbackReason } : {}),
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      scope: scope || null,
      ...(result.engine === 'axe'
        ? { violations: result.violations, summary: result.summary }
        : { issues: result.issues, summary: result.summary }),
    });
  }

  /**
   * Run the accessibility audit shared by `a11y` and `report`: axe-core by
   * default, axe-lite when requested or when axe cannot run. Never throws for
   * an axe failure; only an unrecoverable lite failure surfaces as an error.
   */
  private async runA11yAudit(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<A11yRunOutcome> {
    const maxIssues = clampInt(params.maxIssues, DEFAULT_MAX_ISSUES, 1, MAX_ISSUES);
    const includeContrast = params.includeContrast === true;
    const engine: AuditEngine = params.engine === 'lite' ? 'lite' : 'axe';

    if (engine === 'axe') {
      try {
        const page = await this.runAxeAudit(tabId, frameId, scope, maxIssues, includeContrast);
        if (!page.ok) {
          if (page.errorCode === 'scope') {
            return { ok: false, error: page.error || 'Accessibility audit failed' };
          }
          throw new Error(page.error || 'axe-core accessibility audit failed');
        }
        return {
          ok: true,
          engine: 'axe',
          fallback: false,
          violations: page.violations || [],
          issues: [],
          summary: page.summary,
        };
      } catch (error) {
        const fallbackReason = (error instanceof Error ? error.message : String(error)).slice(
          0,
          300,
        );
        const page = await this.runInTab<AuditPageResult>(tabId, frameId, pageA11yAudit, [
          scope,
          maxIssues,
          includeContrast,
        ]);
        if (!page.ok) {
          return { ok: false, error: page.error || 'Accessibility audit failed' };
        }
        return {
          ok: true,
          engine: 'lite',
          fallback: true,
          fallbackReason,
          violations: [],
          issues: page.issues || [],
          summary: page.summary,
        };
      }
    }

    const page = await this.runInTab<AuditPageResult>(tabId, frameId, pageA11yAudit, [
      scope,
      maxIssues,
      includeContrast,
    ]);
    if (!page.ok) return { ok: false, error: page.error || 'Accessibility audit failed' };
    return {
      ok: true,
      engine: 'lite',
      fallback: false,
      violations: [],
      issues: page.issues || [],
      summary: page.summary,
    };
  }

  /**
   * Export the accessibility audit as a QA report. Markdown is returned as
   * plain text; JSON returns the structured report object.
   */
  private async runReport(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
    url: string,
    title: string,
  ): Promise<ToolResult> {
    const format: ReportFormat = params.format === 'json' ? 'json' : 'markdown';
    const result = await this.runA11yAudit(params, tabId, frameId, scope);
    if (!result.ok) return createErrorResponse(result.error);

    const generatedAt = new Date().toISOString();
    const report =
      result.engine === 'axe'
        ? buildReportFromAxe({
            url,
            title,
            generatedAt,
            violations: result.violations,
            summary: result.summary as AxeAuditSummary | undefined,
          })
        : buildReportFromLite({
            url,
            title,
            generatedAt,
            issues: result.issues,
            summary: result.summary as AuditSummary | undefined,
            fallback: result.fallback,
            fallbackReason: result.fallbackReason,
          });

    if (format === 'json') {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              action: 'report',
              format: 'json',
              ...report,
            }),
          },
        ],
        isError: false,
      };
    }
    return {
      content: [{ type: 'text', text: renderReportMarkdown(report) }],
      isError: false,
    };
  }

  /** Run axe-core in the target frame with a hard timeout, returning compact data. */
  private async runAxeAudit(
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
    maxIssues: number,
    includeContrast: boolean,
  ): Promise<AxePageResult> {
    const options: AxeRunOptions = {
      scope,
      maxIssues,
      includeContrast,
      timeoutMs: AXE_TIMEOUT_MS,
      perRuleCap: AXE_PER_RULE_NODE_CAP,
      htmlCap: AXE_HTML_CAP,
      failureCap: AXE_FAILURE_CAP,
      tags: [...AXE_ENGINE_TAGS],
    };
    const pagePromise = (async () => {
      const runOnce = (): Promise<AxePageResult> =>
        this.runInTab<AxePageResult>(tabId, frameId, pageRunAxe, [options]);
      let page = await runOnce();
      if (!page.ok && page.needsInjection) {
        await this.injectAxeFile(tabId, frameId);
        page = await runOnce();
      }
      return page;
    })();
    // Swallow a late rejection if the outer deadline wins the race.
    pagePromise.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`axe-core audit timed out after ${AXE_TIMEOUT_MS}ms`)),
        AXE_TIMEOUT_MS + 2000,
      );
    });
    try {
      return await Promise.race([pagePromise, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Inject the pinned axe bundle as a classic script; no eval, no caller code. */
  private async injectAxeFile(tabId: number, frameId: number | undefined): Promise<void> {
    const target: chrome.scripting.InjectionTarget = { tabId };
    if (typeof frameId === 'number') target.frameIds = [frameId];
    try {
      await chrome.scripting.executeScript({
        target,
        world: 'ISOLATED',
        files: [AXE_FILE],
      } as any);
    } catch (error) {
      throw new Error(
        `axe-core injection failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async runSnapshot(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<ToolResult> {
    const maxNodes = clampInt(params.maxNodes, DEFAULT_MAX_NODES, 1, MAX_NODES);
    const page = await this.runInTab<SnapshotPageResult>(tabId, frameId, pageCaptureSnapshot, [
      scope,
      maxNodes,
    ]);
    if (!page.ok || !Array.isArray(page.nodes) || typeof page.hash !== 'string') {
      return createErrorResponse(page.error || 'Snapshot failed');
    }
    const snapshot: StoredSnapshot = {
      id: `snap_${page.hash}`,
      name: snapshotName(params.name) || `snap_${page.hash}`,
      createdAt: Date.now(),
      hash: page.hash,
      nodeCount: page.nodeCount ?? page.nodes.length,
      truncated: page.truncated === true,
      nodes: page.nodes,
    };
    let stored: StoredSnapshot[];
    try {
      stored = await saveSnapshot(tabId, snapshot);
    } catch (error) {
      return createErrorResponse(
        `Snapshot storage failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return this.success({
      action: 'snapshot',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      scope: scope || null,
      snapshotId: snapshot.id,
      name: snapshot.name,
      nodeCount: snapshot.nodeCount,
      hash: snapshot.hash,
      truncated: snapshot.truncated,
      saved: true,
      stored: stored.length,
    });
  }

  private async runDiff(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<ToolResult> {
    const snapshots = await loadSnapshots(tabId);
    const baseRef = typeof params.snapshotId === 'string' ? params.snapshotId.trim() : '';
    const base = baseRef ? findSnapshot(snapshots, baseRef) : snapshots[0];
    if (!base) {
      return createErrorResponse(
        baseRef
          ? `Snapshot "${baseRef}" not found for tab ${tabId}`
          : 'No saved snapshots for this tab; run action=snapshot first',
      );
    }

    const targetRef =
      typeof params.targetSnapshotId === 'string' ? params.targetSnapshotId.trim() : '';
    let target: Pick<StoredSnapshot, 'id' | 'name' | 'hash' | 'nodeCount' | 'nodes'>;
    let current = false;
    if (targetRef) {
      const found = findSnapshot(snapshots, targetRef);
      if (!found) return createErrorResponse(`Snapshot "${targetRef}" not found for tab ${tabId}`);
      target = found;
    } else {
      const maxNodes = clampInt(params.maxNodes, DEFAULT_MAX_NODES, 1, MAX_NODES);
      const page = await this.runInTab<SnapshotPageResult>(tabId, frameId, pageCaptureSnapshot, [
        scope,
        maxNodes,
      ]);
      if (!page.ok || !Array.isArray(page.nodes) || typeof page.hash !== 'string') {
        return createErrorResponse(page.error || 'Current DOM snapshot failed');
      }
      target = {
        id: 'current',
        name: 'current',
        hash: page.hash,
        nodeCount: page.nodeCount ?? page.nodes.length,
        nodes: page.nodes,
      };
      current = true;
    }

    const diff = diffSnapshots(base.nodes, target.nodes, DIFF_CAP);
    return this.success({
      action: 'diff',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      scope: scope || null,
      base: {
        snapshotId: base.id,
        name: base.name,
        hash: base.hash,
        nodeCount: base.nodeCount,
      },
      target: {
        snapshotId: target.id,
        name: target.name,
        hash: target.hash,
        nodeCount: target.nodeCount,
        current,
      },
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
      summary: diff.summary,
    });
  }

  private async readWebNavigationFrames(tabId: number): Promise<WebNavigationFrameLike[] | null> {
    // webNavigation is a declared permission, but the API can still be absent
    // in unit tests or restricted contexts. Never let a failure break a frames
    // audit that already succeeded in the page.
    try {
      const webNavigation = (globalThis as { chrome?: any }).chrome?.webNavigation;
      if (!webNavigation || typeof webNavigation.getAllFrames !== 'function') return null;
      const all = await webNavigation.getAllFrames({ tabId });
      if (!Array.isArray(all)) return null;
      const result: WebNavigationFrameLike[] = [];
      for (const frame of all) {
        if (!frame || !Number.isInteger(frame.frameId) || !Number.isInteger(frame.parentFrameId)) {
          continue;
        }
        result.push({
          frameId: frame.frameId,
          parentFrameId: frame.parentFrameId,
          ...(typeof frame.url === 'string' ? { url: frame.url } : {}),
          ...(frame.errorOccurred === true ? { errorOccurred: true } : {}),
        });
      }
      return result;
    } catch {
      return null;
    }
  }

  private async runFrames(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
  ): Promise<ToolResult> {
    const maxFrames = clampInt(params.limit, DEFAULT_FRAME_LIMIT, 1, MAX_FRAME_LIMIT);
    const page = await this.runInTab<FramesPageResult>(tabId, frameId, pageFramesAudit, [
      maxFrames,
      MAX_FRAME_DEPTH,
    ]);
    if (!page.ok) return createErrorResponse(page.error || 'Frame enumeration failed');
    const frames: FrameInfo[] = Array.isArray(page.frames)
      ? page.frames.map((frame) => ({ ...frame }))
      : [];
    const navFrames = await this.readWebNavigationFrames(tabId);
    const domFrameCount = frames.length;
    const domTotal = typeof page.total === 'number' ? page.total : domFrameCount;
    let droppedSynthetic = 0;
    if (navFrames) {
      const remaining = Math.max(0, maxFrames - frames.length);
      const merged = mergeWebNavigationFrameIds(frames, navFrames, frameId ?? 0, remaining) as {
        matched: number;
        unmatched: number;
        dropped?: number;
      };
      const dropped = merged.dropped ?? 0;
      // webNavigation also reports the DOM frames that were cut off by the
      // maxFrames cap; those are already counted in domTotal and must not be
      // added again as synthetic entries.
      const cappedDomFrames = Math.max(0, domTotal - domFrameCount);
      droppedSynthetic = Math.max(0, dropped - cappedDomFrames);
    }
    // `parentIndex` is an internal matching aid, not part of the tool's output.
    for (const frame of frames) delete frame.parentIndex;
    const total = Math.max(domTotal, frames.length) + droppedSynthetic;
    return this.success({
      action: 'frames',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      frames,
      total,
      truncated:
        page.truncated === true ||
        domTotal > domFrameCount ||
        droppedSynthetic > 0 ||
        total > frames.length,
      ...(page.errors && page.errors.length > 0 ? { errors: page.errors } : {}),
    });
  }

  private async runFocus(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<ToolResult> {
    const maxNodes = clampInt(params.maxNodes, DEFAULT_FOCUS_NODES, 1, MAX_FOCUS_NODES);
    const page = await this.runInTab<FocusPageResult>(tabId, frameId, pageFocusAudit, [
      scope,
      maxNodes,
    ]);
    if (!page.ok) return createErrorResponse(page.error || 'Focus audit failed');
    const candidates = Array.isArray(page.candidates) ? page.candidates : [];
    const total = typeof page.total === 'number' ? page.total : candidates.length;
    return this.success({
      action: 'focus',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      scope: scope || null,
      ...(typeof page.documentHasFocus === 'boolean'
        ? { documentHasFocus: page.documentHasFocus }
        : {}),
      candidates,
      total,
      truncated: page.truncated === true || total > candidates.length,
      summary: page.summary ?? {
        total,
        tabbable: total,
        positiveTabIndex: 0,
        missingIndicator: 0,
        hiddenFocusable: 0,
      },
      ...(page.warnings && page.warnings.length > 0 ? { warnings: page.warnings } : {}),
    });
  }

  private async runCollect(
    params: PageAuditParams,
    tabId: number,
    frameId: number | undefined,
    scope: string | null,
  ): Promise<ToolResult> {
    const selector = readCssParam(params.selector, 'selector');
    if (!selector.ok) return createErrorResponse(selector.error);
    const within = readCssParam(params.within, 'within');
    if (!within.ok) return createErrorResponse(within.error);
    const roles = readRoles(params.role);
    if (!roles.ok) return createErrorResponse(roles.error);
    const nameContains = readNameContains(params.nameContains);
    if (!nameContains.ok) return createErrorResponse(nameContains.error);
    const fields = readCollectFields(params.fields, params.take);
    const limit = clampInt(params.limit, DEFAULT_COLLECT_LIMIT, 1, MAX_COLLECT_LIMIT);
    const scopeSelector = within.value ?? scope;

    const page = await this.runInTab<CollectPageResult>(tabId, frameId, pageCollectNodes, [
      {
        selector: selector.value,
        roles: roles.value,
        nameContains: nameContains.value,
        within: scopeSelector,
        fields,
        limit,
        textCap: COLLECT_TEXT_CAP,
      },
    ]);
    if (!page.ok) return createErrorResponse(page.error || 'Node collection failed');
    const nodes = Array.isArray(page.nodes) ? page.nodes : [];
    const total = typeof page.total === 'number' ? page.total : nodes.length;
    return this.success({
      action: 'collect',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      ...(scopeSelector ? { within: scopeSelector } : {}),
      fields,
      nodes,
      total,
      truncated: page.truncated === true || total > nodes.length,
    });
  }
}

export const pageAuditTool = new PageAuditTool();

// Clean up per-tab snapshot storage when the tab closes so chrome.storage.session
// cannot accumulate orphaned snapshot arrays across closed tabs.
if (
  typeof chrome !== 'undefined' &&
  chrome.tabs &&
  chrome.tabs.onRemoved &&
  typeof chrome.tabs.onRemoved.addListener === 'function'
) {
  try {
    chrome.tabs.onRemoved.addListener((tabId: number) => {
      void cleanupTabSnapshots(tabId);
    });
  } catch {
    // Listener registration is best effort (e.g. tests or restricted contexts).
  }
}
