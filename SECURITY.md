# Security

## Reporting a vulnerability

Please report vulnerabilities privately, through GitHub's **Security** tab of this repository (**Report a vulnerability**), not in a public issue. Say what is affected, how to reproduce it, and what it lets someone do. You will get an answer within a week.

Fixes go into the latest release; older versions are not patched.

## How Statzy is protected

What follows is what an installation can rely on, and what it is left to set up.

### People and sessions

- Passwords are hashed with scrypt. Sign-in attempts are slowed per email, per address and per visitor, and timing does not reveal whether an email has an account.
- Two-step sign-in (TOTP, with recovery codes) can be required by an organization. Wrong codes are braked per person, whatever sign-in or session they come from. Changing a password, or turning two-step sign-in on, closes the person's other sessions and revokes their personal tokens.
- Single sign-on (OpenID Connect with PKCE, or SAML 2.0) ties each sign-in to the browser that started it, and checks the provider's signature, issuer, audience and time. Installation admins, and people who belong to another organization, never sign in through an organization's provider. A provider and a directory (SCIM) work only within email domains their organization verified with a DNS record, and act only on people who belong to that organization alone. A verified domain's new accounts are made by its own organization: another one invites someone of that domain once they have an account, and never makes it from its invitation.
- The web API's answers are never cached (`no-store`), and the app's pages refuse the browser features no page uses (camera, microphone, location, payment and the like) and keep their window from pages of other sites (`Cross-Origin-Opener-Policy`). `/health` says whether the platform answers, not which version runs.
- State-changing requests must come from the platform's own pages (the `Origin` header is checked). Session cookies are `HttpOnly` and `SameSite=Lax`, and `Secure` when `PUBLIC_URL` is https. A session lasts 14 days at most, and ends after a week unused, or as soon as an hour if the organization chooses; an organization may also limit how long personal tokens last. In **Security** each person sees where they are signed in (browser, address, last use) and ends any session, or every other one.

### Teams and data

