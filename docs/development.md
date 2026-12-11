# Develop Statzy

Running the platform from its source code, its tests, and where things are. How to contribute: [CONTRIBUTING.md](../CONTRIBUTING.md).

## Run it from the source code

Node 22.19 or later and pnpm 12 (`npm install -g pnpm@12.9.1`, the version the Dockerfile and CI use).

```bash
pnpm install
pnpm run build:web
pnpm run cli org create --name "My company" --id acme
pnpm run cli team create --org acme --name "Sales"
pnpm run cli user create --email you@example.com --name "Your name"
pnpm run cli user password --email you@example.com
pnpm run cli member set --team acme/sales --email you@example.com --role lead
pnpm run cli admin grant --email you@example.com
pnpm run dev
```

Open http://127.0.0.1:4000 and sign in. In **Admin** you create teams, invite people, register the ClickHouse connection and choose its databases. Everything also works from the command line (below).

Use **Connect Claude** to create a token and get the command for Claude Code:

```bash
claude mcp add --transport http statzy http://127.0.0.1:4000/mcp --header "Authorization: Bearer pt_..."
```

Then ask Claude for a dashboard. It explores the data, saves datasets and a draft; you review the draft in the web app and publish it.

To call the MCP tools without Claude: `PLATFORM_TOKEN=pt_... pnpm run mcp:try --list`.

Without `DATABASE_URL` an embedded PostgreSQL keeps its files in `./data`. Only one process can open it: stop the server before using `npm run cli`.

## Tests

`npm test` runs the suite without external services: SQL checks, template language, dashboard validation, the web API with sessions and permissions, administration, invitations and password recovery, and the MCP server end to end with two teams.

Against a test ClickHouse (never production: it creates and drops `pt_*` objects):

```bash
docker run -d --name ch-test -p 127.0.0.1:18123:8123 -e CLICKHOUSE_USER=admin -e CLICKHOUSE_PASSWORD=admin -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 clickhouse/clickhouse-server:25.8
CLICKHOUSE_TEST_URL=http://127.0.0.1:18123 CLICKHOUSE_TEST_USER=admin CLICKHOUSE_TEST_PASSWORD=admin npm test
```

The ClickHouse tests also run queries as dashboards write them, and ways out of a team's databases, through the real connector; they pass on ClickHouse 23.8, 24.8, 25.3, 25.8 and 26.11.

The check of the tree ClickHouse parses is the second line behind the text checks: `test/clickhouse-explain.test.ts` gives it some fifty ways out of a team's databases and wants each one refused by that check alone. It only asks the server `EXPLAIN AST`, which reads nothing, so it is safe on any server, a production replica with a read-only user too:

```bash
CLICKHOUSE_EXPLAIN_URL=http://host:8123 CLICKHOUSE_EXPLAIN_USER=reader CLICKHOUSE_EXPLAIN_PASSWORD=... pnpm exec vitest run test/clickhouse-explain.test.ts
```

On a PostgreSQL server instead of the embedded database (as production runs with several server processes). Each test world gets a database of its own, copied from one migrated template. Every name is the run's own (`pt_<run>_…`): the run drops its databases at the end, and those a run left more than a day ago, never another run's on the same server; `test/postgres.test.ts` adds what only several real connections show (two processes migrating a new database at once, a connection that dies inside a transaction):

```bash
docker run -d --name pg-test -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17
PLATFORM_TEST_DATABASE=postgres://postgres:test@127.0.0.1:55432/postgres pnpm exec vitest run --project server
```

The PostgreSQL, MySQL and MariaDB connectors against real servers (`podman run` works the same as `docker run`). They drop and make again the schemas or databases `pt_sales` and `pt_other` and the role or user `pt_reader`, and change MySQL's global SQL mode while they run (set back at the end): point them at servers for tests only.

```bash
docker run -d --name mysql-test -e MYSQL_ROOT_PASSWORD=test -p 127.0.0.1:53306:3306 mysql:8.4
docker run -d --name mariadb-test -e MARIADB_ROOT_PASSWORD=test -p 127.0.0.1:53307:3306 mariadb:11
TEST_POSTGRES=postgres://postgres:test@127.0.0.1:55432/postgres TEST_MYSQL=mysql://root:test@127.0.0.1:53306/mysql TEST_MARIADB=mysql://root:test@127.0.0.1:53307/mysql pnpm exec vitest run test/connectors-sql.test.ts
```

