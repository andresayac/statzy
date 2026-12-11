import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Conversations } from '../src/ai/conversations.js';
import { claimTurn, type RunningTurn } from '../src/turns.js';
import { readUpload } from '../src/files.js';
import { SELECTION_HEADER } from '../src/ai/prompt.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * A person's list of conversations: pinned first, then the latest, a page at
 * a time; found by words of the title or the first question; renamed, pinned
 * and deleted by their owner.
 */

let world: World;
let app: Hono;
let ana: Principal;
let mine: Conversations;
const ids: string[] = [];

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

async function signIn(email: string) {
  const b = new Browser();
  expect((await b.req('POST', '/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  expect((await b.req('POST', '/api/me/team', { team: 'demo/spain' })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  mine = new Conversations(world.db, ana);
  // 35 conversations, one a minute apart, the last one the newest.
  for (let i = 0; i < 35; i++) {
    const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: i % 5 === 0 ? 'analysis' : 'build' });
    await mine.update(conv.id, { title: `Conversation ${i}` });
    await mine.append(conv.id, 1, [{ role: 'user', content: [{ type: 'text', text: i === 7 ? 'Why did returns grow in March?' : `Question ${i}` }] }]);
    await world.db.query('UPDATE conversations SET updated_at = $2 WHERE id = $1', [conv.id, new Date(Date.now() - (100 - i) * 60_000)]);
    ids.push(conv.id);
  }
});

afterAll(async () => {
  await world?.db.close();
});

