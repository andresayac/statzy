import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from '../src/app.js';
import { authenticate, type Principal } from '../src/auth.js';
import { assetIdsIn, imageType } from '../src/dashboards/assets.js';
import { Dashboards } from '../src/dashboards/service.js';
import { MAX_ASSET_BYTES } from '../src/shared/assets.js';
import { buildWorld, DATASET, PASSWORD, sampleDashboard, type World } from './helpers.js';
import { Workspace } from '../src/workspace.js';

/** Images uploaded to a dashboard: read by their bytes, kept with it, and sent with its page as data: addresses. */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const png = (extra: number) => Uint8Array.from([...PNG, extra]);
const bytes = (text: string) => new TextEncoder().encode(text);

describe('an image', () => {
  it('is known by its first bytes, never SVG or anything else', () => {
    expect(imageType(PNG)).toBe('image/png');
    expect(imageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(bytes('GIF89a....'))).toBe('image/gif');
    expect(imageType(bytes('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '))).toBe('image/webp');
    expect(imageType(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(imageType(bytes('<html>'))).toBeNull();
    expect(imageType(new Uint8Array())).toBeNull();
  });

  it('is named in a page by pt-image’s src, once', () => {
    const html = `<section data-block="A"><pt-image src="0123456789abcdef" alt="Logo"></pt-image><pt-image alt="x" src='0123456789abcdef'></pt-image>
      <pt-image src="https://example.com/x.png" alt="x"></pt-image><pt-kpi src="aaaaaaaaaaaaaaaa"></pt-kpi><pt-image src="ffffffffffffffff" alt="y"></pt-image></section>`;
    expect(assetIdsIn(html)).toEqual(['0123456789abcdef', 'ffffffffffffffff']);
  });
});

describe('a dashboard’s images', () => {
  let world: World;
  const who: Record<string, Principal> = {};
  const boards = (name: string) => new Dashboards(world.services, who[name]!);
  beforeAll(async () => {
    world = await buildWorld();
    who['ana'] = (await authenticate(world.db, world.tokens.anaSpain))!;
    who['luis'] = (await authenticate(world.db, world.tokens.luisSpain))!;
    await new Workspace(world.services, who['ana']!).saveDataset(DATASET);
    const doc = sampleDashboard();
    const saved = await boards('ana').save({ name: 'sales', doc, source: 'web' });
    await boards('ana').publish('sales', 'team', saved.version);
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('are kept by those who may change it, once each, within their limits', async () => {
    const first = await boards('ana').addAsset('sales', 'C:\\fakepath\\logo<1>.png', png(1));
    expect(first).toMatchObject({ name: 'logo1.png', mime: 'image/png', size: PNG.length + 1 });
    expect(first.id).toMatch(/^[a-f0-9]{16}$/);
    // The same image again is the one kept.
    expect((await boards('ana').addAsset('sales', 'again.png', png(1))).id).toBe(first.id);
    expect((await boards('ana').assets('sales')).map((a) => a.id)).toEqual([first.id]);
    await expect(boards('ana').addAsset('sales', 'x.svg', bytes('<svg/>'))).rejects.toMatchObject({ code: 'asset.type' });
    const big = new Uint8Array(MAX_ASSET_BYTES + 1);
    big.set(PNG);
    await expect(boards('ana').addAsset('sales', 'big.png', big)).rejects.toMatchObject({ code: 'asset.too_large' });
    // A reader sees the page, not its images' list, and adds none.
    await expect(boards('luis').assets('sales')).rejects.toMatchObject({ code: 'dashboard.cannot_edit' });
    await expect(boards('luis').addAsset('sales', 'x.png', png(2))).rejects.toMatchObject({ code: 'dashboard.cannot_edit' });
  });

  it('go with its page, only those it shows, as data: addresses, to whoever sees it', async () => {
    const shown = await boards('ana').addAsset('sales', 'shown.png', png(3));
    const other = await boards('ana').addAsset('sales', 'other.png', png(4));
    const html = `<section data-block="Logo"><pt-image src="${shown.id}" alt="Logo"></pt-image><pt-image src="0000000000000000" alt="Gone"></pt-image></section>`;
    const urls = await boards('luis').assetsOf('sales', html);
    expect(Object.keys(urls)).toEqual([shown.id]);
    expect(urls[shown.id]).toBe(`data:image/png;base64,${Buffer.from(png(3)).toString('base64')}`);
    expect(other.id in urls).toBe(false);
    expect(await boards('luis').assetsOf('sales', '<section data-block="A"></section>')).toEqual({});
  });

  it('are copied with it, and taken away by its editors', async () => {
    const kept = await boards('ana').assets('sales');
    await boards('ana').duplicate('sales', { name: 'sales-copy', copyLabel: 'copy' });
    expect((await boards('ana').assets('sales-copy')).map((a) => a.id)).toEqual(kept.map((a) => a.id));
    expect(await boards('ana').removeAsset('sales-copy', kept[0]!.id)).toEqual({ removed: true });
    expect(await boards('ana').removeAsset('sales-copy', kept[0]!.id)).toEqual({ removed: false });
    // The original keeps its own.
    expect((await boards('ana').assets('sales')).length).toBe(kept.length);
  });

  it('are uploaded over HTTP as the file itself, and the page comes with those it shows', async () => {
    const app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
    let cookie = '';
    const req = async (method: string, path: string, body?: string | Uint8Array<ArrayBuffer>, type = 'application/json') => {
      const res = await app.request(`http://localhost${path}`, {
        method,
        headers: { host: 'localhost', ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin: 'http://localhost', 'content-type': type } : {}) },
        ...(body !== undefined ? { body } : {}),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
    await req('POST', '/api/auth/login', JSON.stringify({ email: 'ana@demo.com', password: PASSWORD }));
    await req('POST', '/api/me/team', JSON.stringify({ team: 'demo/spain' }));
    const up = await req('POST', '/api/dashboards/sales/assets?name=logo.png', png(9), 'image/png');
    expect(up.status).toBe(200);
    const id = up.json['id'] as string;
    const html = `<section data-block="Logo"><pt-image src="${id}" alt="Our logo"></pt-image></section>`;
    await boards('ana').save({ name: 'sales', doc: { ...sampleDashboard(), html }, source: 'web' });
    const page = await req('GET', '/api/dashboards/sales?version=draft');
    expect(page.json['assets']).toEqual({ [id]: `data:image/png;base64,${Buffer.from(png(9)).toString('base64')}` });
    const list = await req('GET', '/api/dashboards/sales/assets');
    expect((list.json['assets'] as { id: string }[]).some((a) => a.id === id)).toBe(true);
    expect((await req('DELETE', `/api/dashboards/sales/assets/${id}`)).json).toEqual({ removed: true });
    expect((await req('POST', '/api/dashboards/sales/assets?name=x.txt', 'hello', 'text/plain')).json['code']).toBe('asset.type');
  });

  it('are named by an id the page checks', async () => {
    const saving = boards('ana').save({ name: 'sales', doc: { ...sampleDashboard(), html: '<section data-block="Logo"><pt-image src="https://example.com/logo.png" alt="Logo"></pt-image></section>' }, source: 'web' });
    await expect(saving).rejects.toThrow(/src="https:\/\/example.com\/logo.png" must be the id of an image uploaded to this dashboard/);
    // Without one, the block waits for its image.
    await boards('ana').save({ name: 'sales', doc: { ...sampleDashboard(), html: '<section data-block="Logo"><pt-image alt="Logo"></pt-image></section>' }, source: 'web' });
  });
});
