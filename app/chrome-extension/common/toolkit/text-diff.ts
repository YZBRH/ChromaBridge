/**
 * Small, dependency-free diff helpers for the workbench response comparison.
 *
 * Body diffs are unified, line based (LCS). Inputs are capped in characters
 * and lines so a 2 MB response cannot freeze the side panel; `truncated`
 * tells the UI to say so instead of silently comparing only a prefix.
 */

export const DEFAULT_MAX_DIFF_CHARS = 256 * 1024;
export const DEFAULT_MAX_DIFF_LINES = 1200;

export interface DiffOptions {
  maxChars?: number;
  maxLines?: number;
}

export type DiffLineType = 'equal' | 'add' | 'del';

export interface UnifiedDiffLine {
  type: DiffLineType;
  text: string;
  /** 1-based line number in the left/old text (equal/del). */
  oldLine?: number;
  /** 1-based line number in the right/new text (equal/add). */
  newLine?: number;
}

export interface UnifiedDiffResult {
  lines: UnifiedDiffLine[];
  added: number;
  removed: number;
  oldLines: number;
  newLines: number;
  truncated: boolean;
  truncatedReason: '' | 'chars' | 'lines' | 'both';
}

export type HeaderDiffStatus = 'same' | 'changed' | 'added' | 'removed';

export interface HeaderDiffRow {
  name: string;
  status: HeaderDiffStatus;
  left?: string;
  right?: string;
}

export interface StatusDiff {
  changed: boolean;
  left: number;
  right: number;
  leftText: string;
  rightText: string;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n');
}

function capChars(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  // Cut on a line boundary so the last visible line is not a fragment.
  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf('\n');
  return {
    text: lastNewline > maxChars / 2 ? slice.slice(0, lastNewline) : slice,
    truncated: true,
  };
}

function countStatus(lines: UnifiedDiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'del') removed += 1;
  }
  return { added, removed };
}

/**
 * Line-based LCS diff. Returns every line (no context folding) as unified
 * rows with old/new line numbers.
 */
export function diffText(
  left: string,
  right: string,
  options: DiffOptions = {},
): UnifiedDiffResult {
  const maxChars = Math.max(1, options.maxChars ?? DEFAULT_MAX_DIFF_CHARS);
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_MAX_DIFF_LINES);

  const leftCapped = capChars(String(left ?? ''), maxChars);
  const rightCapped = capChars(String(right ?? ''), maxChars);
  let truncated = leftCapped.truncated || rightCapped.truncated;
  const truncatedChars = truncated;

  let a = splitLines(leftCapped.text);
  let b = splitLines(rightCapped.text);
  let truncatedLines = false;
  if (a.length > maxLines) {
    a = a.slice(0, maxLines);
    truncatedLines = true;
  }
  if (b.length > maxLines) {
    b = b.slice(0, maxLines);
    truncatedLines = true;
  }
  truncated = truncated || truncatedLines;

  const m = a.length;
  const n = b.length;
  const width = n + 1;
  // Uint32Array keeps the 1200x1200 worst case around 5.8 MB.
  const table = new Uint32Array((m + 1) * width);
  for (let i = 1; i <= m; i += 1) {
    const row = i * width;
    const previousRow = (i - 1) * width;
    const ai = a[i - 1];
    for (let j = 1; j <= n; j += 1) {
      if (ai === b[j - 1]) table[row + j] = table[previousRow + j - 1] + 1;
      else table[row + j] = Math.max(table[previousRow + j], table[row + j - 1]);
    }
  }

  const reversed: UnifiedDiffLine[] = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      reversed.push({ type: 'equal', text: a[i - 1], oldLine: i, newLine: j });
      i -= 1;
      j -= 1;
    } else if (table[(i - 1) * width + j] >= table[i * width + j - 1]) {
      reversed.push({ type: 'del', text: a[i - 1], oldLine: i });
      i -= 1;
    } else {
      reversed.push({ type: 'add', text: b[j - 1], newLine: j });
      j -= 1;
    }
  }
  while (i > 0) {
    reversed.push({ type: 'del', text: a[i - 1], oldLine: i });
    i -= 1;
  }
  while (j > 0) {
    reversed.push({ type: 'add', text: b[j - 1], newLine: j });
    j -= 1;
  }
  const lines = reversed.reverse();
  const counts = countStatus(lines);

  let truncatedReason: UnifiedDiffResult['truncatedReason'] = '';
  if (truncatedChars && truncatedLines) truncatedReason = 'both';
  else if (truncatedChars) truncatedReason = 'chars';
  else if (truncatedLines) truncatedReason = 'lines';

  return {
    lines,
    added: counts.added,
    removed: counts.removed,
    oldLines: m,
    newLines: n,
    truncated,
    truncatedReason,
  };
}

