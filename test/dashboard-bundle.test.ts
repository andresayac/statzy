import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { setMember } from '../src/admin.js';
import { authenticate, type Principal } from '../src/auth.js';
import { exportBundle, filesOfZip, importBundle, planImport, readBundle, zipBundle, type BundleFile } from '../src/dashboards/bundle.js';
import { Dashboards } from '../src/dashboards/service.js';
import { parseCommandLine, readBundleFrom, writeFolder } from '../src/cli.js';
import { readPage } from '../src/pages.js';
import { savePage } from '../src/page-upload.js';
import { MemoryResults } from '../src/results.js';
import { TeamComponents } from '../src/team-components.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, fakeSales, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { TestClient } from './support/http.js';

/**
 * Dashboards as files (FEAT-19): a dashboard written out as a bundle (its document, the datasets it reads and
 * those they are built on, the team's components and images it uses) and read back into another team as that
 * team's member: datasets saved, components waiting for a lead, a draft nobody published yet. Ana leads
 * demo/spain, where the dashboard is made; Eva edits demo/colombia, where it goes.
 */

const TAG = 'pt-x-goal-ring';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 7]);
const PNG_ID = createHash('sha256').update(PNG).digest('hex').slice(0, 16);

let world: World;
let app: Hono;
let ana: Principal;
let eva: Principal;
let luis: Principal;
const lead = new TestClient(() => app);
const editor = new TestClient(() => app);
const viewer = new TestClient(() => app);

const files = (list: BundleFile[]) => Object.fromEntries(list.map((f) => [f.path, f.data.toString('utf8')]));

beforeAll(async () => {
  // A query on a table called "broken" fails, as one written for another database would.
  world = await buildWorld({
    rows: (sql) => {
      if (/\bbroken\b/.test(sql)) throw new Error('Unknown table broken');
      return fakeSales();
    },
  });
  world.services = { ...world.services, results: new MemoryResults() };
  app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  ana = (await authenticate(world.db, world.tokens.anaSpain))!;
  eva = (await authenticate(world.db, world.tokens.evaColombia))!;
  luis = (await authenticate(world.db, world.tokens.luisSpain))!;
  for (const [client, email, team] of [
    [lead, 'ana@demo.com', 'demo/spain'],
    [editor, 'eva@demo.com', 'demo/colombia'],
    [viewer, 'luis@demo.com', 'demo/spain'],
  ] as const) {
    await client.req('POST', '/api/auth/login', { email, password: PASSWORD });
    await client.req('POST', '/api/me/team', { team });
  }

  // Spain's dashboard: a dataset built on another, a component of the team's, an image.
  const ws = new Workspace(world.services, ana);
  await ws.saveDataset({ name: 'valid_orders', description: 'Orders that count.', sql: 'SELECT * FROM orders WHERE status <> {skip:String}', parameters: [{ name: 'skip', type: 'string', default: 'test' }] });
  await ws.saveDataset({
    name: 'sales_by_campaign',
    description: 'Sales per campaign since a date.',
    sql: 'SELECT o.campaign AS campaign, count() AS sales FROM {{dataset:valid_orders}} AS o WHERE o.day >= {from:Date} GROUP BY o.campaign',
    parameters: [
      { name: 'from', type: 'date', default: '2026-11-01' },
      { name: 'skip', type: 'string', default: 'test' },
    ],
  });
  await ws.noteColumns('sales_by_campaign', { notes: { sales: 'Orders placed, returns excluded.' } });
  const own = new TeamComponents(world.db, ana.teamId);
  await own.propose(ana, {
    tag: TAG,
    title: 'Goal ring',
    description: 'A figure as a ring that fills toward a goal.',
    attributes: {
      data: { type: 'data', description: 'Data source.', required: true },
      value: { type: 'column', of: 'data', description: 'Column with the value.', required: true },
      goal: { type: 'number', description: 'The goal.', required: true, min: 0 },
    },
    example: `<${TAG} data="sales" value="sales" goal="100"></${TAG}>`,
    sample: { sales: { columns: [{ name: 'sales', type: 'UInt64' }], rows: [[42]] } },
    code: `platform.defineComponent('${TAG}', { render(ctx) { ctx.el.textContent = String(ctx.number('goal', 0)); } });`,
  });
  await own.review(ana, TAG, 1, 'approve', undefined);
  const boards = new Dashboards(world.services, ana);
  const doc = sampleDashboard();
  doc.html += `\n<section data-block="Goal" data-width="half"><${TAG} data="sales" value="sales" goal="100"></${TAG}><pt-image src="${PNG_ID}" alt="Logo"></pt-image></section>`;
  const saved = await boards.save({ name: 'sales', doc, source: 'web' });
  await boards.addAsset('sales', 'logo.png', PNG);
  await boards.publish('sales', 'team', saved.version);
  // A newer draft nobody published: the published version is what travels unless the draft is asked for.
  await boards.save({ name: 'sales', doc: { ...doc, title: 'Sales (new look)' }, source: 'web' });
});