Against the BigQuery emulator, with the data in `test/fixtures` (see [docs/bigquery.md](bigquery.md)): `TEST_BIGQUERY=http://127.0.0.1:9050 npm test`.

Against a test SQL Server (it creates and drops the database `pt_shop` and the login `pt_reader`):

```bash
docker run -d --name mssql-test -e ACCEPT_EULA=Y -e 'MSSQL_SA_PASSWORD=Test_pass_2026!' -p 127.0.0.1:14330:1433 mcr.microsoft.com/mssql/server:2022-latest
TEST_SQLSERVER='sqlserver://sa:Test_pass_2026!@127.0.0.1:14330/?trustServerCertificate=true' npm test
```

`pnpm run test:e2e` builds the web app and runs the end-to-end suite in Chromium (Playwright): it starts the platform on a temporary data folder and a free port, with a scripted assistant (no key, no cost), and goes from the admin's one-time link through setup, sample data, filters, publishing, a password share link, a link embedded in a page of another site, a scheduled question with its alert by email, single sign-on with SAML at a test provider, two-step sign-in with a code from an app, selection, touch edits with undo, an assistant turn and the language switch to signing out. Install the browser first with `npx playwright install chromium` (`--with-deps` on Linux); traces of failures go to `dist/e2e-results`.

`pnpm test` also runs the unit tests of the web app, the frame and the plugins (`test/web/`), in a browser-like document (jsdom) with the API answered by the test: no browser and no server, a few seconds.

`pnpm run test:coverage` runs the tests with coverage of `src/`, `web/` and `plugins/` (report in `coverage/`). `pnpm lint` runs ESLint. `pnpm run typecheck` checks the server, the web app, the end-to-end suite and the core plugin's sources (`web/core`, against the components' contract). `.github/workflows/ci.yml` runs all of it on every push: types, lint, tests, the ClickHouse tests on each of those versions, the end-to-end suite and a Docker build.

Before committing: `pnpm lint`, `pnpm run typecheck`, `pnpm test`, and `pnpm run test:e2e` for web changes.

## Where things are

