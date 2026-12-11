import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { componentProblems, PluginRegistry } from '../src/plugins.js';
import { ATTRIBUTE_SYNTAXES } from '../src/shared/attribute-syntax.js';
import { componentGuide } from '../src/plugin-contract.js';
import { splitBlocks, validateDashboard, type ValidationContext } from '../src/dashboards/validate.js';
import { dashboardGuide } from '../src/dashboards/guide.js';
import { DRILL_ROW_LIMIT, MAX_ASSUMPTIONS, RENDER_ROW_LIMIT } from '../src/shared/limits.js';
import { sampleDashboard } from './helpers.js';

const plugins = PluginRegistry.load(resolve('plugins'), () => undefined);

const ctx = (enabled: string[] = []): ValidationContext => ({
  datasets: new Map([
    [
      'sales_by_campaign',
      {
        columns: [
          { name: 'campaign', type: 'String' },
          { name: 'sales', type: 'UInt64' },
        ],
        parameters: [{ name: 'from', type: 'date', default: '2026-11-01' }],
      },
    ],
  ]),
  components: plugins.components(enabled),
});

function errorsOf(html: string, extra: Record<string, unknown> = {}, enabled: string[] = []) {
  return validateDashboard({ ...sampleDashboard(), ...extra, html }, ctx(enabled)).errors;
}

