---
section: Security
upgrade: false
---
A table's first rows, as `describe_table` shows them, go through PostgreSQL's plan check too, so a view in a team's schema cannot show rows of another schema. On MySQL and MariaDB, a server whose SQL mode is a combination such as `ANSI` no longer reads `"…"` as a name in the platform's sessions, and a session that keeps `ANSI_QUOTES` or `NO_BACKSLASH_ESCAPES` on runs nothing.
