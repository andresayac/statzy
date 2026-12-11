import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionHealth, createConnection, deleteConnection, findTeam, renameTeam, setMember, updateConnection } from '../src/admin.js';
import { setInstallationAdmin } from '../src/access.js';
import { authenticate } from '../src/auth.js';
import { buildWorld, type World } from './helpers.js';

let world: World;

beforeAll(async () => {
  world = await buildWorld();
});

afterAll(async () => {
  await world?.db.close();
});

describe('renameTeam', () => {
  it('changes the id and name and keeps members, tokens and connections', async () => {
    const before = await findTeam(world.db, 'demo/colombia');
    const renamed = await renameTeam(world.db, { team: 'demo/colombia', slug: 'colombia-ops', name: 'Colombia Ops' });
    expect(renamed.ref).toBe('demo/colombia-ops');
    await expect(findTeam(world.db, 'demo/colombia')).rejects.toThrow(/does not exist/);
    const after = await findTeam(world.db, 'demo/colombia-ops');
    expect(after.id).toBe(before.id);
    const principal = await authenticate(world.db, world.tokens.evaColombia);
    expect(principal).toMatchObject({ teamId: before.id, teamSlug: 'colombia-ops', teamName: 'Colombia Ops', role: 'editor' });
  });

  it('keeps the name when only the id changes, and refuses taken or invalid ids', async () => {
    const renamed = await renameTeam(world.db, { team: 'demo/colombia-ops', slug: 'colombia' });
    expect(renamed).toMatchObject({ ref: 'demo/colombia', name: 'Colombia Ops' });
    await expect(renameTeam(world.db, { team: 'demo/colombia', slug: 'spain' })).rejects.toThrow(/already exists/);
    await expect(renameTeam(world.db, { team: 'demo/colombia', slug: 'Not Valid' })).rejects.toThrow(/Invalid id/);
    await expect(renameTeam(world.db, { team: 'demo/colombia', name: '  ' })).rejects.toThrow(/needs a name/);
  });
});

describe('a connection’s limits', () => {
  it('are checked whoever sets them: a time limit, rows and queries at once within their ranges', async () => {
    const box = world.services.pool.box;
    const base = { team: 'demo/spain', kind: 'clickhouse', url: 'http://127.0.0.1:8123', username: 'reader', password: 'x', databases: ['sales_es'] };
    for (const over of [{ timeoutMs: 3_600_000 }, { timeoutMs: 1.5 }, { maxRows: 0 }, { maxRows: 50_000_000 }, { maxConcurrent: 1_000 }]) {
      await expect(createConnection(world.db, box, { ...base, name: 'limited', ...over }), JSON.stringify(over)).rejects.toMatchObject({ code: 'number.range' });
    }
    expect(await world.db.query("SELECT 1 FROM connections WHERE name = 'limited'")).toHaveLength(0);
    await expect(updateConnection(world.db, box, { team: 'demo/spain', name: 'replica', timeoutMs: 0 })).rejects.toMatchObject({ code: 'number.range', params: { p2: 1, p3: 600 } });
    await updateConnection(world.db, box, { team: 'demo/spain', name: 'replica', timeoutMs: 600_000, maxRows: 1_000_000, maxConcurrent: 32 });
    const [row] = await world.db.query<{ settings: { timeoutMs: number } }>("SELECT settings FROM connections WHERE name = 'replica' AND team_id = (SELECT id FROM teams WHERE slug = 'spain')");
    expect(row!.settings.timeoutMs).toBe(600_000);
  });
});

describe('a connection nobody has used', () => {
  it('is said to be unused, not failing or fine', async () => {
    const box = world.services.pool.box;
    await createConnection(world.db, box, { team: 'demo/spain', name: 'fresh', kind: 'clickhouse', url: 'http://127.0.0.1:8123', username: 'reader', password: 'x', databases: ['sales_es'] });
    const [conn] = await world.db.query<{ id: string }>("SELECT id FROM connections WHERE name = 'fresh'");
    expect(await connectionHealth(world.db, conn!.id)).toMatchObject({ status: 'unused', queries_24h: 0, errors_24h: 0 });
    await deleteConnection(world.db, { team: 'demo/spain', name: 'fresh' });
  });
});

describe('a team’s last lead', () => {
  it('stays when two leads step down at the same moment: one of them is refused', async () => {
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'lead' });
    const both = await Promise.allSettled([
      setMember(world.db, { team: 'demo/spain', email: 'ana@demo.com', role: 'editor' }),
      setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'editor' }),
    ]);
    expect(both.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(['team.last_lead']);
    const leads = await world.db.query("SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id WHERE t.slug = 'spain' AND m.role = 'lead'");
    expect(leads).toHaveLength(1);
    await setMember(world.db, { team: 'demo/spain', email: 'ana@demo.com', role: 'lead' });
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'viewer' });
  });
});

describe('the installation’s admins', () => {
  it('keep at least one: the last cannot be taken off, someone else made admin first lets them go', async () => {
    const before = (await world.db.query<{ email: string }>('SELECT email FROM users WHERE is_admin')).map((r) => r.email);
    await setInstallationAdmin(world.db, { email: 'ana@demo.com', admin: true });
    for (const email of before.filter((e) => e !== 'ana@demo.com')) await setInstallationAdmin(world.db, { email, admin: false });
    await expect(setInstallationAdmin(world.db, { email: 'ana@demo.com', admin: false })).rejects.toMatchObject({ code: 'admin.last' });
    await setInstallationAdmin(world.db, { email: 'luis@demo.com', admin: true });
    await setInstallationAdmin(world.db, { email: 'ana@demo.com', admin: false });
    expect((await world.db.query<{ email: string }>('SELECT email FROM users WHERE is_admin')).map((r) => r.email)).toEqual(['luis@demo.com']);
    // As it was.
    for (const email of before) await setInstallationAdmin(world.db, { email, admin: true });
    if (before.length && !before.includes('luis@demo.com')) await setInstallationAdmin(world.db, { email: 'luis@demo.com', admin: false });
  });
});