describe('the list of conversations', () => {
  it('comes a page at a time, the latest first, and says where the next page starts', async () => {
    const first = await mine.list();
    expect(first.conversations).toHaveLength(30);
    expect(first.conversations[0]!.title).toBe('Conversation 34');
    expect(first.next).toBeTruthy();
    const second = await mine.list({ before: first.next! });
    expect(second.conversations.map((c) => c.title)).toEqual(['Conversation 4', 'Conversation 3', 'Conversation 2', 'Conversation 1', 'Conversation 0']);
    expect(second.next).toBeNull();
  });

  it('shows pinned ones first, on the first page only', async () => {
    await mine.pin(ids[2]!, true);
    const first = await mine.list();
    expect(first.conversations[0]).toMatchObject({ title: 'Conversation 2', pinned: true });
    const second = await mine.list({ before: first.next! });
    expect(second.conversations.map((c) => c.title)).not.toContain('Conversation 2');
    await mine.pin(ids[2]!, false);
  });

  it('finds words of the title or of the first question, and narrows by mode', async () => {
    expect((await mine.list({ q: 'returns grow' })).conversations.map((c) => c.title)).toEqual(['Conversation 7']);
    expect((await mine.list({ q: 'conversation 1' })).conversations.map((c) => c.title)).toEqual([
      'Conversation 19',
      'Conversation 18',
      'Conversation 17',
      'Conversation 16',
      'Conversation 15',
      'Conversation 14',
      'Conversation 13',
      'Conversation 12',
      'Conversation 11',
      'Conversation 10',
      'Conversation 1',
    ]);
    // A % is a character, not a wildcard.
    expect((await mine.list({ q: '%' })).conversations).toEqual([]);
    const analysis = await mine.list({ mode: 'analysis' });
    expect(analysis.conversations).toHaveLength(7);
    expect(analysis.conversations.every((c) => c.mode === 'analysis')).toBe(true);
  });

  it('finds the person’s words only: not the selection that went with them, nor what tools returned', async () => {
    const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    await mine.update(conv.id, { title: 'Animals' });
    await mine.append(conv.id, 1, [
      { role: 'user', content: [{ type: 'text', text: `${SELECTION_HEADER}\nzebra 12` }, { type: 'text', text: 'Where are the giraffes?' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'run_query', input: { sql: 'SELECT 1' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'okapi 3' }] },
    ]);
    expect((await mine.list({ q: 'giraffes' })).conversations.map((c) => c.title)).toEqual(['Animals']);
    expect((await mine.list({ q: 'zebra' })).conversations).toEqual([]);
    expect((await mine.list({ q: 'okapi' })).conversations).toEqual([]);
    await mine.remove(conv.id);
  });

  it('pages over conversations changed in the same millisecond', async () => {
    const made: string[] = [];
    for (const [title, at] of [
      ['Micro a', '2020-01-01T00:00:00.123456Z'],
      ['Micro b', '2020-01-01T00:00:00.123400Z'],
      ['Micro c', '2020-01-01T00:00:00.123300Z'],
    ] as const) {
      const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'build' });
      await mine.update(conv.id, { title });
      await world.db.query('UPDATE conversations SET updated_at = $2::timestamptz WHERE id = $1', [conv.id, at]);
      made.push(conv.id);
    }
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 4; page++) {
      const r = await mine.list({ q: 'Micro', limit: 1, ...(before ? { before } : {}) });
      seen.push(...r.conversations.map((c) => c.title));
      if (!r.next) break;
      before = r.next;
    }
    expect(seen).toEqual(['Micro a', 'Micro b', 'Micro c']);
    for (const id of made) await mine.remove(id);
  });

  it('shows every pinned one, however many', async () => {
    const extra: string[] = [];
    for (let i = 0; i < 20; i++) {
      const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'build' });
      await mine.update(conv.id, { title: `Pinned ${i}` });
      extra.push(conv.id);
    }
    await world.db.query('UPDATE conversations SET pinned_at = now() WHERE user_id = $1', [ana.userId]);
    try {
      const all = (await world.db.query<{ n: number }>('SELECT count(*)::int AS n FROM conversations WHERE user_id = $1 AND team_id = $2 AND title <> \'\'', [ana.userId, ana.teamId]))[0]!.n;
      expect(all).toBeGreaterThan(50);
      expect((await mine.list()).conversations).toHaveLength(all);
    } finally {
      await world.db.query('UPDATE conversations SET pinned_at = NULL WHERE user_id = $1', [ana.userId]);
      for (const id of extra) await mine.remove(id);
    }
  });

  it('says which conversation the assistant is answering in now', async () => {
    const turn = (await claimTurn(world.db, { conversationId: ids[34]!, userId: ana.userId, teamId: ana.teamId })) as RunningTurn;
    expect((await mine.list()).conversations[0]).toMatchObject({ title: 'Conversation 34', running: true });
    await turn.release();
    expect((await mine.list()).conversations[0]!.running).toBe(false);
  });
});

