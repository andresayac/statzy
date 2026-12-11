# Plugins

A plugin adds to the platform without changing its code. It can add four things:

- **Components** that draw what a dashboard shows: charts, tables, figures. They run in the dashboard's isolated frame. Team leads turn a plugin's components on for their team.
- **Themes**: design tokens (accent, chart colors, type, corners, cards, tables). An organization admin adds one to the organization's design systems, as a copy to change.
- **Connectors** to kinds of database the platform does not have.
- **Download formats** for data, besides CSV.

Connectors and formats are code that runs in the server, with the server's own rights. So that code is loaded only for the plugins whoever runs the server names in `SERVER_PLUGINS` (unset: the ones that ship with the platform, `bigquery`, `excel`, `snowflake`, `sqlite` and `sqlserver`). Themes are data, and components run sandboxed.

Components also come from a team's own components (written by the assistant and approved by a team lead). Everything follows the same contract, version 1.

## A plugin

A folder in the plugins folder (`PLUGINS_DIR`, `plugins` by default), named as the plugin:

- `plugin.json`: the manifest. Its fields:
  - `name` (the folder's), `version`, `title`, `description`;
  - `platform`: the contract version it was written for (1 when left out);
  - any of `components`, `themes`, `connectors` and `formats`, at least one;
  - `entry`: the browser script that draws the components;
  - `server`: the server module with the connectors and formats;
  - `translations`: what people read in other languages, by language code. The manifest's own texts are English, and the assistant always reads those:

    ```json
    "translations": {
      "es": {
        "title": "Temas",
        "description": "Tres estilos de los que partir…",
        "connectors": { "sqlite": { "title": "SQLite", "description": "…" } },
        "themes": { "ledger": { "name": "Libro de cuentas", "description": "…" } },
        "formats": { "xlsx": { "title": "Excel" } }
      }
    }
    ```

    Each part is optional, and a translation may only name connectors, themes and formats the plugin has. The interface shows them in its language, and the English text where a plugin gives none.

  A plugin written for a newer contract than the server knows is not loaded, and the log says why. So is one that reuses a component tag, connector kind, address scheme or format of a plugin loaded before it, or of the platform.
- the entry file: plain JavaScript run inside the dashboard's isolated frame.
- the server module: an ES module, in a folder of its own (`server/`): the platform never sends that folder to browsers. A server module beside `plugin.json` is refused, since the files it imports from there would be sent to them.
- `sample-data.json` (for the kit): data sources by name, `{ "columns": [{ "name", "type" }], "rows": [[…]] }`, to draw the examples and try the formats with. Up to 40 sources of up to 200 rows; give every source an example names. The core plugin's (`plugins/core/sample-data.json`) is a working one.

The built-in `core` plugin is enabled for every team; team leads enable the others' components in their team's settings. Themes, connectors and formats are there for every team. Tags starting with `pt-x-` are for teams' own components: plugins cannot use them.

## Themes

`themes`: a list of `{ id, name, description?, tokens }`. The tokens are a design system's:

- `accent`: `#rrggbb`, at least 4.5:1 on the page;
- `palette`: 3 to 8 different chart colors;
- `font`: `geist`, `system`, `serif` or `mono`;
- `display`: `space-grotesk`, `body` or `serif`;
- `radius`: 4, 6, 8 or 12;
- `cards`: `border`, `shadow` or `flat`;
- `tables`: `lines` or `stripes`.

A theme whose tokens do not pass keeps the plugin from loading, and the log says why. Organization admins see the themes under **Design systems › Themes from plugins**. **Add** opens the editor with the theme, to save it as one of the organization's.

## Connectors

`connectors`: a list of kinds of database. Each one has:

- `kind`: lowercase letters and digits;
- `title`, `description`;
- `schemes`: the address schemes that pick it, such as `sqlite` for `sqlite:sales.db`;
- `example`: an address, as the connection form shows it;
- `sql`: `clickhouse`, `postgres`, `mysql`, `tsql` (SQL Server's), `bigquery` (GoogleSQL) or `snowflake`. This is whose read-only checks, quoting and `{name:Type}` reading its SQL follows. Not `duckdb`: its check only reads that a query is one read statement, which is enough for the platform's own imported files (a DuckDB that reaches nothing else), not for a plugin's database;
- `placeholder`: `?`, `$1`, `:name` or `@name`, how its driver takes values;
- `notes`: for whoever writes its SQL (the assistant): how it differs from that dialect;
- `credentials`: `false` when it has no user or password, such as a file;
- `billed`: `true` when every query costs money, as on BigQuery or Snowflake. The platform's own checks (each dataset's columns, once a day) leave such connections out, since a query for no rows is billed there too;
- `port`: for a database on a server, the port of an address that names none (SQL Server's 1433). With it, a [database agent](agents.md) can reach the kind in another network, running the plugin from its own copy; without it (a file), the kind is read on the platform's server only.

The server module exports `connectors`, by kind:

```js
export const connectors = {
  sqlite: {
    connect(settings, password) {
      // settings: { url, username, databases, defaultDatabase, timeoutMs, maxRows }
      return {
        databases() {},                                          // ['main']: what the credential can read
        tables(databases) {},                                    // [{ database, name, rows?, comment?, engine? }]
        columns(database, table) {},                             // [{ name, type, comment? }]
        query(sql, values, { maxRows, maxBytes, timeoutMs, signal, types }) {},   // { columns: [{ name, type }], rows: [[…]] }
        sample(database, table, rows, { timeoutMs, signal }) {},    // optional: the first rows without a query
        close() {},
      };
    },
  },
};
```

Each of them may return a promise. The platform keeps the rest:

- the SQL has passed the read-only checks of the dialect in `sql` (one statement that only reads, tables of the team's databases);
- its `{name:Type}` placeholders are written as the connector's `placeholder`, with the values in `values`. A list (`Array(…)`) is one value per item; an empty one is NULL. `types` gives each value's type as its placeholder said it, without `Nullable` or `Array` (`String`, `Int64`, `Float64`, `Decimal(18,2)`, `Date`, `DateTime`, `Bool`, `UUID`), in the shape of `values`;
- the answer is held to the connection's limits: queries at once (counted across every server process, as for the built-in connectors), its time limit (past it the query is refused and `signal` aborts), rows and bytes (the rest is cut and marked). `maxBytes` is about what the platform keeps of the answer, its rows as JSON: a connector that reads rows or pages as they come can stop keeping them there, instead of holding every row first, as `sqlserver`, `bigquery` and `snowflake` do;
- values become what the rest of the platform keeps: big integers as numbers when exact, dates as text, binary as hex;
- an error becomes a message in its own words, the plugin's title first. Write messages that say what to do.

Name column types in words the dashboards read, so numbers and dates are told apart:

- numbers: `INTEGER`, `BIGINT`, `REAL`, `DOUBLE`, `NUMERIC`, `Int64`, `Float64`;
- dates: `DATE`;
- times: `TIMESTAMP`, `DateTime`.

Code that blocks (a synchronous driver) stops the whole server while it runs. Run it elsewhere, so a query past its time limit can be stopped. The `sqlite` plugin runs each query in a process of its own, and ends it at its limit. The `sqlserver` plugin is one for a database on a server: its connections are reused, and a query past its limit is cancelled on the server ([docs/sqlserver.md](sqlserver.md)). `sample` gives a table's first rows when the database can without a query: the `bigquery` plugin reads them free, where `SELECT * … LIMIT` would bill the whole table ([docs/bigquery.md](bigquery.md)).

## Download formats

`formats`: a list of `{ id, title, extension, contentType }`. The server module exports `formats`, by id:

```js
export const formats = {
  xlsx: {
    write({ title, columns, rows, locale }) {
      // columns: [{ name, type }]; rows: [[…]] in the columns' order
      return bytes; // a Uint8Array or a string
    },
  },
};
```

A format appears next to CSV:

- where a page downloads a data source (it asks which format when there is more than CSV), in a detail list and on a share link;
- in a scheduled delivery, as the format of the attached data. A delivery whose format is gone sends CSV.

Writing one file has 30 seconds, and only a writer that waits (an `async` function, or one that writes in a worker or another process) can be stopped there: one that works without pausing holds the whole server until it ends. Data is as people may read it: never put anything in a file that runs when it is opened (a formula, a macro).

## The gallery

A gallery is an index of plugins others wrote: each one a zip at an address,
with its fingerprint (sha256). The platform reads the project's own gallery
(the `gallery` folder of its repository) unless `PLUGIN_GALLERY` names another
(an https address or a file) or is `off`.

Installation admins see it in **Administration › Plugins**, next to the
plugins the installation has. **Install** (or `pnpm run cli plugin install
<name>`, `--upgrade` for a newer version) downloads the zip and checks it
before anything is written:

- its fingerprint and size are the ones the gallery gives;
- its files stay inside the plugin's folder and are of the kinds a plugin
  carries (code, styles, data, pictures, fonts, texts), within 60 MB, with the
  manifest at the top of the zip and its server code inside a `server` folder;
- its manifest loads as the server will read it, with the name, version, what
  it adds and whether it has server code that the gallery says;
- it clashes with nothing installed (a tag, a kind of database, a scheme, a
  format), and it is not one of the plugins that come with the platform.

It goes in `DATA_DIR/plugins`, kept with the rest of the data (a Docker
volume), and loads when the server starts again. Team leads then turn on its
components; its server code, if any, runs only if `SERVER_PLUGINS` names it.
**Remove** (`plugin remove <name>`) takes it out at the next start. A removed
plugin's folder, and the version an update replaces, stay until then: the running
server keeps sending dashboards the files of the plugins it loaded. Installing
and removing are in every organization's activity log.

### What a gallery is trusted with

The fingerprint proves the zip is the one its entry names: a zip changed or
damaged on the way, or on a server that only holds the files, is refused. It
does not prove who wrote the entry: whoever can change the index can list any
zip with its own fingerprint, and the index is not signed. The project's
gallery lives in the same repository as the platform's code, so whoever could
change it could also change the platform an installation updates from: it asks
for no more trust than the platform does.

To trust it less:

- Keep your own gallery. Copy the index and the zips you reviewed to a folder
  or an https address you control, and set `PLUGIN_GALLERY` to it. Or set
  `PLUGIN_GALLERY=off` and install none.
- Prefer plugins without server code. A plugin's components and themes run in
  the dashboard's sandboxed frame; its connectors and formats run in the
  server's process with its rights, and only when `SERVER_PLUGINS` names them,
  so leave them out of it until someone has read that code.

To publish one, `pnpm run cli plugin pack <folder> --index <gallery>/index.json`
writes its zip beside the index and adds (or replaces) its entry. The same
files always make the same zip. It leaves out `node_modules` and files of other
kinds, and says which: a plugin from a gallery brings no installed packages, so
bundle what its server code needs into its own files. An index is JSON:

```json
{ "plugins": [ { "name": "gauge", "version": "1.0.0", "title": "Gauge", "description": "…",
  "platform": 1, "adds": ["components"], "server": false,
  "url": "gauge-1.0.0.zip", "sha256": "…", "size": 3116 } ] }
```

`url` is absolute or relative to the index; `author`, `homepage` and
`license` are optional. Any https address can host a gallery. The project's
takes plugins by pull request: see [gallery/README.md](../gallery/README.md).

## The kit

From the platform's folder, built (`pnpm build`):

- `pnpm run cli plugin new <name> [--dir <folder>]`: a new plugin with one working component, sample data and a README, to start from.
- `pnpm run cli plugin check <folder> [--pictures <folder>] [--browser <path>]`: reads it as the server will (manifest, where its files are, contract version, code that compiles, tags, kinds of database, schemes and formats no other plugin has, the platform's or one installed in `DATA_DIR/plugins`, themes' colors), loads its server module and writes a file in each format with the sample data, and draws every component's example with the sample data, light and dark, in a headless Chromium; it lists what is wrong and exits with an error when something is. `--pictures` keeps the drawings and the files.
- `pnpm run cli plugin preview <folder> [--port <n>]`: a page (http://127.0.0.1:4180 by default) that draws each example in the real frame, wide and narrow, light or dark, and draws it again on every save.
- `pnpm run cli plugin guide`: the contract, as below.
- `pnpm run cli plugin pack <folder> [--index <index.json>]`: the plugin as a zip for a gallery, and its entry (see the gallery above).

None of them needs the platform's database. `check` (for components) and `preview` need a browser: Playwright's Chromium (`npx playwright install chromium`) or `--browser`.

## A team's own components

When no component fits, the assistant (or Claude over MCP) writes one for the team with `propose_component`: the same manifest and code, under a `pt-x-` tag, with sample data. The server checks it as a plugin's, compiles its code (without running it), draws it with its sample data and shows the assistant the picture, so it can fix what is wrong. Each proposal is a new version.

Drafts use the newest version at once. A team lead reviews each version in the team's settings (**Components**): drawn with its sample data, its settings, its code, approve or reject with a note. A published dashboard draws the approved version, and a dashboard using a component cannot be published while it, or a newer version of it, waits for review. Share links and deliveries draw the approved versions too. A component no dashboard uses can be deleted. Proposals and reviews are in the activity log.

The code runs only inside the frame, like a plugin's, and the frame keeps the first definition of a tag, so a team's code cannot replace a plugin's component.

## Writing a component

A component is a manifest (what it is, its attributes, an example) and code that draws it. It runs inside the dashboard's isolated frame: it gets its attributes and its data, and nothing else. No network (fetch, images by address and scripts are blocked), no cookies, no access to the page around the frame.

### The manifest

- tag: pt-… in lowercase letters, digits and hyphens. A team's own component starts with pt-x- (pt-x-cohort-grid); plugins never use pt-x-.
- title, description: what it shows and when to use it, for whoever writes pages (the assistant reads them to choose).
- attributes: by name (lowercase, hyphens), each { type, description, required?, values?, of?, min?, max?, default?, syntax? }. Types: string, number, boolean, enum, data, column, columns, format, condition, drill, edit, filters, tab, asset.
  - data: the name of one of the page's data sources. Most components have a required "data". A component that reads data names its main source "data" (where, money formats, filters and edit read that one); it may read more sources under other names.
  - column / columns / condition: a column (columns: a comma-separated list; condition: like "leads == 0") of the data source that the attribute named in "of" holds.
  - enum: one of "values". format: a number format (num, int, pct, money, money:EUR…). drill: a detail list of the page. edit: a table of the page's "edits", whose cells people may change.
  - filters: filter:column pairs, comma separated (person:ext): a click sets each filter to that column's value in the row clicked. tab: one of the page's tabs.
  - syntax: for a string attribute written in a small language the platform knows, checked when a page is saved (its columns against the data source in "of", data by default): column-formats (revenue:money), name-formats (Revenue:money0), column-pairs (campaign:campaign_id), column-values (leads:all), input-columns (campaign_ref, brand:brand_name), lights (margin:up:0.3:0.15), compare (spend:spend_prev:down), ratios (ctr=clicks/impressions*100), tones (Paid:good), better (Revenue:up), dates (2026-12-25), colors (s6, neutral).
  - class, style and data-if are every component's: do not declare them.
- example: one element using the component, as a page would write it: <pt-x-cohort-grid data="cohorts" row="month" value="retention"></pt-x-cohort-grid>.

### The code

Plain JavaScript (no modules, no imports, no build step), calling once:

```js
platform.defineComponent('pt-x-cohort-grid', {
  charts: false,                         // it never draws with ctx.libs.echarts (see below)
  render(ctx) {
    const table = ctx.data();            // { columns: [{ name, type }], rows: [ { column: value } ], truncated }
    if (!table.rows.length) { ctx.el.textContent = ctx.t('data.empty'); return; }
    // … build DOM inside ctx.el …
    return () => { /* optional cleanup: timers, chart instances */ };
  },
});
```

The whole contract, with each member described, is `src/shared/component-context.ts` (`ComponentContext`, `ComponentImpl`). Plain JavaScript can still be checked against it, with a JSDoc line on the function that registers the components (`@param {import('…/component-context').ComponentImpl} impl`) and `checkJs`. The core plugin is written in TypeScript in `web/core` (a file per component, shared helpers in `web/core/shared`) and built into its `index.js` with `pnpm run build:core`.

What render(ctx) gets:
- ctx.el: the element to draw in (empty). Build with document.createElement and textContent; never innerHTML with values from the data.
- ctx.attr(name), ctx.number(name, fallback), ctx.bool(name, fallback), ctx.list(name): the attributes as written (bindings already filled in).
- ctx.data(attribute = 'data'): the data source an attribute names. When the page gives the component where="condition" (is_total == 0), ctx.data() has only the rows that match: the frame filters them, so the component needs no attribute of its own for it. ctx.kind(column): 'number', 'date', 'datetime' or 'text'.
- ctx.toNumber(value), ctx.aggregate(values, 'sum' | 'avg' | 'min' | 'max' | 'count' | 'first' | 'last'), ctx.test(condition, row).
- ctx.format(value, format, rows?): a value as the page shows it, in its language and currency. ctx.isFormat(format) to refuse a wrong one. ctx.currencies(format, rows) and ctx.resolveFormat(format, rows): the currencies a money format uses over those rows, and the format with its currency fixed (money:COP), or null when they mix currencies.
- ctx.compact(value, format, rows?): the same value in its short form ($1.2M, 12.3K), for a figure too wide for its box.
- ctx.theme: { mode, color: { ink, muted, line, surface, sunken, accent, accentSoft, good, bad, warn, bg }, series: [colors in order], single, font }. Draw in these colors, never fixed ones: the page may be dark, or in another design system.
- ctx.libs.echarts: the chart library (ECharts 6), for charts. Use renderer 'svg', ctx.theme's colors, and dispose it in the cleanup. The frame loads the library only for a page that needs it: a definition with `charts: false` (next to render) says the component never uses it, and one with `charts: true`, or without the key, has it loaded before the page is drawn. ctx.onResize(callback) is called when the component's box changes size (width or height) after it is drawn.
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
