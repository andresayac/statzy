---
section: Security
upgrade: false
---
MySQL and MariaDB queries are read as those servers read them, so three ways to reach a database outside the team's are closed: a parenthesised list of tables (`FROM (a, b)`), ODBC escapes (`{ OJ … }`, now refused), and names MySQL cuts differently, such as `1AS`, `1WHERE`, a no-break space inside a name, or `db.1e5`.
