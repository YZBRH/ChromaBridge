// rr-graph.ts — shared DAG helpers for Record & Replay
// Note: keep types lightweight to avoid cross-package coupling
// Centralize step type strings and tiny helpers here to avoid magic literals.

import { EDGE_LABELS, type EdgeLabel } from './labels';
import { STEP_TYPES } from './step-types';

export interface RRNode {
  id: string;
  type: string;
  config?: Record<string, unknown>;
}
export interface RREdge {
  id: string;
  from: string;
  to: string;
  label?: EdgeLabel;
}

// Compatibility alias: step type strings are owned by step-types.ts. The
// UI-only TRIGGER helper is not part of the record/replay step union.
const { TRIGGER: _TRIGGER, ...rrStepTypes } = STEP_TYPES;
export const RR_STEP_TYPES = rrStepTypes;
export type RRStepType = (typeof RR_STEP_TYPES)[keyof typeof RR_STEP_TYPES];

function ensureTarget(t: any) {
  return t && typeof t === 'object' ? t : { candidates: [] };
}

// Topological order using Kahn's algorithm; edges considered as-is (caller may pre-filter labels)
export function topoOrder<T extends RRNode>(nodes: T[], edges: RREdge[]): T[] {
  const id2n = new Map(nodes.map((n) => [n.id, n] as const));
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0] as const));
  // Ignore edges whose endpoints are not in `nodes`; stale imported flows can
  // reference deleted nodes and must not crash ordering.
  const validEdges = edges.filter((e) => id2n.has(e.from) && id2n.has(e.to));
  for (const e of validEdges) indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  const nexts = new Map<string, string[]>(nodes.map((n) => [n.id, [] as string[]] as const));
  for (const e of validEdges) nexts.get(e.from)!.push(e.to);
  const q: string[] = nodes.filter((n) => (indeg.get(n.id) || 0) === 0).map((n) => n.id);
  const out: T[] = [];
  while (q.length) {
    const id = q.shift()!;
    const n = id2n.get(id);
    if (!n) continue;
    out.push(n as T);
    for (const v of nexts.get(id)!) {
      indeg.set(v, (indeg.get(v) || 0) - 1);
      if ((indeg.get(v) || 0) === 0) q.push(v);
    }
  }
  return out.length === nodes.length ? out : nodes.slice();
}

// Map a Node (Flow V2) to a linear Step (Flow V1)
export function mapNodeToStep(node: RRNode): any {
  const c: any = node.config || {};
  const base = { id: node.id } as any;
  const type = String(node.type);
  // UI-only helper: delay -> wait.sleep
  if (type === 'delay') {
    const sleep = Number((c as any).sleep ?? (c as any).ms ?? 1000);
    return { ...base, type: 'wait', condition: { sleep: Math.max(0, sleep) } };
  }
  const step: any = { ...base, type, ...c };
  if (step.target) step.target = ensureTarget(step.target);
  if (step.start) step.start = ensureTarget(step.start);
  if (step.end) step.end = ensureTarget(step.end);
  return step;
}

export function nodesToSteps(nodes: RRNode[], edges: RREdge[]): any[] {
  const order = edges && edges.length ? topoOrder(nodes, edges) : nodes.slice();
  return order.map((n) => mapNodeToStep(n));
}

// Reverse mapping (Step -> Node config)
export function mapStepToNodeConfig(step: unknown): Record<string, unknown> {
  if (!step || typeof step !== 'object') return {};
  const src = step as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'id' || k === 'type') continue;
    out[k] = v;
  }
  const target = out['target'];
  if (target) out['target'] = ensureTarget(target);
  const start = out['start'];
  if (start) out['start'] = ensureTarget(start);
  const end = out['end'];
  if (end) out['end'] = ensureTarget(end);
  return out;
}

export function stepsToNodes(steps: ReadonlyArray<unknown>): RRNode[] {
  const arr: RRNode[] = [];
  steps.forEach((step, i) => {
    const obj: Record<string, unknown> =
      step && typeof step === 'object' ? (step as Record<string, unknown>) : {};
    const idValue = obj['id'];
    const typeValue = obj['type'];
    const id = typeof idValue === 'string' && idValue ? idValue : `n_${i}`;
    const type = typeof typeValue === 'string' && typeValue ? typeValue : RR_STEP_TYPES.SCRIPT;
    arr.push({ id, type, config: mapStepToNodeConfig(step) });
  });
  return arr;
}

/**
 * Convert linear steps array to DAG format (nodes + edges).
 * Generates sequential edges connecting nodes in order.
 */
export function stepsToDAG(steps: ReadonlyArray<unknown>): { nodes: RRNode[]; edges: RREdge[] } {
  const nodes = stepsToNodes(steps);
  const edges: RREdge[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const from = nodes[i].id;
    const to = nodes[i + 1].id;
    // Include index in edge id to avoid collision when step ids repeat
    edges.push({
      id: `e_${i}_${from}_${to}`,
      from,
      to,
      label: EDGE_LABELS.DEFAULT,
    });
  }
  return { nodes, edges };
}
