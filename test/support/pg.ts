import { randomBytes } from 'node:crypto';

/**
 * The server's tests on a PostgreSQL server instead of the embedded database:
 * set PLATFORM_TEST_DATABASE to an admin address (postgres://user:pw@host:port/postgres).
 * Each test world gets a database of its own, copied from one migrated
 * template (test/support/pg-setup.ts), and dropped when the world closes.
 */
export const TEST_DATABASE = process.env['PLATFORM_TEST_DATABASE'];
/** The migrated database each world is copied from. */
export const TEMPLATE = 'pt_template';
/** Databases made by the tests start with this, so a run can drop what an earlier one left. */
export const PREFIX = 'pt_';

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
  const name = `${PREFIX}${randomBytes(6).toString('hex')}`;
  await admin((q) => q(`CREATE DATABASE "${name}" TEMPLATE "${TEMPLATE}"`));
  return {
    url: withDatabase(TEST_DATABASE!, name),
    drop: () => admin((q) => q(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).then(() => undefined),
  };
}
