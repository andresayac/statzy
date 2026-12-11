import { createHash } from 'node:crypto';
import { log } from './log.js';
import { readdirSync } from 'node:fs';
import type { Db } from './db.js';
import type { Migration } from './migrations/types.js';

/**
 * Schema changes, applied in order and never edited once released. Each one
 * is a file of src/migrations named after its version (0061-something.ts),
 * found here by its name, so branches that add migrations at the same time
 * never edit the same file. Every row that belongs to a team carries team_id,
 * and every team belongs to an organization: isolation is part of the model
 * from the first version.
 */

/** A migration's file: its version, four digits, a dash and a few words. */
const FILE = /^(\d{4})-[a-z0-9-]+\.(?:ts|js)$/;

export interface LoadedMigration extends Migration {
  name: string;
}

/** The migrations of a folder, checked: one per version, and each file's number is its version. */
export async function loadMigrations(dir: URL = new URL('./migrations/', import.meta.url)): Promise<LoadedMigration[]> {
  const names = readdirSync(dir).filter((f) => FILE.test(f) && !f.endsWith('.d.ts'));
  const loaded: LoadedMigration[] = [];
  for (const file of names) {
    const m = ((await import(new URL(file, dir).href)) as { default: Migration }).default;
    const number = Number(FILE.exec(file)![1]);
    if (m.version !== number) throw new Error(`Migration file ${file} holds version ${m.version}: its name and its version must agree.`);
    loaded.push({ ...m, name: file.replace(/\.(?:ts|js)$/, '') });
  }
  const byVersion = new Map<number, string[]>();
  for (const m of loaded) byVersion.set(m.version, [...(byVersion.get(m.version) ?? []), m.name]);
  const twice = [...byVersion].filter(([, files]) => files.length > 1);
  // Two branches that chose the same number: the second would never run, and nothing would say so.
  if (twice.length) throw new Error(`Two migrations share a version: ${twice.map(([v, files]) => `${v} (${files.join(', ')})`).join('; ')}. Give one the next free number.`);
  return loaded.sort((a, b) => a.version - b.version);
}

const MIGRATIONS = await loadMigrations();

/**
 * The newest schema this code knows. Versions may have gaps (branches add
 * theirs in parallel); they are applied in order.
 */
export const SCHEMA_VERSION = Math.max(...MIGRATIONS.map((m) => m.version));

/** What a migration's text was when applied: an edit after release is noticed. */
export const checksumOf = (sql: string) => createHash('sha256').update(sql).digest('hex');

export async function migrate(db: Db, migrations: LoadedMigration[] = MIGRATIONS): Promise<void> {
  // Under the lock too: two processes creating it at once on a new database collide in PostgreSQL's catalog.
  await db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    await tx.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.exec('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
  });
  const applied = await db.query<{ version: number; checksum: string | null }>('SELECT version, checksum FROM schema_migrations');
  const done = new Map(applied.map((r) => [r.version, r.checksum]));
  // A database a newer version of the platform already changed: running older code on it would break it.
  const known = Math.max(...migrations.map((m) => m.version));
  const newest = Math.max(0, ...done.keys());
  if (newest > known) {
    throw new Error(
      `The database was upgraded by a newer version of the platform (schema ${newest}; this version knows up to ${known}). Run the newer version, or restore a backup made before the upgrade.`,
    );
  }
  for (const m of migrations) {
    if (!done.has(m.version)) continue;
    const sum = checksumOf(m.sql);
    const was = done.get(m.version);
    // Applied before checksums were kept: this text is taken as the one applied.
    if (was === null || was === undefined) await db.query('UPDATE schema_migrations SET checksum = $2 WHERE version = $1 AND checksum IS NULL', [m.version, sum]);
    else if (was !== sum) log.warn('migrations', 'A migration was edited after it was applied here: released migrations are never edited, the change goes in a new one', { migration: m.name });
  }
  // A database being upgraded says what it applies; a new one, made by the same steps, says nothing.
  const upgrading = done.size > 0;
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    if (upgrading) log.info('migrations', 'Applying a migration', { migration: m.name });
    await db.transaction(async (tx) => {
      // Two processes starting together (a server and the command line, two replicas)
      // take turns here, and the second sees the migration already applied.
      await tx.query(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
      if ((await tx.query('SELECT 1 FROM schema_migrations WHERE version = $1', [m.version])).length) return;
      await tx.exec(m.sql);
      await tx.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [m.version, checksumOf(m.sql)]);
    });
  }
}

/** The advisory lock that makes processes migrate one at a time. */
const MIGRATION_LOCK = 727274;