| Path | Contents |
|---|---|
| `src/mcp.ts` | MCP tools |
| `src/workspace.ts` | What a person can do with data in their team |
| `src/apps/` | The team's other applications over MCP: their servers, the leads' decisions about each tool, and the tools as the assistant sees them (limits, log, data marks) |
| `src/dashboards/` | Dashboard format, validation, drafts, publishing and data |
| `src/ai/` | The assistant: settings and spending, conversations, the agent loop and its instructions, the creation wizard's plan (`create.ts`) |
| `src/files.ts` | Files attached for the assistant: images and PDFs as they are, Excel and CSV as text |
| `src/imports.ts`, `src/sample.ts` | Files imported as tables: reading CSV, Excel and JSON, column types, the sample data and its dashboard |
| `src/xlsx.ts`, `src/formulas.ts` | Reading Excel workbooks, and working out the formulas a workbook holds without results (`test/formula-cases.ts` has the results Excel gave) |
| `src/guides.ts`, `src/guide-text.ts`, `src/shared/skill.ts` | Team guides for the assistant, their files, reading them a section at a time, and the `SKILL.md` format |
| `src/audit.ts` | The audit log |
| `src/catalog.ts` | The team's datasets as leads review them: where each is used, certification |
| `src/shared/` | Code both the server and the browsers run: the template language (`template.ts`), limits and choices (`limits.ts`), design tokens, languages |
| `src/shared/api/` | The HTTP API's contract, written once: what the server sends and the web app reads (`Me`, chat events, alerts, roles…). The server's modules and `web/src/api` re-export these types under their usual names; where the server keeps a richer type of its own (a Zod schema), `test/wire-contract.test.ts` checks it still fits |
| `src/http/` | The web API (`api.ts`, one file per part in `routes/`, what they share in `kit.ts`; the assistant's chat is streamed), the read API (`v1.ts`), the directory (`scim.ts`), database agents (`agent.ts`), the files of pages made outside the platform (`pages.ts`), the page to stop deliveries (`unsubscribe.ts`), and static files with the sandboxed frame (`static.ts`) |
| `src/connectors/` | Data connectors: ClickHouse, PostgreSQL, MySQL and MariaDB, and the file store of imported files (DuckDB); the pool and the limits on queries at once (`pool.ts`, `slots.ts`). `kernel.ts` is what every connection to a database does the same way (its turns here and across processes, a database not answering told at once, the time limit and its words, the rows and bytes kept); a database's own code is a `Driver` of it: how values are bound, how one statement runs and is stopped, how its rows and errors read. The plugins' connectors are drivers too (`src/server-plugins.ts`) |
| `src/sql-guard.ts` | The read-only checks of every query, per SQL dialect, and the second check of the query as ClickHouse or PostgreSQL parse it |
| `src/results.ts` | Dashboard results kept between requests: in memory, or in the platform's database when processes share it |
| `src/agents/` | Database agents: a small program on another network runs the platform's connector there and answers through the server |
| `src/server-plugins.ts`, `src/plugins.ts`, `src/plugin-kit.ts`, `src/plugin-gallery.ts` | Plugins: their manifests, the server code of connectors and formats, the kit (`plugin new`, `check`, `preview`, `pack`) and the gallery |
| `src/sso.ts`, `src/saml.ts`, `src/scim.ts`, `src/two-factor.ts`, `src/sessions.ts` | Signing in: sessions, single sign-on (OIDC and SAML), the directory (SCIM), two-step codes |
| `src/admin.ts`, `src/access.ts`, `src/cli.ts` | Administration: who manages what, invitations, password recovery, command line |
| `src/mail.ts` | Outgoing mail |
| `src/schedules/`, `src/investigations/` | Scheduled deliveries and alerts by email, and scheduled questions to the assistant |
| `src/render.ts` | The headless Chromium that draws dashboards on the frame: PDFs for deliveries and the PDF button, pictures for the assistant |
| `src/extracts.ts`, `src/housekeeping.ts`, `src/retention.ts` | Background work: scheduled extracts, and the hourly clean-up of what organizations chose not to keep |
| `web/src/` | Web app (React) |
| `web/src/api/` | The web app's calls to the server, one file per part (`client.ts` holds the session, errors and downloads); `web/src/api.ts` gathers them |
| `web/src/pages/dashboard/` | The dashboard page's hooks and components |
| `web/frame/` | Script that draws dashboards inside the frame (`runtime.ts`), with its texts (`messages.ts`), the page as a picture (`snapshot.ts`) and the chart library loaded when a page has charts (`charts.ts`) |
| `test/`, `test/web/` | Tests of the server; unit tests of the web app, the frame and the plugins |
| `e2e/` | End-to-end suite (Playwright) and its server with a scripted assistant |
| `plugins/` | Plugins that ship with the platform: `core` (the dashboard components), connectors, themes, formats |
| `web/core/` | The core plugin's sources: `define.ts` (registering a component and checking its columns), `components/` (one file per component, with what only it uses), `shared/` (what several draw with: DOM, formats, rows, charts, colours, comparisons) and `manifest/` (what each component is and takes, as the assistant reads it; attributes several share are written once in `attributes.ts`). `pnpm run build:core` writes `plugins/core/plugin.json` and the components' list of column attributes from the manifest, then builds `plugins/core/index.js`. Both stay in the repository so the plugin folder works as it is; `test/core-build.test.ts` fails when either is not what the sources make. The frame's tests run the sources |
| `gallery/` | The project's plugin gallery: its index, zips and sources |
| `docs/` | Guides for using, running and extending the platform, and the project's requirements (`requirements.md`) |
| `Dockerfile`, `deploy/` | Image and Docker Compose installation |

## Routes of the web API

- **Guards say who may call.** A route starts with one: `sessionOf(c)` (signed in), `memberOf(c)` or the context's `withTeam(c)` (signed in, with an active team), and in the administration `managedTeam`, `managedOrganization` or `needInstallationAdmin`. They throw a `Refusal` (401, 403) with a code the web app translates.
- **Handlers throw, they do not catch.** A person's mistake is a `UserError` with a kind and a code (`'invalid'` 400, `'forbidden'` 403, `'not_found'` 404); the app's error handler (`fail` in `kit.ts`) answers it, and anything else as a 500 with a reference in the log. A route has no try/catch of its own.
- **Administration refuses with 404.** Something a person cannot manage answers as if it did not exist (`admin.not_found`), so the API does not reveal which organizations, teams or people there are.
- **Every change in the administration is in the activity log.** A changing admin route has `audited('action')`, which records it once it worked, or `unaudited('why')`; `test/audit.test.ts` fails when it has neither.
- **The body is read with `body(c)`.** The API's middleware parses a JSON body once and refuses one that is not JSON (`request.bad_json`); `body(c)` and the audit read it from the context.
- **Each error code is translated.** `test/web/error-codes.test.ts` fails when a code a person can meet is missing from a language's catalog (`web/src/locales`).
