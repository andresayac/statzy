import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { backup, keyFingerprint, MANIFEST, pgConnection, restore, verifyBackup } from '../src/backup.js';
import { createOrganization } from '../src/admin.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { SCHEMA_VERSION } from '../src/migrations.js';
import { freshDatabase, TEST_DATABASE } from './support/pg.js';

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

    // Only the user that made it may read it.
    if (process.platform !== 'win32') {
      expect(statSync(out).mode & 0o777).toBe(0o700);
      expect(statSync(join(out, 'files', 'team.duckdb')).mode & 0o777).toBe(0o600);
      expect(statSync(join(out, MANIFEST)).mode & 0o777).toBe(0o600);
    }

    // A changed file is found.
    writeFileSync(join(out, 'files', 'team.duckdb'), 'tampered');
    expect(verifyBackup(out).problems).toEqual(['changed: files/team.duckdb']);
    writeFileSync(join(out, 'files', 'team.duckdb'), 'imported rows');

    // So is a plugin put in after it was made, and the backup is not restored with it.
    mkdirSync(join(out, 'plugins', 'added'), { recursive: true });
    writeFileSync(join(out, 'plugins', 'added', 'index.js'), 'globalThis.x = 1');
    expect(verifyBackup(out).problems).toEqual(['not in the manifest: plugins/added/index.js']);
    await expect(restore(configFor(temp()), out)).rejects.toThrow(/not in the manifest: plugins\/added\/index\.js/);
    rmSync(join(out, 'plugins', 'added'), { recursive: true });

    // A file of several pieces is hashed whole: a byte changed near its end is found too.
    const big = randomBytes(3 * 1024 * 1024 + 17);
    const bigOut = join(temp(), 'big');
    writeFileSync(join(data, 'files', 'big.duckdb'), big);
    const bigManifest = await backup(configFor(data), bigOut);
    expect(bigManifest.files.find((f) => f.name === 'files/big.duckdb')?.sha256).toBe(createHash('sha256').update(big).digest('hex'));
    big[big.length - 2] = big[big.length - 2]! ^ 1;
    writeFileSync(join(bigOut, 'files', 'big.duckdb'), big);
    expect(verifyBackup(bigOut).problems).toEqual(['changed: files/big.duckdb']);
    rmSync(join(data, 'files', 'big.duckdb'));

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
    // Embedded databases on disk, backed up three times and restored twice: slow when the whole suite shares the machine.
  }, 90_000);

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
  it.skipIf(!TEST_DATABASE)('is put back over an empty database, or over a full one with --force, which keeps the old one aside', async () => {
    // A backup folder whose dump pg_restore cannot read: what is tested is everything before it.
    const folder = temp();
    const dump = Buffer.from('not a real dump');
    writeFileSync(join(folder, 'database.dump'), dump);
    writeFileSync(
      join(folder, MANIFEST),
      JSON.stringify({
        version: 'test',
        schema: SCHEMA_VERSION,
        created_at: new Date().toISOString(),
        database: 'postgres',
        key_fingerprint: keyFingerprint(Buffer.from(key, 'base64')),
        files: [{ name: 'database.dump', bytes: dump.length, sha256: createHash('sha256').update(dump).digest('hex') }],
      }),
    );
    const target = await freshDatabase();
    try {
      const cfg = loadConfig({ SECRET_KEY: key, DATA_DIR: temp(), DATABASE_URL: target.url });
      // A migrated database (the template's copy) holds tables: not without --force.
      await expect(restore(cfg, folder)).rejects.toThrow(/not empty.*--force/);
      // With it, what was there moves to a schema of its own, and only then pg_restore runs (and fails on this dump).
      await expect(restore(cfg, folder, { force: true })).rejects.toThrow(/pg_restore/);
      const db = await openDb({ url: target.url, migrate: false });
      const schemas = await db.query<{ schema_name: string }>("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'public%' ORDER BY 1");
      expect(schemas.map((s) => s.schema_name)).toEqual([expect.stringMatching(/^public$/), expect.stringMatching(/^public_before_restore_/)]);
      const aside = schemas[1]!.schema_name;
      expect((await db.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = '${aside}' AND table_name = 'organizations'`)).length).toBe(1);
      expect(await db.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public'")).toEqual([]);
      await db.close();
      // Over the now empty database it goes straight to pg_restore: never "upgraded by a newer version".
      await expect(restore(cfg, folder)).rejects.toThrow(/pg_restore/);
    } finally {
      await target.drop();
    }
  });

  it('gives pg_dump and pg_restore the password in their environment, never on their command line', () => {
    expect(pgConnection('postgres://platform:s%40cret@db.internal:5432/platform?sslmode=require')).toMatchObject({
      url: 'postgres://platform@db.internal:5432/platform?sslmode=require',
      env: { PGPASSWORD: 's@cret' },
    });
    // Without one in the address (Docker Compose sets PGPASSWORD itself), the address goes as it is.
    expect(pgConnection('postgres://platform@db:5432/platform').url).toBe('postgres://platform@db:5432/platform');
  });

  it('uses pg_dump, and says the command to run when it is not installed', async () => {
    const out = join(temp(), 'copy');
    const cfg = loadConfig({ SECRET_KEY: key, DATA_DIR: temp(), DATABASE_URL: 'postgres://platform:secret@127.0.0.1:9/platform' });
    // Whether or not pg_dump is here, nothing answers at that address: it fails, saying what to do.
    await expect(backup(cfg, out)).rejects.toThrow(/pg_dump/);
  });
});
