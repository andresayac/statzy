import { admin, PREFIX, TEMPLATE, TEST_DATABASE, withDatabase } from './pg.js';
import { openDb } from '../../src/db.js';

/**
 * With PLATFORM_TEST_DATABASE set, the server's tests run on that PostgreSQL:
 * one migrated template first, a copy of it for each test world, and every
 * database the run made dropped at the end. Without it, nothing happens here.
 */

async function dropAll(): Promise<void> {
  await admin(async (q) => {
    const rows = (await q(`SELECT datname FROM pg_database WHERE datname LIKE '${PREFIX}%'`)) as { datname: string }[];
    for (const r of rows) await q(`DROP DATABASE IF EXISTS "${r.datname}" WITH (FORCE)`);
  });
}

export async function setup(): Promise<(() => Promise<void>) | void> {
  if (!TEST_DATABASE) return;
  await dropAll();
  await admin((q) => q(`CREATE DATABASE "${TEMPLATE}"`));
  const db = await openDb({ url: withDatabase(TEST_DATABASE, TEMPLATE) });
  await db.close();
  return dropAll;
}
