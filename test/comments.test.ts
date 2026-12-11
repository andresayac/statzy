import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { Mailer, MailMessage } from '../src/mail.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Comments on the blocks of a dashboard (CRE-15): whoever sees it comments,
 * replies and mentions others who see it (who get an email); each person
 * edits and deletes their own, a lead may delete anyone's, and a thread is
 * resolved by its author, an editor of the dashboard or a lead.
 *
 * Team demo/spain: Ana (lead), Luis (viewer). Eva is in demo/colombia.
 */

let world: World;
let app: Hono;
const outbox: MailMessage[] = [];
const mailer: Mailer = { send: async (m) => void outbox.push(m) };
let ana: Browser;
let luis: Browser;
let ids: { ana: string; luis: string; eva: string };

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}

async function signIn(email: string, team: string) {
  const b = new Browser();
  await b.req('POST', '/api/auth/login', { email, password: PASSWORD });
  await b.req('POST', '/api/me/team', { team });
  return b;
}

const C = '/api/dashboards/sales/comments';

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US', mailer }).app as unknown as Hono;
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, who).saveDataset(DATASET);
  const boards = new Dashboards(world.services, who);
  await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
  await boards.publish('sales', 'team', 1);
  // A private draft of Ana's, which Luis does not see.
  await boards.save({ name: 'mine', doc: sampleDashboard(), source: 'mcp' });
  ana = await signIn('ana@demo.com', 'demo/spain');
  luis = await signIn('luis@demo.com', 'demo/spain');
  const rows = await world.db.query<{ id: string; email: string }>("SELECT id, email FROM users WHERE email IN ('ana@demo.com', 'luis@demo.com', 'eva@demo.com')");
  const id = (e: string) => rows.find((r) => r.email === e)!.id;
  ids = { ana: id('ana@demo.com'), luis: id('luis@demo.com'), eva: id('eva@demo.com') };
});

afterAll(async () => {
  await world?.db.close();
});

describe('a comment on a block', () => {
  let thread = '';

  it('is written by a viewer too, on a block of the version they see, mentioning someone who sees it', async () => {
    outbox.length = 0;
    const listed = (await luis.req('GET', C)).json;
    expect(listed.threads).toEqual([]);
    expect(listed.people.map((p: { name: string }) => p.name)).toEqual(['Ana', 'Luis']);
    const made = await luis.req('POST', C, { block: 'By campaign', body: '@Ana why does campaign_6 lead? Also @Eva', mentions: [ids.ana, ids.eva] });
    expect(made.status).toBe(200);
    thread = made.json.thread.id;
    // Eva is in another team: she does not see the dashboard, so she is not mentioned.
    expect(made.json.thread).toMatchObject({ block: 'By campaign', resolved: false, comments: [{ author: 'Luis', mine: true, mentions: [{ id: ids.ana, name: 'Ana' }] }] });
    // Sent after the answer.
    await vi.waitFor(() => expect(outbox.map((m) => m.to)).toEqual(['ana@demo.com']));
    expect(outbox[0]!.subject).toBe('Luis mentioned you in "Sales"');
    expect(outbox[0]!.text).toContain('@Ana why does campaign_6 lead?');
    // The link opens the dashboard with the thread.
    expect(outbox[0]!.text).toContain(`/d/sales?comments=${thread}`);
    expect((await ana.req('GET', '/api/dashboards/sales')).json.open_comments).toBe(1);
  });

  it('is refused on a block that does not exist, empty, too long, or on a dashboard the person does not see', async () => {
    expect((await luis.req('POST', C, { block: 'Nope', body: 'x' })).json.code).toBe('comment.no_block');
    expect((await luis.req('POST', C, { block: 'Summary', body: '   ' })).json.code).toBe('comment.empty');
    expect((await luis.req('POST', C, { block: 'Summary', body: 'x'.repeat(2001) })).json.code).toBe('comment.too_long');
    expect((await luis.req('POST', '/api/dashboards/mine/comments', { block: 'Summary', body: 'x' })).json.code).toBe('dashboard.not_found');
    expect((await luis.req('GET', '/api/dashboards/mine/comments')).status).toBe(404);
  });

  it('gets replies; the others in the thread hear about them by email', async () => {
    outbox.length = 0;
    const replied = await ana.req('POST', `${C}/${thread}/replies`, { body: 'It had the spring promotion.', mentions: [] });
    expect(replied.json.thread.comments.map((c: { author: string }) => c.author)).toEqual(['Luis', 'Ana']);
    await vi.waitFor(() => expect(outbox.map((m) => [m.to, m.subject])).toEqual([['luis@demo.com', 'Ana replied in a thread of "Sales"']]));
  });

  it('is changed and deleted by its author only; a lead may delete anyone’s, and it is recorded', async () => {
    const first = (await luis.req('GET', C)).json.threads[0].comments;
    const lusComment = first[0].id as string;
    const anaComment = first[1].id as string;
    expect((await ana.req('PATCH', `${C}/${lusComment}`, { body: 'Changed by Ana' })).json.code).toBe('comment.not_yours');
    const edited = (await luis.req('PATCH', `${C}/${lusComment}`, { body: 'Why does campaign_6 lead?' })).json.thread.comments[0];
    expect(edited).toMatchObject({ body: 'Why does campaign_6 lead?', mentions: [] });
    expect(edited.edited_at).toEqual(expect.any(String));
    expect((await luis.req('DELETE', `${C}/${anaComment}`)).json.code).toBe('comment.not_yours');
    // Ana, a lead, deletes Luis's: it keeps its place, without its text.
    const after = (await ana.req('DELETE', `${C}/${lusComment}`)).json.thread;
    expect(after.comments.map((c: { body: string | null }) => c.body)).toEqual([null, 'It had the spring promotion.']);
    const logged = await world.db.query<{ target: string }>("SELECT target FROM audit_log WHERE action = 'comment.delete'");
    expect(logged.map((r) => r.target)).toEqual(['sales / By campaign']);
    // With nothing left to read, the thread goes.
    expect((await ana.req('DELETE', `${C}/${anaComment}`)).json).toEqual({ thread: null });
    expect((await ana.req('GET', C)).json.threads).toEqual([]);
  });

  it('is resolved by its author, an editor of the dashboard or a lead, and a reply opens it again', async () => {
    const started = (await ana.req('POST', C, { block: 'Summary', body: 'Check the total against finance.' })).json.thread;
    expect(started.can_resolve).toBe(true);
    // Luis is a viewer, not its author.
    const seen = (await luis.req('GET', C)).json.threads[0];
    expect(seen.can_resolve).toBe(false);
    expect((await luis.req('PUT', `${C}/${started.id}/resolved`, { resolved: true })).json.code).toBe('comment.cannot_resolve');
    const resolved = (await ana.req('PUT', `${C}/${started.id}/resolved`, { resolved: true })).json.thread;
    expect(resolved).toMatchObject({ resolved: true, resolved_by: 'Ana' });
    expect((await ana.req('GET', '/api/dashboards/sales')).json.open_comments).toBe(0);
    const reopened = (await luis.req('POST', `${C}/${started.id}/replies`, { body: 'It is still off by 2.' })).json.thread;
    expect(reopened.resolved).toBe(false);
    // Its own author resolves it too.
    const mine = (await luis.req('POST', C, { block: 'Detail', body: 'Missing a column.' })).json.thread;
    expect((await luis.req('PUT', `${C}/${mine.id}/resolved`, { resolved: true })).json.thread.resolved).toBe(true);
  });
});

