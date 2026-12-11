import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { UserError } from './errors.js';
import { log } from './log.js';
import { outboundFetch } from './outbound.js';
import { folderProblems, parseManifest, PLATFORM_CONTRACT, pluginClashes, PluginRegistry } from './plugins.js';
import { ZipReader, zipFiles } from './zip.js';

/**
 * The plugin gallery: an index of plugins others wrote, each a zip at an
 * address with its fingerprint (sha256). An installation admin installs one
 * from the web app or the command line: the zip is downloaded, its
 * fingerprint checked, its files unpacked within limits and its manifest read
 * as the server will, before it goes in the folder of installed plugins
 * (DATA_DIR/plugins). It loads when the server starts again; its server code
 * still runs only if SERVER_PLUGINS names it.
 *
 * An index is JSON: { "plugins": [ { name, version, title, description,
 * author, homepage, license, platform, adds, server, url, sha256, size } ] }.
 * `plugin pack` writes a plugin's zip and its entry. A url is absolute, or
 * relative to the index's own address.
 */

/** What a plugin adds, as a gallery says it. */
export const PLUGIN_ADDS = ['components', 'themes', 'connectors', 'formats'] as const;

const EntrySchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    version: z.string().min(1).max(40),
    title: z.string().min(1).max(80),
    description: z.string().min(1).max(1000),
    author: z.string().min(1).max(120).optional(),
    homepage: z.string().url().max(500).optional(),
    license: z.string().min(1).max(60).optional(),
    platform: z.number().int().min(1),
    adds: z.array(z.enum(PLUGIN_ADDS)).min(1),
    /** It has code that runs in the server (connectors, formats). */
    server: z.boolean(),
    url: z.string().min(1).max(1000),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().min(1),
  })
  .strict();
export type GalleryEntry = z.infer<typeof EntrySchema>;

/** A gallery's index as read: its plugins, and the entries that could not be read. */
export interface Gallery {
  url: string;
  plugins: GalleryEntry[];
  problems: string[];
}

/** Bytes a gallery's index may have. */
const MAX_INDEX = 2 * 1024 * 1024;
/** Bytes a plugin's zip may have, and unpacked. */
export const MAX_PACKAGE = 20 * 1024 * 1024;
const MAX_UNPACKED = 60 * 1024 * 1024;
const MAX_FILES = 1000;
/** Longest a download may take. */
const DOWNLOAD_MS = 60_000;
/** Longest the admin page waits for the gallery's index, and how long it keeps one it read. */
const LIST_MS = 10_000;
const LIST_KEEP_MS = 5 * 60_000;
/** Files a plugin may carry: code, styles, data, pictures, fonts and texts. */
const FILE_TYPES = new Set(['.js', '.mjs', '.cjs', '.json', '.css', '.map', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.woff', '.woff2', '.txt', '.md']);
const PLAIN_FILES = /^(LICENSE|LICENCE|NOTICE|README|CHANGELOG|AUTHORS)$/i;
/** Where the folder of installed plugins says what came from where. */
const RECORD = '.installed.json';

/** An address as the platform reads it: https anywhere, http only on this machine, or a file. */
function checkedUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new UserError(`"${url}" is not an address.`, 'invalid', 'gallery.bad_url', { p1: url });
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol === 'https:' || u.protocol === 'file:' || (u.protocol === 'http:' && local)) return u;
  throw new UserError(`A gallery is read over https (or from a file): ${url} is not.`, 'invalid', 'gallery.bad_url', { p1: url });
}

/** The address of a gallery given as a path or an address. */
export function galleryUrl(source: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? source : pathToFileURL(resolve(source)).href;
}

