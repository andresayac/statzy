import { randomBytes } from 'node:crypto';

/**
 * The server's tests on a PostgreSQL server instead of the embedded database:
 * set PLATFORM_TEST_DATABASE to an admin address (postgres://user:pw@host:port/postgres).
 * Each test world gets a database of its own, copied from one migrated
 * template (test/support/pg-setup.ts), and dropped when the world closes.
 * Every name is the run's own: pt_<run>_…, so two runs on one server (two
 * checkouts) never drop each other's databases.
 */
export const TEST_DATABASE = process.env['PLATFORM_TEST_DATABASE'];
/** Databases made by the tests start with this. */
export const PREFIX = 'pt_';
/** How the run's set-up tells the test files (in other processes) which run they are in. */
const RUN_VARIABLE = 'PLATFORM_TEST_RUN';
/** A run's databases: pt_<when it began, in seconds, base 36>_<six hex digits>_… */
const RUN_NAME = /^pt_([0-9a-z]{6,})_([0-9a-f]{6})_/;
/** A run never lasts this long: a database of an older one is left from a run that stopped halfway. */
const STALE_MS = 24 * 3_600_000;

/** Names a new run, in the process that starts it (pg-setup.ts); the test files it starts read the name. */
export function startRun(now = Date.now()): string {
  const run = `${Math.floor(now / 1000).toString(36)}_${randomBytes(3).toString('hex')}`;
  process.env[RUN_VARIABLE] = run;
  return run;
}

/** The start of every name this run gives a database: pt_<run>_. */
export function runPrefix(): string {
  const run = process.env[RUN_VARIABLE];
  if (!run) throw new Error('No test run is named: the PostgreSQL tests start from test/support/pg-setup.ts.');
  return `${PREFIX}${run}_`;
}

/** The migrated database this run's worlds are copied from. */
export const template = () => `${runPrefix()}template`;

/** Whether a run may drop a database: its own, or one a run left more than a day ago. Any other is someone else's. */
export function droppable(name: string, now = Date.now()): boolean {
  if (name.startsWith(runPrefix())) return true;
  const m = RUN_NAME.exec(name);
  return m !== null && now - parseInt(m[1]!, 36) * 1000 > STALE_MS;
}

/** An address with another database name. */
export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** Runs statements on the server's admin database (CREATE and DROP DATABASE cannot run in a transaction). */
export async function admin<T>(fn: (query: (sql: string) => Promise<unknown[]>) => Promise<T>): Promise<T> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: TEST_DATABASE });
  await client.connect();
  try {
    return await fn(async (sql) => (await client.query(sql)).rows);
  } finally {
    await client.end();
  }
}

/** A new database for one world, copied from the template; drop() removes it. */
export async function freshDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `${runPrefix()}${randomBytes(6).toString('hex')}`;
  await admin((q) => q(`CREATE DATABASE "${name}" TEMPLATE "${template()}"`));
  return {
    url: withDatabase(TEST_DATABASE!, name),
    drop: () => admin((q) => q(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).then(() => undefined),
  };
}
