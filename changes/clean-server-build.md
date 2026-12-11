---
section: Install
upgrade: false
---
`pnpm run build` clears what an earlier build of the server left in `dist/`, so a file renamed or removed since (a migration given another number) no longer stays behind and stops the server from starting.
