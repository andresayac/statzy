# Dashboards as files

A dashboard can leave the installation it was made in as a folder of plain files (or a zip of that folder), and come back into another team or another installation. Use it to move work from a test installation to production, to keep a dashboard's history in a git repository, and to pass a dashboard to someone who runs their own installation.

A bundle holds what the dashboard is made of. It never holds data, credentials or people: no rows, no passwords, no names or addresses of whoever made it.

## What a bundle holds

```
manifest.json            the format, the platform version that wrote it, and what the rest is
dashboard.json           the document: title, filters, tabs, data sources, look, currency… (keys in order)
dashboard.html           its blocks, when it is drawn with blocks
datasets/<name>.sql      each dataset it reads, and those they are built on, as written
datasets/<name>.json     each one's description, connection (by name), parameters and column notes
components/<tag>.js      the team's own components it uses: their code
components/<tag>.json    and their manifest and sample data
images/<id>.<ext>        the images its page shows (PNG, JPEG, WebP or GIF)
page/…                   the files of a page made outside the platform
```

The same dashboard always writes the same files: keys in order, two spaces, one newline at the end. A repository's diff shows only what changed: a line of a query, a block of the page, a filter's default.

`manifest.json` says which version of the dashboard it holds (`published`, as people see it, with the dataset versions it was published with; or `draft`, the latest draft), the connections its datasets were written for (name, kind and SQL dialect), the datasets in the order they are saved (each after those it is built on), the components and images, and for a page made outside the platform its first file and the sites it reaches.

`format_version` is the format's version. This one writes and reads version 1; a bundle of a newer format is refused with a message to upgrade first. A bundle written by a newer platform version with the same format is read, with a warning.

An image is named by the first 16 hex characters of the SHA-256 of its bytes, which is how the page names it. Replace an image's file and its id no longer matches: the bundle is refused. Upload the new image in the dashboard instead.

## Export

In the web app: **More › Download as files** on a dashboard you may change. It downloads the version on screen: the published one, or the latest draft.

From the command line, as a member of the team (the person's permissions apply):

```sh
pnpm run cli dashboard export --team acme/sales --as ana@example.com --name lead-funnel --out ./lead-funnel
pnpm run cli dashboard export --team acme/sales --as ana@example.com --name lead-funnel --out lead-funnel.zip --draft
```

`--out` is a folder, or a file ending in `.zip`. A folder must be empty or hold an earlier export: exporting again replaces the bundle's files there (`manifest.json`, `dashboard.*`, `datasets/`, `components/`, `images/`, `page/`) and leaves everything else alone (a README, `.git`). With Docker: `docker compose exec app node dist/cli.js dashboard export …`, with `--out` under `/app/data`.

Each export is in the activity log.

## Import

In the web app: **Upload › A dashboard exported as files (.zip)** on the home page, for editors and leads. It first says what the import would do:

- the name in this team (the bundle's, unless you change it); a dashboard of this name you may not change, or an archived one, stops the import;
- for each connection the datasets were written for, the team's connection that runs them: the same name, else the team's only connection of the same kind (said to be a guess), else one you choose. One of another SQL dialect is flagged: its datasets will likely fail their check;
- each dataset and component: new, changed or unchanged; a certified dataset whose query changes loses its certification;
- the images, the page's files, and the tables of the team's files the page lets people change that this team does not have (the data does not travel: import those files first).

From the command line, `--dry-run` says the same and changes nothing:

```sh
pnpm run cli dashboard import ./lead-funnel --team acme/sales --as ana@example.com --dry-run
pnpm run cli dashboard import lead-funnel.zip --team acme/sales --as ana@example.com --connection warehouse=replica
```

The import works as the person named, through the same checks as everything else saved:

1. **Datasets** are saved in order, each run once on its connection, as saving one always is. One that does not run here (a table this database lacks, another dialect) is reported, and the others are saved. One that is the same as the team's is left alone. A new query is a new version: published dashboards keep the version they were published with until someone publishes them again. Column notes are kept for the columns the dataset gives here.
2. **The team's components** are proposed as new versions, waiting for a lead's review, like any other.
3. **A page made outside the platform** is kept as an upload is: its files wait for a lead to allow them.
4. **The dashboard** is saved as a new draft (or nothing, if its draft already looks the same), never published. Its history says it was imported from files. Someone reviews it and publishes it.
5. **Images** are added to the dashboard.

If the dashboard could not be saved (it reads a dataset that failed), the datasets that were saved stay. Fix what failed and import the same files again: what is already there is left as it is. The import is in the activity log, with what was saved and what failed. The command line exits with 1 when something failed.

## Keeping dashboards in git

There is no sync service: a scheduled export and a reviewed import do the job.

1. On the installation where dashboards are made (test, or production itself), export the dashboards you care about into a repository on a schedule and commit what changed:

   ```sh
   0 2 * * * cd /srv/dashboards && \
     node /opt/statzy/dist/cli.js dashboard export --team acme/sales --as bot@example.com --name lead-funnel --out lead-funnel && \
     git add -A && git commit -qm "Dashboards on $(date +\%F)" && git push -q
   ```

   Export the published version (the default) to keep what people see; `--draft` to follow work in progress.

2. Review a change as any other: the diff shows the query, the block or the filter that changed.

3. On production, see what an import would do, then import:

   ```sh
   node dist/cli.js dashboard import lead-funnel --team acme/sales --as ana@example.com --dry-run
   node dist/cli.js dashboard import lead-funnel --team acme/sales --as ana@example.com
   ```

   Then open the draft, check it with production's data, and publish it.

The person named with `--as` needs the editor or lead role in the team, and access to the connections the datasets run on. With the embedded database, stop the server before running these commands, as with any other.

## What does not travel

- Data: rows, imported files' tables, cached results.
- People: owners, authors, who certified a dataset, comments, favourites, access lists, deliveries and share links.
- Certification: a dataset arrives uncertified; a lead certifies it where it lands.
- Settings of the team or organization: design systems (a dashboard naming one the organization does not have uses the team's default), regional settings, guides, connections and their credentials.
- Freshness checks and how long a dataset's results are kept.
