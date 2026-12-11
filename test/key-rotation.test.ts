import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { SecretBox } from '../src/crypto.js';
import { pageToken, readPageToken } from '../src/pages.js';
import { resealAll, SEALED } from '../src/secret-key.js';
import { base32, checkCode } from '../src/two-factor.js';
import { buildWorld, type World } from './helpers.js';

/**
 * Replacing the installation's key: the old one, in SECRET_KEY_PREVIOUS, still
 * opens what it sealed and passes what it signed; `secret-key reseal` seals
 * everything again with the new one, after which the old one can go.
 */

const oldKey = randomBytes(32);
const newKey = randomBytes(32);
const before = new SecretBox(oldKey);
const during = new SecretBox(newKey, [oldKey]);
const after = new SecretBox(newKey);

let world: World;
beforeAll(async () => {
  world = await buildWorld();
});
afterAll(async () => {
  await world?.db.close();
});

describe('a key being replaced', () => {
  it('still opens what it sealed and passes what it signed; new secrets use the new key', () => {
    const sealed = before.seal('a database password');
    expect(during.open(sealed)).toBe('a database password');
    expect(() => after.open(sealed)).toThrow();
    expect(after.open(during.seal('new'))).toBe('new');
    expect(during.rotating).toBe(true);
    expect(after.rotating).toBe(false);
    expect(during.macs('x', 'text')).toEqual([after.mac('x', 'text'), before.mac('x', 'text')]);
  });

  it('keeps addresses of pages made outside the platform working while it is accepted', () => {
    const token = pageToken(before, { bundle: '00000000-0000-0000-0000-000000000001' });
    expect(readPageToken(during, token)?.bundle).toBe('00000000-0000-0000-0000-000000000001');
    expect(readPageToken(after, token)).toBeNull();
  });

  it('keeps recovery codes made with it working while it is accepted', async () => {
    const [ana] = await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'ana@demo.com'");
    await world.db.query('UPDATE users SET totp_secret = $2, totp_enabled_at = now() WHERE id = $1', [ana!.id, during.seal(base32(randomBytes(20)))]);
    await world.db.query('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2), ($1, $3)', [
      ana!.id,
      `k1:${before.mac('recovery-code', 'aaaa-bbbb')}`,
      `k1:${before.mac('recovery-code', 'cccc-dddd')}`,
    ]);
    expect(await checkCode(world.db, during, ana!.id, 'aaaa-bbbb')).toBe(true);
    expect(await checkCode(world.db, after, ana!.id, 'cccc-dddd')).toBe(false);
    await world.db.query('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL WHERE id = $1', [ana!.id]);
    await world.db.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [ana!.id]);
  });
});