/**
 * Pretty-print both bodies when they are structured JSON, so formatting-only
 * noise does not dominate the diff. Falls back to raw text unless *both* sides
 * parse.
 */
export function prepareDiffBodies(
  left: string,
  right: string,
  contentType = '',
): { left: string; right: string; formatted: boolean } {
  const looksJson = /json/i.test(contentType) || /^\s*[[{]/.test(left) || /^\s*[[{]/.test(right);
  if (!looksJson) return { left, right, formatted: false };
  try {
    const parsedLeft = JSON.parse(left);
    const parsedRight = JSON.parse(right);
    return {
      left: JSON.stringify(parsedLeft, null, 2),
      right: JSON.stringify(parsedRight, null, 2),
      formatted: true,
    };
  } catch {
    return { left, right, formatted: false };
  }
}

function headerMap(
  headers: Record<string, string> | undefined,
): Map<string, { name: string; value: string }> {
  const out = new Map<string, { name: string; value: string }>();
  for (const [rawName, rawValue] of Object.entries(headers || {})) {
    const name = String(rawName || '').trim();
    if (!name) continue;
    out.set(name.toLowerCase(), { name, value: String(rawValue ?? '') });
  }
  return out;
}

const HEADER_ORDER: Record<HeaderDiffStatus, number> = {
  changed: 0,
  added: 1,
  removed: 2,
  same: 3,
};
const HEADER_LABEL: Record<HeaderDiffStatus, string> = {
  changed: '已变更',
  added: '仅右侧',
  removed: '仅左侧',
  same: '相同',
};

export function headerStatusLabel(status: HeaderDiffStatus): string {
  return HEADER_LABEL[status];
}

/** Case-insensitive response-header comparison, changed rows first. */
export function diffHeaders(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined,
): HeaderDiffRow[] {
  const leftMap = headerMap(left);
  const rightMap = headerMap(right);
  const names = new Set<string>([...leftMap.keys(), ...rightMap.keys()]);
  const rows: HeaderDiffRow[] = [];
  for (const key of names) {
    const leftHeader = leftMap.get(key);
    const rightHeader = rightMap.get(key);
    let status: HeaderDiffStatus;
    if (leftHeader && rightHeader) {
      status = leftHeader.value === rightHeader.value ? 'same' : 'changed';
    } else if (rightHeader) status = 'added';
    else status = 'removed';
    rows.push({
      name: leftHeader?.name ?? rightHeader?.name ?? key,
      status,
      left: leftHeader?.value,
      right: rightHeader?.value,
    });
  }
  return rows.sort(
    (a, b) => HEADER_ORDER[a.status] - HEADER_ORDER[b.status] || a.name.localeCompare(b.name),
  );
}

export function diffStatus(
  left: { status: number; statusText?: string },
  right: { status: number; statusText?: string },
): StatusDiff {
  return {
    changed: left.status !== right.status || (left.statusText || '') !== (right.statusText || ''),
    left: left.status,
    right: right.status,
    leftText: String(left.statusText || ''),
    rightText: String(right.statusText || ''),
  };
}
