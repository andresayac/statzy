# The connection credential is the boundary

What a connection's credential cannot reach does not exist for that team or its AI. Create one database user per team, read-only and limited to its databases:

```sql
CREATE USER reader_sales IDENTIFIED WITH sha256_password BY '...' SETTINGS readonly = 2;
GRANT SELECT ON sales_db.* TO reader_sales;
```

With `readonly = 2` the platform also applies its time and result limits on the server (it finds out once per connection whether the credential accepts them). The server sees the platform as the client `statzy`. With `readonly = 1` it still works, but the server gets none of those settings: only the platform keeps the limits, and a query it gave up on (a person closed the page, the time ran out) keeps running on the server. For such a user, set `max_execution_time` and `cancel_http_readonly_queries_on_client_close = 1` in its profile; the server log says once per connection when a credential takes no settings. Without them ClickHouse writes decimals and 64-bit integers as bare numbers; the platform reads their digits from the text, so none is lost. A profile whose constraints refuse the platform's time limit (`max_execution_time`) still gets `readonly = 2` and the stop of a query the platform gave up on, and the log says so once; one that refuses the result limits gets the time limit too.

The platform also:

- accepts only read queries, one at a time, reading the SQL with ClickHouse's own rules for comments, strings and quoted names (`#` and `//` comments, nested `/* */`, `$…$` strings);
- checks every table a query names, in FROM, JOIN, comma lists, sub-queries and `IN db.table`, against the team's chosen databases, and `dictGet`/`joinGet` against them too. `IN t.column` after a table named `t` is refused: servers before the new analyzer read it as the table `column` of a database `t` (write `IN (SELECT …)`, or `has(t.column, x)` for an array);
- allows only these table functions: `numbers`, `numbers_mt`, `zeros`, `zeros_mt`, `generateSeries` (or `generate_series`), `values` and `view`, in `FROM` and on the right of `IN`; everything that reads outside the connection (`url`, `remote`, `s3`, `file`…), the table functions that read a table's internals by its name, internal `system` tables and the `SETTINGS` clause are refused. `merge()` is allowed when it names only the team's databases: one database by name (`merge('sales', '^orders')`) or a closed list written as a pattern, at most 100 names (`merge(REGEXP('^(north|south)_sales$'), '^orders')`); a wildcard in the database pattern is refused;
- lets parameters carry values only (`{from:Date}`), never a table or database name (`Identifier`);
- allows `SHOW TABLES`, `SHOW COLUMNS`, `SHOW CREATE`, `DESCRIBE` and `EXISTS` only on the team's databases, and refuses `SHOW DATABASES`;
- also checks each query as ClickHouse parsed it (`EXPLAIN AST`, one short extra round trip), with its parameters filled in; table names that contain a dot cannot be checked that way and are refused. A query that passed is not asked about again for a day while only its data changes: a date, a number or a list reaches ClickHouse wrapped in a conversion, which is never read as a name. A text parameter (`String`) could name a database, so each of its values is asked about once; a query that was refused is asked about every time;
- asks ClickHouse to compress its answers when the credential's profile accepts all of the platform's settings (it is one more), so a long result crosses a slow link, such as a VPN, in a fraction of the time;
- takes a one-column result whose last value starts with `Code: N. DB::Exception:` for an error ClickHouse wrote after the result had started (it writes them that way), and says the query failed: a column of copied server errors cannot end a result;
- limits rows, result size (20 MB for a dashboard source, 2 MB for the assistant's tools), time, concurrent queries and the queue of waiting ones per connection. The time limit (60 s unless set), the row limit (10,000) and the queries that run at once (4, at most 32) are set when the connection is added and changed later with **Change limits** in **Administration › Team › Connections**, or `connection limits` on the command line. Every database user of the connection (the team's and each area's own) shares these turns. Work nobody watches (extracts, deliveries, the daily freshness checks) starts only while it leaves a turn free when there are two or more, and waits in a queue of its own, so people opening pages are not kept waiting behind it. More queries at once lets a page with many sources load sooner from a distant database; fewer spares a busy one (when the platform keeps its own data in PostgreSQL, the limit of concurrent queries counts every platform process together: a query waits for a free slot for as long as it may run, then the connection answers that it is busy; the slot of a server that stopped frees itself once the query's time and a margin have passed);
- encrypts each connection password (AES-256-GCM) and never shows it to the AI;
- warns when a credential reaches more databases than the ones chosen.

### PostgreSQL and MySQL

A connection's address says which kind of database it reaches: `http(s)://` is ClickHouse, `postgres://host:5432/database` is PostgreSQL (one database; the team chooses among its schemas) and `mysql://host:3306` is MySQL or MariaDB. Add `?sslmode=require` (PostgreSQL) or `?ssl=true` (MySQL) to encrypt the connection; MySQL 8 users with `caching_sha2_password` need it. These encrypt without checking whose certificate the server shows, as PostgreSQL's own `require` does: across a network you do not control, use `?sslmode=verify-full` (PostgreSQL) or `?ssl=verify` (MySQL), which also check it against the certificate authorities Node.js trusts (plus any in `NODE_EXTRA_CA_CERTS`), host name included (`verify-ca` checks the host name too). PostgreSQL's `prefer` encrypts as `require` does: the platform never falls back to clear text. MySQL reads `?sslmode=` as well, and `1`, `on` and `required` as `true`. A value the platform does not read (`?sslmode=requir`) is refused when the connection is tested, rather than taken as no encryption. A read-only user per team:

