import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Hono } from 'hono';
import { setInstallationAdmin } from '../src/access.js';
import { createApp } from '../src/app.js';
import { staticRoutes } from '../src/http/static.js';
import { listAudit } from '../src/audit.js';
import { applyPendingPlugins, installedOnDisk, installedRecords, installPlugin, packPlugin, readGallery, removePlugin, type Gallery } from '../src/plugin-gallery.js';
import { PluginRegistry } from '../src/plugins.js';
import { zipFiles } from '../src/zip.js';
import { buildWorld, PASSWORD, type World } from './helpers.js';

/**
 * The plugin gallery (CMP-10): an index of zips with their fingerprints, read
 * from a file or over https; a plugin installed from it is checked before it
 * goes in the folder of installed plugins, and loads at the next start.
 */

const folders: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const SHIPPED = resolve('plugins');

/** A plugin folder with one component. */
function writePlugin(root: string, name: string, version = '1.0.0', more: Record<string, unknown> = {}, tag = `pt-${name}-dial`) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const manifest = {
    name,
    version,
    title: `${name} dials`,
    description: 'Dials for a test.',
    entry: 'index.js',
    platform: 1,
    components: [{ tag, title: 'Dial', description: 'A dial.', attributes: { data: { type: 'data', description: 'Data.', required: true } }, example: `<${tag} data="d"></${tag}>` }],
    ...more,
  };
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'index.js'), `platform.defineComponent('${tag}', { render(ctx) { ctx.el.textContent = '${version}'; } });`);
  writeFileSync(join(dir, 'README.md'), `# ${name}`);
  return dir;
}

/** A gallery in a folder: each plugin packed beside its index. */
function gallery(entries: { folder: string; change?: (entry: Record<string, unknown>) => void; zip?: Buffer }[]) {
  const dir = temp('gallery-');
  const plugins = entries.map(({ folder, change, zip }) => {
    const packed = packPlugin(folder);
    const file = `${packed.entry.name}-${packed.entry.version}.zip`;
    writeFileSync(join(dir, file), zip ?? packed.zip);
    const entry: Record<string, unknown> = { ...packed.entry, url: file };
    change?.(entry);
    return entry;
  });
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ plugins }));
  return join(dir, 'index.json');
}

describe('a gallery', () => {
  it('is read from its index, leaving out the entries that are not right', async () => {
    const src = temp('src-');
    const index = gallery([{ folder: writePlugin(src, 'dials') }]);
    const raw = JSON.parse(readFileSync(index, 'utf8')) as { plugins: Record<string, unknown>[] };
    raw.plugins.push({ name: 'BAD NAME' }, { ...raw.plugins[0], title: 'Twice' });
    writeFileSync(index, JSON.stringify(raw));
    const g = await readGallery(index);
    expect(g.url).toBe(pathToFileURL(index).href);
    expect(g.plugins.map((p) => p.name)).toEqual(['dials']);
    expect(g.plugins[0]).toMatchObject({ version: '1.0.0', adds: ['components'], server: false, url: 'dials-1.0.0.zip' });
    expect(g.problems).toEqual([expect.stringMatching(/^entry 2:/), 'entry 3: "dials" is there twice']);
    await expect(readGallery(join(src, 'nothing.json'))).rejects.toMatchObject({ code: 'gallery.not_found' });
    await expect(readGallery('http://example.com/index.json')).rejects.toMatchObject({ code: 'gallery.bad_url' });
  });

  it('packs the same files into the same zip', () => {
    const folder = writePlugin(temp('src-'), 'dials');
    expect(packPlugin(folder).entry.sha256).toBe(packPlugin(folder).entry.sha256);
  });

  it('packs without installed packages or files of other kinds, and says which it left out', () => {
    const folder = writePlugin(temp('src-'), 'dials');
    mkdirSync(join(folder, 'node_modules', 'lib'), { recursive: true });
    writeFileSync(join(folder, 'node_modules', 'lib', 'index.js'), '');
    writeFileSync(join(folder, 'tool.exe'), 'MZ');
    const packed = packPlugin(folder);
    expect(packed.skipped).toEqual(['node_modules/ (a gallery plugin bundles what it needs)', 'tool.exe']);
    expect(packed.zip.includes('node_modules')).toBe(false);
  });

  it('in the repository, is what packing its sources makes', () => {
    const index = JSON.parse(readFileSync('gallery/index.json', 'utf8')) as { plugins: { name: string; version: string; sha256: string; size: number; url: string }[] };
    expect(index.plugins.length).toBeGreaterThan(0);
    for (const p of index.plugins) {
      const packed = packPlugin(join('gallery', 'src', p.name));
      expect(packed.entry, p.name).toMatchObject({ version: p.version, sha256: p.sha256, size: p.size });
      expect(readFileSync(join('gallery', p.url)).equals(packed.zip), p.name).toBe(true);
    }
  });
});

