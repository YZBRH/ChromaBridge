/**
 * Lightweight Chrome trace analyzer.
 *
 * Upstream used the DevTools front-end trace engine (a ~68MB dependency that
 * cannot be bundled). The standalone bridge only needs a useful summary, so
 * this module parses the raw trace events directly and reports the metrics
 * that are meaningful to an agent: navigation timings, long tasks, layout
 * shifts, and the busiest event categories.
 */
import * as fs from 'node:fs';

interface TraceEvent {
  name?: string;
  cat?: string;
  ph?: string;
  ts?: number;
  dur?: number;
  pid?: number;
  tid?: number;
  args?: Record<string, any>;
}

interface TraceFile {
  traceEvents?: TraceEvent[];
  metadata?: Record<string, any>;
}

const LONG_TASK_THRESHOLD_US = 50_000;

function readEvents(filePath: string): TraceEvent[] {
  const text = fs.readFileSync(filePath, 'utf-8');
  const json = JSON.parse(text) as TraceEvent[] | TraceFile;
  const events = Array.isArray(json) ? json : json.traceEvents;
  if (!Array.isArray(events)) {
    throw new Error('Invalid trace format: expected an array or {traceEvents: []}');
  }
  return events;
}

function usToMs(value: number): number {
  return Math.round((value / 1000) * 10) / 10;
}

function findFirstTimestamp(events: TraceEvent[]): number | null {
  let min = Number.POSITIVE_INFINITY;
  for (const event of events) {
    if (typeof event.ts === 'number' && event.ts < min) min = event.ts;
  }
  return Number.isFinite(min) ? min : null;
}

function collectMetricEvents(events: TraceEvent[]) {
  const longTasks: Array<{ name: string; durationMs: number; startMs: number }> = [];
  const layoutShifts: Array<{ score: number; startMs: number }> = [];
  const paints: Array<{ name: string; startMs: number }> = [];
  const lcpCandidates: Array<{ size: number; startMs: number }> = [];
  const navTimings: Record<string, number> = {};

  const start = findFirstTimestamp(events) ?? 0;

  for (const event of events) {
    const name = typeof event.name === 'string' ? event.name : '';
    const dur = typeof event.dur === 'number' ? event.dur : 0;
    const ts = typeof event.ts === 'number' ? event.ts : start;
    const relativeMs = Math.max(0, usToMs(ts - start));

    if (
      (name === 'RunTask' || name === 'ThreadControllerImpl::RunTask' || name === 'Task') &&
      dur >= LONG_TASK_THRESHOLD_US
    ) {
      longTasks.push({ name, durationMs: usToMs(dur), startMs: relativeMs });
      continue;
    }

    if (name === 'LayoutShift') {
      const score = event.args?.data?.score ?? event.args?.score;
      if (typeof score === 'number') layoutShifts.push({ score, startMs: relativeMs });
      continue;
    }

    if (name === 'firstContentfulPaint' || name === 'firstPaint') {
      paints.push({ name, startMs: relativeMs });
      continue;
    }

    if (
      name === 'largestContentfulPaint::Candidate' ||
      name === 'LargestContentfulPaint::Candidate'
    ) {
      const size = event.args?.data?.size;
      if (typeof size === 'number') lcpCandidates.push({ size, startMs: relativeMs });
      continue;
    }

    if (
      name === 'navigationStart' ||
      name === 'domContentLoadedEventEnd' ||
      name === 'loadEventEnd'
    ) {
      navTimings[name] = relativeMs;
    }
  }

  longTasks.sort((a, b) => b.durationMs - a.durationMs);
  layoutShifts.sort((a, b) => b.startMs - a.startMs);
  lcpCandidates.sort((a, b) => b.size - a.size);

  return { longTasks, layoutShifts, paints, lcpCandidates, navTimings, start };
}

