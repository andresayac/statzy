import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../web/src/api';
import { applyItems, nextCursor, unitsOf, type Cursor, type LiveItem } from '../../web/src/pages/chat/events';
import { liveOf } from '../../web/src/pages/CreateWizard';

/** The assistant's streamed events as the chat and the wizard read them: two pure functions, tested without React. */

function play(events: ChatEvent[], start: { items?: LiveItem[]; cursor?: Cursor } = {}) {
  let items = start.items ?? [];
  let cursor = start.cursor ?? { turn: 0, newBlock: true };
  for (const e of events) {
    const before = cursor;
    cursor = nextCursor(before, e);
    items = applyItems(items, before, e);
  }
  return { items, cursor };
}

describe('the events of a turn', () => {
  it('join the deltas of one block and start another after a block mark', () => {
    const { items } = play([
      { type: 'turn', turn: 1, conversation: 'c' },
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo.' },
      { type: 'block', kind: 'text' },
      { type: 'text', delta: 'Second.' },
    ]);
    expect(items).toEqual([
      { kind: 'text', turn: 1, text: 'Hello.' },
      { kind: 'text', turn: 1, text: 'Second.' },
    ]);
  });

  it('mark a tool when it ends, and keep its evidence and pictures', () => {
    const { items } = play([
      { type: 'turn', turn: 2, conversation: 'c' },
      { type: 'tool', id: 't1', name: 'run_query' },
      { type: 'tool_done', id: 't1', ok: true, evidence: 'E1', images: ['f1'] },
    ]);
    expect(items).toEqual([{ kind: 'tool', turn: 2, id: 't1', name: 'run_query', ok: true, evidence: 'E1', images: ['f1'] }]);
  });

  it('leave out the answers that end a turn, which arrive as results of their own', () => {
    expect(play([{ type: 'tool', id: 'a', name: 'submit_analysis' }]).items).toEqual([]);
    expect(play([{ type: 'tool', id: 'p', name: 'submit_plan' }]).items).toEqual([]);
  });

  it('show a visual of the chat as an item of its own, never as a step', () => {
    const visual = { evidence: 'E1', kind: 'bar' as const, title: 'Sales', x: 'campaign', y: ['sales'], columns: [], where: [], sort_by: '', order: 'desc' as const, limit: 10 };
    const cursor: Cursor = { turn: 2, newBlock: false };
    expect(applyItems([], cursor, { type: 'tool', id: 't1', name: 'show_visual' })).toEqual([]);
    expect(applyItems([], cursor, { type: 'visual', visual })).toEqual([{ kind: 'visual', turn: 2, visual }]);
    expect(nextCursor(cursor, { type: 'visual', visual }).newBlock).toBe(true);
  });

  it('keep one change card per dashboard and turn, and make earlier ones of it final', () => {
    const change = (from: number, to: number) => ({ type: 'change', dashboard: 'sales', title: 'Sales', from, to, blocks: { added: [], changed: [], removed: [], settings: false } }) as unknown as ChatEvent;
    const first = play([{ type: 'turn', turn: 1, conversation: 'c' }, change(1, 2)]);
    const second = play([{ type: 'turn', turn: 2, conversation: 'c' }, change(2, 3), change(3, 4)], first);
    const cards = second.items.filter((i) => i.kind === 'change');
    expect(cards.map((c) => [c.turn, c.from, c.to, c.undoable])).toEqual([
      [1, 1, 2, false],
      [2, 3, 4, true],
    ]);
  });

  it('change nothing on usage and on the end of a turn', () => {
    const before = play([{ type: 'text', delta: 'x' }]).items;
    expect(applyItems(before, { turn: 0, newBlock: false }, { type: 'usage', used_usd: 1, limit_usd: 50 })).toBe(before);
    expect(applyItems(before, { turn: 0, newBlock: false }, { type: 'done', turn: 0 })).toBe(before);
  });

  it('group a turn’s steps for the log, and leave everything else one by one', () => {
    const { items } = play([
      { type: 'turn', turn: 1, conversation: 'c' },
      { type: 'progress', delta: 'Looking' },
      { type: 'tool', id: 't', name: 'list_tables' },
      { type: 'text', delta: 'Done.' },
    ]);
    expect(unitsOf(items).map((u) => (u.kind === 'steps' ? `steps:${u.entries.length}` : u.item.kind))).toEqual(['steps:2', 'text']);
  });
});

describe('what the wizard shows of a turn', () => {
  it('keeps blocks of text apart, shows the latest progress and every step but its answer', () => {
    const { items } = play([
      { type: 'turn', turn: 1, conversation: 'c' },
      { type: 'progress', delta: 'Reading' },
      { type: 'block', kind: 'progress' },
      { type: 'progress', delta: 'Planning' },
      { type: 'tool', id: 't', name: 'list_datasets' },
      { type: 'tool_done', id: 't', ok: true },
      { type: 'text', delta: 'First.' },
      { type: 'block', kind: 'text' },
      { type: 'text', delta: 'Then this.' },
      { type: 'tool', id: 's', name: 'submit_plan' },
    ]);
    expect(liveOf(items)).toEqual({
      steps: [{ id: 't', name: 'list_datasets', ok: true }],
      progress: 'Planning',
      text: 'First.\n\nThen this.',
      notices: [],
      error: '',
    });
  });
});
