import { createHash } from 'node:crypto';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { Principal } from '../auth.js';
import { canQuery } from '../connection-access.js';
import type { Db } from '../db.js';
import { isUserError, UserError } from '../errors.js';
import { ParamDefSchema, type ParamDef } from '../params.js';
import { bundleFiles, bundleInfo, cleanPath, pageSites, PAGE_LIMITS, readPage, storeBundle, type ReadPage } from '../pages.js';
import { SERVER_INFO } from '../server-info.js';
import { ASSET_ID, MAX_ASSETS, MAX_DASHBOARD_ASSET_BYTES } from '../shared/assets.js';
import type { BundleConnection, BundleError, BundleImported, BundlePlan, BundleStatus } from '../shared/api/bundles.js';
import { CUSTOM_TAG, customTagsIn, MAX_CODE_CHARS, ProposalSchema, TeamComponents } from '../team-components.js';
import { DATASET_NAME, dialectOf, MAX_COLUMN_NOTE, pinOf, Workspace, type DatasetPin } from '../workspace.js';
import { ZipReader, zipFiles, type ZipErrors } from '../zip.js';
import { assetIdsIn, imageType } from './assets.js';
import { Dashboards, sameJson, type PlatformServices } from './service.js';

/**
 * Dashboards as files: a dashboard written out as a folder (or a zip of one) that another team or another
 * installation reads back, and that a repository keeps with its history. It holds what the dashboard is made
 * of, never its data, credentials or people:
 *
 *   manifest.json            the format, the platform that wrote it, and what the rest is
 *   dashboard.json           the document: title, filters, data sources, look… (keys in order)
 *   dashboard.html           its blocks, when it is drawn with blocks
 *   datasets/<name>.sql      each dataset it reads, and those they are built on, as written
 *   datasets/<name>.json     its description, connection (by name), parameters and column notes
 *   components/<tag>.js      the team's own components it uses: their code
 *   components/<tag>.json    and their manifest and sample data
 *   images/<id>.<ext>        the images its page shows
 *   page/…                   the files of a page made outside the platform
 *
 * The same dashboard writes the same files, so a repository's diff shows only what changed. An import goes
 * through the same checks as anything else saved: datasets are saved (each one run once, as always), the
 * team's components wait for a lead, a page's files wait to be allowed, and the dashboard becomes a draft
 * that a person reviews and publishes. The format is versioned: a bundle of a newer format is refused.
 */

export const BUNDLE_FORMAT = 'statzy-dashboard';
export const BUNDLE_VERSION = 1;
export const MANIFEST_FILE = 'manifest.json';

/** The datasets one bundle carries at most: those its data sources read and those they are built on. */
const MAX_DATASETS = 100;
/** Text a bundle holds besides a page and its images: the document, datasets and components. */
const TEXT_BYTES = 6 * 1024 * 1024;
/** Every file of a bundle together, unpacked: a page, a dashboard's images and the text. */
export const MAX_BUNDLE_BYTES = PAGE_LIMITS.bytes + MAX_DASHBOARD_ASSET_BYTES + TEXT_BYTES;
const MAX_BUNDLE_FILES = PAGE_LIMITS.files + MAX_ASSETS + 2 * MAX_DATASETS + 2 * 40 + 10;
/** The largest upload of a bundle: its zip in base64 (a third more than the bytes), and room for the rest of the request. */
export const MAX_BUNDLE_UPLOAD_BYTES = Math.ceil((MAX_BUNDLE_BYTES * 4) / 3) + 1024 * 1024;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** A file of a bundle: its path inside it, with forward slashes, and its bytes. */
export interface BundleFile {
  path: string;
  data: Buffer;
}

const ConnectionSchema = z.object({ name: z.string().min(1).max(200), kind: z.string().max(64), dialect: z.string().max(64) });