function topEventNames(events: TraceEvent[], limit = 15): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const event of events) {
    const name = typeof event.name === 'string' ? event.name : 'unknown';
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

function buildSummary(events: TraceEvent[]): string {
  const { longTasks, layoutShifts, paints, lcpCandidates, navTimings } =
    collectMetricEvents(events);

  const firstTs = findFirstTimestamp(events);
  const lastTs = events.reduce((max, event) => {
    const end = typeof event.ts === 'number' ? event.ts + (event.dur || 0) : max;
    return end > max ? end : max;
  }, firstTs ?? 0);

  const lines: string[] = [];
  lines.push(`Trace events: ${events.length}`);
  if (firstTs !== null) {
    lines.push(`Trace duration: ${usToMs(lastTs - firstTs)} ms`);
  }

  if (Object.keys(navTimings).length > 0) {
    lines.push('Navigation:');
    for (const [key, value] of Object.entries(navTimings)) {
      lines.push(`  - ${key}: ${value} ms`);
    }
  }

  if (paints.length > 0) {
    lines.push('Paint timings:');
    for (const paint of paints) {
      lines.push(`  - ${paint.name}: ${paint.startMs} ms`);
    }
  }

  if (lcpCandidates.length > 0) {
    lines.push(
      `Largest Contentful Paint candidate: ${lcpCandidates[0].startMs} ms ` +
        `(size ${Math.round(lcpCandidates[0].size / 1024)} KiB)`,
    );
  }

  const totalShift = layoutShifts.reduce((sum, shift) => sum + shift.score, 0);
  lines.push(`Layout shifts: ${layoutShifts.length} (CLS score ${totalShift.toFixed(3)})`);

  lines.push(
    `Long tasks (> ${usToMs(LONG_TASK_THRESHOLD_US)} ms): ${longTasks.length}, ` +
      `total ${Math.round(longTasks.reduce((sum, task) => sum + task.durationMs, 0))} ms`,
  );
  for (const task of longTasks.slice(0, 10)) {
    lines.push(`  - ${task.durationMs} ms at ${task.startMs} ms`);
  }

  const top = topEventNames(events, 10);
  if (top.length > 0) {
    lines.push('Top events:');
    for (const [name, count] of top) {
      lines.push(`  - ${name}: ${count}`);
    }
  }

  return lines.join('\n');
}

function buildInsight(events: TraceEvent[], insightName: string): string {
  const { longTasks, layoutShifts, lcpCandidates } = collectMetricEvents(events);
  const key = insightName.toLowerCase();

  if (key.includes('long') || key.includes('task')) {
    if (longTasks.length === 0) return 'No long tasks (> 50 ms) were observed.';
    const total = Math.round(longTasks.reduce((sum, task) => sum + task.durationMs, 0));
    return [
      `${longTasks.length} long tasks, ${total} ms total.`,
      ...longTasks.slice(0, 10).map((task) => `- ${task.durationMs} ms at ${task.startMs} ms`),
    ].join('\n');
  }

  if (key.includes('lcp')) {
    if (lcpCandidates.length === 0) return 'No LCP candidate events were found in the trace.';
    return [
      `Largest candidate: ${lcpCandidates[0].startMs} ms, ${Math.round(lcpCandidates[0].size / 1024)} KiB.`,
      ...lcpCandidates
        .slice(0, 5)
        .map((item) => `- ${item.startMs} ms, ${Math.round(item.size / 1024)} KiB`),
    ].join('\n');
  }

  if (key.includes('cls') || key.includes('shift') || key.includes('layout')) {
    if (layoutShifts.length === 0) return 'No layout shift events were found.';
    const total = layoutShifts.reduce((sum, shift) => sum + shift.score, 0);
    return [
      `CLS score: ${total.toFixed(3)} across ${layoutShifts.length} shifts.`,
      ...layoutShifts
        .slice(0, 10)
        .map((shift) => `- score ${shift.score.toFixed(3)} at ${shift.startMs} ms`),
    ].join('\n');
  }

  return `Insight "${insightName}" is not available in the lightweight analyzer.\n${buildSummary(events)}`;
}

export async function analyzeTraceFile(
  filePath: string,
  insightName?: string,
): Promise<{ summary: string; insight?: string }> {
  const events = readEvents(filePath);
  const summary = buildSummary(events);
  if (insightName) {
    return { summary, insight: buildInsight(events, insightName) };
  }
  return { summary };
}

export default { analyzeTraceFile };
