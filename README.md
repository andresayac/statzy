<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/statzy-logo-dark.svg">
    <img src="brand/statzy-logo.svg" alt="" width="180">
  </picture>
</p>

# Statzy

**Reports and dashboards from your own data, built by asking an AI assistant.** Open source and self-hosted.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img src="docs/images/dashboard-light.png" alt="A sales dashboard in Statzy: revenue, orders, average order and returns against the previous period, revenue by day and by category, and a table of stores and channels.">
</picture>

Describe the report you need, or attach one you already receive as an Excel file, a PDF or a screenshot. The assistant reads your database, tells you its plan in plain words, and builds a draft. You change it by asking, or by clicking and typing over it. Every number can tell you where it comes from. When it is right, you publish it for your team, share a link, embed it in another site, or have it emailed every Monday.

Statzy runs on your server, next to your databases, with your own AI key: Anthropic's Claude, or any model behind an OpenAI-compatible API, a local one included.

## What you can do

- **Create with the assistant.** Describe it, rebuild a report you already get, start from a template, or let the assistant explore your data and suggest dashboards. It shows its plan and its assumptions before you rely on them.
- **Adjust by talking or by touching.** Ask for a change next to the dashboard, or select one figure and ask about just that. Or edit by hand: type over titles, move and resize blocks, set a chart's options. Undo, version history, and several people editing at once.
- **Trust the numbers.** Click any figure, bar or cell to see its data, dataset, query and how fresh it is. Datasets are versioned and can be certified, and every block can explain how to read it.
- **Ask the data.** An analysis assistant answers questions with the evidence and charts behind each finding, only ever reading. Questions can run on a schedule and email the answer.
- **Get it to people.** Publish to a team or an area, share links (with a password or an expiry), embed with signed links, download PDF, image, CSV or Excel, and send scheduled emails and threshold alerts.
- **Four formats.** A panel of figures and charts, a visual analysis that reads as a document, a scrolling story, or an animated summary, each in your organization's own design system.
- **Connect your data.** ClickHouse, PostgreSQL, MySQL and MariaDB, SQL Server, BigQuery, Snowflake and SQLite, plus files your team imports (CSV, Excel, JSON). A small agent reaches databases in another network, and other applications (a CRM, a ticketing tool) connect over MCP.
- **Teams and access.** Organizations, teams and areas, roles, rows limited by area through the database's own users, single sign-on (OpenID Connect and SAML), SCIM, two-step sign-in, and an activity log.
- **Extend it.** Plugins add components, themes, connectors and download formats, with a kit and a gallery. Statzy is also an MCP server, so Claude Code and Claude Desktop can build dashboards in it.
- **In English, Spanish, Portuguese and French**: the interface, the words of every component in a dashboard and the emails follow each person's language, kept with their account.

Everything in detail: [docs/features.md](docs/features.md).

<table>
  <tr>
    <td width="50%"><img src="docs/images/where-it-comes-from.png" alt="A key figure selected: a panel says it comes from the dataset sample_sales_totals, with data from 07:48, and offers its query."><br><sub>Where a number comes from: its data, dataset, freshness and query.</sub></td>
    <td width="50%"><img src="docs/images/edit.png" alt="Editing by hand: an outline of the blocks on the left, the dashboard in the middle, and the bar chart's settings on the right."><br><sub>Editing by hand: blocks, widths, a component's settings.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/new-dashboard.png" alt="The New dashboard wizard: describe it, rebuild a report you already get, start from a template, or explore the data."><br><sub>Four ways to start a new dashboard.</sub></td>
    <td width="50%" align="center"><img src="docs/images/phone.png" alt="The same dashboard on a phone, with its key figures in two columns." width="220"><br><sub>On a phone.</sub></td>
  </tr>
</table>

## Try it in a few minutes

You need Docker with Compose. The first build takes a few minutes.

```bash
git clone https://github.com/andresayac/statzy.git
cd statzy/deploy
cp .env.example .env
```

Open `.env` and fill in three values:

- `SECRET_KEY`: the output of `openssl rand -base64 32`. Keep a copy, as it encrypts your saved passwords.
- `POSTGRES_PASSWORD`: the output of `openssl rand -hex 24`.
- `ADMIN_EMAIL`: your email.

Then start it and read the log:

```bash
docker compose up -d
docker compose logs app
```

The log shows a one-time link to choose your password. Open it, sign in at http://localhost:4000, and name your organization and first team. On the home page, **Try with sample data** opens a working dashboard of a made-up shop, with no database of your own. Add your AI key in the same place to try the assistant.

To run it for others (HTTPS, backups, mail, every setting): [docs/install.md](docs/install.md). To run it from the source code: [docs/development.md](docs/development.md).

## Status

Version 0.3.0, the first releases of a young project. Everything above is built and covered by tests: about 2,400 unit tests and 48 end-to-end tests in a real browser. Its connectors have tests that run against real ClickHouse, PostgreSQL, MySQL, MariaDB and SQL Server servers, and single sign-on was tried with Keycloak. BigQuery and Snowflake have only been tried against an emulator and a stand-in server, and Microsoft Entra ID and Okta not yet. Reports of what does not work are welcome.

What each version changed: [CHANGELOG.md](CHANGELOG.md). Every requirement and its status: [docs/requirements.md](docs/requirements.md).

## Documentation

| | |
|---|---|
| [Features](docs/features.md) | Everything the platform does, by what people do with it |
| [Install and run](docs/install.md) | Docker, configuration, backups, the command line |
| [Connections](docs/connections.md) | The database user each team reads with, which is what it can reach |
| [Row access by area](docs/row-access.md) | Different rows for different areas of a team, enforced by the database |
| [Database agents](docs/agents.md) | Databases in another network, without opening a port |
| [SQL Server](docs/sqlserver.md), [BigQuery](docs/bigquery.md), [Snowflake](docs/snowflake.md) | Connecting each of them |
| [Applications (MCP)](docs/apps-mcp.md) | Letting the assistant read other applications, such as a CRM |
| [SAML](docs/saml.md), [SCIM](docs/scim.md) | Single sign-on with SAML, and directory sync |
| [Embedding](docs/embedding.md) | Showing a dashboard inside another site |
| [Read API](docs/api.md) | Reading datasets and dashboards from scripts and spreadsheets |
| [Pages](docs/pages.md) | Publishing an HTML page made outside the platform |
| [Plugins](docs/plugins.md) | Writing components, themes, connectors and formats |
| [Development](docs/development.md) | Running from the source code, tests, where things are |

## Security

How the platform protects people, teams and their data, what an installation should set up, and how to report a vulnerability privately: [SECURITY.md](SECURITY.md).

## Contributing

Issues and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later). You may use, study, change and share the platform, also inside a company. If you change it and offer it to others over a network (for example as a hosted service), you must make your changed source available to them under the same license.