describe('a conversation of the list', () => {
  it('is renamed, pinned and deleted by its owner through the API, and keeps the name it was given', async () => {
    const browser = await signIn('ana@demo.com');
    const id = ids[10]!;
    expect((await browser.req('PATCH', `/api/chat/${id}`, { title: '  Returns   by region ' })).json).toEqual({ ok: true, title: 'Returns by region' });
    expect((await browser.req('PATCH', `/api/chat/${id}`, { title: 'x'.repeat(121) })).json.code).toBe('chat.bad_title');
    expect((await browser.req('PATCH', `/api/chat/${id}`, {})).json.code).toBe('chat.nothing_to_change');
    // The wizard names its conversation after the dashboard it plans, unless the person named it.
    await mine.update(id, { retitle: 'Sales overview' });
    expect((await mine.get(id)).title).toBe('Returns by region');
    expect((await browser.req('PATCH', `/api/chat/${id}`, { pinned: true })).json).toEqual({ ok: true, pinned: true });
    const list = await browser.req('GET', '/api/chat?q=region&limit=5');
    expect(list.json.conversations[0]).toMatchObject({ id, title: 'Returns by region', pinned: true });
    // Somebody else's is not theirs to change.
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('PATCH', `/api/chat/${id}`, { title: 'Mine now' })).status).toBe(404);
    expect((await browser.req('DELETE', `/api/chat/${id}`)).json).toEqual({ ok: true });
    expect((await browser.req('GET', `/api/chat/${id}`)).status).toBe(404);
  });

  it('is not shared while the assistant is answering in it', async () => {
    const id = ids[15]!;
    const turn = (await claimTurn(world.db, { conversationId: id, userId: ana.userId, teamId: ana.teamId })) as RunningTurn;
    try {
      await expect(mine.share(id, true)).rejects.toMatchObject({ code: 'chat.share_running' });
    } finally {
      await turn.release();
    }
    await mine.share(id, true);
    // Already shared, it stays shared while it answers.
    const again = (await claimTurn(world.db, { conversationId: id, userId: ana.userId, teamId: ana.teamId })) as RunningTurn;
    try {
      expect((await mine.share(id, true)).shared_at).not.toBeNull();
    } finally {
      await again.release();
    }
    await mine.share(id, false);
  });

  it('sends a note for the assistant once, and keeps what was added to it meanwhile', async () => {
    const id = ids[8]!;
    await mine.addNote(id, 'First note.');
    const sent = (await mine.note(id))!;
    await mine.addNote(id, 'Second note.');
    await mine.clearNote(id, sent);
    expect(await mine.note(id)).toBe('Second note.');
    await mine.clearNote(id, 'Second note.');
    expect(await mine.note(id)).toBeNull();
  });

  it('is not deleted while it is a reference question of the team', async () => {
    const id = ids[5]!;
    await mine.share(id, true);
    await mine.setReference(id, true);
    await expect(mine.remove(id)).rejects.toMatchObject({ code: 'chat.is_reference' });
    await mine.setReference(id, false);
    await mine.remove(id);
  });
});

describe('files of a conversation', () => {
  it('takes back a file not yet sent, keeps one sent, and names each in the transcript', async () => {
    const browser = await signIn('ana@demo.com');
    const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'build' });
    const csv = (name: string) => readUpload(name, new TextEncoder().encode('region,sales\nNorth,10\n'));
    const unsent = await mine.addFile(conv.id, csv('draft.csv'));
    const sent = await mine.addFile(conv.id, csv('sales.csv'));
    await mine.append(conv.id, 1, [{ role: 'user', content: [{ type: 'platform_file', id: sent.id } as never, { type: 'text', text: 'Read this' }] }]);
    expect((await browser.req('DELETE', `/api/chat/${conv.id}/files/${unsent.id}`)).json).toEqual({ ok: true });
    expect((await browser.req('DELETE', `/api/chat/${conv.id}/files/${unsent.id}`)).status).toBe(404);
    expect((await browser.req('DELETE', `/api/chat/${conv.id}/files/${sent.id}`)).json.code).toBe('file.sent');
    const items = (await browser.req('GET', `/api/chat/${conv.id}`)).json.items as { kind: string; id?: string; name?: string }[];
    expect(items.find((i) => i.kind === 'file')).toMatchObject({ id: sent.id, name: 'sales.csv' });
    // Somebody else's conversation is not theirs to change.
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('DELETE', `/api/chat/${conv.id}/files/${sent.id}`)).status).toBe(404);
  });
});

