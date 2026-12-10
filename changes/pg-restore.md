---
section: Fixes
upgrade: false
---
`restore` works on PostgreSQL: it always stopped with "upgraded by a newer version" before running `pg_restore`. With `--force`, what the database held is kept aside in a schema of its own first, so a backup made before an upgrade comes back whole instead of mixed with the newer tables.