/** Bytes at an address, at most max: a file, or a download with a time limit, each redirect checked as the first address. */
async function fetchBytes(url: string, max: number, what: string, timeoutMs = DOWNLOAD_MS): Promise<Buffer> {
  const u = checkedUrl(url);
  if (u.protocol === 'file:') {
    const path = fileURLToPath(u);
    if (!existsSync(path)) throw new UserError(`There is no ${what} at ${path}.`, 'invalid', 'gallery.not_found', { p1: path });
    if (statSync(path).size > max) throw new UserError(`The ${what} is larger than ${Math.round(max / 1048576)} MB.`, 'invalid', 'gallery.too_large', { p1: Math.round(max / 1048576) });
    return readFileSync(path);
  }
  let res: Response;
  const signal = AbortSignal.timeout(timeoutMs);
  // Each redirect is checked before it is followed, as the first address was: never from https to plain http or a file.
  for (let at = u, hop = 0; ; hop++) {
    try {
      // Never to a metadata service, nor (when the installation closes them) to a private network.
      res = await outboundFetch(at, { signal, redirect: 'manual' });
    } catch (err) {
      throw new UserError(`Could not reach ${at.origin} for the ${what} (${err instanceof Error ? err.message : err}).`, 'invalid', 'gallery.unreachable', { p1: at.origin });
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) break;
    await res.body?.cancel().catch(() => undefined);
    const next = checkedUrl(new URL(location, at).href);
    if (hop >= 5 || next.protocol === 'file:' || (at.protocol === 'https:' && next.protocol !== 'https:')) {
      throw new UserError(`The ${what} at ${url} sends to ${next.href}, which is not read from there.`, 'invalid', 'gallery.bad_url', { p1: next.href });
    }
    at = next;
  }
  if (!res.ok) throw new UserError(`The ${what} at ${url} answered ${res.status}.`, 'invalid', 'gallery.http', { p1: url, p2: res.status });
  // Read in pieces, so a server that sends more than it said stops at the limit.
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new UserError(`The ${what} is larger than ${Math.round(max / 1048576)} MB.`, 'invalid', 'gallery.too_large', { p1: Math.round(max / 1048576) });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** Indexes read for the admin page, by address: a page that opens again does not wait for the gallery each time. */
const listed = new Map<string, { at: number; gallery: Promise<Gallery> }>();

/**
 * Reads a gallery's index. Entries that are not right are left out, each with its reason. To list it (the admin page),
 * one read in the last few minutes is enough, and a gallery out of reach is not waited for long.
 */
export async function readGallery(source: string, o: { forList?: boolean } = {}): Promise<Gallery> {
  if (!o.forList) return readIndex(source, DOWNLOAD_MS);
  const now = Date.now();
  const hit = listed.get(source);
  if (hit && now - hit.at < LIST_KEEP_MS) return hit.gallery;
  const gallery = readIndex(source, LIST_MS);
  listed.set(source, { at: now, gallery });
  gallery.catch(() => listed.delete(source));
  return gallery;
}

async function readIndex(source: string, timeoutMs: number): Promise<Gallery> {
  const url = galleryUrl(source);
  const bytes = await fetchBytes(url, MAX_INDEX, 'gallery index', timeoutMs);
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new UserError(`The gallery index at ${url} is not JSON.`, 'invalid', 'gallery.not_json', { p1: url });
  }
  const list = json && typeof json === 'object' && Array.isArray((json as { plugins?: unknown }).plugins) ? (json as { plugins: unknown[] }).plugins : null;
  if (!list) throw new UserError(`The gallery index at ${url} has no "plugins" list.`, 'invalid', 'gallery.no_list', { p1: url });
  const plugins: GalleryEntry[] = [];
  const problems: string[] = [];
  for (const [i, item] of list.slice(0, 500).entries()) {
    const read = EntrySchema.safeParse(item);
    if (!read.success) {
      problems.push(`entry ${i + 1}: ${z.prettifyError(read.error).split('\n').join(' ')}`);
      continue;
    }
    if (plugins.some((p) => p.name === read.data.name)) {
      problems.push(`entry ${i + 1}: "${read.data.name}" is there twice`);
      continue;
    }
    plugins.push(read.data);
  }
  return { url, plugins, problems };
}

/** What the folder of installed plugins says it holds: each one's version, fingerprint and gallery. */
export interface InstalledRecord {
  name: string;
  version: string;
  sha256: string;
  gallery: string;
  installed_at: string;
}