const ManifestSchema = z.object({
  format: z.literal(BUNDLE_FORMAT),
  format_version: z.number().int().min(1),
  platform: z.string().max(40),
  exported: z.enum(['published', 'draft']),
  name: z.string().regex(SLUG).max(60),
  title: z.string().max(200),
  connections: z.array(ConnectionSchema).max(50),
  datasets: z.array(z.string().regex(DATASET_NAME)).max(MAX_DATASETS),
  components: z.array(z.string().regex(CUSTOM_TAG)).max(40),
  images: z.array(z.object({ id: z.string().regex(ASSET_ID), name: z.string().max(120), file: z.string().max(200) })).max(MAX_ASSETS),
  page: z.object({ entry: z.string().max(PAGE_LIMITS.path), sites: z.array(z.string().max(200)).max(PAGE_LIMITS.sites) }).optional(),
});
export type BundleManifest = z.infer<typeof ManifestSchema>;

const DatasetFileSchema = z.object({
  description: z.string().max(4000).default(''),
  connection: z.string().min(1).max(200),
  parameters: z.array(ParamDefSchema).max(30).default([]),
  column_notes: z.record(z.string().max(200), z.string().max(MAX_COLUMN_NOTE)).default({}),
});

const ComponentFileSchema = ProposalSchema.omit({ tag: true, code: true });

/** A bundle as read: each part checked for its shape; what it says is checked again when it is saved. */
export interface Bundle {
  manifest: BundleManifest;
  /** The document without its page: html holds the blocks ('' for a page). */
  doc: Record<string, unknown> & { title: string; html: string };
  datasets: { name: string; sql: string; description: string; connection: string; parameters: ParamDef[]; column_notes: Record<string, string> }[];
  components: { tag: string; spec: z.infer<typeof ComponentFileSchema>; code: string }[];
  images: { id: string; name: string; data: Buffer }[];
  page: (ReadPage & { sites: string[] }) | null;
}

const bad = (message: string, params?: Record<string, string | number>) => new UserError(message, 'invalid', 'bundle.invalid', { p1: message, ...params });

/** JSON with every object's keys in order, two spaces and a last newline: the same value always writes the same text. */
export function orderedJson(value: unknown): string {
  const order = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(order)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, order((v as Record<string, unknown>)[k])]),
          )
        : v;
  return `${JSON.stringify(order(value), null, 2)}\n`;
}

/** Text as a file keeps it: without trailing space, ending in one newline. Read back, the newline goes. */
const asFile = (text: string) => `${text.trimEnd()}\n`;
const fromFile = (text: string) => text.trimEnd();

// ---- writing ------------------------------------------------------------------------------

interface DatasetOut {
  name: string;
  description: string;
  column_notes: Record<string, string>;
  sql: string;
  parameters: ParamDef[];
  bases: string[];
  connection: string;
  kind: string;
}

/** A dataset as a page reads it: the version it was published with, or else the latest. */
async function datasetOut(db: Db, teamId: string, name: string, pin: DatasetPin | undefined): Promise<DatasetOut | null> {
  const select = `SELECT d.name, d.description, d.column_notes, v.sql, v.parameters, v.bases, c.name AS connection, c.kind
                    FROM datasets d JOIN dataset_versions v ON v.dataset_id = d.id
                    JOIN connections c ON c.id = v.connection_id AND c.team_id = d.team_id`;
  if (pin) {
    const pinned = await db.query<DatasetOut>(`${select} WHERE d.team_id = $1 AND d.id = $2::uuid AND v.version = $3`, [teamId, pin.id, pin.version]);
    if (pinned[0]) return pinned[0];
  }
  const latest = await db.query<DatasetOut>(`${select} WHERE d.team_id = $1 AND d.name = $2 AND v.version = d.version`, [teamId, name]);
  return latest[0] ?? null;
}

/** Datasets in the order they are saved: each after those it is built on; otherwise by name. */
function inOrder(datasets: Map<string, { bases: readonly string[] }>): string[] {
  const out: string[] = [];
  const done = new Set<string>();
  const visit = (name: string, path: Set<string>) => {
    if (done.has(name) || path.has(name)) return;
    path.add(name);
    for (const base of [...(datasets.get(name)?.bases ?? [])].sort()) if (datasets.has(base)) visit(base, path);
    done.add(name);
    out.push(name);
  };
  for (const name of [...datasets.keys()].sort()) visit(name, new Set());
  return out;
}

