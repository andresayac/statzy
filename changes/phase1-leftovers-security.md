---
section: Security
upgrade: false
---
BigQuery queries refuse a table name followed by a dash, such as `FROM my-project.other.t`, which BigQuery reads as another project's table (even when a `WITH` name matches the first part): write a name with a dash in backticks. ClickHouse queries refuse `IN t.column` after a table named `t`: servers before the new analyzer read it as a table of a database `t`.