describe('plugins', () => {
  it('loads the built-in plugin, the example and the maps', () => {
    expect(plugins.list().map((p) => [p.name, p.builtin])).toEqual([
      ['core', true],
      ['bigquery', false],
      ['excel', false],
      ['funnel', false],
      ['maps', false],
      ['snowflake', false],
      ['sqlite', false],
      ['sqlserver', false],
      ['themes', false],
    ]);
    // Plugins without components (a format, a connector, themes) load no script in the frame.
    expect(plugins.scriptsFor(['bigquery', 'excel', 'snowflake', 'sqlite', 'sqlserver', 'themes'])).toEqual(['core']);
    expect([...plugins.components(['maps']).keys()]).toContain('pt-map');
    expect([...plugins.components([]).keys()]).toEqual(['pt-kpi', 'pt-bar-chart', 'pt-line-chart', 'pt-table', 'pt-tree', 'pt-combo-chart', 'pt-sparkline', 'pt-progress', 'pt-pivot', 'pt-treemap', 'pt-sankey', 'pt-scatter', 'pt-histogram', 'pt-heatmap', 'pt-calendar', 'pt-timeline', 'pt-profile', 'pt-leaderboard', 'pt-breakdown', 'pt-dumbbell', 'pt-waterfall', 'pt-feed', 'pt-status', 'pt-cohort', 'pt-boxplot', 'pt-pace', 'pt-board', 'pt-metric-list', 'pt-diverging', 'pt-abtest', 'pt-month', 'pt-image']);
    expect([...plugins.components(['funnel']).keys()]).toContain('pt-funnel');
    expect(plugins.scriptsFor(['funnel'])).toEqual(['core', 'funnel']);
  });

  it('never serves files outside a plugin folder', () => {
    expect(plugins.file('core', 'index.js')).toBeDefined();
    expect(plugins.file('core', '../../package.json')).toBeUndefined();
    expect(plugins.file('missing', 'index.js')).toBeUndefined();
  });

  it('lets a string attribute say the small language it is written in, and names each in the guide', () => {
    const spec = (attribute: Record<string, unknown>) =>
      componentProblems({ tag: 'pt-x', title: 'X', description: 'X', example: '<pt-x></pt-x>', attributes: { data: { type: 'data', description: 'Data.' }, a: { description: 'A.', ...attribute } } } as never);
    expect(spec({ type: 'string', syntax: 'lights' })).toEqual([]);
    expect(spec({ type: 'number', syntax: 'lights' })).toEqual(['pt-x.a: only a string attribute has a "syntax"']);
    expect(spec({ type: 'string', syntax: 'lights', of: 'a' })).toEqual(['pt-x.a: "of" must name a "data" attribute']);
    for (const syntax of ATTRIBUTE_SYNTAXES) expect(componentGuide()).toContain(` ${syntax} (`);
    // The core components say theirs.
    const table = plugins.components([]).get('pt-table')!;
    expect(Object.entries(table.attributes).flatMap(([name, a]) => (a.syntax ? [`${name}:${a.syntax}`] : []))).toEqual([
      'formats:column-formats',
      'details:column-pairs',
      'split-colors:colors',
      'lights:lights',
      'compare:compare',
      'drill-cells:column-values',
      'drill-row:input-columns',
      'ratios:ratios',
    ]);
  });

  it('skips invalid manifests and reports why', () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugins-'));
    try {
      mkdirSync(join(dir, 'broken'));
      writeFileSync(join(dir, 'broken', 'plugin.json'), '{ "name": 1 }');
      mkdirSync(join(dir, 'misnamed'));
      writeFileSync(join(dir, 'misnamed', 'plugin.json'), JSON.stringify({ name: 'other', version: '1.0.0', entry: 'index.js', components: [] }));
      const messages: string[] = [];
      const registry = PluginRegistry.load(dir, (m) => messages.push(m));
      expect(registry.list()).toEqual([]);
      expect(messages.some((m) => m.includes('"broken" skipped'))).toBe(true);
      expect(messages.some((m) => m.includes('"misnamed" skipped'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('validateDashboard', () => {
  it('accepts a complete dashboard', () => {
    const r = validateDashboard(sampleDashboard(), ctx());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.blocks).toEqual(['Summary', 'By campaign', 'Detail']);
  });

  it('checks where money takes its currency from', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    expect(errorsOf(block('<p data-each="r in sales">{{r.sales|money:r.campaign}}</p>'))).toEqual([]);
    expect(errorsOf(block('{{sales.sales|sum|money0:COP}} {{sales.sales|sum|money:sales.campaign}}'))).toEqual([]);
    expect(errorsOf(block('<p data-each="r in sales">{{r.sales|money:r.currency}}</p>'))[0]).toMatch(/Column "currency" is not in data source "sales"/);
    expect(errorsOf(block('{{sales.sales|money:campaign}}'))[0]).toMatch(/must be a column: money:r.currency/);
    expect(errorsOf(block('{{sales.sales|money:XYZW}}'))[0]).toMatch(/not a format/);
    expect(errorsOf(block('<pt-kpi label="Spend" data="sales" value="sales" format="money:campaign"></pt-kpi>'))).toEqual([]);
    expect(errorsOf(block('<pt-kpi label="Spend" data="sales" value="sales" format="money:CLP"></pt-kpi>'))).toEqual([]);
    expect(errorsOf(block('<pt-kpi label="Spend" data="sales" value="sales" format="money:currency"></pt-kpi>'))[0]).toMatch(/column "currency" is not in data source "sales"/);
    expect(errorsOf(block('<pt-kpi label="Spend" data="sales" value="sales" format="money:r.campaign"></pt-kpi>'))[0]).toMatch(/name the column/);
    expect(errorsOf(block('<pt-kpi label="Spend" data="sales" value="sales" format="int:EUR"></pt-kpi>'))[0]).toMatch(/is not a format/);
  });

  it('counts a data source that only feeds a list filter as used', () => {
    const doc = sampleDashboard();
    const withList = {
      ...doc,
      filters: [...doc.filters, { name: 'campaign', type: 'list', options: { data: 'choices', column: 'campaign' } }],
      data: { ...doc.data, choices: { dataset: 'sales_by_campaign' }, spare: { dataset: 'sales_by_campaign' } },
    };
    expect(validateDashboard(withList, ctx()).warnings).toEqual(['Data source "spare" is declared but not used.']);
  });

  it('warns when cards or a table beside a component repeat the figures it writes itself', () => {
    const warningsOf = (html: string, tabs?: string[]) =>
      validateDashboard({ ...sampleDashboard(), ...(tabs ? { tabs } : {}), html }, ctx()).warnings;
    const kpi = (label: string) => `<pt-kpi label="${label}" data="sales" value="sales"></pt-kpi>`;
    const leaderboard = '<pt-leaderboard data="sales" name="campaign" value="sales"></pt-leaderboard>';
    const table = '<pt-table data="sales"></pt-table>';
    // Cards in the block just before a ranking, and a table of the same rows beside it.
    expect(
      warningsOf(`<section data-block="Figures">${kpi('Sales')}${kpi('Leads')}</section><section data-block="Ranking">${leaderboard}</section><section data-block="Detail">${table}</section>`),
    ).toEqual([
      `The cards "Sales", "Leads" (block "Figures") sit next to <pt-leaderboard> (block "Ranking"), which already writes each row's place, value, change and share. Remove the cards that repeat it, so the page says each figure once and never two ways of working one out; keep those that say something it does not.`,
      `<pt-table data="sales"> (block "Detail") lists the same data source as <pt-leaderboard> (block "Ranking"), which already writes each row's place, value, change and share. Remove the table, or keep it only for columns the other does not show.`,
    ]);
    // Cards of another data source: in the same block they warn, in the next one they are another part of the page.
    const other = (label: string) => `<pt-kpi label="${label}" data="other" value="n"></pt-kpi>`;
    expect(warningsOf(`<section data-block="Ranking">${other('People')}${leaderboard}</section>`)).toHaveLength(1);
    expect(warningsOf(`<section data-block="Staff">${other('People')}</section><section data-block="Ranking">${leaderboard}</section>`)).toEqual([]);
    // Two blocks away, or on another tab, it is another part of the page.
    expect(warningsOf(`<section data-block="Figures">${kpi('Sales')}</section><section data-block="Chart"><pt-bar-chart data="sales" x="campaign" y="sales"></pt-bar-chart></section><section data-block="Ranking">${leaderboard}</section>`)).toEqual([]);
    expect(
      warningsOf(`<section data-block="Figures" data-tab="a">${kpi('Sales')}</section><section data-block="Ranking" data-tab="b">${leaderboard}</section>`, ['a', 'b']),
    ).toEqual([]);
    // A table of another data source, or beside a component whose figures a table would not repeat, is left alone.
    expect(warningsOf(`<section data-block="Ranking">${leaderboard}<pt-table data="other"></pt-table></section>`).filter((w) => w.includes('pt-table'))).toEqual([]);
    // Components that write no figures of their own warn of nothing.
    expect(warningsOf(`<section data-block="A">${kpi('Sales')}<pt-bar-chart data="sales" x="campaign" y="sales"></pt-bar-chart></section>`)).toEqual([]);
  });

  it('requires blocks at the top level', () => {
    expect(errorsOf('<p>Hello</p>')[0]).toMatch(/Top-level <p>/);
    expect(errorsOf('Loose text')[0]).toMatch(/Text outside a block/);
    expect(errorsOf('<section data-block="A"></section><section data-block="A"></section>')[0]).toMatch(/Two blocks are named "A"/);
    expect(errorsOf('<section data-block="A" data-width="wide"></section>')[0]).toMatch(/data-width must be one of/);
  });

  it('rejects code and unknown attributes', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    expect(errorsOf(block('<script>alert(1)</script>'))[0]).toMatch(/cannot contain code/);
    expect(errorsOf(block('<img src="x" onerror="alert(1)">'))[0]).toMatch(/Images are not supported/);
    expect(errorsOf(block('<div onclick="alert(1)">x</div>'))[0]).toMatch(/Event handlers/);
    expect(errorsOf(block('<div id="x">x</div>'))[0]).toMatch(/attribute "id" is not allowed/);
    expect(errorsOf(block('<div style="position: fixed">x</div>'))[0]).toMatch(/"position" is not allowed/);
    expect(errorsOf(block('<style>body{}</style>'))[0]).toMatch(/<style> elements are not allowed/);
  });

  it('takes links to a site written out, https only, the data filling in the rest', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    expect(errorsOf(block('<a href="https://crm.example.com/leads/{{sales.campaign}}?tab=1">{{sales.campaign}}</a>'))).toEqual([]);
    expect(errorsOf(block('<p data-each="r in sales"><a href="https://crm.example.com:8443/c?q={{r.campaign}}" title="Open">{{r.campaign}}</a></p>'))).toEqual([]);
    expect(errorsOf(block('<a href="https://example.com">x</a>'))).toEqual([]);
    for (const href of ['http://example.com', 'javascript:alert(1)', '//example.com', 'https://{{sales.campaign}}.com/', 'https://example.com{{sales.campaign}}', 'https://localhost/', 'data:text/html,x', '/dashboards']) {
      expect(errorsOf(block(`<a href="${href}">x</a>`))[0], href).toMatch(/href must start with https:\/\/ and a site written out/);
    }
    expect(errorsOf(block('<a href="https://example.com/{{sales.nope}}">x</a>'))[0]).toMatch(/Column "nope" is not in data source "sales"/);
    expect(errorsOf(block('<a>x</a>'))[0]).toMatch(/A link needs href/);
    expect(errorsOf(block('<a href="https://example.com" target="_top">x</a>'))[0]).toMatch(/attribute "target" is not allowed on <a>. Allowed: .*href/);
    expect(errorsOf(block('<a href="https://example.com" data-drill="x">x</a>')).join(' ')).toMatch(/A link opens its address/);
    expect(errorsOf(block('<p href="https://example.com">x</p>'))[0]).toMatch(/attribute "href" is not allowed on <p>/);
  });

  it('checks bindings against data sources and columns', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    expect(errorsOf(block('{{sales.revenue}}'))[0]).toMatch(/Column "revenue" is not in data source "sales"/);
    expect(errorsOf(block('{{orders.sales}}'))[0]).toMatch(/"orders" is not a data source/);
    expect(errorsOf(block('{{sales.sales|cash}}'))[0]).toMatch(/Unknown "cash"/);
    expect(errorsOf(block('{{filters.month.from}}'))[0]).toMatch(/not a declared filter/);
    expect(errorsOf(block('<p data-each="r in sales">{{r.sales|sum}}</p>'))[0]).toMatch(/Aggregates work on a whole data source/);
    expect(errorsOf(block('<p data-if="r.sales > 3">x</p>'))[0]).toMatch(/"r" is not a data source or loop variable/);
    expect(errorsOf(block('<p data-when="sales.sales > 3">x</p>'))[0]).toMatch(/needs data-when-style/);
    expect(errorsOf(block('<p data-if="alert(1)">x</p>'))[0]).toMatch(/not a valid condition/);
  });

  it('checks components and their attributes', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    expect(errorsOf(block('<pt-bar-chart data="sales" x="campaign"></pt-bar-chart>'))[0]).toMatch(/needs the attribute y/);
    expect(errorsOf(block('<pt-bar-chart data="sales" x="campaign" y="revenue"></pt-bar-chart>'))[0]).toMatch(/column "revenue" is not in data source "sales"/);
    expect(errorsOf(block('<pt-bar-chart data="sales" x="campaign" y="sales" orientation="diagonal"></pt-bar-chart>'))[0]).toMatch(/must be one of: vertical, horizontal/);
    expect(errorsOf(block('<pt-bar-chart data="sales" x="campaign" y="sales" height="5"></pt-bar-chart>'))[0]).toMatch(/between 160 and 800/);
    expect(errorsOf(block('<pt-bar-chart data="sales" x="campaign" y="sales" colour="red"></pt-bar-chart>'))[0]).toMatch(/has no attribute "colour"/);
    expect(errorsOf(block('<pt-kpi label="x" data="sales" value="sales">text</pt-kpi>'))[0]).toMatch(/draws itself/);
  });

  it('takes the headers and formats of a wide table, and refuses text attributes past a few thousand characters', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    // 60 columns' headers and formats: well past the old limit of 500 characters.
    const headers = Array.from({ length: 60 }, (_, i) => `Columna número ${i + 1}`).join(', ');
    const formats = Array.from({ length: 60 }, () => 'sales:int').join(', ');
    expect(headers.length).toBeGreaterThan(1000);
    expect(errorsOf(block(`<pt-table data="sales" headers="${headers}" formats="${formats}"></pt-table>`))).toEqual([]);
    expect(errorsOf(block(`<pt-table data="sales" headers="${'x'.repeat(4001)}"></pt-table>`))[0]).toMatch(/headers=".*" is too long \(at most 4000 characters\)/);
  });

  it('checks the small languages of text attributes when the page is saved, not when it draws', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    const fine = [
      '<pt-table data="sales" formats="sales:int, campaign:text, other:pct" details="campaign:campaign" lights="sales:up:30:10, sales:down:5:9" compare="sales:sales:down" totals="sales" ratios="share = sales / sales * 100" split="sales, sales" split-colors="s1, neutral" drill-cells="sales:all" drill-row="campaign, ref:campaign"></pt-table>',
      '<pt-table data="sales" formats="sales:money:campaign"></pt-table>',
      '<pt-metric-list data="sales" metric="campaign" value="sales" formats="Sales:int, Share: pct" better="Sales:up, Cost:none"></pt-metric-list>',
      '<pt-status data="sales" name="campaign" date="campaign" status="campaign" tones="Up:good, Slow: warn, Down:bad"></pt-status>',
      // Known only when it draws: the component checks it then.
      '<pt-table data="sales" lights="sales:up:{{filters.period.from}}:10"></pt-table>',
    ];
    for (const html of fine) expect(errorsOf(block(html)), html).toEqual([]);
    const wrong: [string, RegExp][] = [
      ['<pt-table data="sales" formats="sales:pcnt"></pt-table>', /formats="sales:pcnt": "sales:pcnt" is not written as this attribute needs. Write it like "revenue:money, rate:pct"/],
      ['<pt-table data="sales" formats="sales:money:currency"></pt-table>', /"currency" is not a column of data source "sales"/],
      ['<pt-table data="sales" lights="sales:up:high:10"></pt-table>', /"sales:up:high:10" is not written as this attribute needs. Write it like "margin:up:0\.3:0\.15/],
      ['<pt-table data="sales" lights="margin:up:0.3:0.15"></pt-table>', /lights=.*: "margin" is not a column of data source "sales"\. Columns: campaign, sales/],
      ['<pt-table data="sales" compare="sales:sales_prev"></pt-table>', /"sales_prev" is not a column of data source "sales"/],
      ['<pt-table data="sales" compare="sales:sales:better"></pt-table>', /is not written as this attribute needs/],
      ['<pt-table data="sales" ratios="share = sales / "></pt-table>', /is not written as this attribute needs. Write it like "ctr=clicks\/impressions\*100/],
      ['<pt-table data="sales" split="sales, sales" split-colors="s1, red"></pt-table>', /"red" is not written as this attribute needs/],
      ['<pt-table data="sales" details="campaign"></pt-table>', /"campaign" is not written as this attribute needs/],
      ['<pt-table data="sales" drill-cells="leads:all"></pt-table>', /"leads" is not a column of data source "sales"/],
      ['<pt-table data="sales" drill-row="ref:campaign_ref"></pt-table>', /"campaign_ref" is not a column of data source "sales"/],
      ['<pt-metric-list data="sales" metric="campaign" value="sales" better="Sales:higher"></pt-metric-list>', /"Sales:higher" is not written as this attribute needs/],
      ['<pt-status data="sales" name="campaign" date="campaign" status="campaign" tones="Up:green"></pt-status>', /"Up:green" is not written as this attribute needs. Write it like "Paid:good, Late:warn, Failed:bad"/],
      ['<pt-pace data="sales" x="campaign" value="sales" target="100" holidays="25/12/2026"></pt-pace>', /"25\/12\/2026" is not written as this attribute needs/],
    ];
    for (const [html, message] of wrong) expect(errorsOf(block(html)), html).toEqual([expect.stringMatching(message)]);
  });

  it('checks the charts of distributions, flows, time and people like any component', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    const fine = [
      '<pt-bar-chart data="sales" x="campaign" y="sales, sales" percent></pt-bar-chart>',
      '<pt-table data="sales" bars="sales" lights="sales:up:30:10"></pt-table>',
      '<pt-pivot data="sales" rows="campaign, campaign" columns="campaign" value="sales" subtotals></pt-pivot>',
      '<pt-treemap data="sales" parent="campaign" group="campaign" value="sales" format="int" limit="10"></pt-treemap>',
      '<pt-sankey data="sales" from="campaign" to="campaign" value="sales" height="360"></pt-sankey>',
      '<pt-scatter data="sales" x="sales" y="sales" label="campaign" series="campaign" size="sales" x-format="int" x-label="Sales"></pt-scatter>',
      '<pt-histogram data="sales" value="sales" bins="10" label="Sales"></pt-histogram>',
      '<pt-heatmap data="sales" x="campaign" y="campaign" value="sales" aggregate="avg" max-x="12"></pt-heatmap>',
      '<pt-calendar data="sales" date="campaign" value="sales" aggregate="count"></pt-calendar>',
      '<pt-timeline data="sales" person="campaign" start="campaign" end="campaign" label="campaign" status="campaign" max-people="10"></pt-timeline>',
      '<pt-profile data="sales" name="campaign" subtitle="campaign" fields="sales" headers="Sales" formats="sales:int" limit="6"></pt-profile>',
    ];
    for (const html of fine) expect(errorsOf(block(html)), html).toEqual([]);
    expect(errorsOf(block('<pt-treemap data="sales" value="sales"></pt-treemap>'))[0]).toMatch(/needs the attribute group/);
    expect(errorsOf(block('<pt-sankey data="sales" from="campaign" to="stage" value="sales"></pt-sankey>'))[0]).toMatch(/column "stage" is not in data source "sales"/);
    expect(errorsOf(block('<pt-histogram data="sales" value="sales" bins="500"></pt-histogram>'))[0]).toMatch(/between 2 and 60/);
    expect(errorsOf(block('<pt-heatmap data="sales" x="campaign" y="campaign" value="sales" aggregate="median"></pt-heatmap>'))[0]).toMatch(/must be one of/);
    expect(errorsOf(block('<pt-table data="sales" bars="revenue"></pt-table>'))[0]).toMatch(/column "revenue" is not in data source "sales"/);
    expect(errorsOf(block('<pt-profile data="sales" name="campaign" fields="phone"></pt-profile>'))[0]).toMatch(/column "phone" is not in data source "sales"/);
  });

  it('checks the combined chart, the figure with trend, progress and the pivot table like any component', () => {
    const block = (inner: string) => `<section data-block="A">${inner}</section>`;
    const fine = [
      '<pt-combo-chart data="sales" x="campaign" bars="sales" lines="sales" format="num" line-format="pct"></pt-combo-chart>',
      '<div class="kpis"><pt-sparkline label="Sales" data="sales" x="campaign" y="sales" aggregate="sum" better="up" area></pt-sparkline></div>',
      '<pt-progress label="Sales" data="sales" value="sales" target="500" better="down"></pt-progress>',
      '<pt-progress data="sales" by="campaign" value="sales" goal="sales" goal-aggregate="sum"></pt-progress>',
      '<pt-pivot data="sales" rows="campaign" columns="campaign" value="sales" sort="total" heat max-columns="12"></pt-pivot>',
    ];
    for (const html of fine) expect(errorsOf(block(html)), html).toEqual([]);
    expect(errorsOf(block('<pt-combo-chart data="sales" x="campaign" bars="sales"></pt-combo-chart>'))[0]).toMatch(/needs the attribute lines/);
    expect(errorsOf(block('<pt-combo-chart data="sales" x="campaign" bars="revenue" lines="sales"></pt-combo-chart>'))[0]).toMatch(/column "revenue" is not in data source "sales"/);
    expect(errorsOf(block('<pt-sparkline label="x" data="sales" x="campaign" y="sales" aggregate="median"></pt-sparkline>'))[0]).toMatch(/must be one of/);
    expect(errorsOf(block('<pt-progress data="sales" value="sales" goal="budget"></pt-progress>'))[0]).toMatch(/column "budget" is not in data source "sales"/);
    expect(errorsOf(block('<pt-pivot data="sales" rows="campaign" columns="month" value="sales"></pt-pivot>'))[0]).toMatch(/column "month" is not in data source "sales"/);
    expect(errorsOf(block('<pt-pivot data="sales" rows="campaign" columns="campaign" value="sales" max-columns="500"></pt-pivot>'))[0]).toMatch(/between 1 and 60/);
  });

  it('only allows components of enabled plugins', () => {
    const html = '<section data-block="A"><pt-funnel data="sales" stage="campaign" value="sales"></pt-funnel></section>';
    expect(errorsOf(html)[0]).toMatch(/<pt-funnel> is not available to this team/);
    expect(errorsOf(html, {}, ['funnel'])).toEqual([]);
  });

  it('checks data sources and filter bindings', () => {
    const html = '<section data-block="A">{{sales.sales}}</section>';
    expect(errorsOf(html, { data: { sales: { dataset: 'nope' } } })[0]).toMatch(/Dataset "nope" does not exist/);
    expect(errorsOf(html, { data: { sales: { dataset: 'sales_by_campaign', params: { since: '2026-01-01' } } } })[0]).toMatch(/no parameter "since"/);
    expect(errorsOf(html, { data: { sales: { dataset: 'sales_by_campaign', params: { from: 'yesterday' } } } })[0]).toMatch(/must be a date/);
    expect(errorsOf(html, { data: { sales: { dataset: 'sales_by_campaign', params: { from: '{{filters.month.from}}' } } } })[0]).toMatch(/not declared in "filters"/);
  });

  it('rejects documents with the wrong shape', () => {
    const r = validateDashboard({ title: '', html: 3 }, ctx());
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/title/);
  });

  it('splits a page into blocks with their exact source', () => {
    const html = '<section data-block="A">a</section>\n<section data-block="B"><p>b</p></section>';
    const blocks = splitBlocks(html);
    expect(blocks.map((b) => b.name)).toEqual(['A', 'B']);
    expect(html.slice(blocks[1]!.start, blocks[1]!.end)).toBe('<section data-block="B"><p>b</p></section>');
  });
});

