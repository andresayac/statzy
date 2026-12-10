---
section: Plugins
upgrade: false
---
A plugin's connection (SQL Server, BigQuery, Snowflake, SQLite) counts the queries it runs at once across every server process, as the built-in connections do, instead of each process on its own. Its connector is told the bytes the platform keeps of an answer (`maxBytes`): SQL Server stops keeping rows there, and BigQuery and Snowflake read no further page or partition, instead of holding every row first.
