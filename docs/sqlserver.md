# SQL Server

The platform reads Microsoft SQL Server (2016 or later) and Azure SQL
Database through the `sqlserver` plugin, which ships with it. A SQL Server
connection works like any other one: datasets, dashboards, the assistant,
deliveries, share links, row access by area, the connection's limits and
health, and database agents for a server in another network.

## The address

```
sqlserver://db.example.com:1433/sales
```

- The server and its port (1433 if the address gives none). A named instance
  (`SQLEXPRESS`) is reached by its own port: SQL Server Configuration Manager
  shows it, or gives the instance a fixed one.
- One database, after the server. The team's "databases" are **schemas** of
  it (`dbo`, `sales`), as with PostgreSQL: the team lead chooses which ones
  the team reads.
- `mssql://` works too.

The connection is encrypted. Options go after `?`:

| Option | Values |
|---|---|
| `trustServerCertificate` | `true` for a server whose certificate is its own (a fresh installation, a container). Leave it out when the server has a certificate the platform's machine trusts |
| `encrypt` | `true` (default), `strict` (TDS 8.0, SQL Server 2022 and Azure) or `false` for a server without encryption |
| `applicationIntent` | `ReadOnly` to be routed to a readable secondary of an availability group |

For example `sqlserver://10.0.0.5:1433/erp?trustServerCertificate=true`.

The user and the password go in their own fields. The connector signs in with
a SQL Server login, so the server must take them (mixed authentication).
Windows authentication and Microsoft Entra sign-in are not supported.

## A read-only login for the team

```sql
-- On the server
CREATE LOGIN reader_sales WITH PASSWORD = '...';
-- In the database
USE erp;
CREATE USER reader_sales FOR LOGIN reader_sales;
GRANT SELECT ON SCHEMA::sales TO reader_sales;
GRANT SELECT ON SCHEMA::dbo TO reader_sales;
```

The login sees only the schemas it may read: the connection form lists those
that hold tables or views it can see.

## What the platform checks

Queries are T-SQL, and the platform reads them with SQL Server's rules
(`[names]`, `N'texts'`, nested comments) before they reach the server:

- One `SELECT` or `WITH`. SQL Server runs statements one after another
  without a `;` between them, so words that start another statement
  (`DELETE`, `EXEC`, `DECLARE`, `WAITFOR`, `BEGIN`…) are refused anywhere in a
  query; a column spelled like one is written in brackets (`[update]`).
- Tables of the team's schemas, written with their schema (`sales.orders`):
  a table without one would be looked for in the login's default schema,
  which may not be the team's. Only names a `WITH` gives go without one.
- No other databases (`erp2.dbo.t`, `master..sysobjects`), linked servers,
  catalog views (`sys`, `INFORMATION_SCHEMA`), `OPENROWSET`, `OPENQUERY`,
  `OPENDATASOURCE`, ODBC escapes (`{fn …}`), variables, temporary tables,
  `SELECT … INTO`, `NEXT VALUE FOR` or table hints that lock (`UPDLOCK`,
  `HOLDLOCK`, `TABLOCK`…). `NOLOCK` is allowed.
- Table functions that work on values only: `OPENJSON`, `STRING_SPLIT`,
  `GENERATE_SERIES` and `VALUES` lists. Functions of the team's schemas
  (`sales.margin(x)`).

Then each query:

- runs in a transaction that is rolled back, with `XACT_ABORT` on;
- stops after the rows the platform keeps (`SET ROWCOUNT`), and reads long
  texts up to 1 MB each;
- is cancelled at the connection's time limit, or when whoever asked gives
  up, and its connection to the server is closed;
- gets its values as parameters with their types: a `{day:Date}` is a
  `date`, so it reads the same whatever the server's language; plain texts
  go as `varchar`, so an index on a `varchar` column is used.

Values come back as the dashboards read them: dates and times as the text
they are stored as (never moved to another time zone), a date and time with
an offset as its instant in UTC, with the seven digits of a second
`datetime2` keeps, big integers as numbers when exact, `decimal` and `money`
as numbers. A number keeps 15 significant digits: a `decimal` with more loses
the last ones, so cast it as text in the query (`CAST(amount AS varchar(40))`)
where they matter. Values given to a query keep theirs: an integer past what a
number holds, or a `{x:Decimal(38,10)}` with more digits, goes as its text,
and SQL Server reads it as the column's type.

A query read from inside another (a dataset built on a dataset, an answer
pinned to a dashboard) gets `OFFSET 0 ROWS` when it ends in `ORDER BY`
without `TOP` or `OFFSET`, which SQL Server asks for, and loses its
`OPTION (…)` hints, which SQL Server takes only for a whole query. One that
starts with `WITH` cannot be read that way, since SQL Server takes no `WITH`
in a subquery: the platform says so, and its `WITH` parts can be written as
subqueries instead.

## Through a database agent

A SQL Server in an office or a datacenter is reached through a
[database agent](agents.md), as other databases are. The agent runs the
plugin from its own copy of the platform (the Docker image has it), and
allows the server's address with its port: `AGENT_ALLOW=10.0.0.5:1433`.

## Trying it

A test server in a container (the Developer edition is free for tests):

```sh
docker run -d --name mssql-test -e ACCEPT_EULA=Y -e 'MSSQL_SA_PASSWORD=Test_pass_2026!' \
  -p 127.0.0.1:14330:1433 mcr.microsoft.com/mssql/server:2022-latest
TEST_SQLSERVER='sqlserver://sa:Test_pass_2026!@127.0.0.1:14330/?trustServerCertificate=true' npm test
```

The tests create the database `pt_shop` and the login `pt_reader`, and drop
them at the end. Never point them at a server with data.

## When it does not work

| What the platform says | What to look at |
|---|---|
| The server's certificate is not one this server trusts | Give the server a trusted certificate, or add `?trustServerCertificate=true` if the server is yours. |
| Cannot reach the server at host:1433 | The address and the port (a named instance has its own), the network, the firewall. Or reach it through an agent. |
| Login failed for user … | The user and the password, and that the server takes SQL Server logins. |
| The database in the address does not exist, or this login cannot open it | The database's name, and that the login has a user in it. |
| Write the table orders with its schema | Write `sales.orders`. |
| The SELECT permission was denied on the object … | The login has no access to that table: grant it, or read another one. |