```sql
-- PostgreSQL
CREATE ROLE reader_sales LOGIN PASSWORD '...';
GRANT USAGE ON SCHEMA sales TO reader_sales;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO reader_sales;
-- MySQL / MariaDB
CREATE USER 'reader_sales'@'%' IDENTIFIED BY '...';
GRANT SELECT ON sales.* TO 'reader_sales'@'%';
```

On these connections the platform also:

- reads the SQL with each database's rules (PostgreSQL's `E'…'` and `$$…$$` strings and nested comments; MySQL's `"…"` strings, `#` comments, comments that do not nest, and names as MySQL cuts them: `1AS` or `x AS` with a no-break space is one name, and so is anything right after `db.`), and refuses MySQL's `/*! … */` comments, which MySQL runs as code, and its ODBC escapes (`{oj …}`, `{fn …}`, `{d …}`): in MySQL, braces are only for parameters;
- accepts one `SELECT`, `WITH` (or, in PostgreSQL, `VALUES`), refuses `SELECT … INTO`, changes inside a query and reads that lock rows, and checks every table against the team's schemas or databases, never the catalogs (`pg_catalog`, `information_schema`, `mysql`, `performance_schema`, `sys`, PostgreSQL's `pg_` views). PostgreSQL names written without quotes are checked in lower case, as PostgreSQL reads them (`Sales.orders` is `sales.orders`); a schema whose name has capitals is written in quotes (`"Sales".orders`);
- refuses functions that read files or other servers, change settings or run SQL written in a string (`pg_read_file`, `dblink`, `set_config`, `query_to_xml`, `LOAD_FILE`…) and functions of other schemas;
- in PostgreSQL, checks the plan the server made for the query (`EXPLAIN (VERBOSE, FORMAT JSON)`), so a view of the team's schema that reads another schema is refused too;
- runs every query in a read-only transaction with the connection's time limit (`statement_timeout`; `max_execution_time` in MySQL, `max_statement_time` in MariaDB), in a session whose SQL mode reads quotes and backslashes as the checks do, and reads rows through a cursor (PostgreSQL) or a stream (MySQL) that stops at the row limit, keeping the query's own order;
- binds parameters the database's way: `{from:Date}` becomes `$1::date` in PostgreSQL; in MySQL a list goes where it is written, as in `IN ({channels:Array(String)})`, and an empty one is `NULL`.

### SQL Server

`sqlserver://host:1433/database` reaches Microsoft SQL Server 2016 or later, or Azure SQL Database, through the `sqlserver` plugin that ships with the platform (add `?trustServerCertificate=true` for a server whose certificate is its own). As with PostgreSQL, a connection reads one database and the team chooses among its schemas; the login is a SQL Server login with `GRANT SELECT ON SCHEMA::sales`. Queries are T-SQL, checked with SQL Server's rules: one `SELECT` or `WITH` (no other statement, even without a `;`), tables written with their schema, no other databases, linked servers, catalog views, `OPENROWSET`, variables or locking hints; each runs in a transaction that is rolled back, stops at the row limit on the server and is cancelled at its time limit. A SQL Server in another network is reached through a database agent. See [docs/sqlserver.md](sqlserver.md).

### BigQuery

`bigquery://my-project` reads the datasets of one Google Cloud project through the `bigquery` plugin that ships with the platform, with a service account (its email as the user, its JSON key as the password, for a read-only token); the team chooses among the datasets. Queries are GoogleSQL, checked with BigQuery's rules: one `SELECT` or `WITH`, tables written `dataset.table` in the connection's project (a name with a dash in backticks, `` `dataset.table-name` ``: unquoted, BigQuery reads `my-project.dataset.t` as another project), no other projects, `INFORMATION_SCHEMA` or `EXTERNAL_QUERY`. Each query carries the most it may bill (10 GB unless `?maxBytesBilled=` says otherwise), so BigQuery refuses one that would read more before it runs; the first rows of a table are read without a query, which bills nothing. See [docs/bigquery.md](bigquery.md).

### Snowflake

`snowflake://myorg-myaccount/ANALYTICS?warehouse=REPORTING` reads one database of a Snowflake account through the `snowflake` plugin that ships with the platform, over Snowflake's SQL API, as a user with a programmatic access token or a key pair (its private key as the password); the team chooses among the database's schemas. Queries are Snowflake SQL, checked with its rules (unquoted names read in capitals, `$$…$$` strings, `//` comments): one `SELECT` or `WITH`, tables written `schema.table`, no other databases, stages, `RESULT_SCAN`, account history or `SYSTEM$` functions; each runs on the connection's warehouse with its time limit, and is cancelled when the platform gives up. See [docs/snowflake.md](snowflake.md).
