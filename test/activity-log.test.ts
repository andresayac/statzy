import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';

/*
 * The activity log, past its first page (PLAT-13): read by kind of action, person and days; taken out as a CSV file
 * (recorded too); and sent as it grows to an organization's own receiver, signed, in id order, losing nothing when
 * the receiver is down: what it has not taken stays past the retention until it does.
 */

const posted: { url: string; headers: Headers; body: string }[] = [];
let answer = 200;
vi.mock('../src/outbound.js', async (original) => ({
  ...(await original<typeof import('../src/outbound.js')>()),
  outboundFetch: vi.fn(async (url: string, init: RequestInit) => {
    posted.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    // 0: the receiver cannot be reached.
    if (answer === 0) throw new TypeError('fetch failed');
    return new Response('', { status: answer });
  }),
}));

const { createApp } = await import('../src/app.js');
const { authenticate } = await import('../src/auth.js');
const { createToken } = await import('../src/admin.js');
const { addOrganizationAdmin } = await import('../src/access.js');
const { audit, listAudit } = await import('../src/audit.js');
const { sendAuditSinks, setAuditSink, SINK_BATCH } = await import('../src/audit-sink.js');
const { createOrganization } = await import('../src/admin.js');
const { sweepRetention } = await import('../src/retention.js');
const { buildWorld, PASSWORD } = await import('./helpers.js');
const { TestClient } = await import('./support/http.js');
const { TEST_DATABASE } = await import('./support/pg.js');

let world: Awaited<ReturnType<typeof buildWorld>>;
let app: Hono;
const admin = new TestClient(() => app);
let org = '';
let team = '';
let ana = '';
let luis = '';

beforeAll(async () => {
  world = await buildWorld();
  await addOrganizationAdmin(world.db, { organization: 'demo', email: 'ana@demo.com' });
  const who = (await authenticate(world.db, (await createToken(world.db, { team: 'demo/spain', email: 'ana@demo.com' })).token))!;
  org = who.organizationId;
  team = who.teamId;
  ana = who.userId;
  luis = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'luis@demo.com'"))[0]!.id;
  // A history: people changed, a dashboard published, an old sign-in.
  await audit(world.db, { organizationId: org, teamId: team, actorId: ana, action: 'member.add', target: 'marta@demo.com' });
  await audit(world.db, { organizationId: org, teamId: team, actorId: ana, action: 'member.role', target: 'luis@demo.com' });
  await audit(world.db, { organizationId: org, teamId: team, actorId: luis, action: 'dashboard.publish', target: 'sales' });
  await audit(world.db, { organizationId: org, actorId: luis, action: 'auth.sign_in', target: 'luis@demo.com' });
  await world.db.query("UPDATE audit_log SET created_at = '2026-01-15T10:00:00Z' WHERE action = 'auth.sign_in'");
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  await admin.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
  await admin.req('POST', '/api/me/team', { team: 'demo/spain' });
});

afterAll(async () => {
  await world?.db.close();
});

const actions = (entries: { action: string }[]) => entries.map((e) => e.action).sort();

