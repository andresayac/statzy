---
section: Install
upgrade: false
---
`/health`, `/health/ready` and `/metrics` answer a load balancer, an orchestrator or a scraper that names the server by its IP or an internal name, without adding it to `ALLOWED_HOSTS`; everything else still answers only the allowed hosts. `LOG_FORMAT` and `LOG_LEVEL` set in `.env` now apply (they were read before `.env` loaded). The hourly sweep deletes 5,000 rows at a time and no longer reads every deleted row back, and deleting a conversation no longer reads whole tables to clear the keys that point to it (a new migration adds their indexes).
