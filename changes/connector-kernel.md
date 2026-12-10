---
section: Data
upgrade: false
---
Every connection to a database (ClickHouse, PostgreSQL, MySQL, MariaDB, and those plugins add) keeps the same limits in the same way. A PostgreSQL, MySQL, MariaDB or plugin database that stops answering is now told at once for a few seconds, as ClickHouse already was, instead of making every viewer wait out the time limit. The words for a query past its time limit are the same for every database.
