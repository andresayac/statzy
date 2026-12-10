import type { ChatEvent, ChatItem } from '../../api';
import { translateError } from '../../i18n';
import { noticeText } from '../../notices';

/**
 * What the assistant's streamed events do to a conversation on screen, as two
 * pure functions shared by the chat and the creation wizard: where the turn
 * is (its number, and whether the next text starts a block of its own), and
 * the items the log draws.
 */

/** An item of the log: what the server keeps, notices and errors included. */
export type LiveItem = ChatItem;

/** A conversation as the server keeps it, its notices and errors in the person's language. */
export function localized(items: ChatItem[]): LiveItem[] {
  return items.map((i) =>
    i.kind === 'notice' ? { ...i, message: noticeText(i.code, i.message) } : i.kind === 'error' ? { ...i, message: translateError(i.message, i.code, i.params) } : i,
  );
}

/** Where the stream is: the turn it belongs to, and whether the next text or progress starts a new block. */
export interface Cursor {
  turn: number;
  newBlock: boolean;
}

/** The answers that end a turn: drawn when their result arrives, never as a step. */
/** Tools whose result shows as something of its own (an answer, a plan, a visual), not as a step. */
export const ANSWER_TOOLS = new Set(['submit_analysis', 'submit_plan', 'submit_proposals', 'show_visual']);

/** The cursor after an event. */
export function nextCursor(cursor: Cursor, e: ChatEvent): Cursor {
  switch (e.type) {
    case 'turn':
      return { ...cursor, turn: e.turn };
    case 'text':
    case 'progress':
      return { ...cursor, newBlock: false };
    case 'block':
    case 'tool':
    case 'analysis':
    case 'visual':
    case 'plan':
    case 'proposals':
    case 'action':
    case 'change':
      return { ...cursor, newBlock: true };
    default:
      return cursor;
  }
}

/** The items after an event, given the cursor before it. Usage and the end of a turn change nothing here. */
export function applyItems(items: LiveItem[], cursor: Cursor, e: ChatEvent): LiveItem[] {
  const now = cursor.turn;
  switch (e.type) {
    case 'text':
    case 'progress': {
      const kind = e.type;
      const last = items.at(-1);
      if (!cursor.newBlock && last && last.kind === kind && last.turn === now) return [...items.slice(0, -1), { ...last, text: last.text + e.delta }];
      return [...items, { kind, turn: now, text: e.delta }];
    }
    case 'tool':
      if (ANSWER_TOOLS.has(e.name)) return items;
      return [...items, { kind: 'tool', turn: now, id: e.id, name: e.name, ok: null }];
    case 'tool_done':
      return items.map((i) => (i.kind === 'tool' && i.id === e.id ? { ...i, ok: e.ok, ...(e.evidence ? { evidence: e.evidence } : {}), ...(e.images ? { images: e.images } : {}) } : i));
    case 'analysis':
      // Rated as soon as it arrives.
      return [...items, { kind: 'analysis', turn: now, answer: e.answer, rating: { up: 0, down: 0, mine: null, notes: [] } }];
    case 'visual':
      return [...items, { kind: 'visual', turn: now, visual: e.visual }];
    case 'plan':
      return [...items, { kind: 'plan', turn: now, plan: e.plan }];
    case 'proposals':
      return [...items, { kind: 'proposals', turn: now, proposals: e.proposals }];
    case 'action':
      return [...items, { kind: 'action', turn: now, id: e.id, action: e.action }];
    case 'change': {
      const { type: _type, ...change } = e;
      // One card per dashboard and turn, the latest; earlier turns' cards of it can no longer be undone.
      return [
        ...items
          .filter((i) => !(i.kind === 'change' && i.turn === now && i.dashboard === change.dashboard))
          .map((i) => (i.kind === 'change' && i.dashboard === change.dashboard ? { ...i, undoable: false } : i)),
        { kind: 'change', turn: now, ...change, undoable: change.from >= 1, undone: false },
      ];
    }
    case 'notice':
      return [...items, { kind: 'notice', turn: now, code: e.code, message: noticeText(e.code, e.message) }];
    case 'error':
      return [...items, { kind: 'error', turn: now, message: translateError(e.message, e.code, e.params) }];
    default:
      return items;
  }
}

type ToolItem = Extract<LiveItem, { kind: 'tool' }>;
type ProgressItem = Extract<LiveItem, { kind: 'progress' }>;
/** What the log draws: the steps of a turn together, everything else one by one. */
export type Unit = { kind: 'steps'; key: number; entries: (ToolItem | ProgressItem)[] } | { kind: 'item'; key: number; item: LiveItem };

export function unitsOf(items: LiveItem[]): Unit[] {
  const units: Unit[] = [];
  items.forEach((item, i) => {
    const last = units.at(-1);
    if (item.kind === 'tool' || item.kind === 'progress') {
      if (last?.kind === 'steps' && last.entries[0]?.turn === item.turn) last.entries.push(item);
      else units.push({ kind: 'steps', key: i, entries: [item] });
    } else units.push({ kind: 'item', key: i, item });
  });
  return units;
}
