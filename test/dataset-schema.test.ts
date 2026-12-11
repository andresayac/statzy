import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { pluginKinds, setPluginKinds } from '../src/connectors/kinds.js';
import { Dashboards } from '../src/dashboards/service.js';
import { columnsOnly, compareColumns, runDueSchemaChecks } from '../src/dataset-schema.js';
import { createExtract } from '../src/extracts.js';
import { importTable } from '../src/imports.js';
import { MemoryResults } from '../src/results.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Whether datasets still give the columns they were saved with: checked once a day for the ones in use, told to the
 * team's leads when it changes, and said on the Data page, in the dataset's page and on the dashboards that read it.
 * Ana leads demo/spain; Luis is a viewer there.
 */

let world: World;
let ana: Principal;
let ws: Workspace;
let app: Hono;

const orders = async (header: string[], rows: string[][]) =>
  importTable(world.db, world.files, world.services.pool, ana, { table: 'orders', fileName: 'orders.csv', header, rows, commaDecimals: false, replace: true });
const schemaOf = async (dataset: string) =>
  (await world.db.query<Record<string, unknown>>('SELECT s.* FROM dataset_schema s JOIN datasets d ON d.id = s.dataset_id WHERE d.name = $1', [dataset]))[0];
/** The next check finds its day came. */
const due = () => world.db.query("UPDATE dataset_schema SET checked_at = now() - interval '2 days'");
const told = async () => world.db.query<{ subject: Record<string, string> }>("SELECT subject FROM notifications WHERE kind = 'dataset.schema_changed' ORDER BY created_at");

