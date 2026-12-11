# BigQuery

The platform reads Google BigQuery through the `bigquery` plugin, which ships
with it. A BigQuery connection works like any other one: datasets,
dashboards, the assistant, deliveries, share links and the connection's
limits and health.

## The connection

```
bigquery://my-project?location=EU
```

- **The project**, by its id. The team's "databases" are **datasets** of it:
  the team lead chooses which ones the team reads.
- **The user** is a service account's email, and **the password** its JSON
  key (the whole file Google gives). The key is kept encrypted, like any
  password, and is used for a read-only token (`bigquery.readonly`).

Options after `?`:

| Option | Value |
|---|---|
| `location` | Where the datasets are kept, when not in the US multi-region: `EU`, `europe-west1`… |
| `maxBytesBilled` | The most one query may bill: `10GB` unless given (`500MB`, `50GB`, `1TB`). BigQuery refuses a query that would read more, before it runs |
| `endpoint` | Another address for the API: the emulator on this machine (`http://127.0.0.1:9050`), which needs no key. It is refused unless the server runs with `BIGQUERY_EMULATOR=on`, which only a test installation sets |

## A service account for the team

1. In the Google Cloud console, **IAM › Service accounts › Create**.
2. Grant it **BigQuery Job User** on the project (to run queries), and
   **BigQuery Data Viewer** on each dataset the team reads (the dataset's
   **Sharing › Permissions**), not on the whole project.
3. **Keys › Add key › JSON**, and paste the file as the connection's password.

The connection form lists the datasets the service account can see.

## What it costs

BigQuery bills the bytes a query reads: every column it names, in full, in
the partitions it touches. So:

- each query carries the connection's `maxBytesBilled`, and BigQuery refuses
  one that would read more, with *the query would read more than the
  connection's limit of 10 GB: select fewer columns and filter by date*;
- the first rows of a table (describing it, the assistant's samples) are read
  with `tabledata.list`, which bills nothing; a view's are read with a query;
- results go to BigQuery's cache, so a dashboard read again within a day does
  not bill again, and the platform keeps results too (5 minutes unless the
  dataset says otherwise).

The assistant is told to select only the columns it needs and to filter on
the partition column.

## What the platform checks

Queries are GoogleSQL, read with BigQuery's rules (backticks for names, a path
such as `` `dataset.table` `` read as its parts, `\` escapes, `r'…'` and
`'''…'''` strings, `#` comments) before they reach BigQuery:

- one `SELECT` or `WITH`;
- tables of the team's datasets, written `dataset.table`: another project
  (`project.dataset.table`), a region's `INFORMATION_SCHEMA` and
  `EXTERNAL_QUERY` are refused;
- `UNNEST` as the only table function (`ML.PREDICT`, `VECTOR_SEARCH`,
  `APPENDS`… are refused), and functions of the team's datasets or BigQuery's
  own (`SAFE.`, `NET.`, `HLL_COUNT.`…);
- values go as named parameters with their types: `{day:Date}` is a `DATE`,
  `{at:DateTime}` a `TIMESTAMP` (compare a `DATETIME` column with
  `DATETIME({at:DateTime})`).

Values come back as the dashboards read them: integers as numbers when exact,
`NUMERIC` as numbers when exact (text otherwise), `TIMESTAMP` as the text of
its moment in UTC, arrays and structs as JSON.

## Trying it

With the [BigQuery emulator](https://github.com/goccy/bigquery-emulator) and
the test data in `test/fixtures`:

```sh
docker run -d --name bq-test -p 127.0.0.1:9050:9050 -v "$PWD/test/fixtures:/work:ro" \
  ghcr.io/goccy/bigquery-emulator --project=test-project --data-from-yaml=/work/bigquery-emulator.yaml
BIGQUERY_EMULATOR=on TEST_BIGQUERY=http://127.0.0.1:9050 npm test
```

A connection to it is `bigquery://test-project?endpoint=http://127.0.0.1:9050`,
with any user and password, on a server started with `BIGQUERY_EMULATOR=on`. The emulator is not BigQuery: it does not bill,
and stores repeated fields as JSON text.

## When it does not work

| What the platform says | What to look at |
|---|---|
| Google refused the service account | The key was deleted or disabled: make a new one. |
| … has no access to that | Grant the service account BigQuery Data Viewer on the dataset and BigQuery Job User on the project. |
| The query would read more than the connection's limit | Select fewer columns, filter by date; or raise `maxBytesBilled` in the address. |
| Not found: Dataset … was not found in location … | Add `?location=` with the datasets' location. |
| Write the table orders with its dataset | Write `sales.orders`. |
