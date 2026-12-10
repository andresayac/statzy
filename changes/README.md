# Changes waiting for a release

Each change adds one small file here instead of editing `CHANGELOG.md`, so branches that run at the same time never collide on one list. `pnpm run release <version>` gathers them into the changelog and deletes them.

A file is named after its change (`dataset-editor.md`) and holds a front matter and one to three sentences, in the changelog's voice: what changes for the people who use the platform.

```md
---
section: Data
upgrade: false
---
Datasets can be written and fixed by hand, with a preview of their first rows.
```

- `section`: one of Security, Assistant, Dashboards, Components, Data, Sharing, Administration, Plugins, Install, Fixes. A new one is added at the end of the release.
- `upgrade`: `true` when people upgrading must do something (change a setting, move a file). Those entries are also listed first, under **Upgrade notes**.

Entries already written in the **Unreleased** section of `CHANGELOG.md` are kept: the release adds these to them.