afterAll(async () => {
  await world?.files.closeAll();
  await world?.db.close();
});

describe('a dashboard written out as files', () => {
  it('holds its page, the datasets it reads and those they are built on, its components and images; never people', async () => {
    const out = await exportBundle(world.services, ana, 'sales', 'published');
    const f = files(out.files);
    expect(Object.keys(f).sort()).toEqual(
      [
        'manifest.json',
        'dashboard.json',
        'dashboard.html',
        'datasets/valid_orders.sql',
        'datasets/valid_orders.json',
        'datasets/sales_by_campaign.sql',
        'datasets/sales_by_campaign.json',
        `components/${TAG}.js`,
        `components/${TAG}.json`,
        `images/${PNG_ID}.png`,
      ].sort(),
    );
    const manifest = JSON.parse(f['manifest.json']!);
    expect(manifest).toMatchObject({
      format: 'statzy-dashboard',
      format_version: 1,
      exported: 'published',
      name: 'sales',
      title: 'Sales',
      connections: [{ name: 'replica', kind: 'clickhouse', dialect: 'clickhouse' }],
      // Each after those it is built on.
      datasets: ['valid_orders', 'sales_by_campaign'],
      components: [TAG],
      images: [{ id: PNG_ID, name: 'logo.png', file: `images/${PNG_ID}.png` }],
    });
    const doc = JSON.parse(f['dashboard.json']!);
    expect(doc.title).toBe('Sales');
    expect(doc).not.toHaveProperty('html');
    expect(Object.keys(doc)).toEqual([...Object.keys(doc)].sort());
    expect(f['dashboard.html']).toContain(`<${TAG}`);
    expect(f['datasets/sales_by_campaign.sql']).toBe(
      'SELECT o.campaign AS campaign, count() AS sales FROM {{dataset:valid_orders}} AS o WHERE o.day >= {from:Date} GROUP BY o.campaign\n',
    );
    expect(JSON.parse(f['datasets/sales_by_campaign.json']!)).toEqual({
      column_notes: { sales: 'Orders placed, returns excluded.' },
      connection: 'replica',
      description: 'Sales per campaign since a date.',
      parameters: [
        { name: 'from', type: 'date', default: '2026-11-01' },
        { name: 'skip', type: 'string', default: 'test' },
      ],
    });
    // Nobody's name or address: who made it stays in the installation it came from.
    const all = Object.values(f).join('\n');
    expect(all).not.toMatch(/ana@demo\.com|"Ana"|secret-spain|reader_es/);
  });

  it('writes the same files each time, and the draft when asked', async () => {
    const a = await exportBundle(world.services, ana, 'sales', 'published');
    const b = await exportBundle(world.services, ana, 'sales', 'published');
    expect(files(a.files)).toEqual(files(b.files));
    const draft = await exportBundle(world.services, ana, 'sales', 'draft');
    expect(JSON.parse(files(draft.files)['manifest.json']!)).toMatchObject({ exported: 'draft', title: 'Sales (new look)' });
  });

  it('is for those who may change the dashboard', async () => {
    await expect(exportBundle(world.services, luis, 'sales', 'published')).rejects.toMatchObject({ code: 'dashboard.cannot_edit' });
  });

  it('reads back from a zip, also of the folder it was in', async () => {
    const out = await exportBundle(world.services, ana, 'sales', 'published');
    const again = readBundle(filesOfZip(zipBundle(out.files)));
    expect(again.manifest.name).toBe('sales');
    expect(again.datasets.map((d) => d.name)).toEqual(['valid_orders', 'sales_by_campaign']);
    expect(again.doc.html).toContain(`<${TAG}`);
    const nested = readBundle(out.files.map((x) => ({ path: `sales/${x.path}`, data: x.data })).concat([{ path: 'sales/.git/HEAD', data: Buffer.from('ref') }]));
    expect(nested.images.map((i) => i.id)).toEqual([PNG_ID]);
  });

  it('refuses what is not a bundle, a newer format, and an image whose bytes changed', async () => {
    const out = await exportBundle(world.services, ana, 'sales', 'published');
    expect(() => readBundle([{ path: 'index.html', data: Buffer.from('<p>x</p>') }])).toThrow(expect.objectContaining({ code: 'bundle.not_a_bundle' }));
    const swap = (path: string, data: Buffer) => out.files.map((x) => (x.path === path ? { path, data } : x));
    const manifest = JSON.parse(files(out.files)['manifest.json']!);
    expect(() => readBundle(swap('manifest.json', Buffer.from(JSON.stringify({ ...manifest, format_version: 2 }))))).toThrow(
      expect.objectContaining({ code: 'bundle.newer_format' }),
    );
    expect(() => readBundle(swap(`images/${PNG_ID}.png`, Buffer.concat([PNG, Buffer.from([1])])))).toThrow(/not the image the page shows/);
    expect(() => readBundle(out.files.filter((x) => x.path !== 'datasets/valid_orders.sql'))).toThrow(/no datasets\/valid_orders\.sql/);
  });
});

