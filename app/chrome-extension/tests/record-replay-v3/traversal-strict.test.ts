/**
 * Strict branch traversal tests.
 *
 * A requested non-default edge label must never fall through to the default
 * edge or the "only edge" shortcut.
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  EdgeV3,
  FlowV3,
  NodeV3,
  RunRecordV3,
  RunsStore,
  PersistentVarRecord,
  PersistentVarsStore,
  NodeDefinition,
} from '@/entrypoints/background/record-replay-v3';
import {
  EDGE_LABELS,
  FLOW_SCHEMA_VERSION,
  InMemoryEventsBus,
  PluginRegistry,
  RR_ERROR_CODES,
  createNotImplementedStoragePort,
  createRunRunnerFactory,
  resetBreakpointRegistry,
} from '@/entrypoints/background/record-replay-v3';
import { findNextNode } from '@/entrypoints/background/record-replay-v3/engine/kernel/traversal';

function createFlow(nodes: NodeV3[], edges: EdgeV3[], entryNodeId = nodes[0].id): FlowV3 {
  const iso = new Date(0).toISOString();
  return {
    schemaVersion: FLOW_SCHEMA_VERSION,
    id: 'flow-branches',
    name: 'branch flow',
    createdAt: iso,
    updatedAt: iso,
    entryNodeId,
    nodes,
    edges,
  };
}

describe('V3 findNextNode strict branch traversal', () => {
  it('returns null for a missing non-default label even when a default edge exists', () => {
    const flow = createFlow(
      [
        { id: 'A', kind: 'test', config: {} },
        { id: 'B', kind: 'test', config: {} },
        { id: 'C', kind: 'test', config: {} },
      ],
      [
        { id: 'e1', from: 'A', to: 'B', label: EDGE_LABELS.DEFAULT },
        { id: 'e2', from: 'A', to: 'C', label: 'true' },
      ],
    );

    expect(findNextNode(flow, 'A', 'true')).toBe('C');
    expect(findNextNode(flow, 'A', 'false')).toBeNull();
    expect(findNextNode(flow, 'A')).toBe('B');
  });

  it('does not use the only edge when a different non-default label is requested', () => {
    const flow = createFlow(
      [
        { id: 'A', kind: 'test', config: {} },
        { id: 'B', kind: 'test', config: {} },
      ],
      [{ id: 'e1', from: 'A', to: 'B', label: 'true' }],
    );

    expect(findNextNode(flow, 'A', 'false')).toBeNull();

    const noLabelFlow = createFlow(
      [
        { id: 'A', kind: 'test', config: {} },
        { id: 'B', kind: 'test', config: {} },
      ],
      [{ id: 'e1', from: 'A', to: 'B' }],
    );
    expect(findNextNode(noLabelFlow, 'A')).toBe('B');
  });
});

// ==================== Runner-level behavior ====================

function createInMemoryRunsStore(): { store: RunsStore; byId: Map<string, RunRecordV3> } {
  const byId = new Map<string, RunRecordV3>();
  const store: RunsStore = {
    list: async () => Array.from(byId.values()),
    get: async (id) => byId.get(id) ?? null,
    save: async (record) => {
      byId.set(record.id, record);
    },
    patch: async (id, patch) => {
      const existing = byId.get(id);
      if (!existing) throw new Error(`Run "${id}" not found`);
      byId.set(id, { ...existing, ...patch });
    },
  };
  return { store, byId };
}

function createPersistentVarsStore(): PersistentVarsStore {
  const byKey = new Map<string, PersistentVarRecord>();
  return {
    get: async (key) => byKey.get(key as string),
    set: async (key, value) => {
      const record: PersistentVarRecord = {
        key,
        value,
        updatedAt: Date.now(),
        version: (byKey.get(key as string)?.version ?? 0) + 1,
      };
      byKey.set(key as string, record);
      return record;
    },
    delete: async (key) => {
      byKey.delete(key as string);
    },
    list: async () => Array.from(byKey.values()),
  };
}

describe('V3 runner missing branch label', () => {
  it('fails the run instead of executing the default edge', async () => {
    resetBreakpointRegistry();

    const plugins = new PluginRegistry();
    plugins.registerNode({
      kind: 'branch',
      schema: z.object({ label: z.string() }).passthrough() as unknown as NodeDefinition<
        'branch',
        { label: string }
      >['schema'],
      execute: async (ctx, node) => {
        const cfg = node.config as unknown as { label: string };
        return {
          status: 'succeeded',
          next: { kind: 'edgeLabel', label: cfg.label },
        };
      },
    });

    const bus = new InMemoryEventsBus();
    const { store: runs, byId } = createInMemoryRunsStore();
    const storage = createNotImplementedStoragePort();
    storage.runs = runs;
    storage.persistentVars = createPersistentVarsStore();

    const flow = createFlow(
      [
        { id: 'A', kind: 'branch', config: { label: 'false' } },
        { id: 'B', kind: 'branch', config: { label: 'default' } },
      ],
      [{ id: 'e1', from: 'A', to: 'B', label: EDGE_LABELS.DEFAULT }],
    );

    const factory = createRunRunnerFactory({ storage, events: bus, plugins });
    const runner = factory.create('run-branch', { flow, tabId: 1 });
    const result = await runner.start();

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe(RR_ERROR_CODES.DAG_INVALID);
    expect(byId.get('run-branch')?.status).toBe('failed');

    const startedEvents = (await bus.list({ runId: 'run-branch' })).filter(
      (e) => e.type === 'node.started',
    );
    expect(startedEvents).toHaveLength(1); // B must never run
  });
});
