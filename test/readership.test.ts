import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { addOrganizationAdmin } from '../src/access.js';
import { createToken, createUser, setMember, setPassword } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { readership } from '../src/readership.js';
import { sweepRetention } from '../src/retention.js';
import { openSession } from '../src/sessions.js';
import { countShareUse, createShareLink } from '../src/shares.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Who reads what (FEAT-11): a visit counted once in half an hour per reader and day, from the app and from share
 * links; a team's leads see each dashboard's opens and readers, what nobody opens, the datasets no dashboard reads
 * and the members who no longer sign in; names only when the organization shows them.
 *
 * Team demo/spain: Ana (lead), Luis (viewer), Marta (editor, owns "sales").
 */

let world: World;
let app: Hono;
const who: Record<string, Principal> = {};
const lead = new TestClient(() => app);
const viewer = new TestClient(() => app);
let team: { id: string; organizationId: string };
let salesId = '';

beforeAll(async () => {
  world = await buildWorld();
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  await createUser(world.db, { email: 'marta@demo.com', name: 'Marta' });
  await setPassword(world.db, { email: 'marta@demo.com', password: PASSWORD });
  await setMember(world.db, { team: 'demo/spain', email: 'marta@demo.com', role: 'editor' });
  for (const [key, email] of [
    ['ana', 'ana@demo.com'],
    ['luis', 'luis@demo.com'],
    ['marta', 'marta@demo.com'],
  ] as const) {
    who[key] = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email })).token))!;
  }
  team = { id: who['ana']!.teamId, organizationId: who['ana']!.organizationId };
  await new Workspace(world.services, who['ana']!).saveDataset(DATASET);
  // A dataset nothing reads.
  await new Workspace(world.services, who['ana']!).saveDataset({ ...DATASET, name: 'leftover', description: 'An old one.' });
  const boards = new Dashboards(world.services, who['marta']!);
  const saved = await boards.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
  await boards.publish('sales', 'team', saved.version);
  await boards.save({ name: 'idea', doc: { ...sampleDashboard(), title: 'An idea' }, source: 'web' });
  salesId = (await world.db.query<{ id: string }>("SELECT id FROM dashboards WHERE slug = 'sales'"))[0]!.id;
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await lead.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await lead.req('POST', '/api/me/team', { team: 'demo/spain' });
  await viewer.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
  await viewer.req('POST', '/api/me/team', { team: 'demo/spain' });
});

afterAll(async () => {
  await world?.db.close();
});

