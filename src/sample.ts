import type { Principal } from './auth.js';
import { Dashboards, type PlatformServices } from './dashboards/service.js';
import type { ParamDef } from './params.js';
import { importTable, sampleTables } from './imports.js';
import { UserError } from './errors.js';
import type { Language } from './shared/languages.js';
import { previousRange } from './shared/template.js';
import { Workspace } from './workspace.js';

/**
 * Sample data to try the platform without a database of one's own: two
 * imported tables (a small shop's orders and its web traffic), the datasets
 * that read them and a dashboard built on those, ready to open, change and
 * ask the assistant about. The rows are made up and end today.
 */

export const SAMPLE_DASHBOARD = 'sample-sales';

const CHANNELS: ParamDef = { name: 'channels', type: 'string[]', default: [], description: 'Sales channels; none means all.' };
const IN_PERIOD = 'order_date BETWEEN {from:Date} AND {to:Date}';
const IN_CHANNELS = '(len({channels:Array(String)}) = 0 OR list_contains({channels:Array(String)}, channel))';

/**
 * The sample's datasets. Their default period is the last 30 days up to
 * `today`, as the rows end today, and the period before is the one the
 * dashboard compares with.
 */
/** Parameters without their dates' defaults, which a load of the sample sets to its own day. */
const undated = (params: readonly ParamDef[]) => params.map((p) => (p.type === 'date' ? { ...p, default: null } : p));

/** The same JSON, whatever the order of the keys (PostgreSQL's jsonb keeps its own). */
function sameJson(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
              .map(([k, x]) => [k, sorted(x)]),
          )
        : v;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

export function sampleDatasets(today = new Date()): { name: string; description: string; sql: string; parameters: ParamDef[] }[] {
  const day = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset)).toISOString().slice(0, 10);
  const from = day(-29);
  const to = day(0);
  const previous = previousRange(from, to);
  const PERIOD: ParamDef[] = [
    { name: 'from', type: 'date', default: from },
    { name: 'to', type: 'date', default: to },
  ];
  return [
  {
    name: 'sample_sales_totals',
    description: 'Sample data. Orders, revenue, average order and returns in a period and in the period it is compared with.',
    sql: `SELECT
  count(*) FILTER (WHERE ${IN_PERIOD}) AS orders,
  coalesce(sum(revenue) FILTER (WHERE ${IN_PERIOD}), 0) AS revenue,
  round(coalesce(sum(revenue) FILTER (WHERE ${IN_PERIOD}), 0) / nullif(count(*) FILTER (WHERE ${IN_PERIOD}), 0), 2) AS avg_order,
  round(100.0 * count(*) FILTER (WHERE ${IN_PERIOD} AND returned) / nullif(count(*) FILTER (WHERE ${IN_PERIOD}), 0), 1) AS return_rate,
  count(*) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date}) AS orders_prev,
  coalesce(sum(revenue) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date}), 0) AS revenue_prev,
  round(coalesce(sum(revenue) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date}), 0)
    / nullif(count(*) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date}), 0), 2) AS avg_order_prev,
  round(100.0 * count(*) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date} AND returned)
    / nullif(count(*) FILTER (WHERE order_date BETWEEN {previous_from:Date} AND {previous_to:Date}), 0), 1) AS return_rate_prev
FROM sample_orders
WHERE ${IN_CHANNELS}`,
    parameters: [
      ...PERIOD,
      { name: 'previous_from', type: 'date', default: previous.previous_from },
      { name: 'previous_to', type: 'date', default: previous.previous_to },
      CHANNELS,
    ],
  },
  {
    name: 'sample_sales_by_day',
    description: 'Sample data. Orders and revenue per day.',
    sql: `SELECT order_date AS day, count(*) AS orders, sum(revenue) AS revenue
FROM sample_orders
WHERE ${IN_PERIOD} AND ${IN_CHANNELS}
GROUP BY order_date
ORDER BY order_date`,
    parameters: [...PERIOD, CHANNELS],
  },
  {
    name: 'sample_sales_by_category',
    description: 'Sample data. Revenue and units per product category.',
    sql: `SELECT category, sum(revenue) AS revenue, sum(quantity) AS units
FROM sample_orders
WHERE ${IN_PERIOD} AND ${IN_CHANNELS}
GROUP BY category
ORDER BY revenue DESC`,
    parameters: [...PERIOD, CHANNELS],
  },
  {
    name: 'sample_sales_by_store',
    description: 'Sample data. Orders, revenue, average order and returns per store and channel.',
    sql: `SELECT store, channel, count(*) AS orders, sum(revenue) AS revenue,
  round(sum(revenue) / count(*), 2) AS avg_order,
  count(*) FILTER (WHERE returned) AS returns
FROM sample_orders
WHERE ${IN_PERIOD} AND ${IN_CHANNELS}
GROUP BY store, channel
ORDER BY revenue DESC`,
    parameters: [...PERIOD, CHANNELS],
  },
  {
    name: 'sample_channels',
    description: 'Sample data. The sales channels, with their number of orders.',
    sql: `SELECT channel, count(*) AS orders FROM sample_orders GROUP BY channel ORDER BY orders DESC`,
    parameters: [],
  },
  {
    name: 'sample_traffic_by_channel',
    description: 'Sample data. Website sessions, visitors and orders per traffic channel, with the conversion rate.',
    sql: `SELECT channel, sum(sessions) AS sessions, sum(visitors) AS visitors, sum(orders) AS orders,
  round(100.0 * sum(orders) / nullif(sum(sessions), 0), 2) AS conversion
FROM sample_web_traffic
WHERE day BETWEEN {from:Date} AND {to:Date}
GROUP BY channel
ORDER BY sessions DESC`,
    parameters: PERIOD,
  },
  ];
}