describe('calculations and row filters', () => {
  it('checks every figure of a calculation, as a binding of its own', () => {
    const ok = (html: string) => errorsOf(`<section data-block="A">${html}</section>`);
    expect(ok('<p>{{sales.sales / sales.sales * 100|dec1}}</p>')).toEqual([]);
    expect(ok('<p>{{sum(sales.sales) / count(sales.campaign)|num}}</p>')).toEqual([]);
    expect(ok('<table class="table"><tr data-each="r in sales"><td>{{r.sales / 2|int}}</td></tr></table>')).toEqual([]);
    expect(ok('<div style="width: {{sales.sales / 10}}%"></div>')).toEqual([]);
    expect(ok('<p>{{sales.sales / sales.spend|dec2}}</p>')).toEqual([expect.stringContaining('Column "spend" is not in data source "sales"')]);
    expect(ok('<p>{{sales.sales / orders.total}}</p>')).toEqual([expect.stringContaining('"orders" is not a data source or loop variable here')]);
    expect(ok('<p>{{filters.period.from - 1}}</p>')).toEqual([expect.stringContaining('filters.period is a date')]);
    expect(ok('<p>{{sales.sales / }}</p>')).toEqual([expect.stringContaining('cannot be read')]);
    // An aggregate needs a whole data source, not a loop's row.
    expect(ok('<table class="table"><tr data-each="r in sales"><td>{{sum(r.sales) / 2}}</td></tr></table>')).toEqual([expect.stringContaining('not on a loop variable')]);
  });

  it('lets every component that reads data take where, checked against its columns', () => {
    const ok = (html: string) => errorsOf(`<section data-block="A">${html}</section>`);
    expect(ok('<pt-bar-chart data="sales" x="campaign" y="sales" where="campaign != \'TOTAL\'"></pt-bar-chart>')).toEqual([]);
    expect(ok('<pt-kpi label="Sales" data="sales" value="sales" where="sales > 0"></pt-kpi>')).toEqual([]);
    // pt-table has its own where: the same rule.
    expect(ok('<pt-table data="sales" where="sales > 0"></pt-table>')).toEqual([]);
    expect(ok('<pt-bar-chart data="sales" x="campaign" y="sales" where="is_total == 0"></pt-bar-chart>')).toEqual([
      expect.stringContaining('"is_total" is not a column of data source "sales"'),
    ]);
    expect(ok('<pt-bar-chart data="sales" x="campaign" y="sales" where="total"></pt-bar-chart>')).toEqual([expect.stringContaining('is not a valid condition')]);
    // An unknown attribute is still refused, and the message names where among the generic ones.
    expect(ok('<pt-bar-chart data="sales" x="campaign" y="sales" filter="x"></pt-bar-chart>')).toEqual([expect.stringMatching(/has no attribute "filter".*\(plus class, style, data-if, data-if-off, where\)/)]);
  });
});