export function installedRecords(dir: string): InstalledRecord[] {
  try {
    const list = JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) as unknown;
    return Array.isArray(list) ? (list as InstalledRecord[]).filter((r) => r && typeof r.name === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecords(dir: string, records: InstalledRecord[]) {
  writeFileSync(join(dir, RECORD), `${JSON.stringify(records.sort((a, b) => a.name.localeCompare(b.name)), null, 2)}\n`);
}

/** What a manifest adds, in the gallery's words. */
export function addsOf(p: Record<(typeof PLUGIN_ADDS)[number], readonly unknown[]>): (typeof PLUGIN_ADDS)[number][] {
  return PLUGIN_ADDS.filter((k) => p[k].length > 0);
}

/** A zip's files, as a plugin's folder: at its top, or inside one folder; refused when a path or a kind of file is not right. */
function unpack(bytes: Buffer, name: string): Map<string, Buffer> {
  const errors = {
    damaged: () => new UserError(`The plugin "${name}" is not a zip that can be read.`, 'invalid', 'gallery.damaged', { p1: name }),
    tooLarge: () => new UserError(`The plugin "${name}" unpacks to more than ${MAX_UNPACKED / 1048576} MB.`, 'invalid', 'gallery.too_large', { p1: MAX_UNPACKED / 1048576 }),
    zip64: () => new UserError(`The plugin "${name}" is too large a zip.`, 'invalid', 'gallery.too_large', { p1: MAX_UNPACKED / 1048576 }),
    encrypted: () => new UserError(`The plugin "${name}" is an encrypted zip.`, 'invalid', 'gallery.damaged', { p1: name }),
  };
  const zip = new ZipReader(bytes, { budget: MAX_UNPACKED, maxEntries: MAX_FILES, errors });
  const files = zip.names().filter((n) => !n.endsWith('/'));
  // The plugin's folder may be the zip's top, or one folder in it (name/plugin.json).
  const prefix = files.includes('plugin.json') ? '' : files.every((f) => f.startsWith(`${name}/`)) && files.includes(`${name}/plugin.json`) ? `${name}/` : null;
  if (prefix === null) throw new UserError(`The plugin "${name}" has no plugin.json at its top.`, 'invalid', 'gallery.no_manifest', { p1: name });
  const out = new Map<string, Buffer>();
  const refused: string[] = [];
  for (const full of files) {
    const path = full.slice(prefix.length);
    const parts = path.split('/');
    // Nothing that climbs out of the folder, starts at a root or a drive, or hides (dot files, __MACOSX).
    if (!path || path.includes('\\') || /^[a-z]:/i.test(path) || parts.some((p) => p === '' || p === '.' || p === '..')) throw errors.damaged();
    if (parts.some((p) => p.startsWith('.') || p === '__MACOSX')) continue;
    const base = parts.at(-1)!;
    if (!FILE_TYPES.has(extname(base).toLowerCase()) && !PLAIN_FILES.test(base)) {
      refused.push(path);
      continue;
    }
    out.set(path, zip.get(full)!);
  }
  if (refused.length) {
    throw new UserError(`The plugin "${name}" carries files a plugin does not need: ${refused.slice(0, 5).join(', ')}.`, 'invalid', 'gallery.file_type', { p1: name, p2: refused.slice(0, 5).join(', ') });
  }
  return out;
}

/** What else in the registry the new plugin would clash with: a tag, a kind, a scheme, a format. */
/**
 * Installs (or, with upgrade, replaces) a plugin of a gallery in the folder of
 * installed plugins. It loads when the server starts again.
 */
export async function installPlugin(o: {
  gallery: Gallery;
  name: string;
  shippedDir: string;
  installedDir: string;
  upgrade?: boolean;
}): Promise<{ name: string; version: string; replaced: string | null; server: boolean }> {
  const entry = o.gallery.plugins.find((p) => p.name === o.name);
  if (!entry) throw new UserError(`The gallery has no plugin "${o.name}".`, 'not_found', 'gallery.no_plugin', { p1: o.name });
  if (entry.platform > PLATFORM_CONTRACT) {
    throw new UserError(`"${entry.name}" ${entry.version} needs a newer platform (contract ${entry.platform}; this one knows up to ${PLATFORM_CONTRACT}).`, 'invalid', 'gallery.newer', {
      p1: entry.name,
      p2: entry.platform,
    });
  }
  if (existsSync(join(o.shippedDir, entry.name))) {
    throw new UserError(`"${entry.name}" comes with the platform: it cannot be installed over it.`, 'invalid', 'gallery.shipped', { p1: entry.name });
  }
  const target = join(o.installedDir, entry.name);
  const before = installedRecords(o.installedDir).find((r) => r.name === entry.name);
  // Removed since the server started: installing it again is not installing over it.
  if (existsSync(target) && !existsSync(removalOf(o.installedDir, entry.name)) && !o.upgrade) {
    throw new UserError(`"${entry.name}" is already installed${before ? ` (${before.version})` : ''}.`, 'invalid', 'gallery.installed', { p1: entry.name, p2: before?.version ?? '' });
  }

  // The zip, as the gallery describes it: from a gallery on the internet, over https only (never a file or this machine).
  const zipUrl = new URL(entry.url, o.gallery.url);
  if (new URL(o.gallery.url).protocol === 'https:' && zipUrl.protocol !== 'https:') {
    throw new UserError(`A gallery read over https gives its plugins over https: ${zipUrl.href} is not.`, 'invalid', 'gallery.bad_url', { p1: zipUrl.href });
  }
  const bytes = await fetchBytes(zipUrl.href, Math.min(entry.size, MAX_PACKAGE), `plugin "${entry.name}"`);
  const sum = createHash('sha256').update(bytes).digest('hex');
  if (sum !== entry.sha256 || bytes.length !== entry.size) {
    throw new UserError(`The plugin "${entry.name}" that was downloaded is not the one the gallery describes (its fingerprint differs): it was not installed.`, 'invalid', 'gallery.fingerprint', {
      p1: entry.name,
    });
  }
  const files = unpack(bytes, entry.name);

  // Its manifest, read as the server will read it, and what the gallery says of it.
  let manifest: ReturnType<typeof parseManifest>;
  try {
    manifest = parseManifest(JSON.parse(files.get('plugin.json')!.toString('utf8')));
  } catch {
    throw new UserError(`The plugin "${entry.name}" has a plugin.json that is not JSON.`, 'invalid', 'gallery.bad_manifest', { p1: entry.name, p2: 'not JSON' });
  }
  if ('problems' in manifest) {
    throw new UserError(`The plugin "${entry.name}" cannot load: ${manifest.problems.join('; ')}`, 'invalid', 'gallery.bad_manifest', { p1: entry.name, p2: manifest.problems.join('; ') });
  }
  const m = manifest.manifest;
  const wrong: string[] = [];
  if (m.name !== entry.name) wrong.push(`its name is "${m.name}"`);
  if (m.version !== entry.version) wrong.push(`its version is ${m.version}`);
  if (Boolean(m.server) !== entry.server) wrong.push(m.server ? 'it has server code' : 'it has no server code');
  if (addsOf(m).join() !== [...entry.adds].sort((a, b) => PLUGIN_ADDS.indexOf(a) - PLUGIN_ADDS.indexOf(b)).join()) wrong.push(`it adds ${addsOf(m).join(', ')}`);
  // Its folder as the server will read it, so it does not install fine and then stay unloaded.
  const misplaced = folderProblems(target, m, (path) => files.has(path));
  if (misplaced.length) {
    throw new UserError(`The plugin "${entry.name}" cannot load: ${misplaced.join('; ')}`, 'invalid', 'gallery.bad_manifest', { p1: entry.name, p2: misplaced.join('; ') });
  }
  if (wrong.length) {
    throw new UserError(`The plugin "${entry.name}" is not what the gallery says: ${wrong.join('; ')}.`, 'invalid', 'gallery.mismatch', { p1: entry.name, p2: wrong.join('; ') });
  }
  const others = PluginRegistry.load([o.shippedDir, o.installedDir], () => undefined)
    .list()
    .filter((p) => p.name !== entry.name);
  const clash = pluginClashes(m, others);
  if (clash.length) {
    throw new UserError(`The plugin "${entry.name}" would clash with what is installed: ${clash.join('; ')}.`, 'invalid', 'gallery.clash', { p1: entry.name, p2: clash.join('; ') });
  }

  // Written beside the folder, then put in its place: a failure leaves the plugin as it was. Over a plugin already in
  // its folder, the new version waits beside it until the server starts again (applyPendingPlugins): the running
  // server keeps sending browsers the files of the version it loaded.
  mkdirSync(o.installedDir, { recursive: true });
  const staging = join(o.installedDir, `.staging-${randomBytes(6).toString('hex')}`);
  const next = nextOf(o.installedDir, entry.name);
  try {
    for (const [path, data] of files) {
      const full = resolve(staging, path);
      if (!full.startsWith(resolve(staging) + sep)) throw new UserError(`The plugin "${entry.name}" is not a zip that can be read.`, 'invalid', 'gallery.damaged', { p1: entry.name });
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, data);
    }
    if (existsSync(target)) {
      rmSync(next, { recursive: true, force: true });
      renameSync(staging, next);
      rmSync(removalOf(o.installedDir, entry.name), { force: true });
    } else renameSync(staging, target);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const records = installedRecords(o.installedDir).filter((r) => r.name !== entry.name);
  records.push({ name: entry.name, version: entry.version, sha256: entry.sha256, gallery: o.gallery.url, installed_at: new Date().toISOString() });
  saveRecords(o.installedDir, records);
  return { name: entry.name, version: entry.version, replaced: before && before.version !== entry.version ? before.version : null, server: entry.server };
}

const PLUGIN_NAME = /^[a-z][a-z0-9-]{1,40}$/;
/** The mark that a plugin goes at the next start, beside its folder. */
const removalOf = (dir: string, name: string) => join(dir, `.remove-${name}`);
/** The version of a plugin that takes its place at the next start. */
const nextOf = (dir: string, name: string) => join(dir, `.next-${name}`);

/**
 * Removes a plugin installed from a gallery; the platform's own are not removed. It goes when the server starts again:
 * until then its folder stays, so the running server keeps sending its files to the dashboards that draw it.
 */
export function removePlugin(o: { name: string; installedDir: string }): void {
  const target = join(o.installedDir, o.name);
  if (!PLUGIN_NAME.test(o.name) || !existsSync(target) || existsSync(removalOf(o.installedDir, o.name))) {
    throw new UserError(`"${o.name}" was not installed from a gallery.`, 'not_found', 'gallery.not_installed', { p1: o.name });
  }
  rmSync(nextOf(o.installedDir, o.name), { recursive: true, force: true });
  writeFileSync(removalOf(o.installedDir, o.name), '');
  saveRecords(
    o.installedDir,
    installedRecords(o.installedDir).filter((r) => r.name !== o.name),
  );
}

/** Plugins in the installed folder, by name: what the server loads when it starts again. */
export function installedOnDisk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => !n.startsWith('.') && existsSync(join(dir, n, 'plugin.json')) && !existsSync(removalOf(dir, n)));
}

