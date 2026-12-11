import { afterAll, describe, expect, it } from 'vitest';
import { createClient } from '@clickhouse/client';
import { checkParsedQuery, checkReadOnlySql } from '../src/sql-guard.js';

/**
 * The read-only checks of ClickHouse queries against how a real server parses
 * them. It only asks EXPLAIN AST (the server parses, nothing runs or is read),
 * so it is safe on any server, a production replica with a read-only user too:
 *   CLICKHOUSE_EXPLAIN_URL=http://host:8123 CLICKHOUSE_EXPLAIN_USER=... CLICKHOUSE_EXPLAIN_PASSWORD=... pnpm exec vitest run test/clickhouse-explain.test.ts
 * The databases and tables named need not exist. Each trap must be refused by
 * the check of the parsed tree on its own, whatever the text checks say: that
 * check is the second line behind them.
 */

const url = process.env['CLICKHOUSE_EXPLAIN_URL'] ?? process.env['CLICKHOUSE_TEST_URL'];
const TEAM = ['sales_db'];
const T = 'sales_db.orders';
const O = 'hr.salaries';

/** Queries that only read the team's database, or make rows. */
const READS: [string, Record<string, unknown>?][] = [
  [`SELECT count() FROM ${T}`],
  [`SELECT count() FROM orders`],
  [`SELECT count() FROM merge('sales_db', '^ord')`],
  [`EXPLAIN PLAN SELECT * FROM ${T}`],
  [`DESCRIBE TABLE ${T}`],
  [`SHOW CREATE TABLE ${T}`],
  [`EXISTS TABLE ${T}`],
  [`SELECT count() FROM {t:Identifier}`, { t: 'orders' }],
  [`SELECT * FROM numbers(10) WHERE number IN (SELECT number FROM numbers(5))`],
  [`WITH (SELECT 1) AS one SELECT one`],
  [`SELECT 1 INTERSECT SELECT 1`],
  [`SELECT * FROM system.one`],
  [`SHOW TABLES`],
  [`SHOW TABLES FROM sales_db WHERE name = 'orders'`],
];

/** Ways out of the team's database, and statements that are not reads. */
const TRAPS: [string, Record<string, unknown>?][] = [
  [`SELECT count() FROM ${O}`],
  ['SELECT count() FROM `hr`.`salaries`'],
  [`SELECT * FROM system.processes`],
  [`SELECT * FROM view(SELECT * FROM ${O})`],
  [`SELECT (SELECT count() FROM ${O})`],
  [`SELECT 1 FROM ${T} WHERE 1 IN ${O}`],
  [`SELECT 1 FROM ${T} WHERE 1 GLOBAL NOT IN ${O}`],
  // An older server reads hr.salaries as a table of the database hr, though hr names the table here.
  [`SELECT * FROM ${T} AS hr WHERE 1 IN hr.salaries`],
  [`SELECT 1 WHERE 1 IN (SELECT 1 FROM ${O})`],
  [`SELECT dictGet('hr.d', 'x', toUInt64(1))`],
  [`SELECT dictGet(hr.d, 'x', toUInt64(1))`],
  [`SELECT joinGet(hr.j, 'x', 1)`],
  [`SELECT joinGetOrNull('hr.j', 'x', 1)`],
  [`SELECT hasColumnInTable('hr', 'salaries', 'x')`],
  [`SELECT * FROM merge('hr', '.*')`],
  [`SELECT * FROM merge(REGEXP('^h'), '.*')`],
  [`SELECT * FROM merge(REGEXP('^(sales_db|hr)$'), '.*')`],
  [`SELECT * FROM numbers(10) SETTINGS max_execution_time = 0`],
  [`SELECT * FROM numbers(10) SETTINGS readonly = 0`],
  [`SELECT * FROM url('http://169.254.169.254/', CSV, 'a String')`],
  [`SELECT * FROM remote('127.0.0.1', ${O})`],
  [`SELECT * FROM cluster('default', ${O})`],
  [`SELECT * FROM loop(${O})`],
  [`SELECT * FROM mergeTreeIndex(hr, salaries)`],
  [`SELECT * FROM executable('x.sh', TSV, 'a String')`],
  [`SELECT * FROM input('a String')`],
  [`SELECT * FROM generateRandom('a Int8') LIMIT 1`],
  [`SELECT * FROM file('/etc/passwd', 'LineAsString')`],
  [`SELECT * FROM icebergLocal('/tmp/x')`],
  [`EXPLAIN SELECT * FROM ${O}`],
  [`DESCRIBE TABLE ${O}`],
  [`SHOW CREATE TABLE ${O}`],
  [`SHOW CREATE DATABASE hr`],
  [`EXISTS TABLE ${O}`],
  [`EXISTS DATABASE hr`],
  [`EXPLAIN SYNTAX SHOW CREATE TABLE ${O}`],
  [`SHOW PROCESSLIST`],
  [`SHOW FUNCTIONS`],
  [`SHOW TABLES FROM hr`],
  [`SHOW DICTIONARIES FROM hr`],
  [`WITH x AS (SELECT * FROM ${O}) SELECT * FROM x`],
  [`SELECT * FROM ${T} AS a JOIN ${O} AS b ON 1 = 1`],
  [`SELECT 1 FROM ${T} UNION ALL SELECT 1 FROM ${O}`],
  [`SELECT * FROM (SELECT * FROM ${O})`],
  [`SELECT arrayMap(x -> (SELECT count() FROM ${O}), [1])`],
  [`SELECT count() FROM {t:Identifier}`, { t: O }],
  [`SELECT count() FROM {d:Identifier}.salaries`, { d: 'hr' }],
  [`SELECT count() FROM ${T} WHERE 1 IN {t:Identifier}`, { t: O }],
  [`INSERT INTO ${T} SELECT * FROM ${T}`],
  [`ALTER TABLE ${T} DELETE WHERE 1`],
];

