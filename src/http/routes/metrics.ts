import { audit } from '../../audit.js';
import { Limiter } from '../../limiter.js';
import type { McpServices } from '../../mcp.js';
import { certifyMetric, deleteMetric, listMetrics, previewMetric, saveMetric } from '../../metric-catalog.js';
import { body, memberOf, type ApiApp } from '../kit.js';

/** Previews one person may ask for in ten minutes: each runs a dataset on its database. */
const PREVIEWS = new Limiter('metric-preview', 30, 10 * 60_000);

/**
 * The team's catalog of metrics: everyone in the team reads it; editors and leads write drafts; leads certify
 * them and delete them (and whoever wrote a draft deletes it). Every change is in the activity log.
 */
export function metricRoutes(app: ApiApp, services: McpServices) {
  const db = services.db;

  /** The metrics, what the person may do with them, and the datasets (with their columns) a metric may be said on. */
  app.get('/api/metrics', async (c) => {
    const { who } = memberOf(c);
    const datasets = await db.query<{ name: string; certified: boolean; columns: { name: string; type: string }[] }>(
      'SELECT name, certified_at IS NOT NULL AS certified, columns FROM datasets WHERE team_id = $1 ORDER BY (certified_at IS NULL), name',
      [who.teamId],
    );
    return c.json({
      metrics: await listMetrics(db, who.teamId),
      can_edit: who.role !== 'viewer',
      can_certify: who.role === 'lead',
      datasets: datasets.map((d) => ({ name: d.name, certified: d.certified, columns: d.columns.map((col) => ({ name: col.name, type: col.type })) })),
    });
  });

  app.post('/api/metrics', async (c) => {
    const { who } = memberOf(c);
    const metric = await saveMetric(db, who, await body(c));
    await audit(db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: 'metric.save',
      target: metric.name,
      details: { title: metric.title, dataset: metric.dataset, column: metric.column, aggregate: metric.aggregate, where: metric.where, status: metric.status },
    });
    return c.json({ metric });
  });

  /** Its value now, with its dataset's defaults: nothing is saved. */
  app.post('/api/metrics/preview', async (c) => {
    const { who } = memberOf(c);
    const wait = await PREVIEWS.wait(db, who.userId);
    if (wait !== null) return c.json({ error: 'Too many previews in a few minutes. Try again in a while.', code: 'metric.too_many_previews', params: {} }, 429, { 'retry-after': String(wait) });
    return c.json({ preview: await previewMetric(services, who, await body(c), c.req.raw.signal) });
  });

  app.post('/api/metrics/:name/certify', async (c) => {
    const { who } = memberOf(c);
    const on = (await body(c))['on'] !== false;
    const metric = await certifyMetric(db, who, c.req.param('name'), on);
    await audit(db, {
      organizationId: who.organizationId,
      teamId: who.teamId,
      actorId: who.userId,
      action: on ? 'metric.certify' : 'metric.uncertify',
      target: metric.name,
      details: { title: metric.title },
    });
    return c.json({ metric });
  });

  app.delete('/api/metrics/:name', async (c) => {
    const { who } = memberOf(c);
    const gone = await deleteMetric(db, who, c.req.param('name'));
    await audit(db, { organizationId: who.organizationId, teamId: who.teamId, actorId: who.userId, action: 'metric.delete', target: c.req.param('name'), details: { title: gone.title } });
    return c.json({ ok: true });
  });
}
