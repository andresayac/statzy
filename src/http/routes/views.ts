import { body, type ApiApp } from '../kit.js';
import type { RouteContext } from './context.js';

/**
 * Filters saved as views on a dashboard: the person's own (one opened by
 * default) and those an editor shared with everyone who sees the dashboard.
 */
export function viewRoutes(app: ApiApp, k: RouteContext) {
  const { withTeam } = k;
  const views = (c: Parameters<typeof withTeam>[0]) => withTeam(c).dashboards.viewsOf(c.req.param('name') ?? '');

  app.get('/api/dashboards/:name/views', async (c) => c.json({ views: await (await views(c)).list() }));

  /** Saves the filters on screen under a name; the person's view of that name again is replaced. */
  app.post('/api/dashboards/:name/views', async (c) => {
    const b = await body(c);
    return c.json(await (await views(c)).save({ name: b['name'], query: b['query'], default: b['default'], shared: b['shared'] }));
  });

  app.patch('/api/dashboards/:name/views/:id', async (c) => {
    const b = await body(c);
    return c.json(await (await views(c)).update(c.req.param('id'), { name: b['name'], default: b['default'], shared: b['shared'] }));
  });

  app.delete('/api/dashboards/:name/views/:id', async (c) => c.json(await (await views(c)).remove(c.req.param('id'))));
}
