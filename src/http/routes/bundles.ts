import { audit } from '../../audit.js';
import { exportBundle, filesOfZip, importBundle, planImport, readBundle, zipBundle, type Bundle, type ImportOptions } from '../../dashboards/bundle.js';
import { UserError } from '../../errors.js';
import { Limiter } from '../../limiter.js';
import type { McpServices } from '../../mcp.js';
import { body, memberOf, type ApiApp } from '../kit.js';

/** Imports one person may run in ten minutes: each saves datasets, and each dataset saved runs once on its database. */
const IMPORTS = new Limiter('bundle-import', 20, 10 * 60_000);

/** The bundle a request sends: its zip, in base64. */
function bundleOf(b: Record<string, unknown>): Bundle {
  if (typeof b['zip'] !== 'string' || !b['zip']) throw new UserError('Send the bundle: the zip of a dashboard exported as files.', 'invalid', 'bundle.nothing');
  return readBundle(filesOfZip(Buffer.from(b['zip'], 'base64')));
}

/** Under which name, and on which of the team's connections, as the person chose. */
function optionsOf(b: Record<string, unknown>): ImportOptions {
  const raw = b['connections'];
  const connections =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''))
      : undefined;
  return { ...(typeof b['name'] === 'string' && b['name'].trim() ? { name: b['name'].trim() } : {}), ...(connections ? { connections } : {}) };
}

/**
 * Dashboards as files: a dashboard downloaded as a bundle (a zip) by those who may change it, and a bundle
 * imported into the active team by its editors: first what it would do, then doing it.
 */
export function bundleRoutes(app: ApiApp, services: McpServices) {
  const db = services.db;

  /** ?version=draft for the latest draft; otherwise the published version, as people see it. */
  app.get('/api/dashboards/:name/bundle', async (c) => {
    const { who } = memberOf(c);
    const kind = c.req.query('version') === 'draft' ? 'draft' : 'published';
    const out = await exportBundle(services, who, c.req.param('name'), kind);
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'dashboard.bundle_export', target: out.name, details: { version: kind, files: out.files.length } });
    return new Response(new Uint8Array(zipBundle(out.files)), {
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${out.name}.zip"`, 'cache-control': 'no-store' },
    });
  });

  /** What importing the bundle would do: nothing is saved. */
  app.post('/api/bundles/plan', async (c) => {
    const { who } = memberOf(c);
    const b = await body(c);
    return c.json((await planImport(services, who, bundleOf(b), optionsOf(b))).plan);
  });

  app.post('/api/bundles/import', async (c) => {
    const { who } = memberOf(c);
    const wait = await IMPORTS.wait(db, who.userId);
    if (wait !== null) {
      return c.json({ error: 'Too many imports in a few minutes. Try again in a while.', code: 'bundle.too_many', params: {} }, 429, { 'retry-after': String(wait) });
    }
    const b = await body(c);
    return c.json(await importBundle(services, who, bundleOf(b), optionsOf(b), c.req.raw.signal));
  });
}
