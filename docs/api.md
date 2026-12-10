# The read API

Scripts, spreadsheets and automation tools read a team's data through a small API: a dataset's rows, a dashboard's data or PDF, and a refresh. It answers as the person who made the token, in the token's team, with the same permissions and rules as the web app: what they cannot see on a dashboard, they cannot read here.

The routes are few and stay stable. `GET /api/v1/openapi.json` describes them (OpenAPI 3.1): a tool that generates a client reads it.

## A token

In **Connect › Scripts and spreadsheets**, make a token. It is shown once. It opens this API only: never the assistant's connection (MCP), and an MCP token never opens this API. It lasts the days chosen (or as long as the organization allows), and it stops working when it is revoked, when it expires, or when its person leaves the team, like scheduled deliveries.

Send it with every call:

```
Authorization: Bearer pt_…
```

Each person may make 120 calls a minute; past that the answer is `429`.

## Routes

| Route | What it gives |
| --- | --- |
| `GET /api/v1/datasets` | The team's datasets: description, whether certified, parameters (type and default) and columns. |
| `GET /api/v1/datasets/{name}/rows` | A dataset's rows, up to 5,000, from the same results the dashboards read (kept a few minutes). Parameters by name in the query; a list repeats its name (`brand=A&brand=B`). `format=json` (default), `csv`, or a format a plugin adds (`xlsx`). Cut at 5,000: `truncated` is `true` (`x-truncated: 1` in a file). |
| `GET /api/v1/dashboards` | The dashboards the person sees. |
| `GET /api/v1/dashboards/{name}/data` | A dashboard's data as its page reads it (its published version when there is one): each data source's columns and rows, or its error. Its filters by name, as its address writes them: `period=last_7_days`, `period=custom&period.from=2026-11-01&period.to=2026-11-30`, `brand=A`, `amount.from=10`; `tab=` for a tab's data. |
| `GET /api/v1/dashboards/{name}/pdf` | The dashboard as a PDF, drawn by the server with the filters given. Needs the server's browser (`503` without it); ten in ten minutes. |
| `POST /api/v1/dashboards/{name}/refresh` | Reads its data again now, skipping the kept results: what its page and the next calls show. |

An error answers with its status and `{ "error": "…", "code": "…" }`: `401` without a valid token, `404` for a dataset or dashboard the person cannot see, `400` for a parameter the dataset does not have.

Every query a call runs is in the query log (source `api`), and a call that runs no query (the results were kept) leaves none, as on a dashboard.

## Examples

With curl:

```sh
curl -H "Authorization: Bearer $TOKEN" https://dash.example.com/api/v1/datasets
curl -H "Authorization: Bearer $TOKEN" "https://dash.example.com/api/v1/datasets/sales_by_day/rows?from=2026-11-01&format=csv" -o sales.csv
curl -H "Authorization: Bearer $TOKEN" "https://dash.example.com/api/v1/dashboards/sales/pdf?period=last_month" -o sales.pdf
curl -X POST -H "Authorization: Bearer $TOKEN" https://dash.example.com/api/v1/dashboards/sales/refresh
```

In a spreadsheet, a web query with a header: in Excel, **Data › From Web › Advanced**, the address of a `rows?format=csv` call and an `Authorization` header with `Bearer` and the token. In Google Sheets, an Apps Script that fetches it:

```js
function salesRows() {
  const res = UrlFetchApp.fetch('https://dash.example.com/api/v1/datasets/sales_by_day/rows?format=csv', {
    headers: { Authorization: 'Bearer ' + PropertiesService.getScriptProperties().getProperty('TOKEN') },
  });
  return Utilities.parseCsv(res.getContentText().replace(/^﻿/, ''));
}
```

In an automation tool, an HTTP request node: method `GET`, the address, and the header `Authorization: Bearer <token>`; the answer is JSON (`columns`, `rows`, `truncated`, `loaded_at`).