describe('sealing again with the new key', () => {
  it('seals every kept secret again, after which the old key is not needed', async () => {
    // The world's two connections and a two-step secret, sealed with the old key.
    await world.db.query('UPDATE connections SET secret = $1', [before.seal('connection password')]);
    const [luis] = await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'luis@demo.com'");
    await world.db.query('UPDATE users SET totp_secret = $2 WHERE id = $1', [luis!.id, before.seal('TOTPSECRET')]);
    // One sealed with a key nobody gave the platform.
    const [eva] = await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'eva@demo.com'");
    const lost = new SecretBox(randomBytes(32)).seal('lost');
    await world.db.query('UPDATE users SET totp_secret = $2 WHERE id = $1', [eva!.id, lost]);

    const report = await resealAll(world.db, during);
    expect(report.sealed).toEqual({ 'connections.secret': 2, 'users.totp_secret': 1 });
    expect(report.unreadable).toEqual({ 'users.totp_secret': 1 });

    for (const r of await world.db.query<{ secret: string }>('SELECT secret FROM connections')) expect(after.open(r.secret)).toBe('connection password');
    const [l] = await world.db.query<{ totp_secret: string }>('SELECT totp_secret FROM users WHERE id = $1', [luis!.id]);
    expect(after.open(l!.totp_secret)).toBe('TOTPSECRET');
    // What no key opens is left as it was.
    const [e] = await world.db.query<{ totp_secret: string }>('SELECT totp_secret FROM users WHERE id = $1', [eva!.id]);
    expect(e!.totp_secret).toBe(lost);
    await world.db.query('UPDATE users SET totp_secret = NULL WHERE id IN ($1, $2)', [luis!.id, eva!.id]);
  });

  it("seals a team's channels and an organization's activity-log receiver again", async () => {
    const [team] = await world.db.query<{ id: string; organization_id: string }>('SELECT id, organization_id FROM teams LIMIT 1');
    const channel = JSON.stringify({ url: 'https://hooks.example.com/abc', key: 'signing key' });
    const sink = JSON.stringify({ url: 'https://logs.example.com/in', key: 'sink key' });
    await world.db.query("INSERT INTO team_channels (id, team_id, name, kind, host, secret) VALUES ($1, $2, 'Alerts', 'webhook', 'hooks.example.com', $3)", [
      randomUUID(),
      team!.id,
      before.seal(channel),
    ]);
    await world.db.query("INSERT INTO organization_audit_sinks (organization_id, host, secret) VALUES ($1, 'logs.example.com', $2)", [team!.organization_id, before.seal(sink)]);

    const report = await resealAll(world.db, during);
    expect(report.sealed).toMatchObject({ 'team_channels.secret': 1, 'organization_audit_sinks.secret': 1 });
    const [c] = await world.db.query<{ secret: string }>('SELECT secret FROM team_channels WHERE team_id = $1', [team!.id]);
    expect(after.open(c!.secret)).toBe(channel);
    const [s] = await world.db.query<{ secret: string }>('SELECT secret FROM organization_audit_sinks WHERE organization_id = $1', [team!.organization_id]);
    expect(after.open(s!.secret)).toBe(sink);
    await world.db.query('DELETE FROM team_channels WHERE team_id = $1', [team!.id]);
    await world.db.query('DELETE FROM organization_audit_sinks WHERE organization_id = $1', [team!.organization_id]);
  });

  it('knows every file that seals a secret, so a new sealed column is not left out', () => {
    // A file here seals into the columns of SEALED (src/secret-key.ts). Code that seals somewhere new fails
    // this test: add its column to SEALED, then the file (or its new count) here.
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const src = resolve(import.meta.dirname, '../src');
    const seals: Record<string, number> = {};
    for (const file of files(src)) {
      const n = (readFileSync(file, 'utf8').match(/\.seal\(/g) ?? []).length;
      const name = file.slice(src.length + 1).replaceAll('\\', '/');
      if (n && name !== 'crypto.ts' && name !== 'secret-key.ts') seals[name] = n;
    }
    expect(seals).toEqual({
      'admin.ts': 2, // connections.secret
      'agents/relay.ts': 2, // agent_jobs.job, agent_jobs.answer
      'ai/registry.ts': 5, // ai_providers.api_key_sealed
      'apps/accounts.ts': 3, // apps.oauth_client, app_accounts.tokens, app_sign_ins.verifier
      'apps/apps.ts': 2, // apps.secret
      'audit-sink.ts': 1, // organization_audit_sinks.secret
      'channels.ts': 2, // team_channels.secret (made, changed)
      'connection-access.ts': 1, // connection_access.secret
      'file-sources.ts': 1, // file_tables.source_url
      'imports.ts': 1, // connections.secret (the files connection)
      'shares.ts': 1, // share_links.embed_secret
      'sso.ts': 1, // organization_sso.client_secret
      'two-factor.ts': 2, // users.totp_secret, sign_in_tickets.pending_secret
    });
    expect(SEALED.map((s) => `${s.table}.${s.column}`)).toEqual(expect.arrayContaining(['team_channels.secret', 'organization_audit_sinks.secret', 'file_tables.source_url']));
  });
});

describe('SECRET_KEY_PREVIOUS', () => {
  it('takes one key or several, and refuses one that is not 32 bytes', () => {
    const key = (b: Buffer) => b.toString('base64');
    const config = loadConfig({ SECRET_KEY: key(newKey), SECRET_KEY_PREVIOUS: `${key(oldKey)}, ${key(randomBytes(32))}` });
    expect(config.previousSecretKeys).toHaveLength(2);
    expect(config.previousSecretKeys[0]!.equals(oldKey)).toBe(true);
    expect(loadConfig({ SECRET_KEY: key(newKey) }).previousSecretKeys).toEqual([]);
    expect(() => loadConfig({ SECRET_KEY: key(newKey), SECRET_KEY_PREVIOUS: 'c2hvcnQ=' })).toThrow(/SECRET_KEY_PREVIOUS \(key 1\) must be a 32-byte key/);
  });
});
