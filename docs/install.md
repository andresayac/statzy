# Install and run Statzy

With Docker (below) the platform runs with its own PostgreSQL. To run it from the source code instead, see [development.md](development.md).

## Install with Docker

Docker with Compose. From the `deploy` folder:

```bash
cp .env.example .env
# Fill in SECRET_KEY (openssl rand -base64 32), POSTGRES_PASSWORD (openssl rand -hex 24), ADMIN_EMAIL and PUBLIC_URL.
docker compose up -d
docker compose logs app
```

The log shows a one-time link to choose the admin's password (valid 24 hours; restart the app for a new one). Sign in: a welcome page creates the organization and its first team, and **Getting started** connects the data (or loads sample data) and adds the assistant's key. Invite people from **Admin**.

Imported files are kept in the `app-data` volume (`/app/data/files`, one DuckDB file per team).

- Keep a copy of `SECRET_KEY`: without it, saved connection passwords cannot be read.
- To replace `SECRET_KEY` (it leaked, or by policy): put the new key in `SECRET_KEY` and the old one in `SECRET_KEY_PREVIOUS`, restart, and run `pnpm run cli secret-key reseal` (with Docker, the old key goes in `deploy/.env` too, then `docker compose up -d` and `docker compose exec app node dist/cli.js secret-key reseal`). It seals every kept secret again with the new key and says when `SECRET_KEY_PREVIOUS` can go. Until then the old key still opens what it sealed. Recovery codes of two-step sign-in made before work only while the old key is set: people can make new ones in **Security**.
- By default the port is only published on this machine. To open it, set `BIND_ADDRESS=0.0.0.0` and `PUBLIC_URL` to the address people use, ideally https behind a reverse proxy, and then set `TRUST_PROXY=1`.
- The command line runs inside the container: `docker compose exec app node dist/cli.js show`.
- The data lives in the `db-data` volume. Back it up whole (the database, the imported files and the plugins) with `docker compose exec app node dist/cli.js backup --out /app/data/backups/<date>` (see [Backups](#backups)): the image has `pg_dump` and `pg_restore` for PostgreSQL 17, the version `compose.yaml` runs. For a newer server build it with `--build-arg PG_CLIENT=18`.
- Imported files live in the `app-data` volume; back it up too (copy `/app/data/files` while the app is stopped).
- The image includes Chromium, which prints dashboards as PDF for scheduled deliveries. To build it without (a smaller image), `docker build --build-arg PDF=false`.

## Running it

- `docker compose up` in `deploy/` runs the platform with its PostgreSQL. On the first start it creates the installation admin named in `ADMIN_EMAIL` and logs a link to choose their password.
- The container runs as an unprivileged user and only answers to the host name of `PUBLIC_URL` (plus localhost and any `ALLOWED_HOSTS`). `/health`, `/health/ready` and `/metrics` answer whatever host a probe or a scraper names (the server's IP, an internal name): they carry no session, and `/metrics` asks for its token.
- `/health` answers 200 when the server and its database answer, 503 otherwise. `/health/ready` also answers 503 when background jobs (scheduled extracts) wait more than ten minutes past their time, for a load balancer or an orchestrator that should stop sending people to a server that is behind. Once an hour the platform deletes ended sessions, old password links, invitations closed for 90 days, ended brake windows, expired share-link unlock keys, assistant answers whose server stopped, cached dashboard data past its time (and the oldest beyond 256 MB) and query slots whose server stopped, background jobs finished more than 30 days ago; and, as each organization chose, assistant conversations, the query log (with the calls to applications' tools) and the activity log past their time. It deletes 5,000 rows at a time, so the first sweep after an organization shortens how long it keeps something does not hold one long delete.
- **Who reads what, by area.** In **Administration › Connections**, a team lead gives an area of the team its own database user on a connection (tried before it is saved), or no access. Its members' queries run as that user everywhere: dashboards, the assistant, Claude, deliveries and share links (as whoever made them). The database's privileges and row policies decide which tables and rows they read, so no way of writing a query gets around them; cached results are kept per user. See [docs/row-access.md](row-access.md) for ClickHouse and PostgreSQL examples.
- **Databases in another network.** When a database is somewhere the platform cannot reach (an office, a datacenter behind a VPN), a team lead adds a **database agent** in **Administration › Connections** and runs it there: `node dist/cli.js agent` (or the platform's image) with `AGENT_URL`, the token shown once, and `AGENT_ALLOW`, the `host:port` of each database it may reach. The agent only calls out to the platform over https, so no port needs opening, and it refuses any other address. A connection then chooses **Reached: Through the agent**; its datasets, dashboards, assistant, deliveries and area users work as on a direct connection, with the platform's own connector running in the database's network. The page shows whether each agent is connected, from where and what goes through it; a new token stops the one in use at once. See [docs/agents.md](agents.md) for Docker, a service and how it keeps credentials safe.
- **How long data is kept.** In **Administration** (the organization's page), an organization admin chooses how long assistant conversations are kept (from a month to two years, or as long as the organization exists: the default), the query log (a week to a year; 90 days by default) and the activity log (three months to five years, or always: the default). Conversations count from their last message and go with their evidence, attached files and ratings, shared investigations too; one the assistant is answering waits. Spending on the assistant is kept, without what was asked. Keeping less is confirmed first, and every change is in the activity log.
- **Metrics.** With `METRICS_TOKEN` set (24 characters or more), `/metrics` answers a scraper that sends it as a bearer token, in Prometheus' text format: requests and their time by part of the platform (web API, MCP, frame, public pages), queries on the teams' connections and their time by what asked for them, the dashboard cache (hits, shared and misses), the assistant's calls, tokens and cost, its calls to the applications' tools by outcome, emails sent and refused, rows the housekeeping deleted, and at the moment whether the database answers, open sessions and answers being written. Each server process counts from its start; labels never carry names, addresses or what people typed. Without the token, `/metrics` does not exist.


## Backups

`pnpm run cli backup --out <folder>` (`node dist/cli.js backup --out <folder>` in the image) writes a copy of the installation into a new folder: the database, the files teams imported, and the plugins installed from the gallery, with a `manifest.json` that lists each file with its hash and the fingerprint of the encryption key the copy needs (never the key itself).

- On the embedded database the server must be stopped: its folder is copied as it is.
- On PostgreSQL it runs `pg_dump --format=custom` (install the PostgreSQL client tools); without it, it says the command to run yourself. Imported files are copied as they are: back up while nobody imports a file, or with the server stopped.
- Keep `SECRET_KEY` apart from the backups: a backup without it cannot open the keys and passwords it holds, and the key without the backup is useless to whoever finds it.

`backup verify <folder>` checks every file against the manifest. `restore --from <folder>` puts a backup back: it is refused when the key it needs is neither `SECRET_KEY` nor `SECRET_KEY_PREVIOUS`, when the backup comes from a newer version, when a file does not match, or when there is a database already (`--force` replaces it; the embedded database, the files and the plugins that were there are kept aside, renamed `*.before-restore-<time>`, and on PostgreSQL the `public` schema is renamed `public_before_restore_<time>` before `pg_restore` runs: drop it once the restored installation works). The database is then brought to this version.

A nightly copy with cron, and a drill worth doing once: restore the latest copy into a spare installation and sign in.

```bash
0 3 * * * cd /opt/statzy && node dist/cli.js backup --out /backups/statzy-$(date +\%F) && node dist/cli.js backup verify /backups/statzy-$(date +\%F)
docker compose exec app node dist/cli.js backup --out /app/data/backups/$(date +%F)
```

## Configuration

With Docker the variables go in `deploy/.env` (see its `.env.example`); from the source code, copy `.env.example` to `.env` at the root.

| Variable | Purpose |
|---|---|
| `HOST`, `PORT` | Where the server listens. Default `127.0.0.1:4000` |
| `PUBLIC_URL` | Address people use, for links. Default `http://HOST:PORT` |
| `TRUST_PROXY` | Number of reverse proxies in front of the platform (nginx, a load balancer). Brakes on guessing count per visitor's address: with 0 (default) it is the connection's; behind proxies it is read from `X-Forwarded-For`, that many entries from the right. Set it to 1 behind one proxy; do not set it without a proxy, or visitors could write their own address |
| `LOG_FORMAT` | `text` (default): readable lines. `json`: one JSON object per line (time, level, scope, message and fields), for a log collector; it adds a line per answered request. Every line of a request carries its id, which the answer gives in `X-Request-Id` and an unexpected error quotes as its reference |
| `LOG_LEVEL` | `debug`, `info` (default), `warn` or `error`: lines below it are left out. With `debug`, the readable log also has a line per answered request. Both are read from `.env` too |
| `ALLOWED_HOSTS` | Extra host names to answer to (comma separated), added to the host of `PUBLIC_URL` and localhost. Used when `HOST` is not local |
| `DATABASE_URL` | PostgreSQL for the platform. Without it, the embedded one is used. The password can go in `PGPASSWORD` instead of the address (Docker Compose does that) |
| `DATA_DIR` | Folder of the embedded database and the development key |
| `SECRET_KEY` | Encryption key (32 bytes, base64). Required with `NODE_ENV=production` |
| `SECRET_KEY_PREVIOUS` | While `SECRET_KEY` is being replaced: the key (or keys, comma separated) it replaces, which still open what they sealed until `secret-key reseal` seals it again |
| `OUTBOUND_PRIVATE_NETWORKS` | Whether applications (MCP), identity providers, model APIs and files imported from an address may be on this machine or a private network (10.x, 172.16–31.x, 192.168.x, 100.64.x, localhost, fc00::/7). On unless `off`; an installation hosting organizations it does not trust turns it off. Databases are not affected. The machine's metadata service is never reached either way |
| `PLUGINS_DIR` | Folder with the installed plugins. Default `./plugins` |
| `SERVER_PLUGINS` | Plugins whose server code may run in the server (their connectors and download formats), by folder name and comma separated, e.g. `excel,sqlite`; `none` for none. Unset or empty: the ones that ship with the platform (`bigquery`, `excel`, `snowflake`, `sqlite`, `sqlserver`). That code runs with the server's own rights, so name only plugins you trust |
| `PLUGIN_GALLERY` | Where the plugin gallery's index is: an https address or a file; `off` for none. Unset: the project's own (the `gallery` folder of its repository). Read only when an installation admin opens **Administration › Plugins** or runs `plugin gallery` |
| `SQLITE_DIR` | Folder of SQLite database files the `sqlite` plugin may open, read-only; a connection names a file in it (`sqlite:sales.db`). Unset: no SQLite connection works |
| `TIMEZONE` | Time zone that defines "today" for date filters, for teams that set none. Default `UTC` |
| `LOCALE` | Language tag of the installation (`en-US`, `es-ES`; checked at start) (interface language and emails of people who have not chosen one: `en`, `es`, `pt`, `fr`; any other language means English) and number and date format in dashboards for teams that set none. Default `en-US` |
| `CURRENCY` | Currency of money figures (ISO 4217, such as `EUR`, `COP` or `MXN`) for teams that set none. Default `USD`. Team leads set their team's in **Administration**, and a dashboard can set its own |
| `SMTP_URL`, `MAIL_FROM` | Outgoing mail for invitations, password recovery and scheduled deliveries, e.g. `smtps://user:password@smtp.example.com:465` (percent-encode `#`, `@` and `/` in the password). Without them, admins copy the links and dashboards cannot be sent by email |
| `PDF_BROWSER` | The browser that draws dashboards on the server, as PDF for scheduled deliveries and for **Download › PDF**, and as pictures the assistant looks at: the path to Chrome or Chromium, or `off`. Unset, Playwright's Chromium is used when it is installed (`npx playwright install chromium`). The Docker image sets `/usr/bin/chromium` |
| `PDF_BROWSER_SANDBOX` | `auto` (unset) or `required`. That browser runs in Chromium's sandbox; where the machine has none to give (a container without unprivileged user namespaces), `auto` starts it without one and says so in the log, while `required` draws nothing there (the PDF button then prints from the person's browser) |
| `ADMIN_EMAIL`, `ADMIN_NAME` | Installation admin created on start while the installation has none; the log shows a link to choose their password |

## Command line

| Command | What it does |
|---|---|
| `show` | Organizations, teams, members, areas, connections, plugins and tokens |
| `org create`, `team create`, `team rename` | Create an organization or a team, or change a team's id or name |
| `org admin-add`, `org admin-remove` | Appoint or remove an organization admin |
| `admin grant`, `admin revoke` | Make a person an installation admin, or stop it |
| `user create`, `user password`, `user reset-link` | Create a person, set their password, or print a one-time link to set it |
| `user two-factor-off` | Take two-step sign-in off someone who lost their phone and their recovery codes |
| `member set`, `member remove` | Give a role in a team (lead, editor, viewer) or remove it |
| `area create`, `area add` | Create an area in a team and add people to it |
| `token create`, `token revoke` | Personal tokens for the MCP server |
| `connection create`, `connection databases`, `connection test` | Team connections and the databases they use |
| `plugin list`, `plugin enable`, `plugin disable` | Installed plugins and which teams use them |
| `plugin new`, `plugin check`, `plugin preview`, `plugin guide`, `plugin pack` | The plugin kit, without the database: a plugin to start from, a check that draws its examples, a live preview, the contract, a zip for a gallery ([docs/plugins.md](plugins.md)) |
| `plugin gallery`, `plugin install`, `plugin remove` | The plugin gallery: what it offers, installing (checked first) or removing one in `DATA_DIR/plugins`; it applies at the next start |
| `agent` | The database agent, without the platform's database: run in another network with `AGENT_URL`, `AGENT_TOKEN` and `AGENT_ALLOW` ([docs/agents.md](agents.md)) |

Run `pnpm run cli help` for the options.
