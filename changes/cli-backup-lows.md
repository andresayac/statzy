---
section: Security
upgrade: false
---
What the command line changes (admins, roles, tokens, connections, reset links) is in the activity log, shown as done by the command line, and a command refuses an option it does not take. Backups can be read only by the user that made them, the database password never appears on `pg_dump`'s or `pg_restore`'s command line, and a file added to a backup after it was made stops `backup verify` and `restore`.
