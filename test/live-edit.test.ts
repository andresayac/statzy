import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { setMember } from '../src/admin.js';
import { createApp } from '../src/app.js';
import { authenticate } from '../src/auth.js';
import { Dashboards } from '../src/dashboards/service.js';
import { numberNodes } from '../src/dashboards/nodes.js';
import { applyTouchEdit, rebaseTouchEdit } from '../src/dashboards/touch.js';
import { splitBlocks } from '../src/dashboards/validate.js';
import { Workspace } from '../src/workspace.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';

/** Several people editing one draft at once (CRE-15): changes made on an older draft, conflicts, and who is there. */

const PAGE = sampleDashboard().html;
const names = (html: string) => splitBlocks(html).map((b) => b.name);
const titleNode = (html: string) => Number(/<h2 data-pt-node="(\d+)" class="title">/.exec(numberNodes(html))![1]);
const kpiNode = (html: string) => Number(/<pt-kpi data-pt-node="(\d+)"/.exec(numberNodes(html))![1]);

describe('a change made on an older draft', () => {
  // Someone else, meanwhile: a new block at the top, and Detail made full width.
  const theirs = applyTouchEdit(applyTouchEdit(PAGE, { op: 'duplicate', block: 'Detail' }, 'copy'), { op: 'move', block: 'Detail (copy)', target: 'Summary', place: 'before' }, 'copy');

  it('is made on the newest one when it touches a block nobody changed: its element is found again', () => {
    const node = titleNode(PAGE);
    // In their version the title has another number: a block was added before it.
    expect(titleNode(theirs)).not.toBe(node);
    const done = rebaseTouchEdit({ op: 'text', node, text: 'Revenue' }, PAGE, theirs, 'copy', false);
    expect(done).toEqual({ html: theirs.replace('<h2 class="title">Sales</h2>', '<h2 class="title">Revenue</h2>') });
    const attrs = rebaseTouchEdit({ op: 'attrs', node: kpiNode(PAGE), attrs: { format: 'money' } }, PAGE, theirs, 'copy', false);
    expect('html' in attrs && attrs.html).toContain('aggregate="sum" format="money"');
  });

  it('stops at a block someone changed, saying which, unless the person keeps theirs', () => {
    const changed = applyTouchEdit(PAGE, { op: 'text', node: titleNode(PAGE), text: 'Their title' }, 'copy');
    const mine = { op: 'attrs' as const, node: kpiNode(PAGE), attrs: { format: 'money' } };
    expect(rebaseTouchEdit(mine, PAGE, changed, 'copy', false)).toEqual({ conflict: { block: 'Summary', gone: false } });
    // Kept: the block as this change left it, over theirs.
    const forced = rebaseTouchEdit(mine, PAGE, changed, 'copy', true);
    expect('html' in forced && forced.html).toContain('format="money"');
    expect('html' in forced && forced.html).toContain('<h2 class="title">Sales</h2>');
    // A block removed meanwhile cannot be changed, not even kept.
    const removed = applyTouchEdit(PAGE, { op: 'remove', block: 'Summary' }, 'copy');
    expect(rebaseTouchEdit(mine, PAGE, removed, 'copy', true)).toEqual({ conflict: { block: 'Summary', gone: true } });
  });

  it('moves, widens and copies blocks as they are now; removes one only if nobody changed it', () => {
    const moved = rebaseTouchEdit({ op: 'move', block: 'Summary', target: 'Detail', place: 'after' }, PAGE, theirs, 'copy', false);
    expect('html' in moved && names(moved.html)).toEqual(['Detail (copy)', 'By campaign', 'Detail', 'Summary']);
    expect(rebaseTouchEdit({ op: 'move', block: 'Summary', target: 'Gone', place: 'after' }, PAGE, theirs, 'copy', false)).toEqual({ conflict: { block: 'Gone', gone: true } });
    const widened = rebaseTouchEdit({ op: 'width', block: 'By campaign', width: 'full' }, PAGE, theirs, 'copy', false);
    expect('html' in widened && widened.html).toContain('data-block="By campaign" data-width="full"');
    const changed = applyTouchEdit(PAGE, { op: 'describe', block: 'Detail', text: 'Every sale' }, 'copy');
    expect(rebaseTouchEdit({ op: 'remove', block: 'Detail' }, PAGE, changed, 'copy', false)).toEqual({ conflict: { block: 'Detail', gone: false } });
    const removed = rebaseTouchEdit({ op: 'remove', block: 'Detail' }, PAGE, changed, 'copy', true);
    expect('html' in removed && names(removed.html)).toEqual(['Summary', 'By campaign']);
    // Removed by them too: nothing left to do.
    const gone = applyTouchEdit(PAGE, { op: 'remove', block: 'Detail' }, 'copy');
    expect(rebaseTouchEdit({ op: 'remove', block: 'Detail' }, PAGE, gone, 'copy', false)).toEqual({ html: gone });
  });
});