describe('the activity log', () => {
  it('is read by kinds of action, person and days', async () => {
    const base = { organizationId: org };
    expect(actions((await listAudit(world.db, { ...base, action: 'member.' })).entries)).toEqual(['member.add', 'member.role']);
    expect(actions((await listAudit(world.db, { ...base, action: 'member.add, dashboard.' })).entries)).toEqual(['dashboard.publish', 'member.add']);
    expect(actions((await listAudit(world.db, { ...base, actor: 'luis@demo.com' })).entries)).toEqual(['auth.sign_in', 'dashboard.publish']);
    expect(actions((await listAudit(world.db, { ...base, from: '2026-01-01', to: '2026-01-31' })).entries)).toEqual(['auth.sign_in']);
    expect(actions((await listAudit(world.db, { ...base, teamId: team, actor: 'luis@demo.com' })).entries)).toEqual(['dashboard.publish']);
    // The page asks the same through its address; a malformed day is left out.
    const res = await admin.req('GET', '/api/admin/orgs/demo/audit?action=member.&from=yesterday');
    expect(actions(res.json.entries)).toEqual(['member.add', 'member.role']);
    // A day that does not exist too, instead of a failure.
    const impossible = await admin.req('GET', '/api/admin/orgs/demo/audit?action=member.&from=2026-02-30&to=2026-13-01');
    expect([impossible.status, actions(impossible.json.entries)]).toEqual([200, ['member.add', 'member.role']]);
    // Days are UTC days, whatever the database's time zone: the sign-in at 10:00 UTC on 15 January is on the 15th.
    await world.db.query("SET TIME ZONE 'Pacific/Kiritimati'");
    try {
      expect(actions((await listAudit(world.db, { ...base, from: '2026-01-16', to: '2026-01-16' })).entries)).toEqual([]);
      expect(actions((await listAudit(world.db, { ...base, from: '2026-01-15', to: '2026-01-15' })).entries)).toEqual(['auth.sign_in']);
    } finally {
      await world.db.query('SET TIME ZONE DEFAULT');
    }
  });

  it('is taken out as a CSV file, oldest first, and the taking is recorded', async () => {
    const res = await admin.req('GET', '/api/admin/orgs/demo/audit.csv?action=member.');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="activity-demo-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(res.headers.get('x-more')).toBeNull();
    const lines = res.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('id,at,action,target,person,email,team,details');
    expect(lines.slice(1).map((l) => l.split(',')[2])).toEqual(['member.add', 'member.role']);
    expect(lines[1]).toContain('Ana,ana@demo.com,demo/spain');
    const recorded = await listAudit(world.db, { organizationId: org, action: 'audit.export' });
    expect(recorded.entries[0]).toMatchObject({ details: { action: 'member.' } });
    // A team's leads take theirs.
    expect((await admin.req('GET', '/api/admin/teams/demo/spain/audit.csv')).status).toBe(200);
  });

  it('is sent to the organization’s receiver as it grows, signed, a batch at a time, losing nothing while it is down', async () => {
    const set = await admin.req('PUT', '/api/admin/orgs/demo/audit-sink', { url: 'https://logs.example.com/in?token=secret' });
    expect(set.status).toBe(200);
    const key = set.json.signing_key as string;
    expect(set.json.host).toBe('logs.example.com');
    // The log keeps the host, never the address's secret or the key.
    const setting = (await listAudit(world.db, { organizationId: org, action: 'org.audit_sink' })).entries[0]!;
    expect(JSON.stringify(setting)).not.toContain('secret');
    expect(JSON.stringify(setting)).not.toContain(key);

    const waiting = (await admin.req('GET', '/api/admin/orgs/demo/audit-sink')).json.sink.waiting as number;
    expect(waiting).toBeGreaterThan(4);

    // Down: nothing moves.
    answer = 503;
    expect(await sendAuditSinks(world.services)).toBe(0);
    expect((await admin.req('GET', '/api/admin/orgs/demo/audit-sink')).json.sink).toMatchObject({ waiting, last_error: 'The receiver answered 503.' });

    // Back: everything, in id order, each post signed.
    answer = 200;
    posted.length = 0;
    expect(await sendAuditSinks(world.services)).toBe(waiting);
    const post = posted[0]!;
    expect(post.url).toBe('https://logs.example.com/in?token=secret');
    expect(post.headers.get('content-type')).toBe('application/x-ndjson');
    const [t, v1] = post.headers.get('x-statzy-signature')!.split(',').map((p) => p.split('=')[1]!);
    expect(v1).toBe(createHmac('sha256', key).update(`${t}.${post.body}`).digest('hex'));
    const lines = post.body.trim().split('\n').map((l) => JSON.parse(l) as { id: number; action: string; organization: string });
    expect(lines.map((l) => l.id)).toEqual([...lines.map((l) => l.id)].sort((a, b) => a - b));
    expect(lines[0]).toMatchObject({ action: 'member.add', organization: 'demo' });
    expect((await admin.req('GET', '/api/admin/orgs/demo/audit-sink')).json.sink).toMatchObject({ waiting: 0, last_error: null });
    // Nothing new: nothing sent.
    posted.length = 0;
    expect(await sendAuditSinks(world.services)).toBe(0);
    expect(posted).toHaveLength(0);
    expect(SINK_BATCH).toBe(500);
  });

  it('keeps past the retention what the receiver has not taken yet', async () => {
    await world.db.query('UPDATE organizations SET keep_activity_days = 90 WHERE id = $1', [org]);
    // An old entry, after the receiver last took any: kept.
    await audit(world.db, { organizationId: org, actorId: ana, action: 'member.remove', target: 'old@demo.com' });
    await world.db.query("UPDATE audit_log SET created_at = now() - interval '200 days' WHERE action IN ('member.remove', 'auth.sign_in')");
    await sweepRetention(world.db);
    expect(actions((await listAudit(world.db, { organizationId: org, action: 'member.remove, auth.' })).entries)).toEqual(['member.remove']);
    // Once taken, it goes with the retention.
    answer = 200;
    await sendAuditSinks(world.services);
    await sweepRetention(world.db);
    expect((await listAudit(world.db, { organizationId: org, action: 'member.remove' })).entries).toHaveLength(0);
    // Removing the receiver leaves the log as it is.
    expect((await admin.req('DELETE', '/api/admin/orgs/demo/audit-sink')).status).toBe(200);
    expect((await admin.req('GET', '/api/admin/orgs/demo/audit-sink')).json.sink).toBeNull();
  });

  it('says why a receiver did not take the log, and one organization’s failure leaves the others’ sending', async () => {
    await createOrganization(world.db, { name: 'Other Org', slug: 'other-org' });
    const otherId = (await world.db.query<{ id: string }>("SELECT id FROM organizations WHERE slug = 'other-org'"))[0]!.id;
    await setAuditSink(world.services, org, 'https://logs.example.com/demo', ana);
    await setAuditSink(world.services, otherId, 'https://logs.example.com/other', ana);
    await audit(world.db, { organizationId: otherId, actorId: ana, action: 'org.rename', target: 'other-org' });
    const sink = async (id: string) =>
      (await world.db.query<{ last_error: string | null; sending_until: Date | null }>('SELECT last_error, sending_until FROM organization_audit_sinks WHERE organization_id = $1', [id]))[0]!;
    // Redirected, or unreachable: said, and nothing moves.
    answer = 302;
    await sendAuditSinks(world.services);
    expect((await sink(org)).last_error).toBe('The receiver answered 302.');
    answer = 0;
    await sendAuditSinks(world.services);
    expect((await sink(org)).last_error).toBe('fetch failed');
    // Demo's address can no longer be opened (its key was replaced): the other organization's log goes all the same.
    await world.db.query('UPDATE organization_audit_sinks SET secret = $2 WHERE organization_id = $1', [org, 'not-sealed']);
    answer = 200;
    posted.length = 0;
    expect(await sendAuditSinks(world.services)).toBeGreaterThan(0);
    expect(posted.map((p) => p.url)).toEqual(['https://logs.example.com/other']);
    expect((await sink(org)).last_error).toMatch(/^The log could not be sent/);
    // Neither stays claimed.
    expect([(await sink(org)).sending_until, (await sink(otherId)).sending_until]).toEqual([null, null]);
    await world.db.query('DELETE FROM organization_audit_sinks');
  });

  // Two connections at once: only a PostgreSQL server has them.
  it.skipIf(!TEST_DATABASE)('sends an entry that commits after a later one, never skipping it', async () => {
    answer = 200;
    expect((await admin.req('PUT', '/api/admin/orgs/demo/audit-sink', { url: 'https://logs.example.com/in' })).status).toBe(200);
    await sendAuditSinks(world.services);
    posted.length = 0;
    let finish = () => {};
    const open = new Promise<void>((resolve) => (finish = resolve));
    let written = () => {};
    const slowWritten = new Promise<void>((resolve) => (written = resolve));
    // The slow one takes its id first and commits last.
    const slow = world.db.transaction(async (tx) => {
      await audit(tx, { organizationId: org, actorId: ana, action: 'member.add', target: 'slow@demo.com' });
      written();
      await open;
    });
    await slowWritten;
    await audit(world.db, { organizationId: org, actorId: ana, action: 'member.add', target: 'quick@demo.com' });
    // While the slow one is being written, nothing is sent: not even the quick one past it.
    expect(await sendAuditSinks(world.services)).toBe(0);
    finish();
    await slow;
    expect(await sendAuditSinks(world.services)).toBe(2);
    const targets = posted.flatMap((p) => p.body.trim().split('\n').map((l) => (JSON.parse(l) as { target: string }).target));
    expect(targets).toEqual(['slow@demo.com', 'quick@demo.com']);
  });
});
