import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OPTIONS, parseCommandLine, run } from '../src/cli.js';
import type { Runtime } from '../src/runtime.js';
import { buildWorld, type World } from './helpers.js';

/** The command line: each command takes its own options, and what it changes is in the activity log, by the command line. */

let world: World;
let rt: Runtime;
const out: string[] = [];
beforeAll(async () => {
  world = await buildWorld();
  const s = world.services;
  rt = { db: s.db, box: s.pool.box, pool: s.pool, plugins: s.plugins, serverPlugins: s.serverPlugins, config: { publicUrl: 'https://bi.example.com', pluginsDir: 'plugins' } } as unknown as Runtime;
  vi.spyOn(console, 'log').mockImplementation((l: string) => void out.push(l));
});
afterAll(async () => {
  vi.restoreAllMocks();
  await world?.db.close();
});

const entries = async (action: string) =>
  world.db.query<{ org: string; team: string | null; actor_id: string | null; target: string; details: Record<string, unknown> }>(
    `SELECT o.slug AS org, t.slug AS team, a.actor_id, a.target, a.details FROM audit_log a JOIN organizations o ON o.id = a.organization_id
       LEFT JOIN teams t ON t.id = a.team_id WHERE a.action = $1 ORDER BY o.slug`,
    [action],
  );

describe('the command line', () => {
  it("refuses an option its command does not take, instead of ignoring it", () => {
    expect(() => parseCommandLine(['token', 'create', '--team', 'demo/spain', '--email', 'ana@demo.com', '--role', 'lead'])).toThrow(
      '--role does not go with token create. It takes --team, --email, --name.',
    );
    expect(() => parseCommandLine(['show', '--force'])).toThrow('--force does not go with show. It takes no options.');
    expect(parseCommandLine(['backup', 'verify', 'copies/monday'])).toEqual({ command: 'backup', action: 'verify', target: 'copies/monday', flags: {} });
    expect(parseCommandLine(['restore', '--from', 'copies/monday', '--force']).flags).toEqual({ from: 'copies/monday', force: true });
    // An option no command takes is refused by the parser itself.
    expect(() => parseCommandLine(['show', '--everything'])).toThrow(/Unknown option/);
    // Every command run() knows says its options.
    for (const key of ['member set', 'token revoke', 'connection limits', 'plugin enable', 'secret-key reseal']) expect(OPTIONS[key]).toBeDefined();
  });

  it('records what it changes in the activity log of the organizations concerned, as the command line', async () => {
    await run(rt, 'member', 'set', { team: 'demo/spain', email: 'luis@demo.com', role: 'editor' });
    expect(await entries('member.role')).toEqual([{ org: 'demo', team: 'spain', actor_id: null, target: 'luis@demo.com', details: { role: 'editor', via: 'cli' } }]);

    // An installation admin acts in every organization: each one is told.
    await run(rt, 'org', 'create', { name: 'Other Co', id: 'other' });
    await run(rt, 'admin', 'grant', { email: 'eva@demo.com' });
    expect((await entries('installation_admin.grant')).map((e) => [e.org, e.target, e.details])).toEqual([
      ['demo', 'eva@demo.com', { via: 'cli' }],
      ['other', 'eva@demo.com', { via: 'cli' }],
    ]);

    // A reset link: the person's organizations; the link itself is printed, never recorded.
    await run(rt, 'user', 'reset-link', { email: 'luis@demo.com' });
    expect(out.join('\n')).toMatch(/https:\/\/bi\.example\.com\/reset\//);
    const reset = await entries('person.reset_link');
    expect(reset.map((e) => e.org)).toEqual(['demo']);
    expect(JSON.stringify(reset)).not.toMatch(/reset\//);

    // A token: made and revoked, by its prefix, never the token.
    await run(rt, 'token', 'create', { team: 'demo/spain', email: 'luis@demo.com', name: 'script' });
    const [made] = await entries('token.create');
    expect(made).toMatchObject({ org: 'demo', team: 'spain', details: { email: 'luis@demo.com', via: 'cli' } });
    await run(rt, 'token', 'revoke', { prefix: made!.target });
    expect(await entries('token.revoke')).toMatchObject([{ team: 'spain', target: made!.target, details: { email: 'luis@demo.com', via: 'cli' } }]);
    const token = out.find((l) => /^\s+pt_/.test(l))?.trim() ?? '';
    expect(token.length).toBeGreaterThan(made!.target.length);
    expect(JSON.stringify(await world.db.query('SELECT details, target FROM audit_log'))).not.toContain(token);
  });

  it('says so when the command is unknown', async () => {
    await expect(run(rt, 'member', 'promote', {})).rejects.toThrow(/Unknown command: member promote/);
  });
});
