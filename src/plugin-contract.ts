import { ATTRIBUTE_TYPES, PLATFORM_CONTRACT } from './plugins.js';

/**
 * How to write a component, for whoever writes one: the assistant proposing a
 * team's own component (get_component_guide), and a developer with the
 * plugin kit (the README of `plugin new`). The same contract for both.
 */
export function componentGuide(): string {
  return `# Writing a component (platform contract ${PLATFORM_CONTRACT})

A component is a manifest (what it is, its attributes, an example) and code that draws it. It runs inside the dashboard's isolated frame: it gets its attributes and its data, and nothing else. No network (fetch, images by address and scripts are blocked), no cookies, no access to the page around the frame.

## The manifest

- tag: pt-… in lowercase letters, digits and hyphens. A team's own component starts with pt-x- (pt-x-cohort-grid); plugins never use pt-x-.
- title, description: what it shows and when to use it, for whoever writes pages (the assistant reads them to choose).
- attributes: by name (lowercase, hyphens), each { type, description, required?, values?, of?, min?, max?, default?, syntax? }. Types: ${ATTRIBUTE_TYPES.join(', ')}.
  - data: the name of one of the page's data sources. Most components have a required "data".
  - column / columns / condition: a column (columns: a comma-separated list; condition: like "leads == 0") of the data source that the attribute named in "of" holds.
  - enum: one of "values". format: a number format (num, int, pct, money, money:EUR…). drill: a detail list of the page. edit: a table of the page's "edits", whose cells people may change.
  - filters: filter:column pairs, comma separated (person:ext): a click sets each filter to that column's value in the row clicked. tab: one of the page's tabs.
  - syntax: for a string attribute written in a small language the platform knows, checked when a page is saved (its columns against the data source in "of", data by default): column-formats (revenue:money), name-formats (Revenue:money0), column-pairs (campaign:campaign_id), column-values (leads:all), input-columns (campaign_ref, brand:brand_name), lights (margin:up:0.3:0.15), compare (spend:spend_prev:down), ratios (ctr=clicks/impressions*100), tones (Paid:good), better (Revenue:up), dates (2026-12-25), colors (s6, neutral).
  - class, style and data-if are every component's: do not declare them.
- example: one element using the component, as a page would write it: <pt-x-cohort-grid data="cohorts" row="month" value="retention"></pt-x-cohort-grid>.

## The code

Plain JavaScript (no modules, no imports, no build step), calling once:

\`\`\`js
platform.defineComponent('pt-x-cohort-grid', {
  charts: false,                         // it never draws with ctx.libs.echarts (see below)
  render(ctx) {
    const table = ctx.data();            // { columns: [{ name, type }], rows: [ { column: value } ], truncated }
    if (!table.rows.length) { ctx.el.textContent = ctx.t('data.empty'); return; }
    // … build DOM inside ctx.el …
    return () => { /* optional cleanup: timers, chart instances */ };
  },
});
\`\`\`

What render(ctx) gets:
- ctx.el: the element to draw in (empty). Build with document.createElement and textContent; never innerHTML with values from the data.
- ctx.attr(name), ctx.number(name, fallback), ctx.bool(name, fallback), ctx.list(name): the attributes as written (bindings already filled in).
- ctx.data(attribute = 'data'): the data source an attribute names. When the page gives the component where="condition" (is_total == 0), ctx.data() has only the rows that match: the frame filters them, so the component needs no attribute of its own for it. ctx.kind(column): 'number', 'date', 'datetime' or 'text'.
- ctx.toNumber(value), ctx.aggregate(values, 'sum' | 'avg' | 'min' | 'max' | 'count' | 'first' | 'last'), ctx.test(condition, row).
- ctx.format(value, format, rows?): a value as the page shows it, in its language and currency. ctx.isFormat(format) to refuse a wrong one. ctx.currencies(format, rows) and ctx.resolveFormat(format, rows): the currencies a money format uses over those rows, and the format with its currency fixed (money:COP), or null when they mix currencies.
- ctx.compact(value, format, rows?): the same value in its short form ($1.2M, 12.3K), for a figure too wide for its box.
- ctx.theme: { mode, color: { ink, muted, line, surface, sunken, accent, accentSoft, good, bad, warn, bg }, series: [colors in order], single, font }. Draw in these colors, never fixed ones: the page may be dark, or in another design system.
- ctx.libs.echarts: the chart library (ECharts 6), for charts. Use renderer 'svg', ctx.theme's colors, and dispose it in the cleanup. The frame loads the library only for a page that needs it: a definition with \`charts: false\` (next to render) says the component never uses it, and one with \`charts: true\`, or without the key, has it loaded before the page is drawn. ctx.onResize(callback) is called when the component's box changes size (width or height) after it is drawn.
- ctx.showError(message): replaces the drawing with an error box. Throwing does the same.
- ctx.width() and ctx.size: the component's width now, in pixels and as 'xs' (under 320), 'sm' (under 480), 'md' (under 720) or 'lg'. Read them again in ctx.onResize to change what is drawn when the room changes (labels, columns); for styles, each block is a size container, so "@container block (width < 480px) { … }" works in a plugin's style sheet.
- ctx.t(key, vars, fallback): text in the viewer's language ('data.empty' is "No data for this selection."), which may differ from ctx.locale, the region numbers and dates are written in. In a fallback or a platform message, {name|one|other} picks the word that agrees with the number in vars.name ("{n} {n|row|rows}").
- ctx.mark(element, { label, column, row }): makes a part selectable (a cell, a bar); ctx.hover(point) does it for charts without an element per point.
- ctx.asset(id): an image uploaded to the dashboard (the value of an attribute of type asset), as a data: address, or null when the page has none for it. The frame loads nothing from anywhere: images only arrive this way.
- ctx.events(): the team's calendar for the days the page shows, in order: [{ day, end_day, label, kind }] (YYYY-MM-DD days, end_day null for one day; kind launch, incident, campaign, holiday or note), to mark dated events on a time chart. Empty on a share link, an embed or paper: the notes are the team's own.
- ctx.drill(name, inputs, title): opens a detail list the page declared. ctx.download(source, view?): downloads a data source as CSV; with a view ({ columns, headers, rows }) only what the component shows, in its order.
- ctx.setFilters(values, tab): sets the page's filters, by name, to these values (a list gets that one choice, a search that text, a date range that day, YYYY-MM-DD) and, with tab, opens that tab: for a view of one person, client or day. Only right after the person clicked or typed.
- ctx.editable(name): what the page lets people change in the editable table it declared ({ key, columns }), or undefined when this person may not change it (a viewer, a share link). ctx.saveEdit(name, key, values): saves a change the person just typed (key: the row's key columns; values: some of the columns); it settles when saved and the page's data is read again, and fails with the reason, to show by the cell. Only right after the person typed or clicked.

Good components:
- say "no data" when the rows are empty, and a clear error (ctx.showError) when an attribute names a column the data does not have;
- read numbers with ctx.toNumber and show them with ctx.format;
- stay readable at any width (the block may be a quarter of the page, or a phone): wrap, scroll a wide table inside the element, or shrink;
- use classes the frame's style sheet already has where they fit (kpi, kpi-label, kpi-value, num, muted, small, chip, good, bad, warn), and inline styles with the theme's colors otherwise.
`;
}
