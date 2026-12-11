---
section: Install
upgrade: false
---
`BACKGROUND=off` makes a server process that only answers requests, for installations that run several on one PostgreSQL, and **docs/install.md** says which layouts work and how to upgrade and go back. A stopping server gives its running background jobs back to the queue instead of leaving them to be given up two minutes later, and a stalled process no longer overwrites a job another one took over. The hourly clean-up goes on past a table that fails (and says which), errors outside the web API are logged with their request id, access lines carry the person and team, and the server's own messages follow `LOG_FORMAT`. With email, the first admin's password link is mailed and no longer printed in the log.
