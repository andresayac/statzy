import type { Principal } from '../auth.js';
import type { McpServices } from '../mcp.js';
import { paperFor, type PageRenderer } from '../render.js';
import { pdfText } from '../schedules/mail.js';
import { periodsOf } from '../schedules/service.js';
import { numberNodes } from './nodes.js';
import { Dashboards, type FilterValues, type VersionRef } from './service.js';

/**
 * A dashboard as a PDF, as the person asking sees it: the version on their
 * screen, its filters and its tab, its data read as them. It is drawn by the
 * server's browser, in the same isolated frame as on the web and in scheduled
 * deliveries: sheets of the team's paper size, a heading with the title, the
 * period and when the data is from, and no block cut in two when it fits on a
 * sheet. The browser's own print of the web page cannot do that: the
 * dashboard's frame is one box to it, cut wherever a sheet ends.
 */
export async function printDashboard(
  services: McpServices,
  who: Principal,
  renderer: PageRenderer,
  o: { name: string; version: VersionRef | undefined; values: FilterValues; tab?: string | undefined; signal?: AbortSignal | undefined },
): Promise<Buffer> {
  const dashboards = new Dashboards(services, who);
  const page = await dashboards.get(o.name, o.version);
  // With tabs, the one on screen; the data read is that tab's.
  const tab = (o.tab ? page.doc.tabs?.find((t) => t.id === o.tab) : undefined) ?? page.doc.tabs?.[0];
  const result = await dashboards.data(o.name, o.version, o.values, o.signal, { tab: tab?.id });
  const region = await dashboards.regionOf(page.doc);
  const words = pdfText(
    { title: page.doc.title, team: who.teamName, periods: periodsOf(page.doc, result.filters), loadedAt: new Date(result.loaded_at), timeZone: region.timeZone },
    region,
    tab?.label,
  );
  return renderer.pdf({
    html: numberNodes(page.doc.html),
    plugins: await dashboards.pluginScripts(),
    data: result.data,
    filters: result.filters,
    tab: tab?.id,
    locale: region.locale,
    currency: region.currency,
    look: page.doc.look,
    design: (await dashboards.designOf(page.doc))?.tokens ?? null,
    components: await dashboards.ownComponentsCode(page.version.kind === 'published' ? 'published' : 'draft'),
    assets: await dashboards.assetsOf(o.name, page.doc.html),
    page: await dashboards.pageOf(page.doc),
    ...words,
    paper: paperFor(region.locale),
  });
}
