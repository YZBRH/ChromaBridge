import { describe, expect, it } from 'vitest';
import {
  contextMenuIdForTrigger,
  findContextMenuTriggerByMenuItem,
  type FlowTrigger,
} from '@/entrypoints/background/record-replay/trigger-store';

describe('V2 context-menu trigger mapping', () => {
  const triggers: FlowTrigger[] = [
    {
      id: 'trg_a',
      type: 'contextMenu',
      enabled: true,
      flowId: 'flow-a',
      title: 'Run A',
    },
    {
      id: 'trg_b',
      type: 'contextMenu',
      enabled: false,
      flowId: 'flow-b',
      title: 'Run B',
    },
    {
      id: 'trg_url',
      type: 'url',
      enabled: true,
      flowId: 'flow-c',
      match: [],
    },
  ];

  it('derives the deterministic menu id', () => {
    expect(contextMenuIdForTrigger('trg_a')).toBe('rr_menu_trg_a');
  });

  it('resolves a clicked menu id from triggers reloaded from IndexedDB', () => {
    // These objects intentionally carry no in-memory `menuId` field.
    expect(findContextMenuTriggerByMenuItem(triggers, 'rr_menu_trg_a')?.id).toBe('trg_a');
    expect(findContextMenuTriggerByMenuItem(triggers, 'rr_menu_trg_b')?.id).toBe('trg_b');
  });

  it('ignores unknown or non-context-menu ids', () => {
    expect(findContextMenuTriggerByMenuItem(triggers, 'rr_menu_missing')).toBeUndefined();
    expect(findContextMenuTriggerByMenuItem(triggers, 'rr_menu_trg_url')).toBeUndefined();
    expect(findContextMenuTriggerByMenuItem(triggers, 'other_menu')).toBeUndefined();
  });
});