/**
 * What was removed or installed over since the server last started takes effect, before its plugins load: removed
 * folders go and new versions take their place. Left-overs of an install that stopped half-way go too.
 */
export function applyPendingPlugins(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    try {
      const removed = /^\.remove-(.+)$/.exec(entry)?.[1];
      const next = /^\.next-(.+)$/.exec(entry)?.[1];
      if (removed && PLUGIN_NAME.test(removed)) {
        rmSync(join(dir, removed), { recursive: true, force: true });
        rmSync(full, { force: true });
      } else if (next && PLUGIN_NAME.test(next)) {
        const target = join(dir, next);
        const old = join(dir, `.old-${randomBytes(6).toString('hex')}`);
        const had = existsSync(target);
        if (had) renameSync(target, old);
        try {
          renameSync(full, target);
        } catch (err) {
          // The new version could not take its place: the previous one goes back, and the next start tries again.
          if (had) renameSync(old, target);
          throw err;
        }
        rmSync(old, { recursive: true, force: true });
      } else if (/^\.(staging|old)-/.test(entry)) rmSync(full, { recursive: true, force: true });
    } catch (err) {
      log.warn('plugins', `could not apply ${entry} in the installed plugins`, { error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/**
 * A plugin's folder as a zip for a gallery, and its entry for the index. The
 * same files make the same zip, so its fingerprint only changes with them.
 */
export function packPlugin(folder: string): { zip: Buffer; entry: Omit<GalleryEntry, 'url'>; skipped: string[] } {
  const root = resolve(folder);
  const read = parseManifest(JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8')));
  if ('problems' in read) throw new Error(`plugin.json: ${read.problems.join('; ')}`);
  const m = read.manifest;
  const files: { path: string; data: Buffer }[] = [];
  /** Left out, said to the author: a plugin that needs them would install and then fail to load. */
  const skipped: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || name === '__MACOSX') continue;
      const full = join(dir, name);
      const path = relative(root, full).split(sep).join('/');
      if (name === 'node_modules') skipped.push(`${path}/ (a gallery plugin bundles what it needs)`);
      else if (statSync(full).isDirectory()) walk(full);
      else if (FILE_TYPES.has(extname(name).toLowerCase()) || PLAIN_FILES.test(name)) files.push({ path: `${m.name}/${path}`, data: readFileSync(full) });
      else skipped.push(path);
    }
  };
  walk(root);
  const zip = zipFiles(files, new Date(Date.UTC(2026, 0, 1)));
  return {
    zip,
    entry: {
      name: m.name,
      version: m.version,
      title: m.title,
      description: m.description,
      platform: m.platform ?? 1,
      adds: addsOf(m),
      server: Boolean(m.server),
      sha256: createHash('sha256').update(zip).digest('hex'),
      size: zip.length,
    },
    skipped,
  };
}
