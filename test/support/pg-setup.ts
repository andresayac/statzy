import { admin, droppable, startRun, template, TEST_DATABASE, withDatabase } from './pg.js';
import { openDb } from '../../src/db.js';

/**
 * With PLATFORM_TEST_DATABASE set, the server's tests run on that PostgreSQL:
 * one migrated template first, a copy of it for each test world, and every
 * database the run made dropped at the end, with those a run left more than a
 * day ago. Another run's (a second checkout on the same server) stay. Without
 * it, nothing happens here.
 */

async function dropOwn(): Promise<void> {
  await admin(async (q) => {
    // In LIKE an underscore is any character: escaped, only names that start with pt_ are listed.
    const rows = (await q(`SELECT datname FROM pg_database WHERE datname LIKE 'pt\\_%'`)) as { datname: string }[];
    for (const r of rows) if (droppable(r.datname)) await q(`DROP DATABASE IF EXISTS "${r.datname}" WITH (FORCE)`);
  });
}

export async function setup(): Promise<(() => Promise<void>) | void> {
  if (!TEST_DATABASE) return;
  startRun();
  await dropOwn();
  await admin((q) => q(`CREATE DATABASE "${template()}"`));
  const db = await openDb({ url: withDatabase(TEST_DATABASE, template()) });
  await db.close();
  return dropOwn;
}
