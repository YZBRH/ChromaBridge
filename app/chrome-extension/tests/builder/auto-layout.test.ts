import { describe, expect, it } from 'vitest';
import type { Edge, NodeBase } from '@/entrypoints/background/record-replay/types';
import {
  LAYOUT_NODE_SEP,
  LAYOUT_START_X,
  LAYOUT_START_Y,
  computeAutoLayout,
  estimateNodeSize,
} from '@/entrypoints/popup/components/builder/model/auto-layout';

type Rect = { id: string; x: number; y: number; width: number; height: number };

function node(id: string, type: string = 'click', config?: any): NodeBase {
  return { id, type: type as NodeBase['type'], config };
}

function edge(id: string, from: string, to: string): Edge {
  return { id, from, to, label: 'default' };
}

function rects(nodes: NodeBase[], positions: Map<string, { x: number; y: number }>): Rect[] {
  return nodes.map((n) => {
    const size = estimateNodeSize(n);
    const p = positions.get(n.id)!;
    return { id: n.id, x: p.x, y: p.y, width: size.width, height: size.height };
  });
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function expectNoOverlaps(rectsToCheck: Rect[]) {
  for (let i = 0; i < rectsToCheck.length; i++) {
    for (let j = i + 1; j < rectsToCheck.length; j++) {
      if (overlaps(rectsToCheck[i], rectsToCheck[j])) {
        throw new Error(
          `nodes overlap: ${rectsToCheck[i].id} and ${rectsToCheck[j].id} ` +
            `(${JSON.stringify(rectsToCheck[i])}, ${JSON.stringify(rectsToCheck[j])})`,
        );
      }
    }
  }
}

describe('computeAutoLayout', () => {
  it('returns an empty map for an empty graph', () => {
    expect(computeAutoLayout([], []).size).toBe(0);
  });

  it('positions every node in a simple DAG with finite integer coordinates', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 'a', 'b')];
    const positions = computeAutoLayout(nodes, edges);

    expect(positions.size).toBe(nodes.length);
    for (const n of nodes) {
      const p = positions.get(n.id)!;
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(LAYOUT_START_X);
      expect(p.y).toBeGreaterThanOrEqual(LAYOUT_START_Y);
    }
  });

  it('lays out a simple DAG left-to-right without overlaps', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
    const edges = [
      edge('e1', 't', 'a'),
      edge('e2', 't', 'b'),
      edge('e3', 'a', 'c'),
      edge('e4', 'b', 'c'),
    ];
    const positions = computeAutoLayout(nodes, edges);
    const boxes = rects(nodes, positions);

    expectNoOverlaps(boxes);

    // Every acyclic edge should point forward: the target's left edge is at or
    // to the right of the source's right edge (plus the configured rank gap).
    const byId = new Map(boxes.map((r) => [r.id, r]));
    for (const e of edges) {
      const src = byId.get(e.from)!;
      const dst = byId.get(e.to)!;
      expect(dst.x).toBeGreaterThanOrEqual(src.x + src.width);
    }
  });

  it('keeps tall conditional nodes from overlapping their siblings', () => {
    const ifNode = node('if', 'if', {
      branches: [
        { id: 'b1', name: 'one' },
        { id: 'b2', name: 'two' },
      ],
      else: true,
    });
    const nodes = [node('t', 'trigger'), ifNode, node('x'), node('y')];
    const edges = [edge('e1', 't', 'if'), edge('e2', 'if', 'x'), edge('e3', 'if', 'y')];
    const positions = computeAutoLayout(nodes, edges);
    const boxes = rects(nodes, positions);
    const ifRect = boxes.find((r) => r.id === 'if')!;

    // 72 + margin(6) + 3 rows * 26 + 2 gaps * 2 = 160
    expect(ifRect.height).toBe(160);
    expectNoOverlaps(boxes);
  });

  it('is deterministic across repeated runs', () => {
    const nodes = [
      node('t', 'trigger'),
      node('n1'),
      node('n2'),
      node('n3', 'if', { branches: [{ id: 'c1' }], else: false }),
      node('n4'),
    ];
    const edges = [
      edge('e1', 't', 'n1'),
      edge('e2', 'n1', 'n2'),
      edge('e3', 'n2', 'n3'),
      edge('e4', 'n3', 'n4'),
      edge('e5', 'n1', 'n4'),
    ];
    const first = computeAutoLayout(nodes, edges);
    const second = computeAutoLayout(nodes, edges);
    expect([...second.entries()]).toEqual([...first.entries()]);
  });

  it('handles cycles without dropping nodes', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
    const edges = [
      edge('e1', 't', 'a'),
      edge('e2', 'a', 'b'),
      edge('e3', 'b', 'c'),
      edge('e4', 'c', 'a'),
    ];
    const positions = computeAutoLayout(nodes, edges);

    expect(positions.size).toBe(nodes.length);
    for (const n of nodes) {
      const p = positions.get(n.id)!;
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
    // The cycle must not suppress the forward edge out of the trigger.
    expect(positions.get('a')!.x).toBeGreaterThan(positions.get('t')!.x);
  });

  it('stacks disconnected components vertically without overlap', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('x'), node('y')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 'x', 'y')];
    const positions = computeAutoLayout(nodes, edges);
    const boxes = rects(nodes, positions);

    expectNoOverlaps(boxes);
    // Two components, two vertical bands: the second component must sit
    // entirely above or below the first.
    const bandA = boxes.filter((b) => b.id === 't' || b.id === 'a');
    const bandB = boxes.filter((b) => b.id === 'x' || b.id === 'y');
    for (const a of bandA) {
      for (const b of bandB) {
        expect(overlaps(a, b)).toBe(false);
      }
    }
  });

  it('positions isolated nodes without overlap', () => {
    const nodes = [node('a'), node('b'), node('c')];
    const boxes = rects(nodes, computeAutoLayout(nodes, []));
    expectNoOverlaps(boxes);
  });

  it('ignores dangling edges, duplicates and self-loops', () => {
    const nodes = [node('a'), node('b')];
    const edges = [
      edge('e1', 'a', 'b'),
      edge('e2', 'a', 'b'), // duplicate pair / duplicate id
      edge('e3', 'b', 'b'), // self-loop
      edge('e4', 'ghost', 'a'), // dangling source
      edge('e5', 'b', 'ghost'), // dangling target
    ];
    const positions = computeAutoLayout(nodes, edges);
    expect(positions.size).toBe(2);
    expect(positions.get('b')!.x).toBeGreaterThan(positions.get('a')!.x);
  });

  it('keeps vertical spacing between nodes in the same layer', () => {
    const nodes = [node('t', 'trigger'), node('a'), node('b'), node('c')];
    const edges = [edge('e1', 't', 'a'), edge('e2', 't', 'b'), edge('e3', 't', 'c')];
    const boxes = rects(nodes, computeAutoLayout(nodes, edges)).filter((b) => b.id !== 't');
    const sorted = [...boxes].sort((l, r) => l.y - r.y);
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].y - (sorted[i - 1].y + sorted[i - 1].height);
      expect(gap).toBeGreaterThanOrEqual(LAYOUT_NODE_SEP - 1);
    }
  });

  it('produces a stable representative builder flow', () => {
    const nodes: NodeBase[] = [
      node('trg', 'trigger'),
      node('nav', 'navigate'),
      node('click', 'click'),
      node('fill', 'fill'),
      node('if', 'if', {
        branches: [
          { id: 'ok', name: 'ok' },
          { id: 'retry', name: 'retry' },
        ],
        else: true,
      }),
      node('foreach', 'foreach'),
      node('wait', 'wait'),
      node('shot', 'screenshot'),
    ];
    const edges = [
      edge('e1', 'trg', 'nav'),
      edge('e2', 'nav', 'click'),
      edge('e3', 'click', 'fill'),
      edge('e4', 'fill', 'if'),
      edge('e5', 'if', 'foreach'),
      edge('e6', 'if', 'wait'),
      edge('e7', 'foreach', 'shot'),
      edge('e8', 'wait', 'shot'),
      edge('e9', 'shot', 'trg'),
    ];
    const positions = computeAutoLayout(nodes, edges);
    expect(positions.size).toBe(nodes.length);
    expectNoOverlaps(rects(nodes, positions));
  });
});
