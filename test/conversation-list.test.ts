import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Conversations } from '../src/ai/conversations.js';
import { claimTurn, type RunningTurn } from '../src/turns.js';
import { readUpload } from '../src/files.js';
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
