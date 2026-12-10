import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { backup, keyFingerprint, restore, verifyBackup } from '../src/backup.js';
import { createOrganization } from '../src/admin.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';

/** A copy of an installation on the embedded database, checked, and put back only with its key. */

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'statzy-backup-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const key = randomBytes(32).toString('base64');
const configFor = (dataDir: string, secret = key) => loadConfig({ SECRET_KEY: secret, DATA_DIR: dataDir });

describe('a backup of an installation on the embedded database', () => {
  it('copies the database, the imported files and the installed plugins, and says what key it needs', async () => {
    const data = temp();
    const db = await openDb({ dataDir: data });
    await createOrganization(db, { name: 'Acme', slug: 'acme' });
    await db.close();
    mkdirSync(join(data, 'files'), { recursive: true });
    writeFileSync(join(data, 'files', 'team.duckdb'), 'imported rows');
    mkdirSync(join(data, 'plugins', 'gauge'), { recursive: true });
    writeFileSync(join(data, 'plugins', 'gauge', 'plugin.json'), '{}');

    const out = join(temp(), 'copy');
    const manifest = await backup(configFor(data), out);
    expect(manifest).toMatchObject({ database: 'pglite', key_fingerprint: keyFingerprint(Buffer.from(key, 'base64')) });
    const names = manifest.files.map((f) => f.name);
    expect(names).toContain('files/team.duckdb');
    expect(names).toContain('plugins/gauge/plugin.json');
    expect(names.some((n) => n.startsWith('database/'))).toBe(true);
    expect(verifyBackup(out).problems).toEqual([]);
    // Never into a folder that holds something.
    await expect(backup(configFor(data), out)).rejects.toThrow(/not empty/);

    // A changed file is found.
    writeFileSync(join(out, 'files', 'team.duckdb'), 'tampered');
    expect(verifyBackup(out).problems).toEqual(['changed: files/team.duckdb']);
    writeFileSync(join(out, 'files', 'team.duckdb'), 'imported rows');

    // Put back in a new installation with the same key: the organization is there.
    const fresh = temp();
    await restore(configFor(fresh), out);
    const restored = await openDb({ dataDir: fresh });
    expect((await restored.query<{ slug: string }>('SELECT slug FROM organizations')).map((r) => r.slug)).toEqual(['acme']);
    await restored.close();
    expect(existsSync(join(fresh, 'files', 'team.duckdb'))).toBe(true);

    // Not over an installation that has data, unless forced; then the old one is kept aside.
    await expect(restore(configFor(fresh), out)).rejects.toThrow(/--force/);
    await restore(configFor(fresh), out, { force: true });
    expect(readdirSync(fresh).some((n) => n.startsWith('pg.before-restore-'))).toBe(true);
  });

  it('is not put back with another key', async () => {
    const data = temp();
    const db = await openDb({ dataDir: data });
    await db.close();
    const out = join(temp(), 'copy');
    await backup(configFor(data), out);
    await expect(restore(configFor(temp(), randomBytes(32).toString('base64')), out)).rejects.toThrow(/another encryption key/);
    // The previous key, while it is still accepted, opens it.
    const other = randomBytes(32).toString('base64');
    const cfg = loadConfig({ SECRET_KEY: other, SECRET_KEY_PREVIOUS: key, DATA_DIR: temp() });
    await expect(restore(cfg, out)).resolves.toMatchObject({ database: 'pglite' });
  });
});

describe('a backup of an installation on PostgreSQL', () => {
  it('uses pg_dump, and says the command to run when it is not installed', async () => {
    const out = join(temp(), 'copy');
    const cfg = loadConfig({ SECRET_KEY: key, DATA_DIR: temp(), DATABASE_URL: 'postgres://platform:secret@127.0.0.1:9/platform' });
    // Whether or not pg_dump is here, nothing answers at that address: it fails, saying what to do.
    await expect(backup(cfg, out)).rejects.toThrow(/pg_dump/);
  });
});
