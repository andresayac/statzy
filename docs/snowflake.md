# Snowflake

The platform reads Snowflake through the `snowflake` plugin, which ships with
it, over Snowflake's SQL API (v2). A Snowflake connection works like any
other one: datasets, dashboards, the assistant, deliveries, share links and
the connection's limits and health.

> Tested against a server that answers as the SQL API is documented to, not
> yet against a real Snowflake account. Tell us how it goes with yours.

## The connection

```
snowflake://myorg-myaccount/ANALYTICS?warehouse=REPORTING&role=DASHBOARDS
```

- **The account**, by its identifier: `myorg-myaccount`, or the account
  locator with its region (`xy12345.eu-west-1`).
- **One database**, after the account. The team's "databases" are its
  **schemas**: the team lead chooses which ones the team reads.
- `warehouse`: where queries run (the user's default otherwise). `role`: the
  role queries run with (the user's default otherwise).

The SQL API takes no passwords. The user signs in with one of:

- **A programmatic access token**, as the password:
  `ALTER USER dashboards ADD PROGRAMMATIC ACCESS TOKEN platform ROLE_RESTRICTION = 'DASHBOARDS';`
- **A key pair**: the private key (PEM, unencrypted) as the password, its
  public key set on the user with `ALTER USER dashboards SET RSA_PUBLIC_KEY = '…';`.
  The platform signs a JWT with it for an hour at a time.

## A role for the team

```sql
CREATE ROLE dashboards;
GRANT USAGE ON WAREHOUSE reporting TO ROLE dashboards;
GRANT USAGE ON DATABASE analytics TO ROLE dashboards;
GRANT USAGE ON SCHEMA analytics.sales TO ROLE dashboards;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics.sales TO ROLE dashboards;
GRANT SELECT ON FUTURE TABLES IN SCHEMA analytics.sales TO ROLE dashboards;
GRANT ROLE dashboards TO USER dashboards;
```

The connection form lists the schemas the role can see.

## What the platform checks

Queries are Snowflake SQL, read with its rules (`$$…$$` strings, `//`
comments, names without quotes read in capitals) before they reach Snowflake:

- one `SELECT` or `WITH` (the SQL API also runs only one statement);
- tables of the team's schemas, written `schema.table`: another database,
  the shared `SNOWFLAKE` database and `INFORMATION_SCHEMA` are refused;
- no stages (`@stage`), and none of the functions that read other queries'
  results, the account's history or the system (`RESULT_SCAN`,
  `QUERY_HISTORY`, `SYSTEM$…`, `GET_DDL`…); table functions that work on
  values only (`FLATTEN`, `GENERATOR`, `SPLIT_TO_TABLE`);
- values go as bindings: numbers as numbers, dates and texts as text, which
  Snowflake reads as dates where a date is compared.

Each query runs with the connection's time limit (Snowflake stops it there),
and is cancelled when whoever asked gives up. Warehouse time is what it bills.

Values come back as the dashboards read them: numbers exact (text when they
are not), dates and times as text, `TIMESTAMP_TZ` with its offset, `VARIANT`,
`OBJECT` and `ARRAY` as JSON.

## When it does not work

| What the platform says | What to look at |
|---|---|
| Snowflake refused the credential | The token was revoked or ended, or the public key set on the user is not the private key's. |
| Snowflake refused this user | The role, or a network policy that does not let the platform's address in. |
| … names no warehouse | Add `?warehouse=` to the address, and grant the role usage on it. |
| Object … does not exist or not authorized | Write the table as `schema.table`, in a schema the role can read. |
| Write the table ORDERS with its schema | Write `sales.orders`. |