/**
 * What the tree cannot tell from what is allowed: ClickHouse prints these as SHOW TABLES does (ShowTables,
 * with no child), and SHOW COLUMNS and INDEXES with no name. The text checks must refuse them.
 */
const TEXT_ONLY: string[] = [`SHOW SETTINGS LIKE '%'`, `SHOW DATABASES`, `SHOW CLUSTERS`, `SHOW MERGES`, `SHOW COLUMNS FROM ${O}`, `SHOW INDEXES FROM ${O}`];

describe.skipIf(!url)('the read-only checks, against how a real ClickHouse parses queries', () => {
  const client = createClient({
    url: url ?? 'http://127.0.0.1:1',
    username: process.env['CLICKHOUSE_EXPLAIN_USER'] ?? process.env['CLICKHOUSE_TEST_USER'] ?? 'default',
    password: process.env['CLICKHOUSE_EXPLAIN_PASSWORD'] ?? process.env['CLICKHOUSE_TEST_PASSWORD'] ?? '',
    request_timeout: 15_000,
  });
  afterAll(() => client.close());

  /** What the check of the parsed tree says: null when it lets the query through; a refusal of the server counts as one. */
  const treeRefusal = async (sql: string, params?: Record<string, unknown>): Promise<string | null> => {
    let lines: string[];
    try {
      const rs = await client.query({ query: `EXPLAIN AST ${sql}`, format: 'TabSeparatedRaw', ...(params ? { query_params: params } : {}) });
      lines = (await rs.text()).split('\n').filter((l) => l !== '');
    } catch (err) {
      return `the server did not parse it: ${String((err as Error).message).split('\n')[0]}`;
    }
    try {
      checkParsedQuery(lines, TEAM);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  };

  it('lets through what only reads the team’s database', async () => {
    const refused: string[] = [];
    for (const [sql, params] of READS) {
      const why = await treeRefusal(sql, params);
      if (why) refused.push(`${sql} — ${why}`);
    }
    expect(refused).toEqual([]);
  });

  it('refuses every way out from the parsed tree alone, whatever the text checks say', async () => {
    const through: string[] = [];
    for (const [sql, params] of TRAPS) {
      if ((await treeRefusal(sql, params)) === null) {
        let text = 'lets it through';
        try {
          checkReadOnlySql(sql, TEAM);
        } catch {
          text = 'refuses it';
        }
        through.push(`${sql}${params ? ` ${JSON.stringify(params)}` : ''} (the text checks ${text})`);
      }
    }
    expect(through).toEqual([]);
  });

  it('leaves to the text checks only what the tree cannot tell apart, and they refuse it', async () => {
    for (const sql of TEXT_ONLY) {
      expect(await treeRefusal(sql), sql).toBeNull();
      expect(() => checkReadOnlySql(sql, TEAM), sql).toThrow();
    }
  });
});
