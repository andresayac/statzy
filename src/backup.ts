import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Config } from './config.js';
import { openDb } from './db.js';
import { UserError } from './errors.js';
import { SCHEMA_VERSION } from './migrations.js';
import { lockEmbedded } from './runtime.js';

/**
 * A copy of an installation, and putting one back: its database (the
 * embedded one's folder, or a PostgreSQL dump made with pg_dump), the files
 * teams imported, and the plugins installed from the gallery. A manifest says
 * what it holds, with a fingerprint of the encryption key it needs (never the
 * key) and a hash of every file, so a copy can be checked before it is needed.
 * A backup holds the whole installation (password hashes, sealed secrets, the
 * teams' data): only the user that made it may read it.
 */

export interface BackupManifest {
  /** The platform's version that made it, and its database schema. */
  version: string;
  schema: number;
  created_at: string;
  database: 'pglite' | 'postgres';
  /** The first 16 hex digits of the SHA-256 of the key: which key opens what is sealed in it. */
  key_fingerprint: string;
  files: { name: string; bytes: number; sha256: string }[];
}

export const MANIFEST = 'manifest.json';

export function keyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    return d.isDirectory() ? walk(p) : d.isFile() ? [p] : [];
  });
}

/** A file's SHA-256, read a piece at a time: a team's file or a dump of any size, in little memory (whole, one over 2 GiB cannot be read). */
function hashOf(file: string): string {
  const hash = createHash('sha256');
  const piece = Buffer.allocUnsafe(1 << 20);
  const fd = openSync(file, 'r');
  try {
    for (let n = readSync(fd, piece); n > 0; n = readSync(fd, piece)) hash.update(piece.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function version(): string {
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

/**
 * The address a PostgreSQL tool is given, and its environment: the password goes in PGPASSWORD, never on
 * its command line, where any user of the machine can read it in the list of processes.
 */
export function pgConnection(url: string): { url: string; env: NodeJS.ProcessEnv } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, env: process.env };
  }
  const password = decodeURIComponent(parsed.password);
  if (!password) return { url, env: process.env };
  parsed.password = '';
  return { url: parsed.toString(), env: { ...process.env, PGPASSWORD: password } };
}

/** Only this user may read or write what a backup holds (no effect where the system has no such modes). */
function keepPrivate(dir: string): void {
  chmodSync(dir, 0o700);
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) keepPrivate(p);
    else if (d.isFile()) chmodSync(p, 0o600);
  }
}

/** Runs a PostgreSQL tool; a missing one is said with the command to run by hand. */
function tool(name: 'pg_dump' | 'pg_restore', args: string[], hint: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(name, args, { stdio: ['ignore', 'inherit', 'pipe'], env });
    let err = '';
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(e.code === 'ENOENT' ? new UserError(`${name} is not installed here. Install the PostgreSQL client tools, or run it yourself:\n  ${hint}`) : e),
    );
    child.on('close', (code) => (code === 0 ? resolve() : reject(new UserError(`${name} failed (exit ${code}): ${err.trim().slice(0, 1_000)}`))));
  });
}

