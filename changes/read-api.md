---
section: Sharing
upgrade: false
---
Scripts, spreadsheets and automation tools can read a team's data through a small read API (`/api/v1`): a dataset's rows as JSON, CSV or a plugin's format, a dashboard's data or PDF with its filters, and a refresh, described in `/api/v1/openapi.json`. It takes a token made for it in **Connect › Scripts and spreadsheets**, which never opens the assistant's connection, and answers as its person with their permissions. See docs/api.md.
