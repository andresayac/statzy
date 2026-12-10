---
section: Fixes
upgrade: false
---
A CSV separated by tabs or `|` whose numbers are written with a decimal comma (`12,5`) reads them as decimals, not as text. An Excel elapsed time (`[h]:mm`) keeps every hour: 30 hours read as `30:00:00`, not `06:00:00`. Whole numbers past 2^53 from a SQLite connection keep every digit. Deleting an extract together with its table is refused while a dataset reads that table, as deleting an imported file is.
