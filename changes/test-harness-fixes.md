---
section: Fixes
upgrade: false
---
The server's tests on a PostgreSQL server name their databases after their run and drop only those (and what a run left more than a day ago): another run on the same server, or a database whose name merely starts with `pt`, is no longer dropped. The connector tests against PostgreSQL, MySQL and MariaDB make only `pt_sales`, `pt_other` and `pt_reader`, and set MySQL's global SQL mode back as they found it; `docs/development.md` says to point them at servers for tests only.

A download of every row is in the activity log by the time the file ends, not a moment after (a server on PostgreSQL showed the gap), and the whole server suite passes on PostgreSQL again: a test of faceted lists no longer depends on which source answers first. The SAML tests no longer fail about once in a hundred runs, when a certificate they made had a serial number OpenSSL refuses.