describe('importing a bundle', () => {
  it('says first what it would do', async () => {
    const bundle = readBundle((await exportBundle(world.services, ana, 'sales', 'published')).files);
    const { plan } = await planImport(world.services, eva, bundle);
    expect(plan).toMatchObject({
      name: 'sales',
      title: 'Sales',
      dashboard: 'new',
      blocked: null,
      choices: [{ name: 'replica', kind: 'clickhouse' }],
      connections: [{ name: 'replica', to: 'replica', guessed: false, other_dialect: false }],
      datasets: [
        { name: 'valid_orders', status: 'new', connection: 'replica', loses_certification: false },
        { name: 'sales_by_campaign', status: 'new', connection: 'replica', loses_certification: false },
      ],
      components: [{ tag: TAG, status: 'new' }],
      images: 1,
      page: false,
      missing_tables: [],
    });
    // Written for a connection of another name: the team's only one of the same kind, said to be a guess.
    const renamed = readBundle(
      (await exportBundle(world.services, ana, 'sales', 'published')).files.map((x) =>
        x.path === 'manifest.json' || x.path.endsWith('.json') ? { path: x.path, data: Buffer.from(x.data.toString('utf8').replace(/"replica"/g, '"warehouse"')) } : x,
      ),
    );
    expect((await planImport(world.services, eva, renamed)).plan.connections).toEqual([
      { name: 'warehouse', kind: 'clickhouse', dialect: 'clickhouse', to: 'replica', guessed: true, other_dialect: false },
    ]);
    await expect(planImport(world.services, eva, renamed, { connections: { warehouse: 'nowhere' } })).rejects.toMatchObject({ code: 'bundle.no_connection' });
  });

  it('is for editors and leads', async () => {
    const anaInColombia = (await authenticate(world.db, world.tokens.anaColombia))!;
    const bundle = readBundle((await exportBundle(world.services, ana, 'sales', 'published')).files);
    await expect(planImport(world.services, anaInColombia, bundle)).rejects.toMatchObject({ code: 'bundle.viewer' });
  });

  it('saves the datasets, proposes the components and saves a draft that nobody published', async () => {
    const bundle = readBundle((await exportBundle(world.services, ana, 'sales', 'published')).files);
    const before = world.calls.length;
    const done = await importBundle(world.services, eva, bundle);
    expect(done).toMatchObject({
      name: 'sales',
      dashboard: { status: 'created', version: 1, error: null },
      datasets: [
        { name: 'valid_orders', status: 'created', error: null },
        { name: 'sales_by_campaign', status: 'created', error: null },
      ],
      components: [{ tag: TAG, status: 'proposed', error: null }],
      images: { saved: 1, failed: 0 },
      page: null,
    });
    // Each dataset ran once, on Colombia's database, as anything saved there does.
    expect(world.calls.slice(before).map((c) => c.password)).toEqual(['secret-colombia', 'secret-colombia']);
    const detail = await new Workspace(world.services, eva).datasetDetail('sales_by_campaign');
    expect(detail).toMatchObject({ certified: false, connection: 'replica', built_on: ['valid_orders'] });
    expect(detail.columns).toContainEqual({ name: 'sales', type: 'UInt64', note: 'Orders placed, returns excluded.' });
    const component = await new TeamComponents(world.db, eva.teamId).detail(TAG);
    expect(component.versions.map((v) => v.status)).toEqual(['pending']);
    const board = await new Dashboards(world.services, eva).get('sales', 'draft');
    expect(board).toMatchObject({ published: false, title: 'Sales' });
    const [version] = await world.db.query<{ source: string }>(
      "SELECT v.source FROM dashboard_versions v JOIN dashboards d ON d.id = v.dashboard_id WHERE d.team_id = $1 AND d.slug = 'sales'",
      [eva.teamId],
    );
    expect(version?.source).toBe('import');
    expect((await new Dashboards(world.services, eva).assets('sales')).map((a) => a.id)).toEqual([PNG_ID]);
    const [logged] = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'dashboard.bundle_import' AND team_id = $1", [eva.teamId]);
    expect(logged?.details).toMatchObject({ status: 'created', datasets: ['valid_orders', 'sales_by_campaign'], failed: [], components: [TAG] });
  });

  it('again, changes nothing', async () => {
    const bundle = readBundle((await exportBundle(world.services, ana, 'sales', 'published')).files);
    const { plan } = await planImport(world.services, eva, bundle);
    expect(plan.dashboard).toBe('unchanged');
    expect(plan.datasets.map((d) => d.status)).toEqual(['unchanged', 'unchanged']);
    expect(plan.components).toEqual([{ tag: TAG, status: 'unchanged' }]);
    const before = world.calls.length;
    const done = await importBundle(world.services, eva, bundle);
    expect(done.dashboard).toMatchObject({ status: 'unchanged', version: 1 });
    expect(world.calls.length).toBe(before);
  });

  it('a newer bundle makes a new draft over the one there, and new versions of what changed', async () => {
    const out = await exportBundle(world.services, ana, 'sales', 'draft');
    const bundle = readBundle(
      out.files.map((x) => (x.path === 'datasets/valid_orders.sql' ? { path: x.path, data: Buffer.from('SELECT * FROM orders WHERE status <> {skip:String} AND amount > 0\n') } : x)),
    );
    const { plan } = await planImport(world.services, eva, bundle);
    expect(plan.dashboard).toBe('changed');
    expect(plan.datasets.map((d) => [d.name, d.status])).toEqual([
      ['valid_orders', 'changed'],
      ['sales_by_campaign', 'unchanged'],
    ]);
    const done = await importBundle(world.services, eva, bundle);
    expect(done.dashboard).toMatchObject({ status: 'updated', version: 2 });
    expect(done.datasets.map((d) => d.status)).toEqual(['updated', 'unchanged']);
    expect((await new Dashboards(world.services, eva).get('sales', 'draft')).title).toBe('Sales (new look)');
  });

  it('reports a dataset that does not run here and saves the rest', async () => {
    const out = await exportBundle(world.services, ana, 'sales', 'published');
    const bundle = readBundle(
      out.files.map((x) => (x.path === 'datasets/sales_by_campaign.sql' ? { path: x.path, data: Buffer.from(x.data.toString('utf8').replace('GROUP BY', 'AND o.campaign IN (SELECT campaign FROM broken) GROUP BY')) } : x)),
    );
    const done = await importBundle(world.services, eva, bundle, { name: 'sales-copy' });
    // valid_orders goes back to Spain's query, which the bundle before changed here.
    expect(done.datasets.map((d) => [d.name, d.status])).toEqual([
      ['valid_orders', 'updated'],
      ['sales_by_campaign', 'failed'],
    ]);
    expect(done.datasets[1]!.error?.message).toMatch(/Unknown table broken/);
    // The dataset of this name kept what it was.
    expect((await new Workspace(world.services, eva).datasetDetail('sales_by_campaign')).sql).toContain('{{dataset:valid_orders}}');
    // The page reads the dataset as it is here: saved, it is the team's own one that runs.
    expect(done.dashboard.status).toBe('created');
  });

  it('takes no name of a dashboard the person may not change', async () => {
    await setMember(world.db, { team: 'demo/colombia', email: 'luis@demo.com', role: 'editor' });
    const luisHere = (await world.db.query<{ id: string }>("SELECT id FROM users WHERE email = 'luis@demo.com'"))[0]!;
    const { principalFor } = await import('../src/auth.js');
    const luisInColombia = (await principalFor(world.db, luisHere.id, eva.teamId))!;
    await new Dashboards(world.services, luisInColombia).save({ name: 'mine', doc: { title: 'Mine', html: '<section data-block="A"><p>x</p></section>' }, source: 'web' });
    const bundle = readBundle((await exportBundle(world.services, ana, 'sales', 'published')).files);
    expect((await planImport(world.services, eva, bundle, { name: 'mine' })).plan.blocked).toBe('name_taken');
    await expect(importBundle(world.services, eva, bundle, { name: 'mine' })).rejects.toMatchObject({ code: 'bundle.name_taken' });
  });

  it('carries a page made outside the platform, whose files wait to be allowed', async () => {
    const boards = new Dashboards(world.services, ana);
    const page = readPage({ files: [{ path: 'index.html', content: Buffer.from('<!doctype html><title>Outside</title><p>Hello</p>') }, { path: 'app.js', content: Buffer.from('console.log(1)') }] });
    await savePage(world.db, boards, ana, page, { name: 'outside' }, 'web');
    const out = await exportBundle(world.services, ana, 'outside', 'draft');
    expect(Object.keys(files(out.files)).sort()).toEqual(['dashboard.json', 'manifest.json', 'page/app.js', 'page/index.html']);
    expect(JSON.parse(files(out.files)['manifest.json']!).page).toEqual({ entry: 'index.html', sites: [] });
    const bundle = readBundle(out.files);
    const done = await importBundle(world.services, eva, bundle);
    expect(done).toMatchObject({ name: 'outside', dashboard: { status: 'created' }, page: { allowed: false } });
    expect((await planImport(world.services, eva, bundle)).plan.dashboard).toBe('unchanged');
  });
});

