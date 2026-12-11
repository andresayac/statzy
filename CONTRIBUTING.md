# Contributing

Thank you for helping. This page says how to set up the project, what a change needs before it is merged, and under which terms contributions are accepted.

## Set up

You need Node 22.19 or later (24, the version in `.nvmrc`, is the one the image runs) and pnpm 12.9.1, the version `packageManager` in `package.json` names (`corepack enable` picks it up, or `npm install -g pnpm@12.9.1`).

```sh
pnpm install
pnpm dev        # the server, with an embedded database in ./data
pnpm dev:web    # the web app with hot reload, in a second terminal
```

[docs/development.md](docs/development.md) explains running it from the source code and its tests; [docs/install.md](docs/install.md), the command line and the configuration.

## Before you open a pull request

- `pnpm run check` passes: the types, the lint and the tests (`pnpm run check:fast` leaves the tests out). Tests that need a local ClickHouse are skipped when there is none. `pnpm run hooks` makes `git push` run `check:fast` first.
- `pnpm run test:e2e` passes when the change touches the web app or the frame.
- A change to the platform's own database is a new file in `src/migrations/`, named with the next free number (`0061-what-it-does.ts`). Released migrations are never edited: the server warns when one was, and refuses two files with the same number.
- A migration that moves or fills in data (a backfill, rows copied to a new table) has a test of the upgrade itself, with rows written as an older version wrote them: open a database stopped before it (`openDb({ dataDir: 'memory', migrations: all.filter((m) => m.version < N) })`), insert those rows, run `migrate(db, all)`, and check what they became (`test/ai-registry.test.ts` does it for 0061).
- New behaviour has tests: server tests in `test/`, web app, frame and plugin tests in `test/web/`.
- Code, comments, interface texts and documentation are in English. Interface texts also get their translations in `web/src/locales/` (`es.ts`, `pt.ts`, `fr.ts`), and so do the frame’s texts (`web/frame/messages.ts`) and the server’s emails and pages: a missing one does not compile. The list of languages is `src/shared/languages.ts`.
- Examples stay neutral: no company, customer or person names, and nothing that only fits one business.
- Comments explain why, in plain words. Keep functions small and follow the naming around them.
- The web app and the frame run in browsers: of the server's code they import only `src/shared`, which imports nothing but itself. The lint refuses any other import across those lines.
- A type both the server and the web app use (what an endpoint answers, what a request sends) is written once in `src/shared/api/`, not on each side. A server answer built in place can say so: `c.json({ … } satisfies Me)`.

- A change people will notice adds a file to [changes/](changes/README.md) saying what changes for them; `CHANGELOG.md` is written from those files when a version is released (`pnpm run release <version>`).

Describe in the pull request what changes for the people who use the platform, and how you checked it.

## Security

Do not open a public issue for a security problem. Report it privately as [SECURITY.md](SECURITY.md) says, with the steps to reproduce it.

## License of contributions

The project is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE). By sending a contribution you agree that it is distributed under the same license, and you confirm that you have the right to contribute it.

The maintainers may offer the platform under other terms in the future (for example a commercial license or a hosted service). Before that, contributors would be asked for their agreement; contributions already accepted stay available under the AGPL.
