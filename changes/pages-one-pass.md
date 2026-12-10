---
section: Security
upgrade: false
---
An uploaded page's head, title and manifest are found in one pass over its HTML. A file of unclosed tags (`<head <head …`) could hold the whole server for seconds per hundred kilobytes, on every request for that file; 5 MB now takes about 30 ms.