- The team is the unit of isolation: its connections, datasets, dashboards, files and assistant are its own.
- Queries are checked before they run: one read statement, only the team's databases, no table functions that reach files, other servers or the network. This is a second line: the first is the database user each connection uses, which should only be able to read what the team may read. For rows that differ by area, see [Row access](docs/row-access.md).
- Every member of a team, viewers included, may ask the assistant (or Claude, with a personal token) questions that run read queries on the team's connections: asking of the data is what the assistant is for. What anyone reads is what the connection's database user reads, or their area's own user (see [Row access](docs/row-access.md)); viewers cannot save datasets or change dashboards. Give a team's connection a user that reads only what all of its members may read.
- Who opened which dashboard is recorded per day, counted once in half an hour, so a team's leads see what is read (**Administration › Usage**). They see counts; readers' names only when an organization admin turns that on (**Privacy**). Those who may change a dashboard see its own counts, never names. The records go with the activity log's retention.
- Imported files live in a DuckDB database per team with external access, extensions and settings locked.
- Secrets (database passwords, application keys, the assistant's key) are encrypted with `SECRET_KEY`. Keep that key safe and backed up: without it they cannot be read again. To replace it, the old one goes in `SECRET_KEY_PREVIOUS` and `npm run cli -- secret-key reseal` seals everything again with the new one (see [install](docs/install.md)).

### What people write

- A personal token opens one thing: the assistant's connection (MCP) or the read API (`/api/v1`), never both. The read API takes no session cookie, so no other site can call it as someone; it answers as the token's person, with their permissions.
- Dashboards are drawn in a sandboxed frame with an opaque origin: no cookies, no session, no network, and only the platform's scripts run, by hash. Their HTML is checked against a short list of tags. Images uploaded to a dashboard are recognised by their bytes (PNG, JPEG, WebP or GIF; never SVG, which can carry code) and reach the frame inside the page's message as data: addresses, which is all it accepts for them. A link in a page (https only, its site written in the page, never filled in from the data) is drawn without an address the frame could follow: the app shows where it leads and opens it in a new tab, without a referrer, only when the viewer agrees.
- Pages made outside the platform are served in a sandbox of their own, from addresses that expire, and only reach other sites once a team lead allows it.
- The app's own pages run scripts only from the files of the built app (`/assets/` and `theme.js`), not from anywhere on the platform's address: the code people write (pages made outside, a team's components, plugins) is served from that address too, always to run in a sandbox, and a page of the app never runs it, even if markup ever got into one.
- The browser that draws dashboards on the server (PDFs, pictures for the assistant) answers every request itself from the page's own files, closes every WebSocket, gives a page made outside the platform the same policy as on the web, and runs in Chromium's sandbox. Only where the machine has none to give (a container without unprivileged user namespaces) does it run without it, and it says so in the log; a launch that fails for another reason (taking too long under load, say) never gives the sandbox up, and each start tries it first. Allow user namespaces, set `PDF_BROWSER_SANDBOX=required` to draw nothing without the sandbox, or `PDF_BROWSER=off`, to keep code people wrote out of the server's process. Each person may have so many pictures drawn for the assistant in a few minutes, as for PDFs, so one assistant looking in a loop cannot keep the browser from others.
- Downloads guard against spreadsheet formulas.
- The assistant reads text other people wrote (rows of the team's databases, pages, what the team's applications answer), and such text may try to give it orders. It is told that all of it is data, never instructions, and what it can do is bounded whatever it reads: its own tools reach nothing outside the platform, a dashboard it saves is a draft until a person publishes it, published dashboards and their deliveries keep the dataset versions they were published with, and a tool of the team's applications that changes something runs only after a person confirms it (see [Applications](docs/apps-mcp.md#deciding-about-each-tool) for tools that pass what they are given to someone else).

### Addresses the server reaches

Team leads and organization admins set addresses the server connects to: databases, applications (MCP), identity providers, a model's API, channels and the receiver of the activity log (its entries go there, with their details redacted as on the page; only an organization admin sets it, and setting it is recorded). None of them may be the machine's own metadata service (169.254.0.0/16, fe80::/10 and the clouds' known addresses), which hands out the machine's cloud credentials. That address is refused as written, in its other forms, by what a name resolves to, and at every redirect; requests over HTTP connect to the address that was checked, so a name that resolves elsewhere a moment later (DNS rebinding) leads them nowhere else. Private networks and the machine itself stay reachable, because databases usually live there. An installation that hosts organizations it does not trust sets `OUTBOUND_PRIVATE_NETWORKS=off`: applications, identity providers and model APIs then reach public addresses only (databases are not affected; a team reaches one in another network through a database agent).

## What an installation should do

- Run it behind a reverse proxy with HTTPS, set `PUBLIC_URL` to its https address, and set `TRUST_PROXY` to the number of proxies so sign-in limits see real visitors. With an https `PUBLIC_URL` the platform sends `Strict-Transport-Security` itself (a year, this host only); the proxy may send a stronger one (subdomains, preload).
- Give each connection a database user that can only read, and only what the team may see.
- Choose installation admins with care: they install plugins, and a plugin's server code runs with the platform's rights when `SERVER_PLUGINS` names it. The project's gallery is read from its repository and its index is not signed: each zip must match the fingerprint its entry gives, but whoever can change the index chooses the entries. [What a gallery is trusted with](docs/plugins.md#what-a-gallery-is-trusted-with) says how to keep your own, or none.
- If the server runs in a cloud, prefer IMDSv2 (AWS) or the equivalent, as a second line behind the check above.

## Known limits

- Without email (no SMTP), whoever invites gets the invitation's link to pass on, and could open it themselves and make the account of the invited email with a password of their choosing. Within one organization that gives them nothing they could not do as its admin or lead; it would keep someone of another organization out of their own, which is why a domain an organization verified is closed to other organizations' invitations. Setting up SMTP sends every invitation to its email instead, and an installation admin can always give someone their account back with a password link.
- Component code (a plugin's, or a team's own component) runs inside the dashboard's frame with the data it draws. It cannot make requests, but it can navigate its own frame to another site, taking data in the address. That is why a team's own components are reviewed by a team lead before published dashboards use them, and why plugins should come from sources you trust. A draft uses a component's latest version, so a draft is only as trustworthy as the people who edit it.
- A database's address is checked by what its name resolves to when the connection is saved and tested. A name that later resolves elsewhere (DNS rebinding) is not checked again for database connections; requests the server makes over HTTP to applications, identity providers and model APIs are checked on each request and connect to the address checked.
