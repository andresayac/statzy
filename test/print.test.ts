import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import type { PageRenderer, PdfPage } from '../src/render.js';
import { UserError } from '../src/errors.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/*
 * Download › PDF: the dashboard as the person sees it, drawn by the server's
 * browser (here a stand-in that keeps what it was asked to draw: the browser
 * itself is tested in render.test.ts). Without a browser the server says so,
 * and the web app prints the page itself.
 */

const ORIGIN = 'http://localhost';
let world: World;
let app: Hono;
let bare: Hono;
let ana = '';
let luis = '';
const printed: PdfPage[] = [];
let available = true;
/** What the stand-in browser fails with, when it does. */
let failure: Error | null = null;

const renderer: PageRenderer = {
  available: async () => available,
  pdf: async (page) => {
    if (failure) throw failure;
    printed.push(page);
    return Buffer.from('%PDF-1.7 test');
  },
  screenshot: async () => {
    throw new Error('not used');
  },
  close: async () => undefined,
};

const req = async (on: Hono, path: string, cookie: string, method = 'GET', body?: unknown) => {
  const res = await on.request(`${ORIGIN}${path}`, {
    method,
    headers: { host: 'localhost', cookie, ...(method !== 'GET' ? { origin: ORIGIN, 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  let json: unknown;
  try {
    json = JSON.parse(buffer.toString());
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, buffer, json, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? cookie };
};

async function signIn(on: Hono, email: string) {
  const cookie = (await req(on, '/api/auth/login', '', 'POST', { email, password: PASSWORD })).cookie;
  await req(on, '/api/me/team', cookie, 'POST', { team: 'demo/spain' });
  return cookie;
}

const TABS = `<section data-block="Summary" data-tab="main"><h2 class="title">Sales</h2></section>
<section data-block="Trend" data-tab="detail"><p>Later</p></section>`;

beforeAll(async () => {
  world = await buildWorld();
  const who = (await authenticate(world.db, world.tokens.anaSpain))!;
  await new Workspace(world.services, who).saveDataset(DATASET);
  await new Dashboards(world.services, who).save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
  await new Dashboards(world.services, who).save({
    name: 'tabs',
    doc: { ...sampleDashboard(), title: 'Tabs', tabs: [{ id: 'main', label: 'Main' }, { id: 'detail', label: 'Detail' }], html: TABS },
    source: 'mcp',
  });
  app = createApp({ ...world.services, renderer }, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  bare = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  ana = await signIn(app, 'ana@demo.com');
  luis = await signIn(app, 'luis@demo.com');
});

afterAll(async () => {
  await world?.db.close();
});

describe('GET /api/dashboards/:name/pdf', () => {
  it('draws the version on screen, as its reader sees it, on the team’s paper, and downloads it', async () => {
    printed.length = 0;
    const res = await req(app, '/api/dashboards/sales/pdf?version=draft', ana);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="sales-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.buffer.toString()).toBe('%PDF-1.7 test');
    const page = printed[0]!;
    expect(page.heading.title).toBe(sampleDashboard().title);
    // The test team reads numbers as en-US: its paper is Letter.
    expect(page.paper).toBe('letter');
    expect(page.html).toContain('data-pt-node');
    expect(Object.keys(page.data).length).toBeGreaterThan(0);
    expect(page.footer).toContain(sampleDashboard().title);
  });

  it('draws the tab on screen, and says which in the heading', async () => {
    printed.length = 0;
    expect((await req(app, '/api/dashboards/tabs/pdf?version=draft&tab=detail', ana)).status).toBe(200);
    expect(printed[0]!.tab).toBe('detail');
    expect(printed[0]!.heading.lines.join(' ')).toContain('Detail');
    printed.length = 0;
    await req(app, '/api/dashboards/tabs/pdf?version=draft', ana);
    expect(printed[0]!.tab).toBe('main');
  });

  it('never draws what its reader cannot see', async () => {
    // Luis is not an editor of Ana's draft, which is not published.
    const res = await req(app, '/api/dashboards/sales/pdf?version=draft', luis);
    expect(res.status).toBe(404);
  });

  it('says so when the server has no browser, so the web app prints the page itself', async () => {
    const cookie = await signIn(bare, 'ana@demo.com');
    expect(await req(bare, '/api/dashboards/sales/pdf?version=draft', cookie)).toMatchObject({ status: 503, json: { code: 'pdf.unavailable' } });
    available = false;
    expect(await req(app, '/api/dashboards/sales/pdf?version=draft', ana)).toMatchObject({ status: 503, json: { code: 'pdf.unavailable' } });
    available = true;
  });

  it('says to try again when the browser is busy or the drawing took too long, so the web app prints the page itself', async () => {
    const cookie = await signIn(app, 'ana@demo.com');
    try {
      for (const code of ['render.busy', 'render.timeout']) {
        failure = new UserError('Not now.', 'invalid', code);
        const res = await req(app, '/api/dashboards/sales/pdf?version=draft', cookie);
        expect(res, code).toMatchObject({ status: 503, json: { code } });
        expect(res.headers.get('retry-after')).toBe('30');
      }
      // Anything else is the server's own failure.
      failure = new Error('The page could not be drawn');
      expect((await req(app, '/api/dashboards/sales/pdf?version=draft', cookie)).status).toBe(500);
    } finally {
      failure = null;
    }
  });

  it('prints at most ten PDFs per person in ten minutes', async () => {
    const cookie = await signIn(app, 'ana@demo.com');
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await req(app, '/api/dashboards/sales/pdf?version=draft', cookie)).status;
    expect(last).toBe(429);
  });
});