describe('the web API', () => {
  it('downloads a dashboard as a zip for those who may change it', async () => {
    // Read as bytes: the client's req reads answers as text.
    const res = await app.request('http://localhost/api/dashboards/sales/bundle?version=draft', { headers: { host: 'localhost', cookie: lead.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="sales.zip"');
    const bundle = readBundle(filesOfZip(Buffer.from(await res.arrayBuffer())));
    expect(bundle.manifest.exported).toBe('draft');
    expect((await viewer.req('GET', '/api/dashboards/sales/bundle')).status).toBe(403);
    const [logged] = await world.db.query<{ details: Record<string, unknown> }>("SELECT details FROM audit_log WHERE action = 'dashboard.bundle_export' ORDER BY id DESC LIMIT 1");
    expect(logged?.details).toMatchObject({ version: 'draft' });
  });

  it('plans and imports an uploaded bundle', async () => {
    const zip = zipBundle((await exportBundle(world.services, ana, 'sales', 'published')).files).toString('base64');
    const plan = await editor.req('POST', '/api/bundles/plan', { zip, name: 'sales-again' });
    expect(plan.status).toBe(200);
    expect(plan.json).toMatchObject({ name: 'sales-again', dashboard: 'new' });
    const done = await editor.req('POST', '/api/bundles/import', { zip, name: 'sales-again', connections: { replica: 'replica' } });
    expect(done.json).toMatchObject({ name: 'sales-again', dashboard: { status: 'created' } });
    expect((await editor.req('POST', '/api/bundles/plan', { zip: Buffer.from('not a zip').toString('base64') })).json).toMatchObject({ code: 'bundle.bad_zip' });
    expect((await viewer.req('POST', '/api/bundles/plan', { zip })).json).toMatchObject({ code: 'bundle.viewer' });
  });
});

describe('the command line', () => {
  it('reads the commands and their switches', () => {
    expect(parseCommandLine(['dashboard', 'export', '--team', 'demo/spain', '--as', 'ana@demo.com', '--name', 'sales', '--out', 'x', '--draft'])).toMatchObject({
      command: 'dashboard',
      action: 'export',
      flags: { team: 'demo/spain', as: 'ana@demo.com', name: 'sales', out: 'x', draft: true },
    });
    expect(parseCommandLine(['dashboard', 'import', 'bundle.zip', '--team', 'demo/spain', '--as', 'a@b.c', '--connection', 'warehouse=replica', '--dry-run'])).toMatchObject({
      target: 'bundle.zip',
      flags: { connection: 'warehouse=replica', 'dry-run': true },
    });
    expect(() => parseCommandLine(['dashboard', 'export', '--dry-run'])).toThrow(/--dry-run does not go with dashboard export/);
  });

  it('writes a bundle into a folder, and again into the same one, keeping what is not the bundle', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'bundle-')), 'sales');
    writeFolder(dir, (await exportBundle(world.services, ana, 'sales', 'published')).files);
    expect(readFileSync(join(dir, 'datasets', 'valid_orders.sql'), 'utf8')).toContain('FROM orders');
    // A repository's own files stay; a file of the bundle that is no longer in it goes.
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main');
    writeFileSync(join(dir, 'README.md'), '# Sales');
    writeFileSync(join(dir, 'datasets', 'gone.sql'), 'SELECT 1');
    writeFolder(dir, (await exportBundle(world.services, ana, 'sales', 'published')).files);
    expect(existsSync(join(dir, 'README.md'))).toBe(true);
    expect(existsSync(join(dir, '.git', 'HEAD'))).toBe(true);
    expect(existsSync(join(dir, 'datasets', 'gone.sql'))).toBe(false);
    // Read back from the folder, its hidden folders left out.
    const back = readBundle(readBundleFrom(dir));
    expect(back.datasets.map((d) => d.name)).toEqual(['valid_orders', 'sales_by_campaign']);
    expect(readBundleFrom(dir).some((f) => f.path.startsWith('.git'))).toBe(false);
    // A folder with other things in it and no bundle is not written over.
    const other = mkdtempSync(join(tmpdir(), 'other-'));
    writeFileSync(join(other, 'notes.txt'), 'mine');
    expect(() => writeFolder(other, [])).toThrow(/not empty and holds no dashboard bundle/);
  });
});
