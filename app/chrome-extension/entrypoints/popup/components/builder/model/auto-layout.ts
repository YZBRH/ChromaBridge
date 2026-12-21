/**
 * Deterministic layered auto-layout for the workflow builder.
 *
 * Replaces the dynamically imported `elkjs` bundle (~1.4 MB) with dagre
 * (~50 KB raw / ~17 KB gzip). Both produce a left-to-right layered graph;
 * dagre's defaults match the previous ELK options closely:
 *
 *   ELK layered, direction RIGHT, nodeNodeBetweenLayers 80, nodeNode 40
 *   dagre LR, ranksep 80, nodesep 40
 *
 * Behaviour covered by tests:
 * - every node receives a finite position
 * - cycles are handled (dagre breaks them internally)
 * - disconnected components and isolated nodes are stacked vertically
 * - repeated runs on the same input are byte-identical
 */
import dagre from '@dagrejs/dagre';
import type { NodeBase, Edge as EdgeV2 } from '@/entrypoints/background/record-replay/types';

/** Canvas padding applied to the computed top-left of the graph. */
export const LAYOUT_START_X = 120;
export const LAYOUT_START_Y = 80;

/** Gap between layers (horizontal) and between nodes in a layer (vertical). */
export const LAYOUT_RANK_SEP = 80;
export const LAYOUT_NODE_SEP = 40;

/** Keep these close to the rendered NodeCard / NodeIf dimensions. */
export const DEFAULT_NODE_WIDTH = 280;
export const DEFAULT_NODE_HEIGHT = 72;
export const IF_ROW_HEIGHT = 26;
export const IF_ROW_GAP = 2;
export const IF_CASES_MARGIN_TOP = 6;

export interface NodeSize {
  width: number;
  height: number;
}

export interface LayoutPoint {
  x: number;
  y: number;
}

type LayoutNode = Pick<NodeBase, 'id' | 'type'> & {
  config?: { branches?: unknown; else?: unknown } | null;
};

/**
 * Estimate the rendered size of a node from its type and branch count.
 * The previous implementation used a flat 280x72 (280x110 for `if`); the
 * branch-aware height avoids overlap between tall conditional nodes.
 */
export function estimateNodeSize(node: LayoutNode): NodeSize {
  if ((node.type as string) !== 'if') {
    return { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT };
  }
  const branches = Array.isArray(node.config?.branches) ? node.config.branches.length : 0;
  const hasElse = node.config?.else !== false;
  const rows = branches + (hasElse ? 1 : 0);
  const casesHeight =
    rows > 0 ? IF_CASES_MARGIN_TOP + rows * IF_ROW_HEIGHT + (rows - 1) * IF_ROW_GAP : 0;
  return { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT + casesHeight };
}

/**
 * Compute node top-left positions for a left-to-right layered layout.
 *
 * The returned map contains one entry per input node. Edges referencing
 * unknown nodes are ignored; self-loops are skipped because they do not
 * affect layering (VueFlow still renders them).
 */
export function computeAutoLayout(
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<Pick<EdgeV2, 'id' | 'from' | 'to'>>,
): Map<string, LayoutPoint> {
  const positions = new Map<string, LayoutPoint>();
  if (nodes.length === 0) return positions;

  const graph = new dagre.graphlib.Graph({ multigraph: true, compound: false });
  graph.setGraph({
    rankdir: 'LR',
    nodesep: LAYOUT_NODE_SEP,
    ranksep: LAYOUT_RANK_SEP,
    marginx: 0,
    marginy: 0,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const sizes = new Map<string, NodeSize>();
  for (const node of nodes) {
    const size = estimateNodeSize(node);
    sizes.set(node.id, size);
    graph.setNode(node.id, { width: size.width, height: size.height });
  }

  // Use a positional edge name. Workflow edge ids are unique in practice, but
  // an imported flow could contain duplicates; dagre's multigraph requires
  // unique names, so fall back to the index when an id repeats.
  const usedEdgeNames = new Set<string>();
  let fallback = 0;
  for (const edge of edges) {
    if (!edge || edge.from === edge.to) continue;
    if (!sizes.has(edge.from) || !sizes.has(edge.to)) continue;
    let name = String(edge.id ?? '');
    if (!name || usedEdgeNames.has(name)) name = `__e${fallback++}`;
    usedEdgeNames.add(name);
    graph.setEdge(edge.from, edge.to, {}, name);
  }

  dagre.layout(graph);

  for (const node of nodes) {
    const laidOut = graph.node(node.id) as
      { x: number; y: number; width?: number; height?: number } | undefined;
    if (!laidOut || !Number.isFinite(laidOut.x) || !Number.isFinite(laidOut.y)) continue;
    const size = sizes.get(node.id)!;
    positions.set(node.id, {
      x: Math.round(LAYOUT_START_X + laidOut.x - size.width / 2),
      y: Math.round(LAYOUT_START_Y + laidOut.y - size.height / 2),
    });
  }

  return positions;
}
