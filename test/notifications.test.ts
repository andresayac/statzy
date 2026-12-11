import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { listNotifications, markRead, notify, setNotificationPref, unreadCount } from '../src/notifications.js';
import { TeamComponents } from '../src/team-components.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/** The bell: what the app tells a person besides any email, each kind with an off switch. */

let world: World;
let app: Hono;
const who: Record<string, Principal> = {};

class Browser extends TestClient {
  constructor() {
    super(() => app);
  }
}
async function signIn(email: string) {
  const b = new Browser();
  await b.req('POST', '/api/auth/login', { email, password: PASSWORD });
  await b.req('POST', '/api/me/team', { team: 'demo/spain' });
  return b;
}

beforeAll(async () => {
  world = await buildWorld();
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  who['ana'] = (await authenticate(world.db, world.tokens.anaSpain))!;
  who['luis'] = (await authenticate(world.db, world.tokens.luisSpain))!;
  await new Workspace(world.services, who['ana']!).saveDataset(DATASET);
  const boards = new Dashboards(world.services, who['ana']!);
  await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
  await boards.publish('sales', 'team', 1);
  await boards.save({ name: 'private', doc: sampleDashboard(), source: 'mcp' });
});
afterAll(async () => {
  await world?.db.close();
});

describe('notifications', () => {
  it('go to the people named, never to whoever did it, and not to those who turned that kind off', async () => {
    const { userId: ana, teamId } = who['ana']!;
    const luis = who['luis']!.userId;
    expect(await notify(world.db, { userIds: [ana, luis, luis], teamId, kind: 'dashboard.shared', by: ana, subject: { href: '/d/sales', who: 'Ana', title: 'Sales' } })).toBe(1);
    await setNotificationPref(world.db, luis, 'dataset.late', { in_app: false });
    expect(await notify(world.db, { userIds: [luis], teamId, kind: 'dataset.late', subject: { href: '/data/dataset/x', dataset: 'x', newest: '' } })).toBe(0);
    const list = await listNotifications(world.db, luis);
    expect(list.unread).toBe(1);
    expect(list.items).toEqual([expect.objectContaining({ kind: 'dashboard.shared', read: false, team: 'demo/spain', subject: { href: '/d/sales', who: 'Ana', title: 'Sales' } })]);
    expect(await markRead(world.db, luis, [list.items[0]!.id, 'not-an-id'])).toBe(1);
    expect(await unreadCount(world.db, luis)).toBe(0);
    // Nobody marks another's read.
    await notify(world.db, { userIds: [luis], teamId, kind: 'dashboard.shared', subject: { href: '/d/sales', who: 'Ana', title: 'Sales' } });
    const theirs = (await listNotifications(world.db, luis)).items[0]!.id;
    expect(await markRead(world.db, ana, [theirs])).toBe(0);
    expect(await markRead(world.db, luis, 'all')).toBe(1);
    await setNotificationPref(world.db, luis, 'dataset.late', { in_app: true });
  });

  it('come from what happens: a dashboard shared, a component to review', async () => {
    const luis = who['luis']!.userId;
    const before = (await listNotifications(world.db, luis)).items.length;
    await new Dashboards(world.services, who['ana']!).setAccess('private', { grants: [{ email: 'luis@demo.com', can_edit: false }] });
    // Granted again: no second notice.
    await new Dashboards(world.services, who['ana']!).setAccess('private', { grants: [{ email: 'luis@demo.com', can_edit: true }] });
    const shared = (await listNotifications(world.db, luis)).items;
    expect(shared.length).toBe(before + 1);
    expect(shared[0]).toMatchObject({ kind: 'dashboard.shared', subject: { href: '/d/private', who: 'Ana' } });

    // Luis is a viewer: a lead (Ana) reviews what an editor proposes. Ana proposes here, so she is not told.
    await world.db.query("UPDATE team_members SET role = 'editor' WHERE user_id = $1", [luis]);
    const editor = (await authenticate(world.db, world.tokens.luisSpain))!;
    await new TeamComponents(world.db, editor.teamId).propose(editor, {
      tag: 'pt-x-gauge',
      title: 'Gauge',
      description: 'A gauge.',
      attributes: { data: { type: 'data', description: 'Rows.', required: true } },
      example: '<pt-x-gauge data="sales"></pt-x-gauge>',
      sample: { sales: { columns: [{ name: 'n', type: 'Int32' }], rows: [[1]] } },
      code: "window.platform.defineComponent('pt-x-gauge', { render(ctx) { ctx.el.textContent = 'x'; } });",
    });
    const forLead = (await listNotifications(world.db, who['ana']!.userId)).items;
    expect(forLead[0]).toMatchObject({ kind: 'component.review', subject: { href: '/admin/t/demo/spain?tab=components', component: 'Gauge', tag: 'pt-x-gauge' } });
    await world.db.query("UPDATE team_members SET role = 'viewer' WHERE user_id = $1", [luis]);
  });

  it('come from a mention in a comment, are counted in /api/me, read and turned off over the API', async () => {
    const ana = await signIn('ana@demo.com');
    const luis = await signIn('luis@demo.com');
    await luis.req('POST', '/api/notifications/read', { all: true });
    expect((await luis.req('GET', '/api/me')).json['unread_notifications']).toBe(0);
    await ana.req('POST', '/api/dashboards/sales/comments', { block: 'Summary', body: '@Luis have a look', mentions: [who['luis']!.userId] });
    await expect.poll(async () => (await luis.req('GET', '/api/me')).json['unread_notifications']).toBe(1);
    const list = (await luis.req('GET', '/api/notifications')).json as { items: { id: string; kind: string; subject: Record<string, string> }[]; unread: number };
    expect(list.items[0]).toMatchObject({ kind: 'comment.mention', subject: { who: 'Ana', title: 'Sales', block: 'Summary' } });
    expect(list.items[0]!.subject['href']).toMatch(/^\/d\/sales\?comments=/);
    expect((await luis.req('POST', '/api/notifications/read', { ids: [list.items[0]!.id] })).json).toEqual({ unread: 0 });
    const prefs = (await luis.req('PUT', '/api/notifications/prefs', { kind: 'comment.mention', in_app: false })).json as { kinds: { kind: string; in_app: boolean }[] };
    expect(prefs.kinds.find((k) => k.kind === 'comment.mention')).toEqual({ kind: 'comment.mention', in_app: false, email: true });
    // Its emails are turned off apart, and only for the kinds that come by email.
    const quiet = (await luis.req('PUT', '/api/notifications/prefs', { kind: 'comment.mention', email: false })).json as { kinds: { kind: string }[] };
    expect(quiet.kinds.find((k) => k.kind === 'comment.mention')).toEqual({ kind: 'comment.mention', in_app: false, email: false });
    expect(quiet.kinds.find((k) => k.kind === 'dataset.late')).toEqual({ kind: 'dataset.late', in_app: true });
    expect((await luis.req('PUT', '/api/notifications/prefs', { kind: 'dataset.late', email: false })).status).toBe(400);
    expect((await luis.req('PUT', '/api/notifications/prefs', { kind: 'comment.mention' })).status).toBe(400);
    expect((await luis.req('PUT', '/api/notifications/prefs', { kind: 'nope', in_app: false })).status).toBe(400);
  });
});