describe('editing a draft together', () => {
  const ORIGIN = 'http://localhost';
  let world: World;
  let app: Hono;
  let ana = '';
  let luis = '';
  const req = async (method: string, path: string, body: unknown, who: string) => {
    const res = await app.request(`${ORIGIN}${path}`, {
      method,
      headers: { host: 'localhost', cookie: who, ...(method !== 'GET' ? { origin: ORIGIN } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, json: (await res.json().catch(() => undefined)) as any, cookie: set ? set.split(';')[0]! : who };
  };
  const signIn = async (email: string) => {
    const login = await req('POST', '/api/auth/login', { email, password: PASSWORD }, '');
    await req('POST', '/api/me/team', { team: 'demo/spain' }, login.cookie);
    return login.cookie;
  };
  const draft = async () => (await req('GET', '/api/dashboards/sales?version=draft', undefined, ana)).json;
  const edit = (who: string, edit: unknown, base: number, force?: boolean) =>
    req('POST', '/api/dashboards/sales/edit', { edit, base_version: base, ...(force ? { force: true } : {}) }, who);
  const here = (who: string, client: string, body: Record<string, unknown> = {}) => req('POST', '/api/dashboards/sales/presence', { client, editing: true, ...body }, who);

  beforeAll(async () => {
    world = await buildWorld();
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
    await setMember(world.db, { team: 'demo/spain', email: 'luis@demo.com', role: 'editor' });
    const owner = (await authenticate(world.db, world.tokens.anaSpain))!;
    await new Workspace(world.services, owner).saveDataset(DATASET);
    await new Dashboards(world.services, owner).save({ name: 'sales', doc: sampleDashboard(), source: 'mcp' });
    ana = await signIn('ana@demo.com');
    luis = await signIn('luis@demo.com');
    // The team edits it: Luis too.
    expect((await req('PUT', '/api/dashboards/sales/access', { grants: [{ email: 'luis@demo.com', can_edit: true }] }, ana)).status).toBe(200);
  });

  afterAll(async () => {
    await world?.db.close();
  });

  it('two people change different blocks of the same draft, and both changes stay', async () => {
    const d = await draft();
    const v = d.version.number;
    const node = Number(/<h2 data-pt-node="(\d+)" class="title">/.exec(d.frame_html)![1]);
    expect((await edit(ana, { op: 'text', node, text: 'Ventas' }, v)).json).toEqual({ version: v + 1 });
    // Luis still has version v on screen.
    expect((await edit(luis, { op: 'width', block: 'Detail', width: 'full' }, v)).json).toEqual({ version: v + 2 });
    const now = (await draft()).doc.html;
    expect(now).toContain('<h2 class="title">Ventas</h2>');
    expect(now).toContain('data-block="Detail" data-width="full"');
  });

  it('a change to the block someone just changed asks first, and can be kept over theirs', async () => {
    const d = await draft();
    const v = d.version.number;
    const kpi = Number(/<pt-kpi data-pt-node="(\d+)"/.exec(d.frame_html)![1]);
    const title = Number(/<h2 data-pt-node="(\d+)" class="title">/.exec(d.frame_html)![1]);
    await edit(ana, { op: 'text', node: title, text: 'Ventas del mes' }, v);
    const clash = await edit(luis, { op: 'attrs', node: kpi, attrs: { format: 'money' } }, v);
    expect(clash).toMatchObject({ status: 400, json: { code: 'dashboard.conflict', params: { p1: 'Ana', p2: 'Summary', p3: v + 1 } } });
    const kept = await edit(luis, { op: 'attrs', node: kpi, attrs: { format: 'money' } }, v, true);
    expect(kept.json).toEqual({ version: v + 2 });
    const now = (await draft()).doc.html;
    expect(now).toContain('format="money"');
    // Kept over theirs: the block as Luis left it.
    expect(now).toContain('<h2 class="title">Ventas</h2>');
  });

  it('the look and the assumptions follow the same rule', async () => {
    const owner = (await authenticate(world.db, world.tokens.anaSpain))!;
    const boards = new Dashboards(world.services, owner);
    const d = await boards.get('sales', 'draft');
    await boards.save({ name: 'sales', doc: { ...d.doc, assumptions: ['Sales are net', 'Spain only'] }, source: 'mcp', baseVersion: d.version.number });
    const v = (await draft()).version.number;
    // The assistant adds one while Ana checks another.
    const now = await boards.get('sales', 'draft');
    await boards.save({ name: 'sales', doc: { ...now.doc, assumptions: [...now.doc.assumptions!, 'Without taxes'] }, source: 'ai', baseVersion: v });
    expect((await edit(ana, { op: 'assumptions', keep: ['Spain only'] }, v)).status).toBe(200);
    expect((await draft()).doc.assumptions).toEqual(['Spain only', 'Without taxes']);

    const w = (await draft()).version.number;
    await edit(luis, { op: 'look', look: { accent: 'blue' } }, w);
    expect((await edit(ana, { op: 'look', look: { accent: 'violet' } }, w)).json.code).toBe('dashboard.conflict_look');
    expect((await edit(ana, { op: 'look', look: { accent: 'violet' } }, w, true)).status).toBe(200);
    expect((await draft()).doc.look).toMatchObject({ accent: 'violet' });
  });

  it('shows who else has the draft open, what they edit, and the newest version', async () => {
    const v = (await draft()).version.number;
    const first = await here(ana, 'window-ana-1', { block: 'Summary' });
    expect(first.json).toMatchObject({ draft_version: v, people: [] });
    const seen = await here(luis, 'window-luis-1', { editing: false });
    expect(seen.json.people).toEqual([{ id: expect.any(String), name: 'Ana', editing: true, block: 'Summary' }]);
    expect(seen.json.saved_by).toMatchObject({ name: 'Ana', mine: false });
    // A block is only said while editing.
    expect((await here(ana, 'window-ana-1', { editing: false, block: 'Summary' })).json.people).toEqual([{ id: expect.any(String), name: 'Luis', editing: false, block: null }]);
    // Gone when the window closes, or stops saying it is there.
    await here(luis, 'window-luis-1', { gone: true });
    expect((await here(ana, 'window-ana-1')).json.people).toEqual([]);
    await here(luis, 'window-luis-2');
    await world.db.query("UPDATE dashboard_presence SET seen_at = now() - interval '1 minute' WHERE client = 'window-luis-2'");
    expect((await here(ana, 'window-ana-1')).json.people).toEqual([]);
    // Another person cannot take a window's id.
    await here(ana, 'window-ana-9');
    await here(luis, 'window-ana-9');
    expect((await here(luis, 'window-luis-3')).json.people).toEqual([{ id: expect.any(String), name: 'Ana', editing: true, block: null }]);
  });

  it('is only for people who can edit it', async () => {
    const eva = await signIn('eva@demo.com');
    expect((await here(eva, 'window-eva-1')).status).not.toBe(200);
    expect((await req('POST', '/api/dashboards/sales/presence', { client: 'x' }, ana)).status).toBe(400);
  });
});