describe('branching an analysis', () => {
  it('copies it up to a turn, with the evidence and files those turns use, and says where it came from', async () => {
    const browser = await signIn('ana@demo.com');
    const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    await mine.update(conv.id, { title: 'Why did sales drop?' });
    const used = await mine.addFile(conv.id, readUpload('sales.csv', new TextEncoder().encode('a,b\n1,2\n')));
    await mine.addFile(conv.id, readUpload('other.csv', new TextEncoder().encode('a,b\n1,2\n')));
    await mine.append(conv.id, 1, [
      { role: 'user', content: [{ type: 'platform_file', id: used.id } as never, { type: 'text', text: 'Why did sales drop?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Because of the North.' }] },
    ]);
    const data = { columns: [{ name: 'n', type: 'UInt64' }], rows: [[1]], truncated: false };
    await mine.addEvidence(conv.id, 1, 'run_query', { sql: 'SELECT 1' }, data);
    await mine.append(conv.id, 2, [
      { role: 'user', content: [{ type: 'text', text: 'And in May?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Also the North.' }] },
    ]);
    await mine.addEvidence(conv.id, 2, 'run_query', { sql: 'SELECT 2' }, data);

    const r = await browser.req('POST', `/api/chat/${conv.id}/fork`, { before_turn: 2 });
    expect(r.status).toBe(200);
    const copy = r.json.id as string;
    const view = await browser.req('GET', `/api/chat/${copy}`);
    expect(view.json.items.filter((i: { kind: string }) => i.kind === 'user').map((i: { text: string }) => i.text)).toEqual(['Why did sales drop?']);
    expect(view.json.forked_from).toEqual({ id: conv.id, title: 'Why did sales drop?' });
    expect((await browser.req('GET', `/api/chat/${copy}/evidence/E1`)).status).toBe(200);
    expect((await browser.req('GET', `/api/chat/${copy}/evidence/E2`)).status).toBe(404);
    expect([...(await mine.files(copy)).values()].map((f) => f.name)).toEqual(['sales.csv']);
    // The next turn of the copy is its second; the original keeps its own.
    expect(await mine.lastTurn(copy)).toBe(1);
    expect(await mine.lastTurn(conv.id)).toBe(2);
    expect((await mine.list({ mode: 'analysis' })).conversations.find((c) => c.id === copy)).toMatchObject({ forked: true });

    expect((await browser.req('POST', `/api/chat/${conv.id}/fork`, { before_turn: 3 })).json.code).toBe('chat.bad_turn');
    const build = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'build' });
    await mine.append(build.id, 1, [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }]);
    expect((await browser.req('POST', `/api/chat/${build.id}/fork`, { before_turn: 1 })).json.code).toBe('chat.fork_mode');
    const luis = await signIn('luis@demo.com');
    expect((await luis.req('POST', `/api/chat/${conv.id}/fork`, { before_turn: 1 })).status).toBe(404);
  });

  it('keeps the investigations it builds on only when the copy has the turn that brought them in', async () => {
    const conv = await mine.create({ model: 'claude-opus-5-5', dashboardId: null, mode: 'analysis' });
    const data = { columns: [{ name: 'n', type: 'UInt64' }], rows: [[1]], truncated: false };
    for (const turn of [1, 2, 3]) {
      await mine.append(conv.id, turn, [
        { role: 'user', content: [{ type: 'text', text: `Question ${turn}` }] },
        { role: 'assistant', content: [{ type: 'text', text: `Answer ${turn}` }] },
      ]);
    }
    const early = '00000000-0000-4000-8000-000000000001';
    const late = '00000000-0000-4000-8000-000000000002';
    const older = '00000000-0000-4000-8000-000000000003';
    // One brought in with turn 2, one with turn 3, and one recorded before turns were kept (its evidence says when: turn 2).
    await mine.addEvidence(conv.id, 2, 'run_query', { sql: 'SELECT 1' }, data, { conversation: older, title: 'Older', owner: 'Luis', evidence: 'E1', at: new Date().toISOString() });
    await world.db.query('UPDATE conversations SET crossed = $2 WHERE id = $1', [
      conv.id,
      JSON.stringify([
        { id: early, title: 'Early', owner: 'Luis', turn: 2 },
        { id: late, title: 'Late', owner: 'Luis', turn: 3 },
        { id: older, title: 'Older', owner: 'Luis' },
      ]),
    ]);
    const before3 = await mine.fork(conv.id, 3);
    expect((await mine.get(before3)).crossed.map((c) => c.title)).toEqual(['Early', 'Older']);
    const before2 = await mine.fork(conv.id, 2);
    expect((await mine.get(before2)).crossed).toEqual([]);
  });
});
