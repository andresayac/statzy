---
section: Fixes
upgrade: false
---
Emailed key figures, channel notices and the summary the assistant writes show a rate's change in percentage points when the page does (`change="points"`), with the unit in the reader's language, and a trend in the order the page draws it (by its column's type, rows without a value last). An alert whose figure reads only some rows (`where`) on a column the data no longer has says so instead of reading 0, and saving such an alert is refused. The check of the numbers in an emailed summary compares each number whole, with its sign and unit and French thousands groups, so "234 €" no longer passes for "1 234 €" nor "12,5 €" for "12,5 %". Editing a delivery one of whose people no longer sees the dashboard works: the form says who, and saving takes them off.
