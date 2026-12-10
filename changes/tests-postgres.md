---
section: Fixes
upgrade: false
---
Two server processes starting at the same time on a new PostgreSQL database no longer collide while creating the table of applied migrations. The server's tests can run on a PostgreSQL server (PLATFORM_TEST_DATABASE), and the connector tests ran against MySQL 8.4 and MariaDB 11.
