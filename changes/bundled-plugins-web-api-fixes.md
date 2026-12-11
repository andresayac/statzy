---
section: Fixes
upgrade: false
---
- SQL Server keeps the seven digits of `datetime2` and `time`, sends integers past 2^53 and decimals past 15 digits as text instead of rounding them, and takes `true`/`false`/`1`/`0` for a boolean parameter.
- BigQuery and Snowflake write timestamps before 1970 right; BigQuery's job has its own time limit and a request that does not answer stops with a message, and an emulator address is accepted only when its runner sets `BIGQUERY_EMULATOR=on`.
- SQLite stops reading at the answer size limit, says which table does not exist, and closes a reader left idle for a minute.
- The map plugin matches place names in any script, and the funnel plugin draws values below 1.
- The dashboard lists read again after the sample data makes a dashboard; a list read on its way when something changed is not kept; and pages still open when the session or the team changes read again instead of showing what was forgotten.
- An answer from the server that is not JSON is said as an error instead of leaving a page loading.
- Downloads are fetched as the team the window shows and a refusal is said instead of being saved as the file; every row of a source, still saved as it comes, names the team in its address (`in_team`), and the server refuses it when that is no longer the active team.
- Searching a list filter's choices ignores accents and case.
- Whoever may change a dashboard sees how often it is read (opens, readers and opens through links over 30 or 90 days) under Share.