describe('a gallery over http', () => {
  let server: Server;
  let base = '';
  const asked: string[] = [];
  const packed = () => packPlugin(writePlugin(temp('src-'), 'remote'));
  let zip: ReturnType<typeof packPlugin>;
  beforeAll(async () => {
    zip = packed();
    server = createServer((req, res) => {
      asked.push(req.url ?? '');
      if (req.url === '/g/index.json') res.end(JSON.stringify({ plugins: [{ ...zip.entry, url: 'remote-1.0.0.zip' }] }));
      else if (req.url === '/moved/index.json') res.writeHead(302, { location: '/g/index.json' }).end();
      else if (req.url === '/file/index.json') res.writeHead(302, { location: pathToFileURL(resolve('package.json')).href }).end();
      else if (req.url === '/loop/index.json') res.writeHead(302, { location: '/loop/index.json' }).end();
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  it('follows a redirect only where the first address could be read from', async () => {
    expect((await readGallery(`${base}/moved/index.json`)).plugins.map((p) => p.name)).toEqual(['remote']);
    await expect(readGallery(`${base}/file/index.json`)).rejects.toMatchObject({ code: 'gallery.bad_url' });
    await expect(readGallery(`${base}/loop/index.json`)).rejects.toMatchObject({ code: 'gallery.bad_url' });
    expect(asked.filter((u) => u === '/loop/index.json').length).toBeLessThanOrEqual(6);
  });

  it('is read once every few minutes for the admin page, and every time to install from it', async () => {
    asked.length = 0;
    await readGallery(`${base}/g/index.json`, { forList: true });
    await readGallery(`${base}/g/index.json`, { forList: true });
    expect(asked).toEqual(['/g/index.json']);
    await readGallery(`${base}/g/index.json`);
    expect(asked).toEqual(['/g/index.json', '/g/index.json']);
  });

  it('from an https gallery, never downloads a plugin over plain http', async () => {
    const g: Gallery = { url: 'https://gallery.example/index.json', plugins: [{ ...zip.entry, url: `${base}/g/remote-1.0.0.zip` } as Gallery['plugins'][number]], problems: [] };
    await expect(installPlugin({ gallery: g, name: 'remote', shippedDir: SHIPPED, installedDir: join(temp('data-'), 'plugins') })).rejects.toMatchObject({ code: 'gallery.bad_url' });
  });
});

describe('installing from a gallery', () => {
  it('checks a plugin and puts it in the installed folder, where the server loads it at its next start', async () => {
    const src = temp('src-');
    const installed = join(temp('data-'), 'plugins');
    const g = await readGallery(gallery([{ folder: writePlugin(src, 'dials') }]));
    expect(await installPlugin({ gallery: g, name: 'dials', shippedDir: SHIPPED, installedDir: installed })).toEqual({ name: 'dials', version: '1.0.0', replaced: null, server: false });
    expect(installedOnDisk(installed)).toEqual(['dials']);
    expect(existsSync(join(installed, 'dials', 'index.js'))).toBe(true);
    expect(installedRecords(installed)).toEqual([expect.objectContaining({ name: 'dials', version: '1.0.0', sha256: g.plugins[0]!.sha256, gallery: g.url })]);
    const registry = PluginRegistry.load([SHIPPED, installed], () => undefined);
    expect(registry.get('dials')).toMatchObject({ source: 'installed', version: '1.0.0' });
    expect(registry.get('core')).toMatchObject({ source: 'shipped' });
    await expect(installPlugin({ gallery: g, name: 'dials', shippedDir: SHIPPED, installedDir: installed })).rejects.toMatchObject({ code: 'gallery.installed' });

    // A new version replaces it when asked to, at the next start: until then the running server sends the files it loaded.
    const next = await readGallery(gallery([{ folder: writePlugin(temp('src-'), 'dials', '1.1.0') }]));
    expect(await installPlugin({ gallery: next, name: 'dials', shippedDir: SHIPPED, installedDir: installed, upgrade: true })).toMatchObject({ version: '1.1.0', replaced: '1.0.0' });
    expect(readFileSync(registry.file('dials', 'index.js')!, 'utf8')).toContain("'1.0.0'");
    expect(installedOnDisk(installed)).toEqual(['dials']);
    applyPendingPlugins(installed);
    expect(readFileSync(join(installed, 'dials', 'index.js'), 'utf8')).toContain("'1.1.0'");
    expect(PluginRegistry.load([SHIPPED, installed], () => undefined).get('dials')).toMatchObject({ version: '1.1.0' });

    // Removed: gone from what the next start loads, while the running server still sends its files.
    removePlugin({ name: 'dials', installedDir: installed });
    expect(installedOnDisk(installed)).toEqual([]);
    expect(installedRecords(installed)).toEqual([]);
    expect(registry.file('dials', 'index.js')).toBeDefined();
    expect(() => removePlugin({ name: 'dials', installedDir: installed })).toThrow(/was not installed from a gallery/);
    // Installed again before the server starts again: it stays, in the version installed.
    expect(await installPlugin({ gallery: g, name: 'dials', shippedDir: SHIPPED, installedDir: installed })).toMatchObject({ version: '1.0.0' });
    expect(installedOnDisk(installed)).toEqual(['dials']);
    applyPendingPlugins(installed);
    expect(readFileSync(join(installed, 'dials', 'index.js'), 'utf8')).toContain("'1.0.0'");
    removePlugin({ name: 'dials', installedDir: installed });
    applyPendingPlugins(installed);
    expect(existsSync(join(installed, 'dials'))).toBe(false);
    expect(readdirSync(installed)).toEqual(['.installed.json']);
  });

  it('refuses a plugin that is not what the gallery says, or that does not belong', async () => {
    const src = temp('src-');
    const installed = join(temp('data-'), 'plugins');
    const tampered = writePlugin(src, 'tampered');
    const liar = writePlugin(src, 'liar');
    const clashing = writePlugin(src, 'clashing', '1.0.0', {}, 'pt-kpi');
    const future = writePlugin(src, 'future');
    const g = await readGallery(
      gallery([
        { folder: tampered, zip: zipFiles([{ path: 'tampered/plugin.json', text: '{}' }]) },
        { folder: liar, change: (e) => (e['server'] = true) },
        { folder: clashing },
        { folder: future, change: (e) => (e['platform'] = 99) },
      ]),
    );
    const install = (name: string) => installPlugin({ gallery: g, name, shippedDir: SHIPPED, installedDir: installed });
    await expect(install('tampered')).rejects.toMatchObject({ code: 'gallery.fingerprint' });
    await expect(install('liar')).rejects.toMatchObject({ code: 'gallery.mismatch', message: expect.stringMatching(/it has no server code/) });
    await expect(install('clashing')).rejects.toMatchObject({ code: 'gallery.clash', message: expect.stringMatching(/pt-kpi is the plugin "core"'s/) });
    await expect(install('future')).rejects.toMatchObject({ code: 'gallery.newer' });
    await expect(install('nowhere')).rejects.toMatchObject({ code: 'gallery.no_plugin' });
    // Nothing was left behind.
    expect(installedOnDisk(installed)).toEqual([]);

    // The platform's own are never replaced from a gallery.
    const shipped = await readGallery(gallery([{ folder: writePlugin(temp('src-'), 'maps', '9.0.0', {}, 'pt-maps-other') }]));
    await expect(installPlugin({ gallery: shipped, name: 'maps', shippedDir: SHIPPED, installedDir: installed })).rejects.toMatchObject({ code: 'gallery.shipped' });
  });

  it('refuses a zip whose paths climb out of the folder, or that carries files a plugin does not need', async () => {
    const installed = join(temp('data-'), 'plugins');
    const evil = async (files: { path: string; text: string }[]) => {
      const dir = temp('gallery-');
      const zip = zipFiles(files);
      writeFileSync(join(dir, 'evil.zip'), zip);
      const { createHash } = await import('node:crypto');
      const entry = { name: 'evil', version: '1.0.0', title: 'Evil', description: 'Evil.', platform: 1, adds: ['components'], server: false, url: 'evil.zip', size: zip.length, sha256: createHash('sha256').update(zip).digest('hex') };
      writeFileSync(join(dir, 'index.json'), JSON.stringify({ plugins: [entry] }));
      return readGallery(join(dir, 'index.json'));
    };
    const manifest = JSON.stringify({ name: 'evil', version: '1.0.0', title: 'Evil', description: 'Evil.', entry: 'index.js', components: [{ tag: 'pt-evil', title: 'E', description: 'E.', attributes: {}, example: '<pt-evil></pt-evil>' }] });
    const climbing = await evil([
      { path: 'plugin.json', text: manifest },
      { path: 'index.js', text: '' },
      { path: '../outside.js', text: 'boom' },
    ]);
    await expect(installPlugin({ gallery: climbing, name: 'evil', shippedDir: SHIPPED, installedDir: installed })).rejects.toMatchObject({ code: 'gallery.damaged' });
    const program = await evil([
      { path: 'plugin.json', text: manifest },
      { path: 'index.js', text: '' },
      { path: 'tool.exe', text: 'MZ' },
    ]);
    await expect(installPlugin({ gallery: program, name: 'evil', shippedDir: SHIPPED, installedDir: installed })).rejects.toMatchObject({ code: 'gallery.file_type', message: expect.stringMatching(/tool\.exe/) });
    // Server code beside the manifest: the server would skip it at its next start, so it is not installed.
    const flatManifest = JSON.stringify({ name: 'evil', version: '1.0.0', title: 'Evil', description: 'Evil.', server: 'server.js', formats: [{ id: 'evl', title: 'EVL', extension: 'evl', contentType: 'text/plain' }] });
    const flat = await evil([
      { path: 'plugin.json', text: flatManifest },
      { path: 'server.js', text: 'export const formats = {};' },
    ]);
    flat.plugins[0]!.adds = ['formats'];
    flat.plugins[0]!.server = true;
    await expect(installPlugin({ gallery: flat, name: 'evil', shippedDir: SHIPPED, installedDir: installed })).rejects.toMatchObject({ code: 'gallery.bad_manifest', message: expect.stringMatching(/folder of its own/) });
    expect(existsSync(join(installed, '..', 'outside.js'))).toBe(false);
    expect(installedOnDisk(installed)).toEqual([]);
  });

  it('downloads over http from this machine, as from any https address', async () => {
    const dir = temp('gallery-');
    const packed = packPlugin(writePlugin(temp('src-'), 'remote'));
    const server: Server = createServer((req, res) => {
      if (req.url === '/g/index.json') res.end(JSON.stringify({ plugins: [{ ...packed.entry, url: 'remote-1.0.0.zip' }] }));
      else if (req.url === '/g/remote-1.0.0.zip') res.end(packed.zip);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as AddressInfo).port;
      const g: Gallery = await readGallery(`http://127.0.0.1:${port}/g/index.json`);
      const installed = join(dir, 'plugins');
      await installPlugin({ gallery: g, name: 'remote', shippedDir: SHIPPED, installedDir: installed });
      expect(installedOnDisk(installed)).toEqual(['remote']);
      await expect(readGallery(`http://127.0.0.1:${port}/g/missing.json`)).rejects.toMatchObject({ code: 'gallery.http' });
    } finally {
      server.close();
    }
  });
});

describe('the gallery in the web app', () => {
  let world: World;
  let app: Hono;
  let installed: string;
  let cookie = '';
  const req = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`http://localhost${path}`, {
      method,
      headers: { host: 'localhost', ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin: 'http://localhost' } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };

  beforeAll(async () => {
    world = await buildWorld();
    installed = join(temp('data-'), 'plugins');
    const index = gallery([{ folder: writePlugin(temp('src-'), 'dials') }]);
    world.services = { ...world.services, pluginSetup: { shippedDir: SHIPPED, installedDir: installed, gallery: index, serverPlugins: ['excel', 'sqlite'] } };
    app = createApp(world.services, { host: '127.0.0.1', locale: 'en-US' }).app as unknown as Hono;
  });
  afterAll(async () => {
    await world?.db.close();
  });

  it('is for the installation’s admins: they install and remove, and every organization’s activity says so', async () => {
    await req('POST', '/api/auth/login', { email: 'ana@demo.com', password: PASSWORD });
    expect((await req('GET', '/api/admin/plugins')).status).toBe(404);
    await setInstallationAdmin(world.db, { email: 'ana@demo.com', admin: true });

    const before = (await req('GET', '/api/admin/plugins')).json;
    expect(before['installed'].find((p: { name: string }) => p.name === 'core')).toMatchObject({ source: 'shipped', adds: ['components'] });
    expect(before['installed'].find((p: { name: string }) => p.name === 'sqlite')).toMatchObject({ adds: ['connectors'], server: true });
    expect(before['gallery']).toMatchObject({ error: null, plugins: [expect.objectContaining({ name: 'dials', status: 'available' })] });

    expect((await req('POST', '/api/admin/plugins/install', { name: 'dials' })).json).toMatchObject({ name: 'dials', version: '1.0.0', server: false });
    const after = (await req('GET', '/api/admin/plugins')).json;
    // Installed, but the server loads it at its next start.
    expect(after['pending']).toEqual([{ name: 'dials', version: '1.0.0', skipped: null }]);
    expect(after['gallery']['plugins'][0]).toMatchObject({ status: 'installed' });
    expect((await req('POST', '/api/admin/plugins/install', { name: 'dials' })).json).toMatchObject({ code: 'gallery.installed' });

    expect((await req('DELETE', '/api/admin/plugins/dials')).json).toEqual({ ok: true });
    expect((await req('DELETE', '/api/admin/plugins/core')).json).toMatchObject({ code: 'gallery.not_installed' });
    const org = (await world.db.query<{ id: string }>("SELECT id FROM organizations WHERE slug = 'demo'"))[0]!;
    const { entries } = await listAudit(world.db, { organizationId: org.id });
    expect(entries.filter((e) => e.action.startsWith('plugin.')).map((e) => [e.action, e.target])).toEqual([
      ['plugin.remove', 'dials'],
      ['plugin.install', 'dials'],
    ]);
  });
});

describe('a plugin’s files in the browser', () => {
  it('are served by the path the frame asks for, pictures of every kind, never its server code', async () => {
    const root = temp('plugins-');
    const dir = join(root, 'dotted');
    mkdirSync(join(dir, 'dist', 'v1.2'), { recursive: true });
    mkdirSync(join(dir, 'server'), { recursive: true });
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'dotted',
        version: '1.0.0',
        title: 'Dotted',
        description: 'Dots in its paths.',
        entry: './dist/v1.2/index.min.js',
        server: 'server/index.js',
        formats: [{ id: 'dot', title: 'DOT', extension: 'dot', contentType: 'text/plain' }],
        components: [{ tag: 'pt-dotted', title: 'D', description: 'D.', attributes: {}, example: '<pt-dotted></pt-dotted>' }],
      }),
    );
    writeFileSync(join(dir, 'dist', 'v1.2', 'index.min.js'), "platform.defineComponent('pt-dotted', { render() {} });");
    writeFileSync(join(dir, 'dist', 'logo.webp'), 'RIFF');
    writeFileSync(join(dir, 'server', 'index.js'), 'export const formats = {};');
    const registry = PluginRegistry.load([SHIPPED, root], () => undefined);
    expect(registry.get('dotted')).toBeDefined();
    const app = new Hono();
    staticRoutes(app, registry);
    const frame = await (await app.request('http://localhost/frame?plugins=dotted')).text();
    expect(frame).toContain('/plugins/dotted/dist/v1.2/index.min.js');
    expect(frame).not.toContain('/plugins/dotted/./');
    expect((await app.request('http://localhost/plugins/dotted/dist/v1.2/index.min.js')).status).toBe(200);
    const picture = await app.request('http://localhost/plugins/dotted/dist/logo.webp');
    expect([picture.status, picture.headers.get('content-type')]).toEqual([200, 'image/webp']);
    expect((await app.request('http://localhost/plugins/dotted/server/index.js')).status).toBe(404);
  });
});
