import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import { checksumOf, loadMigrations, migrate, SCHEMA_VERSION } from '../src/migrations.js';

/**
 * Migrations are one file each in src/migrations, found by their names. What
 * branches adding migrations at the same time could break is refused or said.
 */

const folders: string[] = [];
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A folder of migration files, as `{ file: [version, sql] }`. */
function folder(files: Record<string, [number, string]>): URL {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  folders.push(dir);
  for (const [name, [version, sql]] of Object.entries(files)) writeFileSync(join(dir, name), `export default { version: ${version}, sql: ${JSON.stringify(sql)} };\n`);
  return pathToFileURL(`${dir}/`);
}

describe('the platform’s migrations', () => {
  it('are found in order, one per version, the newest being the schema this code knows', async () => {
    const all = await loadMigrations();
    expect(all.length).toBeGreaterThanOrEqual(60);
    expect(all.map((m) => m.version)).toEqual([...all.map((m) => m.version)].sort((a, b) => a - b));
    expect(new Set(all.map((m) => m.version)).size).toBe(all.length);
    expect(all.at(-1)!.version).toBe(SCHEMA_VERSION);
    expect(all[0]!.name).toMatch(/^0001-/);
  });

  it('refuse two files with the same version, which would leave one never applied', async () => {
    const dir = folder({ '0001-a.js': [1, 'SELECT 1'], '0002-b.js': [2, 'SELECT 1'], '0002-c.js': [2, 'SELECT 1'] });
    await expect(loadMigrations(dir)).rejects.toThrow(/Two migrations share a version: 2 \(0002-b, 0002-c\)/);
  });

  it('refuse a file whose name and version disagree', async () => {
    const dir = folder({ '0003-a.js': [4, 'SELECT 1'] });
    await expect(loadMigrations(dir)).rejects.toThrow(/name and its version must agree/);
  });

  it('keep what each applied migration said, and warn when a released one was edited', async () => {
    const db = await openDb({ dataDir: 'memory' });
    try {
      const first = await loadMigrations(folder({ '1001-things.js': [1001, 'CREATE TABLE things (id int)'] }));
      await migrate(db, first);
      const kept = await db.query<{ version: number; checksum: string }>('SELECT version, checksum FROM schema_migrations WHERE version > 1000');
      expect(kept).toEqual([{ version: 1001, checksum: checksumOf('CREATE TABLE things (id int)') }]);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const edited = await loadMigrations(
        folder({ '1001-things.js': [1001, 'CREATE TABLE things (id bigint)'], '1002-more.js': [1002, 'ALTER TABLE things ADD COLUMN name text'] }),
      );
      await migrate(db, edited);
      expect(warn.mock.calls.flat().join(' ')).toMatch(/edited after it was applied.*migration=1001-things/);
      // An upgrade says what it applies.
      expect(log.mock.calls.flat().join(' ')).toMatch(/Applying a migration \(migration=1002-more\)/);
      expect((await db.query('SELECT version FROM schema_migrations WHERE version > 1000')).length).toBe(2);
    } finally {
      await db.close();
    }
  });

  it('index every key to a conversation, so deleting one never reads a whole table', async () => {
    const db = await openDb({ dataDir: 'memory' });
    try {
      const unindexed = await db.query<{ key: string }>(
        `SELECT c.conrelid::regclass::text || '.' || a.attname AS key
           FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND c.confrelid = 'conversations'::regclass
            AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1])
          ORDER BY 1`,
      );
      expect(unindexed).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