describe('a draft under review', () => {
  it('takes comments on its new blocks from those who change it, not from those who only see what is published', async () => {
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    const doc = sampleDashboard();
    await new Dashboards(world.services, who).save({ name: 'sales', doc: { ...doc, html: `${doc.html}<section data-block="Next quarter" data-width="full"><p>Coming.</p></section>` }, source: 'mcp' });
    const made = await ana.req('POST', C, { block: 'Next quarter', body: 'Should this wait for the budget?' });
    expect(made.status).toBe(200);
    expect(made.json.thread.block).toBe('Next quarter');
    expect((await luis.req('POST', C, { block: 'Next quarter', body: 'x' })).json.code).toBe('comment.no_block');
    // Who sees it is worked out once: Ana and Luis see the published version; Eva is in another team.
    expect((await ana.req('GET', C)).json.people.map((p: { name: string }) => p.name)).toEqual(['Ana', 'Luis']);
    expect((await ana.req('GET', '/api/dashboards/mine/comments')).json.people.map((p: { name: string }) => p.name)).toEqual(['Ana']);
  });
});

describe('who reads a thread, and when comments are written', () => {
  type Listed = { id: string; block: string; resolved: boolean; comments: { id: string; mentions: unknown[] }[] };
  const blocks = async (b: Browser, path = C) => ((await b.req('GET', path)).json.threads as Listed[]).map((t) => t.block);
  const open = async (b: Browser, path = C) => ((await b.req('GET', path)).json.threads as Listed[]).filter((t) => !t.resolved).length;

  it('keeps a discussion of the draft from those who only read the published page, even once its block is published', async () => {
    const draft = ((await ana.req('GET', C)).json.threads as Listed[]).find((t) => t.block === 'Next quarter')!;
    expect(draft).toBeTruthy();
    expect(await blocks(luis)).not.toContain('Next quarter');
    // The count beside the dashboard is of the threads each one's list shows.
    const counted = async (b: Browser) => (await b.req('GET', '/api/dashboards/sales')).json.open_comments as number;
    expect(await counted(luis)).toBe(await open(luis));
    expect(await counted(ana)).toBe(await open(ana));
    expect(await counted(ana)).toBe((await counted(luis)) + 1);
    // Luis cannot reach it by its id, and naming him in it tells him nothing.
    expect((await luis.req('POST', `${C}/${draft.id}/replies`, { body: 'x' })).json.code).toBe('comment.not_found');
    const reply = await ana.req('POST', `${C}/${draft.id}/replies`, { body: '@Luis see this', mentions: [ids.luis] });
    expect(reply.json.thread.comments.at(-1).mentions).toEqual([]);
    // Published, the block is Luis's to read; the discussion that led to it is not. A new thread on it is everyone's.
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    const boards = new Dashboards(world.services, who);
    await boards.publish('sales', 'team', (await boards.get('sales', 'draft')).version.number);
    expect(await blocks(luis)).not.toContain('Next quarter');
    expect((await luis.req('POST', C, { block: 'Next quarter', body: 'Looks good' })).status).toBe(200);
    expect(await blocks(luis)).toContain('Next quarter');
  });

  it('tells those a comment names for the first time when it is changed, unless they turned these emails off', async () => {
    const made = await ana.req('POST', C, { block: 'Summary', body: 'Totals look off' });
    const id = made.json.thread.comments[0].id as string;
    outbox.length = 0;
    const edited = await ana.req('PATCH', `${C}/${id}`, { body: 'Totals look off, @Luis', mentions: [ids.luis] });
    expect(edited.json.thread.comments[0].mentions).toEqual([{ id: ids.luis, name: 'Luis' }]);
    await expect.poll(() => outbox.map((m) => m.to)).toEqual(['luis@demo.com']);
    expect(outbox[0]!.subject).toBe('Ana mentioned you in "Sales"');
    expect(outbox[0]!.text).toContain('To stop these emails, turn them off in the app');
    // Named again, he is not told again.
    outbox.length = 0;
    await ana.req('PATCH', `${C}/${id}`, { body: 'Totals look off, @Luis!', mentions: [ids.luis] });
    // Emails turned off: the bell still tells him.
    expect((await luis.req('PUT', '/api/notifications/prefs', { kind: 'comment.mention', email: false })).status).toBe(200);
    const before = (await luis.req('GET', '/api/notifications')).json.items.length as number;
    await ana.req('POST', C, { block: 'Summary', body: '@Luis once more', mentions: [ids.luis] });
    await expect.poll(async () => (await luis.req('GET', '/api/notifications')).json.items.length).toBe(before + 1);
    expect(outbox).toEqual([]);
    await luis.req('PUT', '/api/notifications/prefs', { kind: 'comment.mention', email: true });
  });

  it('answers a malformed id as one that does not exist', async () => {
    const hex = 'a'.repeat(36);
    expect(await luis.req('POST', `${C}/${hex}/replies`, { body: 'x' })).toMatchObject({ status: 404, json: { code: 'comment.not_found' } });
    expect(await luis.req('PATCH', `${C}/${hex}`, { body: 'x' })).toMatchObject({ status: 404, json: { code: 'comment.not_found' } });
  });

  it('lists the newest 300 threads and says older ones are left out', async () => {
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    const boards = new Dashboards(world.services, who);
    await boards.save({ name: 'busy', doc: sampleDashboard(), source: 'mcp' });
    await boards.publish('busy', 'team', 1);
    await world.db.query(
      `INSERT INTO dashboard_comments (id, dashboard_id, team_id, block, author_id, body, mentions, created_at)
       SELECT gen_random_uuid(), d.id, d.team_id, 'Summary', $1, 'Thread ' || g, '{}', now() - make_interval(secs => g)
         FROM dashboards d, generate_series(1, 301) g WHERE d.slug = 'busy'`,
      [ids.ana],
    );
    const listed = (await luis.req('GET', '/api/dashboards/busy/comments')).json as { threads: { comments: { body: string }[] }[]; older: boolean };
    expect(listed.threads).toHaveLength(300);
    expect(listed.older).toBe(true);
    expect(listed.threads.map((t) => t.comments[0]!.body)).not.toContain('Thread 301');
    expect((await luis.req('GET', '/api/dashboards/busy')).json.open_comments).toBe(300);
  });

  it('is read on an archived dashboard, and written on none', async () => {
    const who = (await authenticate(world.db, world.tokens.anaSpain))!;
    const boards = new Dashboards(world.services, who);
    const made = await ana.req('POST', '/api/dashboards/mine/comments', { block: 'Summary', body: 'Before archiving' });
    await boards.archive('mine');
    // Never published, it opens on its draft (it used to fail).
    expect((await ana.req('GET', '/api/dashboards/mine')).json.version).toMatchObject({ kind: 'draft' });
    expect(await blocks(ana, '/api/dashboards/mine/comments')).toEqual(['Summary']);
    const refused = { status: 400, json: { code: 'comment.archived' } };
    expect(await ana.req('POST', '/api/dashboards/mine/comments', { block: 'Summary', body: 'x' })).toMatchObject(refused);
    expect(await ana.req('POST', `/api/dashboards/mine/comments/${made.json.thread.id}/replies`, { body: 'x' })).toMatchObject(refused);
    expect(await ana.req('PUT', `/api/dashboards/mine/comments/${made.json.thread.id}/resolved`, { resolved: true })).toMatchObject(refused);
    expect(await ana.req('DELETE', `/api/dashboards/mine/comments/${made.json.thread.id}`)).toMatchObject(refused);
  });
});