describe('who reads what', () => {
  it('counts a member’s visit once in half an hour, and each visit through a share link', async () => {
    await new Dashboards(world.services, who['luis']!).opened('sales');
    await new Dashboards(world.services, who['luis']!).opened('sales');
    await new Dashboards(world.services, who['marta']!).opened('sales');
    await world.db.query("UPDATE organizations SET share_links = true WHERE id = $1", [team.organizationId]);
    const link = await createShareLink(world.db, who['marta']!, salesId, { expiresDays: 7 });
    const id = (await world.db.query<{ id: string }>('SELECT id FROM share_links WHERE prefix = $1', [link.prefix]))[0]!.id;
    await countShareUse(world.db, id);
    await countShareUse(world.db, id);

    const usage = await readership(world.db, team, 30);
    const sales = usage.dashboards.find((d) => d.name === 'sales')!;
    expect(sales).toMatchObject({ title: 'Sales', owner: 'Marta', published: true, opens: 2, readers: 2, link_opens: 2, deliveries: 0 });
    expect(sales.last_opened_at).not.toBeNull();
    expect(usage.dashboards.find((d) => d.name === 'idea')).toMatchObject({ published: false, opens: 0, readers: 0, last_opened_at: null });
    // Counts only, until the organization shows names.
    expect(usage.names).toBe(false);
    expect(sales.reader_names).toBeUndefined();
    await world.db.query('UPDATE organizations SET usage_names = true WHERE id = $1', [team.organizationId]);
    expect((await readership(world.db, team, 30)).dashboards.find((d) => d.name === 'sales')!.reader_names).toEqual(['Luis', 'Marta']);
    await world.db.query('UPDATE organizations SET usage_names = false WHERE id = $1', [team.organizationId]);
  });

  it('lists the datasets no dashboard reads and the members no longer active', async () => {
    // The tokens these tests use were used when they were read: as if nobody had.
    await world.db.query('UPDATE api_tokens SET last_used_at = NULL WHERE team_id = $1', [team.id]);
    await openSession(world.db, who['luis']!.userId);
    const usage = await readership(world.db, team, 30);
    expect(usage.unread_datasets).toEqual([{ name: 'leftover', description: 'An old one.' }]);
    const absent = usage.absent_members.map((m) => m.email);
    expect(absent).not.toContain('luis@demo.com');
    expect(absent).toContain('marta@demo.com');
    // Someone who works only with a personal token (Claude over MCP) is active too.
    await world.db.query("UPDATE api_tokens SET last_used_at = now() WHERE user_id = $1 AND team_id = $2", [who['marta']!.userId, team.id]);
    const after = (await readership(world.db, team, 30)).absent_members.map((m) => m.email);
    expect(after).not.toContain('marta@demo.com');
  });

  it('is shown to the team’s leads; a dashboard’s own counts to those who may change it', async () => {
    const res = await lead.req('GET', '/api/admin/teams/demo/spain/usage?days=90');
    expect(res.status).toBe(200);
    expect((res.json as { days: number }).days).toBe(90);
    expect((await viewer.req('GET', '/api/admin/teams/demo/spain/usage')).status).toBe(404);
    expect((await viewer.req('GET', '/api/dashboards/sales/usage')).status).toBe(403);
    const marta = new TestClient(() => app);
    await marta.req('POST', '/api/auth/login', { email: 'marta@demo.com', password: PASSWORD });
    await marta.req('POST', '/api/me/team', { team: 'demo/spain' });
    const own = await marta.req('GET', '/api/dashboards/sales/usage');
    expect(own.status).toBe(200);
    expect(own.json).toMatchObject({ days: 30, readers: 2 });
  });

  it('lets an organization admin show readers’ names, written to the activity log', async () => {
    const res = await lead.req('PUT', '/api/admin/orgs/demo/usage-names', { on: true });
    expect(res.status).toBe(200);
    expect((await lead.req('GET', '/api/admin/orgs/demo')).json).toMatchObject({ usage_names: true });
    const logged = await world.db.query<{ action: string }>("SELECT action FROM audit_log WHERE action = 'org.usage_names'");
    expect(logged).toHaveLength(1);
    await lead.req('PUT', '/api/admin/orgs/demo/usage-names', { on: false });
  });

  it('goes with the activity log’s retention', async () => {
    await world.db.query(`INSERT INTO dashboard_opens (dashboard_id, day, reader, opens) VALUES ($1, current_date - 40, 'link:old', 3)`, [salesId]);
    await world.db.query('UPDATE organizations SET keep_activity_days = 30 WHERE id = $1', [team.organizationId]);
    const swept = await sweepRetention(world.db);
    expect(swept.dashboard_opens).toBe(1);
    expect(await world.db.query("SELECT 1 FROM dashboard_opens WHERE reader = 'link:old'")).toHaveLength(0);
    // This month's visits stay.
    expect((await readership(world.db, team, 30)).dashboards.find((d) => d.name === 'sales')!.opens).toBe(2);
  });
  it('archives from another team’s usage in that team, not the one the lead has open', async () => {
    // Colombia has its own "sales", Eva's; Ana, an organization admin, has Spain open.
    const eva = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/colombia', email: 'eva@demo.com' })).token))!;
    await new Workspace(world.services, eva).saveDataset(DATASET);
    const theirs = new Dashboards(world.services, eva);
    const saved = await theirs.save({ name: 'sales', doc: sampleDashboard(), source: 'web' });
    await theirs.publish('sales', 'team', saved.version);
    await theirs.save({ name: 'notes', doc: { ...sampleDashboard(), title: 'Notes' }, source: 'web' });
    const archived = async () =>
      (await world.db.query<{ team: string }>("SELECT t.slug AS team FROM dashboards d JOIN teams t ON t.id = d.team_id WHERE d.archived_at IS NOT NULL ORDER BY t.slug")).map((r) => r.team);

    const res = await lead.req('POST', '/api/admin/teams/demo/colombia/dashboards/sales/archive', {});
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ name: 'sales' });
    expect(await archived()).toEqual(['colombia']);
    const logged = await world.db.query<{ team_id: string; target: string }>("SELECT team_id, target FROM audit_log WHERE action = 'dashboard.archive'");
    expect(logged).toEqual([{ team_id: eva.teamId, target: 'sales' }]);

    // As a lead of the team would: not someone's private draft, and nothing for a member who does not run it.
    expect((await lead.req('POST', '/api/admin/teams/demo/colombia/dashboards/notes/archive', {})).status).toBe(404);
    expect((await viewer.req('POST', '/api/admin/teams/demo/spain/dashboards/sales/archive', {})).status).toBe(404);
    expect(await archived()).toEqual(['colombia']);
  });
});
