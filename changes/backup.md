---
section: Install
upgrade: false
---
`cli backup --out <folder>` copies an installation (its database, imported files and installed plugins) with a manifest of hashes and the fingerprint of the key it needs; `backup verify` checks a copy, and `restore --from` puts one back, refusing another key, a newer version or an installation with data unless forced (what was there is kept aside).