/** Writes a copy of the installation into `out`, an empty or new folder. */
export async function backup(config: Config, out: string): Promise<BackupManifest> {
  if (existsSync(out) && readdirSync(out).length) throw new UserError(`${out} is not empty: back up into a new folder.`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const database = config.databaseUrl ? 'postgres' : 'pglite';
  if (database === 'pglite') {
    // The embedded database is copied as its folder, with the server stopped (only one process may open it).
    const unlock = lockEmbedded(config.dataDir);
    try {
      cpSync(join(config.dataDir, 'pg'), join(out, 'database'), { recursive: true });
    } finally {
      unlock();
    }
  } else {
    const file = join(out, 'database.dump');
    const pg = pgConnection(config.databaseUrl!);
    await tool('pg_dump', ['--format=custom', '--no-owner', `--file=${file}`, `--dbname=${pg.url}`], `pg_dump --format=custom --no-owner --file=${file} "$DATABASE_URL"`, pg.env);
  }
  // The files teams imported and the plugins installed from the gallery. Imported files are copied as they are:
  // for a consistent copy of them, back up while nobody imports a file (or with the server stopped).
  for (const [from, to] of [
    [join(config.dataDir, 'files'), 'files'],
    [config.installedPluginsDir, 'plugins'],
  ] as const) {
    if (existsSync(from)) cpSync(from, join(out, to), { recursive: true });
  }
  keepPrivate(out);
  const files = walk(out).map((p) => ({ name: relative(out, p).split(sep).join('/'), bytes: statSync(p).size, sha256: hashOf(p) }));
  const manifest: BackupManifest = {
    version: version(),
    schema: SCHEMA_VERSION,
    created_at: new Date().toISOString(),
    database,
    key_fingerprint: keyFingerprint(config.secretKey),
    files,
  };
  writeFileSync(join(out, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return manifest;
}

function readManifest(folder: string): BackupManifest {
  const file = join(folder, MANIFEST);
  if (!existsSync(file)) throw new UserError(`${folder} has no ${MANIFEST}: it is not a backup of the platform.`);
  return JSON.parse(readFileSync(file, 'utf8')) as BackupManifest;
}

/**
 * Checks every file of a backup against its manifest; returns what is missing, changed, or there without being
 * listed (a file or a plugin put in after the backup was made would otherwise be restored with it).
 */
export function verifyBackup(folder: string): { manifest: BackupManifest; problems: string[] } {
  const manifest = readManifest(folder);
  const problems: string[] = [];
  for (const f of manifest.files) {
    const p = join(folder, ...f.name.split('/'));
    if (!existsSync(p)) problems.push(`missing: ${f.name}`);
    else if (statSync(p).size !== f.bytes || hashOf(p) !== f.sha256) problems.push(`changed: ${f.name}`);
  }
  const listed = new Set(manifest.files.map((f) => f.name));
  for (const p of walk(folder)) {
    const name = relative(folder, p).split(sep).join('/');
    if (name !== MANIFEST && !listed.has(name)) problems.push(`not in the manifest: ${name}`);
  }
  return { manifest, problems };
}

/**
 * Puts a backup back: refused when the key it needs is not this installation's
 * (SECRET_KEY or SECRET_KEY_PREVIOUS), when it is newer than this code, when a
 * file does not match the manifest, or when there is a database already,
 * unless force; then the database is migrated to this version.
 */
export async function restore(config: Config, from: string, options: { force?: boolean } = {}): Promise<BackupManifest> {
  const { manifest, problems } = verifyBackup(from);
  if (problems.length) throw new UserError(`The backup does not match its manifest:\n  ${problems.join('\n  ')}`);
  const keys = [config.secretKey, ...config.previousSecretKeys].map(keyFingerprint);
  if (!keys.includes(manifest.key_fingerprint)) {
    throw new UserError('The backup was made with another encryption key. Set that key in SECRET_KEY (or SECRET_KEY_PREVIOUS) first: without it, the keys and passwords it keeps cannot be opened.');
  }
  if (manifest.schema > SCHEMA_VERSION) throw new UserError(`The backup comes from a newer version of the platform (schema ${manifest.schema}; this one knows up to ${SCHEMA_VERSION}). Restore it with that version.`);
  const target = config.databaseUrl ? 'postgres' : 'pglite';
  if (target !== manifest.database) throw new UserError(`The backup holds a ${manifest.database === 'pglite' ? 'embedded' : 'PostgreSQL'} database, and this installation uses ${target === 'pglite' ? 'the embedded one' : 'PostgreSQL'}.`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  if (target === 'pglite') {
    const unlock = lockEmbedded(config.dataDir);
    try {
      const dir = join(config.dataDir, 'pg');
      if (existsSync(dir) && readdirSync(dir).length) {
        if (!options.force) throw new UserError(`There is a database in ${dir} already. Restore with --force to replace it (it is kept aside, not deleted).`);
        renameSync(dir, `${dir}.before-restore-${stamp}`);
      }
      cpSync(join(from, 'database'), dir, { recursive: true });
    } finally {
      unlock();
    }
  } else {
    // Looked at as it is: migrating it first would write to it, and refuse a database newer than this code.
    const db = await openDb({ url: config.databaseUrl!, migrate: false });
    try {
      const tables = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> 'schema_migrations'");
      if (tables[0]!.n > 0) {
        if (!options.force) throw new UserError('The PostgreSQL database is not empty. Restore with --force to replace what it holds (it is kept aside in another schema, not deleted).');
        // Kept aside whole, as the embedded database's folder is: pg_restore --clean drops only what the backup holds,
        // so tables a later version added would stop it halfway, their parents still referenced.
        const aside = `public_before_restore_${stamp.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
        await db.exec(`ALTER SCHEMA public RENAME TO ${aside}; CREATE SCHEMA public;`);
      }
    } finally {
      await db.close();
    }
    const file = join(from, 'database.dump');
    const pg = pgConnection(config.databaseUrl!);
    await tool(
      'pg_restore',
      ['--no-owner', '--clean', '--if-exists', `--dbname=${pg.url}`, file],
      `pg_restore --no-owner --clean --if-exists --dbname="$DATABASE_URL" ${file}`,
      pg.env,
    );
  }
  for (const [name, to] of [
    ['files', join(config.dataDir, 'files')],
    ['plugins', config.installedPluginsDir],
  ] as const) {
    const src = join(from, name);
    if (!existsSync(src)) continue;
    if (existsSync(to) && readdirSync(to).length) renameSync(to, `${to}.before-restore-${stamp}`);
    cpSync(src, to, { recursive: true });
  }
  // Brought to this version's schema.
  const db = await openDb(config.databaseUrl ? { url: config.databaseUrl } : { dataDir: config.dataDir });
  await db.close();
  return manifest;
}