const period = { from: '{{filters.period.from}}', to: '{{filters.period.to}}' };
const filtered = { ...period, channels: '{{filters.channel}}' };

/** The sample dashboard's own words, in the language of the person who loads it (its data's words follow too: sampleTables). */
const SAMPLE_TEXTS = {
  en: {
    title: 'Sample shop sales',
    description: 'Made-up data of a small shop with three stores and a website, to try the platform. Change it, or ask the assistant about it.',
    period: 'Period',
    channel: 'Channel',
    salesByStore: 'Sales by store',
    webTraffic: 'Web traffic',
    revenue: 'Revenue',
    orders: 'Orders',
    averageOrder: 'Average order',
    returns: 'Returns',
    revenueByDay: 'Revenue by day',
    byCategory: 'Revenue by category',
    storesAndChannels: 'Stores and channels',
    store: 'Store',
    trafficByChannel: 'Web traffic by channel',
    sessions: 'Sessions',
    visitors: 'Visitors',
    conversion: 'Conversion',
  },
  es: {
    title: 'Ventas de la tienda de ejemplo',
    description: 'Datos inventados de una tienda pequeña con tres locales y una web, para probar la plataforma. Cámbialo o pregúntale al asistente.',
    period: 'Periodo',
    channel: 'Canal',
    salesByStore: 'Ventas por tienda',
    webTraffic: 'Tráfico web',
    revenue: 'Ingresos',
    orders: 'Pedidos',
    averageOrder: 'Pedido medio',
    returns: 'Devoluciones',
    revenueByDay: 'Ingresos por día',
    byCategory: 'Ingresos por categoría',
    storesAndChannels: 'Tiendas y canales',
    store: 'Tienda',
    trafficByChannel: 'Tráfico web por canal',
    sessions: 'Sesiones',
    visitors: 'Visitantes',
    conversion: 'Conversión',
  },
  pt: {
    title: 'Vendas da loja de exemplo',
    description: 'Dados inventados de uma pequena loja com três unidades e um site, para experimentar a plataforma. Altere-o ou pergunte ao assistente.',
    period: 'Período',
    channel: 'Canal',
    salesByStore: 'Vendas por loja',
    webTraffic: 'Tráfego do site',
    revenue: 'Receita',
    orders: 'Pedidos',
    averageOrder: 'Ticket médio',
    returns: 'Devoluções',
    revenueByDay: 'Receita por dia',
    byCategory: 'Receita por categoria',
    storesAndChannels: 'Lojas e canais',
    store: 'Loja',
    trafficByChannel: 'Tráfego do site por canal',
    sessions: 'Sessões',
    visitors: 'Visitantes',
    conversion: 'Conversão',
  },
  fr: {
    title: 'Ventes de la boutique exemple',
    description: 'Données inventées d’une petite boutique avec trois magasins et un site web, pour essayer la plateforme. Modifiez-le ou interrogez l’assistant.',
    period: 'Période',
    channel: 'Canal',
    salesByStore: 'Ventes par magasin',
    webTraffic: 'Trafic web',
    revenue: 'Chiffre d’affaires',
    orders: 'Commandes',
    averageOrder: 'Panier moyen',
    returns: 'Retours',
    revenueByDay: 'Chiffre d’affaires par jour',
    byCategory: 'Chiffre d’affaires par catégorie',
    storesAndChannels: 'Magasins et canaux',
    store: 'Magasin',
    trafficByChannel: 'Trafic web par canal',
    sessions: 'Sessions',
    visitors: 'Visiteurs',
    conversion: 'Conversion',
  },
} satisfies Record<Language, Record<string, string>>;

export type SampleLanguage = Language;

