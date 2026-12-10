import { describe, expect, it } from 'vitest';
import { computeOver } from '../src/connectors/files.js';

/**
 * The assistant's compute: one read statement over rows already fetched, in a
 * fresh in-memory DuckDB that reaches no file, network or extension.
 */

const sales = { name: 'e1', columns: [{ name: 'region', type: 'String' }, { name: 'sales', type: 'UInt64' }], rows: [['North', 120], ['South', 80]] };
const targets = { name: 'e2', columns: [{ name: 'region', type: 'String' }, { name: 'target', type: 'Float64' }], rows: [['North', 100], ['South', 100]] };
const run = (sql: string, options: Partial<{ timeoutMs: number; maxRows: number }> = {}) => computeOver([sales, targets], sql, { timeoutMs: 5_000, maxRows: 100, ...options });

describe('compute', () => {
  it('joins and works out figures across results', async () => {
    const r = await run('SELECT e1.region, sales, target, round(100.0 * sales / target, 1) AS pct FROM e1 JOIN e2 USING (region) ORDER BY region');
    expect(r.columns.map((c) => c.name)).toEqual(['region', 'sales', 'target', 'pct']);
    expect(r.rows).toEqual([
      ['North', 120, 100, 120],
      ['South', 80, 100, 80],
    ]);
  });

  it('reads no file, reaches no network and loads no extension', async () => {
    await expect(run("SELECT * FROM read_csv('package.json')")).rejects.toThrow(/disabled|external|Permission/i);
    await expect(run("SELECT * FROM read_parquet('https://example.com/x.parquet')")).rejects.toThrow();
    await expect(run("INSTALL httpfs")).rejects.toThrow();
  });

  it('runs one read statement only, and keeps its settings', async () => {
    await expect(run('CREATE TABLE x AS SELECT 1')).rejects.toThrow(/Only read queries/);
    await expect(run("SET max_memory = '8GB'")).rejects.toThrow();
    await expect(run('SELECT 1; SELECT 2')).rejects.toThrow(/one statement/);
    await expect(run("ATTACH 'other.duckdb'")).rejects.toThrow();
  });

  it('stops a statement that runs too long, and keeps only the rows asked for', async () => {
    await expect(run('SELECT count(*) FROM range(10000000000) a, range(1000) b', { timeoutMs: 300 })).rejects.toThrow(/longer than/);
    const r = await run('SELECT * FROM range(50)', { maxRows: 10 });
    expect(r.rows).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });
});
