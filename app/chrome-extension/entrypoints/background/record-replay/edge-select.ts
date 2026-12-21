/**
 * edge-select.ts — strict edge selection for V2 DAG traversal.
 *
 * A missing non-default branch label must never silently fall through to the
 * default edge: that executes the wrong branch and hides a broken flow.
 */

export interface LabeledEdgeLike {
  label?: string;
}

export const DEFAULT_EDGE_LABEL = 'default';

export function normalizeEdgeLabel(label: string | undefined | null): string {
  return String(label || DEFAULT_EDGE_LABEL);
}

/**
 * Select the outgoing edge for a requested label.
 * - requested default → the default edge (labelled or unlabelled)
 * - requested non-default → exactly that label, otherwise undefined
 */
export function selectNextEdge<T extends LabeledEdgeLike>(
  edges: T[] | undefined,
  requestedLabel?: string | null,
): T | undefined {
  const list = edges || [];
  const label = normalizeEdgeLabel(requestedLabel);
  if (label === DEFAULT_EDGE_LABEL) {
    return list.find((e) => normalizeEdgeLabel(e.label) === DEFAULT_EDGE_LABEL);
  }
  return list.find((e) => normalizeEdgeLabel(e.label) === label);
}
