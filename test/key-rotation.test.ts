import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { SecretBox } from '../src/crypto.js';
import { pageToken, readPageToken } from '../src/pages.js';
import { resealAll } from '../src/secret-key.js';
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