/** The sample dashboard in a language (its blocks keep their names, which are ids, in English). */
export function sampleDashboard(language: SampleLanguage = 'en') {
  const w = SAMPLE_TEXTS[language];
  return {
    title: w.title,
    description: w.description,
    filters: [
      { name: 'period', type: 'date_range', label: w.period, default: 'last_30_days' },
      { name: 'channel', type: 'list', label: w.channel, options: { data: 'channels', column: 'channel', count: 'orders' } },
    ],
    data: {
      totals: { dataset: 'sample_sales_totals', params: { ...filtered, previous_from: '{{filters.period.previous_from}}', previous_to: '{{filters.period.previous_to}}' } },
      daily: { dataset: 'sample_sales_by_day', params: filtered },
      categories: { dataset: 'sample_sales_by_category', params: filtered },
      stores: { dataset: 'sample_sales_by_store', label: w.salesByStore, params: filtered },
      channels: { dataset: 'sample_channels', params: {} },
      traffic: { dataset: 'sample_traffic_by_channel', label: w.webTraffic, params: period },
    },
    html: `<section data-block="Summary" data-width="full">
  <div class="kpis">
    <pt-kpi label="${w.revenue}" data="totals" value="revenue" format="money0" compare="revenue_prev" better="up"></pt-kpi>
    <pt-kpi label="${w.orders}" data="totals" value="orders" format="int" compare="orders_prev" better="up"></pt-kpi>
    <pt-kpi label="${w.averageOrder}" data="totals" value="avg_order" format="money" compare="avg_order_prev" better="up"></pt-kpi>
    <pt-kpi label="${w.returns}" data="totals" value="return_rate" format="pct" compare="return_rate_prev" better="down"></pt-kpi>
  </div>
</section>
<section data-block="Revenue by day" data-width="two-thirds">
  <pt-line-chart data="daily" x="day" y="revenue" choices="revenue:${w.revenue}:money0, orders:${w.orders}:int" area="true" title="${w.revenueByDay}"></pt-line-chart>
</section>
<section data-block="By category" data-width="third">
  <pt-bar-chart data="categories" x="category" y="revenue" orientation="horizontal" sort="desc" format="money0" title="${w.byCategory}"></pt-bar-chart>
</section>
<section data-block="Stores" data-width="full">
  <pt-table data="stores" title="${w.storesAndChannels}" columns="store,channel,orders,revenue,avg_order,returns" headers="${w.store},${w.channel},${w.orders},${w.revenue},${w.averageOrder},${w.returns}" formats="orders:int,revenue:money0,avg_order:money,returns:int" totals="orders,revenue,returns" ratios="avg_order=revenue/orders" download="true"></pt-table>
</section>
<section data-block="Web traffic" data-width="full">
  <pt-table data="traffic" title="${w.trafficByChannel}" columns="channel,sessions,visitors,orders,conversion" headers="${w.channel},${w.sessions},${w.visitors},${w.orders},${w.conversion}" formats="sessions:int,visitors:int,orders:int,conversion:pct" totals="sessions,visitors,orders" ratios="conversion=orders/sessions*100"></pt-table>
</section>`,
  };
}

/**
 * Loads the sample into the team: imports its tables (replacing earlier
 * sample tables), saves the datasets the team does not have, moves the dates
 * of those it has not changed up to today (one it changed stays as it is)
 * and, unless the team already has it, its dashboard as a draft of the
 * person who loaded it.
 */
export async function loadSample(services: PlatformServices, who: Principal, today = new Date(), language: SampleLanguage = 'en') {
  if (!services.files) throw new UserError('Imported files are not available on this installation.', 'invalid', 'import.unavailable');
  if (who.role === 'viewer') throw new UserError('Viewers cannot load sample data. Ask an editor or a team lead.', 'forbidden', 'import.viewer');
  let connection = '';
  const tables: string[] = [];
  for (const t of sampleTables(today, language)) {
    const saved = await importTable(services.db, services.files, services.pool, who, {
      table: t.name,
      fileName: t.fileName,
      header: t.header,
      rows: t.rows,
      commaDecimals: false,
      replace: true,
    });
    connection = saved.connection;
    tables.push(saved.name);
  }
  const ws = new Workspace(services, who);
  const datasets = sampleDatasets(today);
  const have = new Map(
    (
      await services.db.query<{ name: string; description: string; sql: string; parameters: ParamDef[] }>(
        'SELECT name, description, sql, parameters FROM datasets WHERE team_id = $1 AND name = ANY($2)',
        [who.teamId, datasets.map((d) => d.name)],
      )
    ).map((r) => [r.name, r]),
  );
  for (const d of datasets) {
    const had = have.get(d.name);
    // One the team left as the sample saved it, but for its dates, is saved again with dates that end today.
    const unchanged = had && had.sql === d.sql && had.description === d.description && sameJson(undated(had.parameters), undated(d.parameters));
    if (!had || (unchanged && !sameJson(had.parameters, d.parameters))) await ws.saveDataset({ ...d, connection });
  }
  // A team that already has the sample dashboard (perhaps changed, or archived) keeps it.
  const existing = await services.db.query('SELECT 1 FROM dashboards WHERE team_id = $1 AND slug = $2', [who.teamId, SAMPLE_DASHBOARD]);
  if (!existing.length) await new Dashboards(services, who).save({ name: SAMPLE_DASHBOARD, doc: sampleDashboard(language), source: 'web' });
  return { connection, tables, datasets: datasets.map((d) => d.name), dashboard: SAMPLE_DASHBOARD, created: !existing.length };
}