/**
 * A dashboard the person may change, written out as a bundle: its published version (as people see it, with
 * the dataset versions it was published with) or its latest draft.
 */
export async function exportBundle(services: PlatformServices, who: Principal, name: string, kind: 'published' | 'draft'): Promise<{ name: string; title: string; files: BundleFile[] }> {
  const db = services.db;
  const board = await new Dashboards(services, who).forExport(name, kind);
  const doc = board.doc;

  // The datasets it reads, and those they are built on, however far down.
  const datasets = new Map<string, DatasetOut>();
  let todo = [...new Set([...Object.values(doc.data ?? {}), ...Object.values(doc.drill ?? {})].map((e) => e.dataset))];
  while (todo.length) {
    const next: string[] = [];
    for (const ds of todo) {
      if (datasets.has(ds)) continue;
      const found = await datasetOut(db, who.teamId, ds, pinOf(board.pins, ds));
      if (!found) throw new UserError(`"${name}" reads the dataset "${ds}", which the team no longer has.`, 'invalid', 'bundle.dataset_gone', { p1: name, p2: ds });
      datasets.set(ds, found);
      next.push(...found.bases);
    }
    todo = next;
  }
  if (datasets.size > MAX_DATASETS) throw bad(`A bundle carries at most ${MAX_DATASETS} datasets.`);
  const order = inOrder(datasets);

  // The team's own components it draws, in the version this kind of page draws.
  const tags = doc.page ? [] : customTagsIn(doc.html);
  const components = tags.length ? (await new TeamComponents(db, who.teamId).active(kind)).filter((c) => tags.includes(c.tag)) : [];

  // The images its page shows.
  const ids = doc.page ? [] : assetIdsIn(doc.html);
  const images = ids.length
    ? await db.query<{ id: string; name: string; mime: string; content: Uint8Array }>(
        'SELECT id, name, mime, content FROM dashboard_assets WHERE dashboard_id = $1 AND id = ANY($2::text[]) ORDER BY id',
        [board.id, ids],
      )
    : [];

  // A page made outside the platform: its files.
  const page = doc.page ? await bundleInfo(db, doc.page.bundle, who.teamId) : null;
  if (doc.page && !page) throw new UserError(`The files of "${name}"'s page are gone.`, 'invalid', 'page.not_found');

  const connections = new Map<string, { name: string; kind: string; dialect: string }>();
  for (const d of datasets.values()) connections.set(d.connection, { name: d.connection, kind: d.kind, dialect: dialectOf(d.kind) });

  const manifest: BundleManifest = {
    format: BUNDLE_FORMAT,
    format_version: BUNDLE_VERSION,
    platform: SERVER_INFO.version,
    exported: kind,
    name: board.name,
    title: doc.title,
    connections: [...connections.values()].sort((a, b) => a.name.localeCompare(b.name)),
    datasets: order,
    components: components.map((c) => c.tag),
    images: images.map((i) => ({ id: i.id, name: i.name, file: `images/${i.id}.${EXTENSIONS[i.mime] ?? 'bin'}` })),
    ...(page ? { page: { entry: page.entry, sites: page.sites } } : {}),
  };
  const { html, page: _page, ...rest } = doc;
  const files: BundleFile[] = [
    { path: MANIFEST_FILE, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
    { path: 'dashboard.json', data: Buffer.from(orderedJson(rest)) },
  ];
  if (html.trim()) files.push({ path: 'dashboard.html', data: Buffer.from(asFile(html)) });
  for (const n of order) {
    const d = datasets.get(n)!;
    files.push({ path: `datasets/${n}.sql`, data: Buffer.from(asFile(d.sql)) });
    files.push({
      path: `datasets/${n}.json`,
      data: Buffer.from(orderedJson({ description: d.description, connection: d.connection, parameters: d.parameters, column_notes: d.column_notes ?? {} })),
    });
  }
  for (const c of components) {
    files.push({ path: `components/${c.tag}.js`, data: Buffer.from(asFile(c.code)) });
    files.push({ path: `components/${c.tag}.json`, data: Buffer.from(orderedJson(c.spec)) });
  }
  for (const [i, image] of images.entries()) files.push({ path: manifest.images[i]!.file, data: Buffer.from(image.content) });
  if (page) for (const f of (await bundleFiles(db, page.id)).sort((a, b) => a.path.localeCompare(b.path))) files.push({ path: `page/${f.path}`, data: f.content });
  return { name: board.name, title: doc.title, files };
}

/** A bundle as one zip file. */
export function zipBundle(files: BundleFile[]): Buffer {
  return zipFiles(files.map((f) => ({ path: f.path, data: f.data })));
}

// ---- reading ------------------------------------------------------------------------------

const zipErrors: ZipErrors = {
  damaged: () => new UserError('The bundle could not be read: the zip is damaged.', 'invalid', 'bundle.bad_zip'),
  tooLarge: () => new UserError(`The bundle unpacks to more than ${MAX_BUNDLE_BYTES / 1024 / 1024} MB.`, 'invalid', 'bundle.too_large', { p1: `${MAX_BUNDLE_BYTES / 1024 / 1024} MB` }),
  zip64: () => new UserError('The bundle uses a zip format (ZIP64) the platform does not read.', 'invalid', 'bundle.bad_zip'),
  encrypted: () => new UserError('The bundle is protected with a password. Make it without one.', 'invalid', 'bundle.bad_zip'),
};

/** The files of a zip, each unpacked against the bundle's budget. */
export function filesOfZip(zip: Buffer): BundleFile[] {
  const reader = new ZipReader(zip, { budget: MAX_BUNDLE_BYTES, maxEntries: MAX_BUNDLE_FILES * 2, errors: zipErrors });
  return reader
    .names()
    .filter((n) => !n.endsWith('/'))
    .map((n) => ({ path: n, data: reader.get(n)! }));
}

const parseJson = (file: BundleFile, what: string): unknown => {
  try {
    return JSON.parse(file.data.toString('utf8'));
  } catch {
    throw bad(`${what} is not valid JSON.`);
  }
};

const issues = (error: z.ZodError) => error.issues.map((i) => `${i.path.join('.') || 'it'}: ${i.message}`).join('; ');

/**
 * A bundle from its files (a folder's or a zip's): the folder they share taken off, files of systems
 * (.git, __MACOSX) and others it does not name left aside, and each part checked for its shape.
 */
export function readBundle(raw: BundleFile[]): Bundle {
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const f of raw) {
    const path = cleanPath(f.path.replace(/\\/g, '/'));
    if (!path || path.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')) continue;
    total += f.data.length;
    if (total > MAX_BUNDLE_BYTES) throw zipErrors.tooLarge();
    files.set(path, f.data);
  }
  // A zip of the folder: every file under one folder, the manifest inside it.
  if (!files.has(MANIFEST_FILE)) {
    const top = [...files.keys()].find((p) => p.endsWith(`/${MANIFEST_FILE}`) && p.split('/').length === 2)?.split('/')[0];
    if (top && [...files.keys()].every((p) => p.startsWith(`${top}/`))) {
      for (const [p, data] of [...files]) {
        files.delete(p);
        files.set(p.slice(top.length + 1), data);
      }
    }
  }
  const file = (path: string) => {
    const data = files.get(path);
    return data ? { path, data } : undefined;
  };
  const must = (path: string) => {
    const f = file(path);
    if (!f) throw bad(`The bundle has no ${path}.`);
    return f;
  };

  const head = file(MANIFEST_FILE);
  if (!head) throw new UserError('This is not a dashboard bundle: it has no manifest.json.', 'invalid', 'bundle.not_a_bundle');
  const first = z.object({ format: z.string(), format_version: z.number() }).safeParse(parseJson(head, MANIFEST_FILE));
  if (!first.success || first.data.format !== BUNDLE_FORMAT) throw new UserError('This is not a dashboard bundle: its manifest.json is of another kind.', 'invalid', 'bundle.not_a_bundle');
  if (first.data.format_version > BUNDLE_VERSION) {
    throw new UserError(
      `The bundle was written by a newer version of the platform (format ${first.data.format_version}; this one reads up to ${BUNDLE_VERSION}). Upgrade this installation first.`,
      'invalid',
      'bundle.newer_format',
      { p1: first.data.format_version, p2: BUNDLE_VERSION },
    );
  }
  const parsed = ManifestSchema.safeParse(parseJson(head, MANIFEST_FILE));
  if (!parsed.success) throw bad(`manifest.json has problems: ${issues(parsed.error)}.`);
  const manifest = parsed.data;

  const docRead = parseJson(must('dashboard.json'), 'dashboard.json');
  if (!docRead || typeof docRead !== 'object' || Array.isArray(docRead)) throw bad('dashboard.json is not a dashboard.');
  const htmlFile = file('dashboard.html');
  const { page: _page, html: _html, ...docRest } = docRead as Record<string, unknown>;
  const doc = { ...docRest, title: typeof docRest['title'] === 'string' ? docRest['title'] : manifest.title, html: htmlFile ? fromFile(htmlFile.data.toString('utf8')) : '' };

  const known = new Set(manifest.connections.map((c) => c.name));
  const datasets = manifest.datasets.map((name) => {
    const sql = fromFile(must(`datasets/${name}.sql`).data.toString('utf8'));
    if (!sql || sql.length > 200_000) throw bad(`datasets/${name}.sql must hold a query of at most 200,000 characters.`);
    const meta = DatasetFileSchema.safeParse(parseJson(must(`datasets/${name}.json`), `datasets/${name}.json`));
    if (!meta.success) throw bad(`datasets/${name}.json has problems: ${issues(meta.error)}.`);
    if (!known.has(meta.data.connection)) throw bad(`datasets/${name}.json names the connection "${meta.data.connection}", which manifest.json does not list.`);
    return { name, sql, ...meta.data };
  });

  const components = manifest.components.map((tag) => {
    const code = fromFile(must(`components/${tag}.js`).data.toString('utf8'));
    if (!code || code.length > MAX_CODE_CHARS) throw bad(`components/${tag}.js must hold the component's code, at most ${MAX_CODE_CHARS} characters.`);
    const spec = ComponentFileSchema.safeParse(parseJson(must(`components/${tag}.json`), `components/${tag}.json`));
    if (!spec.success) throw bad(`components/${tag}.json has problems: ${issues(spec.error)}.`);
    return { tag, spec: spec.data, code };
  });

  const images = manifest.images.map((i) => {
    const data = must(i.file).data;
    // An image is named by its bytes: one whose bytes changed would no longer be the one the page shows.
    if (!imageType(data) || createHash('sha256').update(data).digest('hex').slice(0, 16) !== i.id) {
      throw bad(`${i.file} is not the image the page shows (its bytes changed, or it is not a PNG, JPEG, WebP or GIF image).`);
    }
    return { id: i.id, name: i.name, data };
  });

  let page: Bundle['page'] = null;
  if (manifest.page) {
    const pageFiles = [...files].filter(([p]) => p.startsWith('page/')).map(([p, content]) => ({ path: p.slice('page/'.length), content }));
    if (!pageFiles.length) throw bad('The bundle has no files of its page (page/).');
    const read = readPage({ files: pageFiles });
    const entry = read.files.some((f) => f.path === manifest.page!.entry) ? manifest.page.entry : read.entry;
    page = { ...read, entry, sites: pageSites(manifest.page.sites) };
  }
  return { manifest, doc, datasets, components, images, page };
}

// ---- importing ----------------------------------------------------------------------------

export interface ImportOptions {
  /** The dashboard's name in this team; the bundle's when left out. */
  name?: string | undefined;
  /** The team's connection for each of the bundle's, by its name there. */
  connections?: Record<string, string> | undefined;
  /** Where it was asked from, in the activity log: the command line says 'cli'. */
  via?: 'cli' | undefined;
}

/** The parts of a version, as an import compares them: the text without trailing space, a page by its files. */
function comparable(doc: Record<string, unknown>): Record<string, unknown> {
  const { page: _page, html, ...rest } = doc;
  return { ...rest, html: typeof html === 'string' ? html.trimEnd() : '' };
}

const pageKey = (files: { path: string; content: Buffer }[], entry: string, sites: readonly string[]) =>
  `${entry}\n${[...sites].sort().join(',')}\n${files
    .map((f) => `${f.path}:${createHash('sha256').update(f.content).digest('hex')}`)
    .sort()
    .join('\n')}`;

interface Planned {
  plan: BundlePlan;
  /** The team's connection each of the bundle's datasets runs on. */
  mapping: Map<string, string | null>;
  /** The draft the import saves over, when there is one. */
  base: number | null;
}

function errorOf(err: unknown): BundleError {
  if (isUserError(err)) return { message: err.message, code: err.code ?? null, params: err.params ?? null };
  return { message: err instanceof Error ? err.message : String(err), code: null, params: null };
}

/** Whether a version written as a.b.c is newer than this platform's. */
function newerThanThis(version: string): boolean {
  const parts = (v: string) => v.split(/[.-]/).slice(0, 3).map((p) => Number.parseInt(p, 10) || 0);
  const [a, b] = [parts(version), parts(SERVER_INFO.version)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/** What importing a bundle into the person's team would do, without doing it. */
export async function planImport(services: PlatformServices, who: Principal, bundle: Bundle, options: ImportOptions = {}): Promise<Planned> {
  const db = services.db;
  if (who.role === 'viewer') {
    throw new UserError('Your role in this team is viewer: importing a dashboard saves datasets and a draft. Ask your team lead for the editor role.', 'forbidden', 'bundle.viewer');
  }
  const name = options.name?.trim() || bundle.manifest.name;
  if (!SLUG.test(name) || name.length > 60) {
    throw new UserError(`Invalid dashboard name "${name}". Use lowercase letters, digits and hyphens, e.g. lead-funnel.`, 'invalid', 'bundle.bad_name', { p1: name });
  }

  // Where the datasets run: the team's connections the person may use.
  const all = await db.query<{ id: string; name: string; kind: string }>('SELECT id, name, kind FROM connections WHERE team_id = $1 ORDER BY name', [who.teamId]);
  const choices: { name: string; kind: string }[] = [];
  for (const c of all) if (await canQuery(db, c, who.userId)) choices.push({ name: c.name, kind: c.kind });
  const connections: BundleConnection[] = bundle.manifest.connections.map((c) => {
    const picked = options.connections?.[c.name];
    let to: { name: string; kind: string } | undefined;
    let guessed = false;
    if (picked !== undefined) {
      to = choices.find((x) => x.name === picked);
      if (!to) throw new UserError(`There is no connection "${picked}" you may use in this team.`, 'invalid', 'bundle.no_connection', { p1: picked });
    } else {
      to = choices.find((x) => x.name === c.name);
      if (!to) {
        const same = choices.filter((x) => x.kind === c.kind);
        if (same.length === 1) [to, guessed] = [same[0], true];
      }
    }
    return { name: c.name, kind: c.kind, dialect: c.dialect, to: to?.name ?? null, guessed, other_dialect: Boolean(to && dialectOf(to.kind) !== c.dialect) };
  });
  const mapping = new Map(connections.map((c) => [c.name, c.to]));

  const had = new Map(
    (
      await db.query<{ name: string; sql: string; parameters: ParamDef[]; description: string; connection: string; certified: boolean; column_notes: Record<string, string> }>(
        `SELECT d.name, d.sql, d.parameters, d.description, c.name AS connection, d.certified_at IS NOT NULL AS certified, d.column_notes
           FROM datasets d JOIN connections c ON c.id = d.connection_id WHERE d.team_id = $1 AND d.name = ANY($2::text[])`,
        [who.teamId, bundle.datasets.map((d) => d.name)],
      )
    ).map((d) => [d.name, d]),
  );
  const datasets = bundle.datasets.map((d) => {
    const connection = mapping.get(d.connection) ?? null;
    const mine = had.get(d.name);
    const sameQuery = Boolean(mine && mine.sql.trimEnd() === d.sql && sameJson(mine.parameters, d.parameters) && mine.connection === connection);
    const status: BundleStatus = !mine
      ? 'new'
      : sameQuery && mine.description === d.description && sameJson(mine.column_notes ?? {}, d.column_notes)
        ? 'unchanged'
        : 'changed';
    return { name: d.name, status, connection, loses_certification: Boolean(mine?.certified && !sameQuery) };
  });

  const own = new TeamComponents(db, who.teamId);
  const components = [];
  for (const c of bundle.components) {
    const latest = await own.detail(c.tag).then(
      (d) => d.versions.find((v) => v.status === 'approved' || v.status === 'pending') ?? null,
      () => null,
    );
    const status: BundleStatus = !latest ? 'new' : sameJson(latest.spec, c.spec) && latest.code.trimEnd() === c.code ? 'unchanged' : 'changed';
    components.push({ tag: c.tag, status });
  }

  const boards = new Dashboards(services, who);
  const target = await boards.importTarget(name);
  let dashboard: BundleStatus = 'new';
  let blocked: BundlePlan['blocked'] = null;
  let base: number | null = null;
  if (target.exists && !target.editable) blocked = 'name_taken';
  else if (target.exists && target.editable) {
    base = target.version;
    if (target.archived) blocked = 'archived';
    let samePage = !bundle.page && !target.doc.page;
    if (bundle.page && target.doc.page) {
      const info = await bundleInfo(db, target.doc.page.bundle, who.teamId);
      samePage = Boolean(info && pageKey(await bundleFiles(db, info.id), info.entry, info.sites) === pageKey(bundle.page.files, bundle.page.entry, bundle.page.sites));
    }
    dashboard = samePage && sameJson(comparable(target.doc), comparable(bundle.doc)) ? 'unchanged' : 'changed';
  }

  // Tables of the team's files the page lets people change: the data does not travel, the table must be here.
  const edits = bundle.doc['edits'] && typeof bundle.doc['edits'] === 'object' ? Object.values(bundle.doc['edits'] as Record<string, { table?: unknown }>) : [];
  const wanted = [...new Set(edits.map((e) => e.table).filter((t): t is string => typeof t === 'string'))];
  const tables = wanted.length ? new Set((await db.query<{ name: string }>('SELECT name FROM file_tables WHERE team_id = $1', [who.teamId])).map((r) => r.name)) : new Set<string>();

  return {
    plan: {
      format_version: bundle.manifest.format_version,
      platform: bundle.manifest.platform,
      newer: newerThanThis(bundle.manifest.platform),
      exported: bundle.manifest.exported,
      name,
      title: bundle.doc.title,
      dashboard,
      blocked,
      choices,
      connections,
      datasets,
      components,
      images: bundle.images.length,
      page: Boolean(bundle.page),
      missing_tables: wanted.filter((t) => !tables.has(t)),
    },
    mapping,
    base,
  };
}

/**
 * Imports a bundle into the person's team, as that person: datasets first (each saved as anything saved is,
 * so one that does not run here is reported and the others are saved), then the team's components (waiting
 * for a lead), the page's files, and the dashboard as a new draft, never published.
 */
export async function importBundle(services: PlatformServices, who: Principal, bundle: Bundle, options: ImportOptions = {}, signal?: AbortSignal): Promise<BundleImported> {
  const db = services.db;
  const { plan, mapping, base } = await planImport(services, who, bundle, options);
  if (plan.blocked === 'name_taken') {
    throw new UserError(`The team already has a dashboard "${plan.name}" that you cannot change. Import it under another name.`, 'forbidden', 'bundle.name_taken', { p1: plan.name });
  }
  if (plan.blocked === 'archived') {
    throw new UserError(`"${plan.name}" is archived. Restore it first, or import under another name.`, 'invalid', 'bundle.archived', { p1: plan.name });
  }

  const workspace = new Workspace(services, who);
  const datasets: BundleImported['datasets'] = [];
  for (const d of bundle.datasets) {
    const planned = plan.datasets.find((p) => p.name === d.name)!;
    if (planned.status === 'unchanged') {
      datasets.push({ name: d.name, status: 'unchanged', error: null });
      continue;
    }
    const connection = mapping.get(d.connection);
    if (!connection) {
      datasets.push({
        name: d.name,
        status: 'failed',
        error: errorOf(new UserError(`Choose which of the team's connections runs what was written for "${d.connection}".`, 'invalid', 'bundle.connection_needed', { p1: d.connection })),
      });
      continue;
    }
    try {
      const saved = await workspace.saveDataset({ name: d.name, description: d.description, connection, sql: d.sql, parameters: d.parameters }, signal, 'import');
      // What its columns mean travels too: notes for columns it gives here.
      const columns = new Set(saved.columns.map((c) => c.name));
      const notes = Object.fromEntries(Object.entries(d.column_notes).filter(([column]) => columns.has(column)));
      if (Object.keys(notes).length) await workspace.noteColumns(d.name, { notes });
      datasets.push({ name: d.name, status: saved.status === 'created' ? 'created' : 'updated', error: null });
    } catch (err) {
      if (signal?.aborted) throw err;
      datasets.push({ name: d.name, status: 'failed', error: errorOf(err) });
    }
  }

  const own = new TeamComponents(db, who.teamId);
  const components: BundleImported['components'] = [];
  for (const c of bundle.components) {
    if (plan.components.find((p) => p.tag === c.tag)?.status === 'unchanged') {
      components.push({ tag: c.tag, status: 'unchanged', error: null });
      continue;
    }
    try {
      await own.propose(who, { tag: c.tag, ...c.spec, code: c.code });
      components.push({ tag: c.tag, status: 'proposed', error: null });
    } catch (err) {
      components.push({ tag: c.tag, status: 'failed', error: errorOf(err) });
    }
  }

  const boards = new Dashboards(services, who);
  let page: BundleImported['page'] = null;
  let dashboard: BundleImported['dashboard'];
  if (plan.dashboard === 'unchanged') dashboard = { status: 'unchanged', version: base, error: null };
  else {
    try {
      const doc: Record<string, unknown> = { ...bundle.doc };
      if (bundle.page) {
        const kept = await storeBundle(db, who, bundle.page, bundle.page.sites);
        doc['page'] = { bundle: kept.id };
        doc['html'] = '';
        page = { allowed: kept.approved };
      }
      const saved = await boards.save({ name: plan.name, doc, source: 'import', baseVersion: base });
      dashboard = { status: saved.status === 'unchanged' ? 'unchanged' : saved.status, version: saved.version, error: null };
    } catch (err) {
      dashboard = { status: 'failed', version: null, error: errorOf(err) };
    }
  }

  // The images, once the dashboard is there: the same bytes keep the same id the page names.
  const images = { saved: 0, failed: 0 };
  if (dashboard.status !== 'failed') {
    for (const image of bundle.images) {
      try {
        await boards.addAsset(plan.name, image.name, image.data);
        images.saved++;
      } catch {
        images.failed++;
      }
    }
  }

  await audit(db, {
    organizationId: who.organizationId,
    teamId: who.teamId,
    actorId: who.userId,
    action: 'dashboard.bundle_import',
    target: plan.name,
    details: {
      from: bundle.manifest.platform,
      status: dashboard.status,
      datasets: datasets.filter((d) => d.status === 'created' || d.status === 'updated').map((d) => d.name),
      failed: datasets.filter((d) => d.status === 'failed').map((d) => d.name),
      components: components.filter((c) => c.status === 'proposed').map((c) => c.tag),
      ...(options.via ? { via: options.via } : {}),
    },
  });
  return { name: plan.name, title: plan.title, dashboard, datasets, components, images, page };
}