describe('what a page may say, and what it is told', () => {
  const block = (inner: string) => `<section data-block="A">${inner}</section>`;

  it('names a filter or a detail list input written with capitals, which HTML attributes cannot keep', () => {
    const filters = [...sampleDashboard().filters, { name: 'Region', type: 'search' }];
    expect(errorsOf(block('<span data-filter-region="x">x</span>'), { filters })).toEqual([
      expect.stringMatching(/filter "Region" has capitals, which an HTML attribute name cannot keep. Name it "region"/),
    ]);
    const leads: ValidationContext = {
      ...ctx(),
      datasets: new Map([...ctx().datasets, ['leads', { columns: [{ name: 'id', type: 'String' }], parameters: [{ name: 'campaignRef', type: 'string' }] }]]),
    };
    const doc = { ...sampleDashboard(), drill: { list: { dataset: 'leads', inputs: ['campaignRef'] } }, html: block('<span data-drill="list" data-drill-campaignref="x">x</span>') };
    expect(validateDashboard(doc, leads).errors.join('\n')).toMatch(/Input "campaignRef" of detail list "list" has capitals/);
  });

  it('reports every filter declared twice, a list of one choice with two defaults included', () => {
    const filters = [
      ...sampleDashboard().filters,
      { name: 'campaign', type: 'list', multiple: false, default: ['a', 'b'], options: { data: 'sales', column: 'campaign' } },
      { name: 'campaign', type: 'search' },
    ];
    const errors = errorsOf(block('<p>{{sales.sales}}</p>'), { filters });
    expect(errors).toEqual([expect.stringMatching(/one default choice at most/), expect.stringMatching(/"campaign" is declared twice/)]);
  });

  it('refuses style values that could fetch an image from elsewhere', () => {
    expect(errorsOf(block('<div style="background: image-set(\'//host/x.png\' 1x)">x</div>'))[0]).toMatch(/The value of "background" is not allowed/);
    expect(errorsOf(block('<div style="background: cross-fade(red, blue)">x</div>'))[0]).toMatch(/not allowed/);
    expect(errorsOf(block('<div style="font-size: 12px; background: linear-gradient(90deg, #fff 0%, #eee 100%)">x</div>'))).toEqual([]);
  });

  it('takes header scopes, labels and languages for screen readers', () => {
    expect(errorsOf(block('<table><tr><th scope="col">Sales</th></tr></table><p lang="pt-BR" aria-label="Note {{filters.period.from}}">Olá</p>'))).toEqual([]);
    expect(errorsOf(block('<table><tr><th scope="all">x</th><td scope="row" colspan="0">y</td></tr></table>'))).toEqual([
      'Block "A" <th>: scope must be one of row, col, rowgroup, colgroup.',
      expect.stringMatching(/attribute "scope" is not allowed on <td>/),
      'Block "A" <td>: colspan must be a number from 1 to 99.',
    ]);
    expect(errorsOf(block('<p lang="en us">x</p>'))[0]).toMatch(/lang must be a language tag/);
  });

  it('says which misspelt settings it left out of the page', () => {
    const r = validateDashboard({ ...sampleDashboard(), compre: true, filters: [{ name: 'period', type: 'date_range', defualt: 'last_7_days' }] }, ctx());
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([
      '"filters.0.defualt" is not a setting of the page and was left out: check its spelling.',
      '"compre" is not a setting of the page and was left out: check its spelling.',
    ]);
    expect(r.doc).not.toHaveProperty('compre');
  });

  it('asks a component that reads data to name its main source "data"', () => {
    const spec = (attributes: Record<string, unknown>) => componentProblems({ tag: 'pt-y', title: 'Y', description: 'Y', example: '<pt-y></pt-y>', attributes } as never);
    expect(spec({ source: { type: 'data', description: 'Rows.' } })).toEqual(['pt-y: a component that reads data names its main source "data" (where, formats, filters and edit read that one)']);
    expect(spec({ data: { type: 'data', description: 'Rows.' }, other: { type: 'data', description: 'More rows.' } })).toEqual([]);
    expect(spec({ label: { type: 'string', description: 'A label.' } })).toEqual([]);
  });
});

describe('the guide for the assistant', () => {
  it('says the limits the server keeps', () => {
    const guide = dashboardGuide();
    const n = (v: number) => v.toLocaleString('en-US');
    expect(guide).toContain(`Up to ${n(RENDER_ROW_LIMIT)} rows per source`);
    expect(guide).toContain(`The list reads up to ${n(DRILL_ROW_LIMIT)} rows, shown a page at a time`);
    expect(guide).toContain(`up to ${MAX_ASSUMPTIONS} short sentences`);
    expect(guide).toContain('scope on header cells');
  });
});