beforeAll(async () => {
  world = await buildWorld();
  world.services = { ...world.services, results: new MemoryResults() };
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  ws = new Workspace(world.services, ana);
  await orders(['id', 'store', 'amount'], [['1', 'North', '10'], ['2', 'South', '20']]);
  await ws.saveDataset({ name: 'orders_all', connection: 'files', sql: 'SELECT * FROM orders' });
  await ws.saveDataset({ name: 'orders_spare', connection: 'files', sql: 'SELECT id FROM orders' });
  // Read by an extract: in use.
  await createExtract(world.db, ana, { dataset: 'orders_all', table: 'orders_copy', mode: 'replace', every_minutes: 1440 });
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('comparing columns', () => {
  it('names the columns gone, those whose type changed and the new ones', () => {
    expect(
      compareColumns(
        [
          { name: 'id', type: 'BIGINT' },
          { name: 'store', type: 'VARCHAR' },
          { name: 'amount', type: 'BIGINT' },
        ],
        [
          { name: 'id', type: 'BIGINT' },
          { name: 'amount', type: 'DOUBLE' },
          { name: 'region', type: 'VARCHAR' },
        ],
      ),
    ).toEqual({ missing: ['store'], changed: [{ name: 'amount', was: 'BIGINT', now: 'DOUBLE' }], added: [{ name: 'region', type: 'VARCHAR' }] });
  });

  it('asks for no rows, as each database writes it', () => {
    expect(columnsOnly('sales', 'clickhouse')).toBe('SELECT * FROM {{dataset:sales}} AS q LIMIT 0');
    expect(columnsOnly('sales', 'tsql')).toBe('SELECT TOP 0 * FROM {{dataset:sales}} AS q');
  });
});

describe('the daily check', () => {
  it('checks the datasets in use, leaves the others, and finds them as saved', async () => {
    expect(await runDueSchemaChecks(world.services)).toBeGreaterThanOrEqual(1);
    expect(await schemaOf('orders_all')).toMatchObject({ status: 'ok', missing: [], changed: [], added: [] });
    expect(await schemaOf('orders_spare')).toMatchObject({ status: 'unused' });
    // Done for the day: nothing is checked again until it comes.
    expect(await runDueSchemaChecks(world.services)).toBe(0);
  });

  it('finds a column gone, tells the lead once, and says so where the dataset is read', async () => {
    await orders(['id', 'store_name', 'amount'], [['1', 'North', '10']]);
    await due();
    await runDueSchemaChecks(world.services);
    expect(await schemaOf('orders_all')).toMatchObject({ status: 'changed', missing: ['store'], added: [{ name: 'store_name', type: 'VARCHAR' }] });
    expect(await told()).toEqual([{ subject: { href: '/data/dataset/orders_all', dataset: 'orders_all', missing: 'store', failed: '' } }]);
    await due();
    await runDueSchemaChecks(world.services);
    expect(await told()).toHaveLength(1);

    const listed = (await ws.listDatasets()).datasets.find((d) => d.name === 'orders_all');
    expect(listed).toMatchObject({ columns_check: 'changed' });
    expect((await ws.datasetDetail('orders_all')).schema).toMatchObject({ status: 'changed', missing: ['store'] });

    const boards = new Dashboards(world.services, ana);
    await boards.save({
      name: 'orders-board',
      doc: { title: 'Orders', data: { o: { dataset: 'orders_all', label: 'Orders' } }, html: '<section data-block="Orders"><pt-table data="o"></pt-table></section>' },
      source: 'mcp',
    });
    const data = await boards.data('orders-board', 'draft', {});
    expect(data.columns_gone).toEqual([{ source: 'o', label: 'Orders', missing: ['store'] }]);
  });

  it('finds one that no longer runs, and saving it again takes its columns as they are', async () => {
    await ws.saveDataset({ name: 'orders_named', connection: 'files', sql: 'SELECT id, store_name FROM orders' });
    await world.db.query("UPDATE datasets SET certified_at = now() WHERE name = 'orders_named'");
    await orders(['id', 'shop', 'amount'], [['1', 'North', '10']]);
    await due();
    for (let i = 0; i < 3; i++) await runDueSchemaChecks(world.services);
    expect(await schemaOf('orders_named')).toMatchObject({ status: 'failed' });
    expect(String((await schemaOf('orders_named'))!['detail'])).toContain('store_name');
    expect((await told()).map((n) => n.subject['dataset'])).toContain('orders_named');

    await ws.saveDataset({ name: 'orders_all', connection: 'files', sql: 'SELECT * FROM orders' });
    expect(await schemaOf('orders_all')).toBeUndefined();
  });

  it('leaves out connections that charge for every query, even when asked', async () => {
    const before = pluginKinds();
    setPluginKinds([...before, { kind: 'paidsql', title: 'Paid', description: 'Paid', schemes: ['paidsql'], example: 'paidsql://x', sql: 'postgres', placeholder: '$1', credentials: true, billed: true, plugin: 'paid' }]);
    try {
      const conn = randomUUID();
      await world.db.query('INSERT INTO connections (id, team_id, name, kind, settings, secret, databases) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        conn,
        ana.teamId,
        'warehouse',
        'paidsql',
        JSON.stringify({ url: 'paidsql://x', username: 'u', timeoutMs: 1000, maxRows: 10, maxConcurrent: 1 }),
        world.services.pool.box.seal('pw'),
        ['main'],
      ]);
      await world.db.query(
        `INSERT INTO datasets (id, team_id, connection_id, name, description, sql, parameters, columns, certified_at) VALUES ($1, $2, $3, 'warehouse_sales', '', 'SELECT 1 AS x', '[]', '[{"name":"x","type":"int4"}]', now())`,
        [randomUUID(), ana.teamId, conn],
      );
      await due();
      for (let i = 0; i < 3; i++) await runDueSchemaChecks(world.services);
      expect(await schemaOf('warehouse_sales')).toMatchObject({ status: 'billed' });
      expect(await ws.checkSchema('warehouse_sales')).toMatchObject({ status: 'billed' });
    } finally {
      setPluginKinds(before);
    }
  });

  it('is checked now by editors and leads from the dataset’s page', async () => {
    const lead = new TestClient(() => app);
    await lead.req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
    await lead.req('POST', '/api/me/team', { team: 'demo/spain' });
    const viewer = new TestClient(() => app);
    await viewer.req('POST', '/api/auth/login', { email: 'luis@demo.com', password: PASSWORD });
    await viewer.req('POST', '/api/me/team', { team: 'demo/spain' });
    expect((await lead.req('POST', '/api/datasets/orders_spare/schema/check')).json).toMatchObject({ schema: { status: 'ok', missing: [] } });
    expect((await viewer.req('POST', '/api/datasets/orders_spare/schema/check')).status).toBe(403);
    expect((await lead.req('GET', '/api/datasets/orders_spare')).json.schema).toMatchObject({ status: 'ok' });
  });
});
