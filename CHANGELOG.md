# Changelog

Statzy's versions, newest first. Changes not released yet wait in [changes/](changes/README.md), one file each, besides the Unreleased section below. [docs/features.md](docs/features.md) describes what each part does; [docs/requirements.md](docs/requirements.md) lists every requirement and its status.

## Unreleased

## 0.3.0 — 2026-12-10

### Upgrade notes
- `secret-key reseal` now also seals again the addresses of teams' channels (Slack, Teams, webhooks) and the organization's activity-log receiver. Before, they kept the old key and stopped working once `SECRET_KEY_PREVIOUS` was removed: if you replaced the key on an earlier version and still have the old one, put it back in `SECRET_KEY_PREVIOUS` and run `secret-key reseal` again; without it, set those channels and the receiver up again.
- A dashboard can be put on a wall screen from **More › Present on a screen**, or with `?present=1` in its address or a share link's: only the page, its title, the time and how fresh its data is, the screen kept awake, the data read again every few minutes and its tabs or several dashboards taking turns. A dashboard filter named `present`, `refresh`, `rotate` or `every` must be renamed: the address uses those names now.

### Languages
- Portuguese (Brazil) and French join English and Spanish: the interface, the words of every component in a dashboard, the emails, the server's own pages (stop receiving a delivery), the sample data and the plugins that ship with the platform.
- Each person's language is kept with their account: every browser they sign in from follows it, and so do the emails they get (password links, invitations to an existing account, comments, scheduled deliveries and alerts, two-step warnings), with dates in the team's region unless they read another language. People who have not chosen one get the installation's, as before.

### Security
- A plugin's server module must be in a folder of its own (`server/index.js`), as the guide asked: the platform never sends that folder to browsers, while files beside the manifest, which a module there would import, were sent to anyone who asked.
- The check of the parsed query also refuses `SHOW TABLES` or `SHOW DICTIONARIES` from another database. Run against a ClickHouse 26.9 replica, `test/clickhouse-explain.test.ts` found every way out refused by that check alone, except the SHOW forms ClickHouse prints exactly as `SHOW TABLES` (`SETTINGS`, `DATABASES`, `CLUSTERS`, `MERGES`) and `SHOW COLUMNS` and `INDEXES`, which print no name: the test checks that the text checks refuse those.
- The app's own pages run scripts only from the built app's files (`/assets/` and `theme.js`), where their policy allowed any script of the platform's address. Code people write is served from that address too (pages made outside the platform, a team's components, plugins), to run in a sandbox: had markup ever got into a page of the app, it could have loaded one of those as a script.
- The check of the query ClickHouse parsed, the second line behind the text checks, now holds SHOW, EXISTS and DESCRIBE to what those let through: SHOW PROCESSLIST (other people's queries), SHOW SETTINGS, SHOW FUNCTIONS and the like are refused by it too, also inside EXPLAIN, and SHOW CREATE and EXISTS must name a database of the team. `test/clickhouse-explain.test.ts` gives it some fifty ways out against a real server's EXPLAIN AST, and is safe to run against a production replica.
- A SAML answer, which anyone can post before signing in, is read no deeper than 300 nested elements, and so is a provider's metadata. The parser's cost grew with the square of the depth: a post of nothing but opening tags held the server for seconds (about 15 for a megabyte), and a deep one overflowed the stack. An answer nested deeper names no provider. A dashboard's page is read the same way: one nested deeper is refused at once with the validator's own message, where reading it whole took close to a second each time.
- **Sessions and tokens** in an organization's **Security**: how long a session of its people may go unused (an hour, 8 hours, a day, 3 days or a week, the default), and how long their personal tokens may last (30 days, 90 days, a year, or no limit, the default). Someone in several organizations gets the strictest. A token limit shortens the tokens that last longer, and **Connect Claude** offers only lengths within it.
- An email domain an organization verified is its own for new accounts: another organization can invite someone of that domain once they have an account, but its invitation never makes the account. Without email the inviter holds the link, and could otherwise make someone else's account first, with a password of their choosing, and keep them out of their own organization.
- With an https `PUBLIC_URL`, every answer asks browsers to keep to https (`Strict-Transport-Security`, a year). The web API's answers are never cached unless they say so; the app's pages, the dashboard frame and pages made outside the platform refuse the camera, the microphone, location, payment and other features no page uses, and the app's window is kept from pages of other sites. `/health` no longer says which version runs.
- `SECRET_KEY` can be replaced: with the old key in `SECRET_KEY_PREVIOUS` the platform still opens what it sealed, and `npm run cli -- secret-key reseal` seals every kept secret again with the new one, then says the old one can go.
- Personal tokens (for Claude) can expire: **Connect Claude** makes one for 90 days unless you choose 30 days, a year or no end, and the list says when each one ends. An expired token stops working at once. Tokens made before, and those made through the API without a choice, last until revoked.
- **Open sessions** in **Security**: where you are signed in (browser and system, address, start and last use), with a button to sign out of one, or of every other one. A session now also ends after a week unused, besides its fourteen days.
- Invitations go out as the platform's email with the inviter's name in them: one person makes or renews at most 50 in an hour.
- Sign-ins are in the activity log of each organization the person belongs to, with how (password, two-step code, single sign-on, SAML, invitation) and from which address, and so are wrong passwords and wrong two-step codes. When someone's wrong codes reach the brake, they get an email saying that whoever typed them has their password (once a day at most). The activity log also names actions it showed by their raw name before (two-step sign-in, retention, templates, investigations, email domains…).
- Recovery codes of two-step sign-in are kept as an HMAC with a key derived from `SECRET_KEY`, not a plain SHA-256: a copy of the database alone no longer gives them back. Codes made before keep working until used or replaced.
- Wrong codes of two-step sign-in count per person, whatever sign-in or session they come from: ten in fifteen minutes and thirty a day. Before, every right password opened a new sign-in halfway with five more tries, and turning two-step sign-in off, or making new recovery codes, took any number, so whoever had the password or a session could guess the code.
- An organization acts only on the people who are its own. Its directory (SCIM) no longer changes the email or name of someone who has since joined another organization (a password reset to the new address handed over their account there), and deactivating them takes them out of its own teams only. *Only single sign-on* and a directory's deactivation refuse a password only to people who belong to that organization alone, not to everyone of its domains. Only an installation admin takes two-step sign-in off someone who also belongs to another organization.
- The read-only checks of queries close ways out of a team's databases where the connection's user can read more: in MySQL and MariaDB, a table after an index hint (`USE INDEX FOR ORDER BY (…)`) or `FOR SYSTEM_TIME`, and `TABLE other.t` in a subquery, a `UNION` or after `IN`; in PostgreSQL, functions called through their schema (`pg_catalog.query_to_xml(…)`), functions that run SQL written in a string (`ts_stat`, `ts_rewrite`) or read other schemas' code and other sessions, and `TABLE other.t`; in Snowflake, `TABLE('db.schema.t')`, `TABLE($variable)` and `IDENTIFIER(…)`; in BigQuery, `TABLE` and `MODEL` passed to a function; in SQL Server, `OBJECT_DEFINITION`.
- A share link's requests that query the team's databases (its data, downloads and detail lists) are braked per link and visitor: 600 in ten minutes, far more than reading it takes, far fewer than a script trying filter after filter past the cache. A database agent's answers open up to 64 MB (256 before), off the main thread.
- The browser that draws dashboards on the server (PDFs, pictures for the assistant) runs in Chromium's sandbox where the machine allows it (otherwise it says so in the log), closes every WebSocket a page opens, which reached any site before, and serves a page made outside the platform with the policy the web gives it.
- Requests over HTTP to addresses people set (applications, identity providers, model APIs) connect to the address that was checked, so a name that resolves to the machine's metadata service a moment later (DNS rebinding) reaches nothing. Azure's WireServer (168.63.129.16), Oracle's 192.0.0.192 and Google's IPv6 metadata address join the reserved ones. `OUTBOUND_PRIVATE_NETWORKS=off` closes this machine and private networks to those requests, for an installation that hosts organizations it does not trust.
- An organization's email domains are verified, with a TXT record at the domain's DNS provider (or by an installation admin), and single sign-on names only verified domains: an organization could name another's domain, send its people to its own provider, create their accounts first and keep the owner from setting up single sign-on. Domains single sign-on already named stay verified.
- Turning an organization's channels off stops every post to Slack, Teams and webhooks, deliveries and alerts set up before included: until now it only stopped new channels and new links. A delivery that had only channels says why it did not go out.
- MySQL and MariaDB queries are read as those servers read them, so three ways to reach a database outside the team's are closed: a parenthesised list of tables (`FROM (a, b)`), ODBC escapes (`{ OJ … }`, now refused), and names MySQL cuts differently, such as `1AS`, `1WHERE`, a no-break space inside a name, or `db.1e5`.
- An uploaded page's head, title and manifest are found in one pass over its HTML. A file of unclosed tags (`<head <head …`) could hold the whole server for seconds per hundred kilobytes, on every request for that file; 5 MB now takes about 30 ms.

### Creation wizard
- A report that is a web page can be attached as an HTML file (an email saved from the mail program, another tool's export), next to Excel, CSV, PDF and images. The assistant reads its text: headings, lists and tables of data as rows, while the tables that only lay an email out give way to what they hold. Nothing of the page is run, drawn or fetched: scripts, styles and what the page marks as hidden are left out, a chart or a picture leaves a note in its place, and a table is read up to its first 300 rows. A page with no text of its own (its code draws it when it opens, or it is all pictures) is refused with what to attach instead: its PDF or a screenshot.

### For people new to Statzy
- The README says what Statzy is, shows it (screenshots in light and dark), and gets it running in a few minutes with Docker and the sample data. What it said before moved to [docs/features.md](docs/features.md), [docs/install.md](docs/install.md), [docs/connections.md](docs/connections.md) and [docs/development.md](docs/development.md), unchanged.
- **Connect Claude** names the platform `statzy` in Claude Code and Claude Desktop, instead of `dashboards`. A connection added with the old name keeps working.

### Layout
- Opening a dashboard folds the menu, so the dashboard has the width. The button in the top bar (or Ctrl+B) shows it there; opening another dashboard folds it again, and the other pages keep the menu as it was left.
- Statzy's mark and name head the menu, at the height of the top bar, with the button that hides the menu. With the menu hidden, the mark is in the top bar, before the button that shows it. Both lead to **Dashboards**.
- A field in focus has a crisp edge in the accent, two pixels, drawn inside: the soft halo around it read as a second border. The search (Ctrl+K), the question box on **Dashboards** and the composer in **Analysis** no longer draw a ring of their own inside a box that already shows the focus.
- A list beside its label is as wide as its longest choice, and no longer runs past its label onto what follows.
- **Settings** read as settings, not as a guide: each section is a title, one line and its settings in rows (name on the left, control on the right), with what takes longer to say behind an ⓘ. A team's people are searched, filtered by role and area, and changed together (a role, an area, leaving the team); several are invited at once by pasting their addresses, and an area takes several at once from a list to tick.
- Settings take the width they need: a form stays as wide as a name and its control read together, and a list (people, areas, datasets, agents, the activity log, plugins, design systems) takes the window's width, up to 1600 px, as a table with its columns side by side. Where its columns do not fit, each row stacks, its name first and the rest under it with their headings. Connections and applications sit side by side as cards on a wide screen.
- **Dashboards** opens on the list: on a laptop it starts above the fold. The getting-started steps lead only while the team has no dashboard; after that what is left is one line (the assistant's key, say), and either can be hidden. The dashboards opened lately are in the menu, no longer repeated above the list. The tabs say whose (All, Mine, Shared with me, and Templates apart, each shown when it has any), and a filter beside them says in what state (published, with a draft, archived): my drafts, or the team's archive, are two clicks. A state shows by the name only where it asks for something (a draft, changes not published, archived); the list goes beside the menu, as wide as settings. The column of who made a dashboard is **Author** in Spanish, Portuguese and French, apart from the team's role of lead.
- Every page starts beside the menu, as settings and the library do, instead of a column centred in a wide window, and pages of lists (**Dashboards**, **Data**, **Files**) take the whole width of the window, with no cap that left a third of a 2560 px screen empty; only **Analysis**, a conversation, keeps its column in the middle. **Data** shows its datasets and connections as tables as wide as the page (name, connection, filters, what each is built on), and **Files** takes the same width. A section's button goes under its title only when the title would be too narrow to read.
- A dashboard takes the whole width of the window; **Look › Width › Fixed** keeps it to 1440 px, centred, as before. Its title is said once: the bar adds it only when the heading has scrolled under it. The description is one line, with **More** when there is more. The filters stay under the bar while the page scrolls, so what it shows is never out of sight; on a phone they fold behind one line that says what they are set to, and the figures go two to a row, each value sized to its card. The outline in the studio names each block as the page does (the chart's title, or its figures), not by its id.
- Editing on a laptop draws the page as people read it: the studio's properties open when a block is picked (or **Look**, now a button in the bar while editing), not as an empty column on entering, and below 1480 px the outline folds above the canvas. At 1280 px the canvas goes from 617 px to the page's own width. **Share** opens wider (560 px), so the people and their access fit, with a jump to each of its sections at the top.

### Filters
- A list filter with more than eight choices is a button that says what is chosen ("All", the one choice, "3 chosen") and opens a panel to find and check them: a real report's 19 queues took five rows of chips.
- A list filter can open with some choices picked (`default`), as a report that is almost always read for one instance or one role. **All** is still one click away and stays in the address; deliveries, PDFs and share links without a choice use the default.

### Click to filter
- A click on a name, a row or a bar can set the page's filters and open a tab, for a view of one person, client or day next to the overview, as a report rebuilt from another tool did with a person's file and their day. In HTML, `data-filter-NAME="{{r.column}}"` and `data-open-tab="TAB"`; in `pt-table` and `pt-bar-chart`, `click-filters="person:ext"` and `click-tab`. A list filter gets that one choice, a search that text, a date range that day. The page asks only right after the person clicked, and only for filters and tabs it has.

### Changing data
- A dashboard can let people change a table of the team's imported files from the page, such as each person's schedule, which a real report kept in a separate spreadsheet. The page declares it in `edits` (the table, the columns that name a row, the columns that change) and a `pt-table` with `edit="…"` turns those cells into fields: Enter saves, Escape leaves it as it was. A row that does not exist yet is added. Each value is checked against its column's type ("eight" is not a number of hours, 8.5 is not a whole number) before anything is written; viewers and share links cannot change data; the page's data is read again at once; and every change is in the activity log, with what changed.
- A file with only its column names imports as an empty table (every column text), to fill in from a page.

### Components
- `pt-table`'s split takes a colour of the page for each part when the parts mean something (`split-colors="s6,s1,neutral"`: the palette, neutral, accent, good, bad or warn) and its place among the columns (`split-after`). A row of `total-row` whose first cell is empty is named like a computed total (`totals-label`, or Total (n rows)).
- Durations: the `hms` format writes seconds as hours, minutes and seconds (5025 → 01:23:45; hours go past 24), in tables, figures and chart axes. A dataset keeps the seconds as a number, and the page still sorts, adds up and draws them; the assistant's guide says so.
- `pt-table` draws two or more columns as one bar of 100 % in a column of its own (`split`, with `split-labels`, `split-header` and `split-scale`): each part its share of the row's sum, named once in a legend over the table, with its share (and its count, when the parts are counts) in its tooltip and for screen readers. Parts in an order, like bands of time, can be shades of one colour (`split-scale="bad"`).
- `pt-leaderboard` shows more figures of each row under its bar (`fields`, with `headers` and `formats`), takes words beside the name from several columns (`subtitle="site, shift"`) and opens a detail list from a name, on a podium too (`drill`, `drill-row`).
- A change of a rate can be written in percentage points (`change="points"`: from 30 % to 33 % is ▲ 3.0 pts, not ▲ 10 %) in `pt-kpi`, `pt-table`, `pt-sparkline`, `pt-leaderboard`, `pt-dumbbell` and `pt-metric-list`. Only for formats `pct` and `ratio`; whether it is coloured still depends on a change of 5 % of the rate before.
- Saving or checking a dashboard warns when cards sit in the same block as a pace, A/B test, list of changes, breakdown or ranking, or in the block beside it reading the same data source (cards of another source there, such as head counts beside a top five, are left alone), and when a table lists the same data source as a breakdown, ranking or list of changes: those components write their own figures, and the assistant tended to add them again as cards, once with a projection worked out another way that disagreed. The warning names the cards and asks to keep only what says something new. Tried again with the assistant on real data: the same request that gave eight repeated cards gave none, and the two tables it kept add columns the components do not show.
- Tried with the assistant on real data (four dashboards asked in plain words, about 2.7 US$ with Claude Sonnet 5.5): it picked the pace, ranking with places moved, A/B test, changes either side of zero and parts of a whole on its own, and two needs came out of it. Pace toward a target takes `days` (`weekdays` or `mon-sat`) and `holidays`: the projection grows only on the days that count, what it needs is said per working day, and the chart stays on every day, flat at weekends. Line charts take `forecast-by="weekday"` for daily data with a weekly rhythm, where a straight line would miss that weekends fall. The dashboard guide asks the assistant not to repeat in cards or tables the figures those components already write (it did, with a projection worked out another way that disagreed), to set their attributes instead, and to use them rather than writing their figures by hand.
- A month of events (`pt-month`): a calendar of the month with each day's events in the tone of their status (three at most, then how many more; a dot per event in a narrow block), arrows to the months around it as far as the events go, the week starting on the day the page's language starts it, and the day picked listed in full under the grid; arrow keys move day by day and week by week. Histograms take `marks` (median, mean, p90…) and `limit`: lines at exact values (on a hidden axis in the values themselves, since ECharts puts a line on an axis of ranges at the middle of the nearest one), the ranges past the limit in the signal colour and their share said above the chart. Rankings take `shape="podium"`. Timelines take `progress` and `today` (a date, one from a filter, or `now`): each bar filled as far as done, a line at today, and items past their end and not done outlined and named under the chart. Line charts take `scenarios` ("Low:1%, Base:3%, High:6%"), each carried on from the last value, and with `target` a sentence on when each gets there.
- An A/B test (`pt-abtest`): each variant's rate and its change on the control, with its 90, 95 or 99 % interval drawn around a middle line and a sentence per variant with its sign: better, worse or no clear difference yet, and its p value. It takes counts (visitors and conversions, rows of a variant adding up, so data by day works) or means with their standard deviation (revenue per visitor, order value); `better="down"` for rates that should fall, and `show="difference"` for points instead of a lift. The interval and the p value come from the same spread, so they never disagree; with fewer than 10 conversions (or 30 rows for means) a note says the intervals are only a rough guide.
- A list of metrics (`pt-metric-list`): from data in long form (metric, day, value), one line per metric with a small line of its trend, its value and its change since its first point or against a previous period's column, each with its own format and whether a rise is good. Changes either side of zero (`pt-diverging`): one bar per item from a middle line, from the largest gain to the largest drop, with the net change and a sentence naming both. Line charts take `forecast`: one line carried on by a straight line through its points, dashed, with the band where 8 values in 10 would fall, on dates a month or the last gap apart; the tooltip gives the forecast with its range and a note under the chart says how it was made.
- Pace toward a target (`pt-pace`): the running total of a month (or quarter, year, or a range of days), where it ends at the pace of the days gone, an even pace and the target, with a sentence on when it gets there or how short it falls and what it needs a day; with `better="down"`, a budget to stay under. A board by stage (`pt-board`): items in columns by stage with each column's count and total, and cards that show who has the item, its status and the days it has waited, marked past `stuck`. Bar and line charts draw a dashed line across at a goal or a limit (`target`, `target-label`), and their value axis reaches it; line charts draw some columns dashed (`dashed`), one line against what it is compared with in the accent and the other in grey; scatter charts draw lines across at a value, the median or the mean (`x-line`, `y-line`); progress toward goals can be rings (`shape="ring"`).
- Four more for what happens over time and how values spread: an event list, newest first and grouped by day, with who, an amount and its status as a tag in the tone the page gives it (`pt-feed`); a status per item and day, its status now and a strip of the last days where trouble stands taller, with the share of good days (`pt-status`); a cohort table, each cell shaded by the share of its cohort still there, with an average weighted by each cohort's size (`pt-cohort`); and the spread of each group as a box plot, with the values far from the rest as dots and a line on how to read it (`pt-boxplot`).
- Four more components in the core plugin, drawn as lists and rows that read at any width, on a phone too: a ranking with a bar against the first of the list, each row's change or the places it moved since a previous period, and the rest of the list one click away (`pt-leaderboard`); parts of a whole as one split bar, a ring or a grid of a hundred squares, with each part's value and share (`pt-breakdown`); two values per row on one scale, before and after, with the rows that got worse in grey (`pt-dumbbell`); and a bridge between two totals, each step starting where the one before ended (`pt-waterfall`).
- `pt-timeline` takes `statuses`, the statuses in the order of their colours: each keeps its colour whatever else the data has, so one person's day and another's read alike (In a call always the same green). Statuses left out go together.
- A component's text attributes take up to 4,000 characters (500 before), so the headers and formats of a wide table fit: a real report's table of 24 columns did not.
- On touch screens, a key figure's change says the earlier value once ("Before: $75,154") instead of repeating "vs previous period".
- The core components describe their shared attributes the same way to the assistant: a title is always "Title above the chart" (or the table, the list…), a data source says what one row of it is in the same words, and a long table's height limit reads the same for tables, pivot tables and cohorts.

### Speed
- A ClickHouse far from the platform (behind a VPN, in another region) answers sooner. Its answers travel compressed when the connection's credential accepts the setting (any profile but `readonly = 1`): a long result, or the check of a long query, took most of its time on the way.
- The check of each query as ClickHouse parsed it is asked once per query instead of on every run. Another period, another number or another choice in a list filter reuses the answer for a day, because ClickHouse wraps those values in a conversion that is never read as a name; a text parameter can name a database, so each of its values is still checked, and a refused query is checked every time. Opening a dashboard again, or moving its dates, saves one round trip per source.
- A connection's limits can be changed after it is added (**Change limits** in **Administration › Team › Connections**, or `connection limits` on the command line), and one more is there: how many of its queries run at once (4 unless set, up to 32). A page with many sources on a distant database loads sooner with more: a report of 11 sources waited in turns of 4.

### Fixes
- Five messages a person can meet had no translation (a picture that is gone, a dashboard changed since it was opened, the team's month spent when reading a style from a picture, a share link that cannot load, an address on a private network): they now read in Spanish, Portuguese and French, and a test checks that every error the server gives a person has its translation.
- Searching people in a team, people to mention in a comment and the block library leaves accents aside, as the library and the menus already did: "jose" finds "José".
- The assistant's steps name every tool in the person's language; four of them (searching guides, reading another team's template, saving and reading a page made outside) showed their English name. A test keeps the list whole.
- Authenticator apps show "Statzy" beside the code of new two-step sign-ins, not the product's earlier name. Codes set up before keep working.
- A scheduled extract that runs past its 15 minutes is stopped, its query cancelled and nothing written. Before, the scheduler only stopped waiting for it: it went on writing while the next run started. **Run now** has the same limit.
- Testing a saved connection is recorded in the activity log, as checking a new address already was: both can use the stored password. The log names both actions in every language.
- A request to build or change a dashboard has a budget of its own, as questions do: at most 5 US$ and 20 minutes, besides its 30 steps. Past three quarters of it the assistant is told to finish the change it is making, and at the limit it stops and says so. Before, only the team's monthly budget bounded one request. Asking the model again after a dropped connection no longer uses up a step.
- A model behind an OpenAI-compatible API needs its prices when it is saved (0 for one that costs nothing, such as a model on your own server). Without them every call was counted at a fixed guess, so a team's budget in dollars could be far off either way. Such a provider's errors no longer switch off, for every organization of the server, the trimming of long conversations Claude's API does.
- Claude Sonnet 5.5 hands a request it declines to another model, as Claude Opus 5.5 already did, instead of ending the answer.
- The browser that prints PDFs and pictures for the assistant gives up a page stuck in its own code without losing the page drawn beside it: only that page is closed, and the whole browser only when the page does not close. Who waits for a place waits at most 30 seconds, 20 at most at a time, and is then told the server is busy instead of hanging. Scheduled deliveries never take both places, so the PDF button and the assistant always have one. The browser is started afresh every 200 pages or every hour, and `/metrics` counts the drawings by outcome and time.
- A settings page whose data could not be read again after a change (a network blip, a server restart) keeps what it shows, a form being filled in included, with a note above and **Try again**. Before, the whole page, forms and all, was replaced by one line of error with no way back but reloading the browser. A page that could not be read at all says so with the same button.
- Cancelling a query on MySQL or MariaDB (closing the page, a time limit) stops it at once even when every connection is busy, which is when people give up on a slow page. The stop waited for a free connection of the same pool, so the query ran until its own time limit. A stop that arrives late no longer reaches the next query of the same connection.
- A slow query of a dashboard ran a second time when the person who opened it first left while others were still waiting for it: whoever came next found neither the rows nor the running query. The query now stays shared until its rows are kept, and a viewer who has already left starts nothing.
- The results a server keeps in memory are bounded by their size (about 256 MB together) as well as their number. One dashboard result may take 20 MB, so 300 of them could hold gigabytes; the least recently used go first, and one larger than the whole budget is served without being kept.
- A filter can no longer be named like one of the page’s own address options (`version`, `tab`, `fresh`, `format`, `key`, `chat`, `comments`, `title`, `filters`, `theme`, `lang`). Such a filter was accepted and drawn, but its value never reached the data, so the figures ignored it while the page showed it as chosen. Saving a dashboard that has one asks for another name; its saved versions keep opening. The assistant’s guide lists the names.
- **Docker Compose** passes every setting to the platform: `SECRET_KEY_PREVIOUS`, `METRICS_TOKEN`, `OUTBOUND_PRIVATE_NETWORKS`, `SERVER_PLUGINS`, `PLUGIN_GALLERY`, `PDF_BROWSER` and `SQLITE_DIR` never reached it from `deploy/.env`, so replacing `SECRET_KEY` as the guide says started the server without the old key, and `/metrics` could not be turned on. `deploy/.env.example` names them all, a test keeps the two in step, and the app gets 25 seconds to drain its requests before Docker stops it (10 cut it short). An empty `SERVER_PLUGINS` now means unset, as for the other settings; `none` turns them off.
- **Style from a picture** works with the Claude models the platform offers. It forced the model to answer with its tool, which current Claude models refuse, so every picture failed with a message that blamed the picture. The model is now asked in words, with room for its thinking, and asked once more if it answers without the tool. When the model’s API refuses the request, the message says so and points to the organization’s settings.
- With the same page open in two tabs (a team's settings, two dashboards, the analysis page), clicking a field's name focuses that tab's field, and screen readers read that tab's hints and titles, instead of the hidden tab's copy. Moving between a dashboard's inspector tabs with the arrow keys stays in the tab in front, and an email's link to a comment brings that comment into view in the right tab.
- The library, a dashboard and the sign-in page load less: the team's settings, the security page and the assistant's chat come in their own files when they are opened (about 150 KB less for the library, 68 KB less to read a dashboard).
- A dashboard made (by the assistant, from a template or uploaded), duplicated, moved, archived, restored, published or deleted shows so at once in the menu, the search (Ctrl+K), Recent and the library, in every tab of the app, without opening them again; a star given on a dashboard's page shows in the library too. Turning the assistant on or changing its models reaches every page the same way. Opening the library asks the server for each list once instead of twice.
- The arrow keys move through every menu again: the team switch, New, the person menu, a dashboard's More and the guide's sections. Only menus that named their role answered them, and Tab closes a menu, so the keyboard reached just the first item.
- `restore` works on PostgreSQL: it always stopped with "upgraded by a newer version" before running `pg_restore`. With `--force`, what the database held is kept aside in a schema of its own first, so a backup made before an upgrade comes back whole instead of mixed with the newer tables.
- Dashboards open on an installation reached over plain http (an address on the company's network): the page that shows who else has a draft open asked the browser for an id only https pages get, and every dashboard failed there.
- `secret-key reseal` now also seals again the addresses of teams' channels (Slack, Teams, webhooks) and the organization's activity-log receiver. Before, they kept the old key and stopped working once `SECRET_KEY_PREVIOUS` was removed: if you replaced the key on an earlier version and still have the old one, put it back in `SECRET_KEY_PREVIOUS` and run `secret-key reseal` again; without it, set those channels and the receiver up again.
- Two server processes starting at the same time on a new PostgreSQL database no longer collide while creating the table of applied migrations. The server's tests can run on a PostgreSQL server (PLATFORM_TEST_DATABASE), and the connector tests ran against MySQL 8.4 and MariaDB 11.
- An unexpected error of the server shows a short reference, also written next to the error in the server's log, so a person can quote it and whoever runs the platform can find what happened. Some failures before showed "Internal Server Error" as plain text instead of the app's message.
- A tab with a form not saved (a new connection, an application, an extract, single sign-on, a guide, a dataset's query) is kept like a tab at work: closing it asks first, a link followed from it opens beside it, and it is never the tab closed to make room for a new one. Closing or reloading the browser window asks too while there are changes.
- A team's administration acts on that team even when another one is open. Archiving from its Usage tab used to archive in the open team: a dashboard of the same name there, or nothing, reported as not archived. It now archives in the team on screen, as its lead would, and the selection is cleared when the period or filter changes. Connect my account on an application, and the preview of a component under review, worked only in the open team. Elsewhere they now say to switch to the team first.

### Administration
- The activity log narrows to a kind of action, a person and days, and downloads as CSV with the same filters. An organization admin can send it, as it grows, to an address of the organization's own: signed JSON lines, in order, losing nothing while the receiver is down; what it has not taken stays past the retention until it does.
- A team's leads see who reads what: in **Administration › Usage**, each dashboard's opens and readers over the last 30 or 90 days, those nobody opened and old drafts (archived several at once), the datasets no dashboard reads and the members who no longer sign in. Counts only, unless an organization admin shows readers' names under **Privacy**.
- The platform's emails share one layout. Invitations, new-password links and the two-step sign-in alert now come with an HTML version that has a button and the link written out under it, besides the plain text. Comment notifications use the same layout and are sent after the comment is saved, so a slow mail server no longer holds up the answer.
- A bell in the top bar tells each person what concerns them: mentions and replies in comments, dashboards shared with them, components waiting for review, schedules of theirs that stopped or keep failing, and datasets whose data falls behind. Each leads where it happened, the unread ones are counted, and each kind can be turned off.
- A team's settings have **Scheduled**: every delivery, alert, scheduled question and extract of the team, how each last went, and a lead pauses, resumes or deletes them there. Whoever scheduled a delivery or a question gets one email when it stops by itself or fails three times in a row (the team's leads, when that person left).

### Assistant
- Asked to send a dashboard regularly or to say when something happens, the assistant proposes a scheduled delivery or a scheduled question on a card; nothing is set up until the person confirms, and then it is set up with their permissions.
- When a team has used 80 % of its monthly assistant budget, and again when it has used all of it, the organization's admins and the team's leads get an email in their language, once per level and month (and again if the limit is raised).
- The assistant works figures out across results it already read (changes, shares, rankings, joins of two sources) with SQL in a sandboxed in-memory DuckDB on the server instead of in its head; the result is new evidence it can cite and show.
- A team lead can try any model of the organization on the team's reference questions, see what it may cost first, and read how each answer did: answered, cited its evidence, no error, within budget, and how many of the reference figures it found again.
- Admins can test any model with five tiny calls (an answer, a tool call, the tool's result, a picture, instructions in the middle of a conversation) and see what passed. OpenAI-compatible providers say what kind of server they are (standard, OpenAI, Azure OpenAI, or one that takes instructions only at the start), and a model can say the most output tokens it gives.
- An organization can add models of several providers, each provider with its own key, and choose which one builds dashboards, plans them, answers analysis and scheduled questions, and reads pictures; the models it offers can be chosen per conversation from the chat box, by every team or only by some. Claude Haiku 5.5 and Claude Fable 5.2 join the Claude models offered. Existing settings become one provider and one model that does every task, so nothing changes until an admin changes it.
- The chat box shows what the open conversation has cost and how full it is, next to the team's month. Organization admins see the assistant's spending of any month by day, team, person, model and task, with how much of the input the cache served, and can download it as CSV. Each model call is recorded with its model, task, duration, why it stopped and how large its request was.
- Any conversation takes files: attach them with the clip, paste a screenshot or drop them on the box; they show in a tray while they upload and can be taken out before sending, and pictures sent show as thumbnails. The limits the server applies are the ones the web app shows.
- Answers can be copied as markdown or saved as a file, every table, chart and piece of evidence downloads as CSV, and an analysis suggests questions to ask next that go into the box with a click.
- An analysis can be branched before any of its questions, to change the question or ask the last one again, without losing the original.
- An answer that did not finish offers Continue or Try again; a message written while the assistant answers waits and goes when it ends; Escape stops an answer and the up arrow brings back the last message.
- An answer keeps running when the page reloads, the tab closes or the connection drops: the page picks it up again, a conversation opened meanwhile follows it, and Stop works on any server process. An answer nobody follows for three minutes is stopped.
- A conversation opened again shows the notices and errors of each turn where they were, what each question was about, and on hover when it was asked and which model answered; every turn is kept with how it ended and what it cost.
- The chat beside a dashboard answers questions about the data with small tables and charts drawn from what it read, without touching any dashboard; each keeps its evidence, opens larger and can be pinned to a dashboard.
- Conversations can be searched, renamed, pinned and deleted from one list, beside a dashboard, on the assistant's page and in Analysis, with older ones a page at a time; the command palette (Ctrl+K) finds them too.
- A delivery can start with a short summary of what changed, written by the assistant from its key figures in each reader's language. Every number in it must be one of the figures as written, or the summary is left out; it counts against the team's assistant budget.
- In the creation wizard, what the assistant says between its steps keeps its paragraphs apart, as in the chat, instead of running two of them into one line.

### Install
- `cli backup --out <folder>` copies an installation (its database, imported files and installed plugins) with a manifest of hashes and the fingerprint of the key it needs; `backup verify` checks a copy, and `restore --from` puts one back, refusing another key, a newer version or an installation with data unless forced (what was there is kept aside).
- The Docker image builds again (`docker compose up -d` from the source, and the CI image): its build stage ran the core plugin's build, which needs files the image leaves out. The image builds the server and the web app (`pnpm run build:app`) and takes the core plugin as committed.
- The image builds its JavaScript once on the builder's platform (for images of several architectures), carries the licence and OCI labels (source, licence, version), and serves the charting library from the build.
- Every request has an id, given back in X-Request-Id and carried by every log line of it; an unexpected error quotes it as its reference. LOG_FORMAT=json writes one JSON object per line (with a line per answered request) and LOG_LEVEL chooses how much. /health/ready also says whether background jobs are behind.
- An upgrade says in the log which changes to the platform's database it applies, and the server warns if one it applied before was edited since. Each change is now a file of its own in `src/migrations/`.

### Dashboards
- Blocks are added by hand in the studio, without the assistant: the library draws each component with sample data, and **Add to the page** puts it on the page's data or on a dataset of the team, its columns fitted to that data and its settings open beside it. A text block goes in with one click.
- Dashboards can be starred: favourites have a tab of their own in the library, and the star is beside each one and over an open dashboard. Favourites and the recently opened dashboards in the menu are kept with the account, so they follow a person to every browser.
- Date filters offer this and last week, the last 90 days, this and last quarter, last year and the last 12 months, in the page, in deliveries and in their emails. A list filter can take one choice at a time (`multiple: false`).
- A page can filter by a range of numbers (an amount, a duration): a number range filter shows a box for each end, either left empty for no limit, and passes each end to the datasets as a number, null when open. The range stays in the address, so saved views, links and deliveries made from a view keep it.
- Pages can show images: a logo, a photo, a diagram. The new `pt-image` component shows an image uploaded to the dashboard from its settings in the studio (PNG, JPEG, WebP or GIF, up to 1 MB each and 10 MB per dashboard), with a description for screen readers, a caption, a height and how it fits. Images travel with the page, so they show in share links, embeds, PDFs and deliveries, and a copy of the dashboard keeps them.
- A page may link to another site: `<a href="https://…">`, with the rest of the address filled in from the data after the site, such as a CRM record for each row. The dashboard never follows a link itself: it says where the link leads and opens it in a new tab when the viewer agrees.
- The filters on screen can be saved as a view under **Views**, beside a dashboard's filters, and one of a person's views opens the dashboard by default. Editors can share a view with everyone who sees the dashboard.
- A table's download is what the table shows: the rows its search keeps, in the order it is sorted, with its columns and their headers. The whole data source is still in the page's download menu.
- A dashboard can be put on a wall screen from **More › Present on a screen**, or with `?present=1` in its address or a share link's: only the page, its title, the time and how fresh its data is, the screen kept awake, the data read again every few minutes and its tabs or several dashboards taking turns. A dashboard filter named `present`, `refresh`, `rotate` or `every` must be renamed: the address uses those names now.
- A page can let people try a number against its real figures: a what-if parameter (a growth rate, a price, a number of agents) shown above the page as a box and, between a minimum and a maximum, a slider. The page's calculations read it as `{{filters.NAME}}`, and moving it draws the page again at once without reading the data again; it never reaches a query. Its value stays in the address, so saved views and links keep it.
- **Text** in the studio opens a box to write a block's text with the marks of a chat: headings, lists, bold and italics, tables, links, and figures of the data in braces such as `{{sales.revenue|money0}}`. It is added as the page's own elements and changed afterwards by typing over it, like any text of the page.

### Sharing
- Deliveries and alerts can be posted to Slack, Microsoft Teams or a signed webhook too, or only there: an organization admin allows channels outside the platform, and a team's leads add them in **Team › Channels**, with a test. What is posted is what the email says, with the key figures and a link, never its files.
- A site embeds a dashboard with the platform's embed script: `Statzy.embed(element, { url, jwt, filters })` puts the frame there and fits its height, tells the site when the dashboard is ready and what the viewer filters, and lets the site set filters (never one a signed view's token fixes). The code in **Share** uses it; a frame with its own few lines still works.
- Scripts, spreadsheets and automation tools can read a team's data through a small read API (`/api/v1`): a dataset's rows as JSON, CSV or a plugin's format, a dashboard's data or PDF with its filters, and a refresh, described in `/api/v1/openapi.json`. It takes a token made for it in **Connect › Scripts and spreadsheets**, which never opens the assistant's connection, and answers as its person with their permissions. See docs/api.md.
- Anyone who sees a published dashboard has it sent to themselves by email from **Download › Send it to me by email…**, on a schedule, with the dashboard's filters or a saved view's. It reads the data as them, and **Security** lists these deliveries to stop them.

### Data
- A dataset keeps what each of its columns means: in **Data**, its **Columns** take a note per column (its unit, which rows count), kept through new versions of its query. The assistant can draft them (`document_dataset`), but its notes wait as suggestions until someone uses or drops them; accepted notes reach the assistant with the dataset, so it stops guessing from column names.
- Every connection to a database (ClickHouse, PostgreSQL, MySQL, MariaDB, and those plugins add) keeps the same limits in the same way. A PostgreSQL, MySQL, MariaDB or plugin database that stops answering is now told at once for a few seconds, as ClickHouse already was, instead of making every viewer wait out the time limit. The words for a query past its time limit are the same for every database.
- Editors and team leads write and fix datasets by hand in **Data**: the query, its parameters and description, run to see the first rows or the error, with the changes and the dashboards that read it in view before saving it as a new version. A failing query can be handed to the assistant with its error.
- A dataset can say how fresh its data must be: in **Data**, its **Freshness** names the column that dates its rows and within how many hours its newest row should be. It is checked every hour; a late dataset shows **Late** on the Data page, a quiet note above the dashboards that read it, and to the assistant, before anyone trusts an old number.
- Detail lists go a hundred rows at a time, up to 5,000, and say when the data has more. A download cut at the rows a page reads says so in its file name and in the download menu.
- A data source the page read only part of (past its 5,000 rows) can be downloaded whole from the dashboard's download menu: every row, written as it arrives, up to 1,000,000 rows and the connection's own limit of rows, with a last line saying when the data had more. Each whole export is in the activity log.
- Scheduled extracts run as background jobs every server process shares: each claimed by one process, stopped at its time limit, back in the queue when its process stops, and kept 30 days, so the team's page shows how the latest runs went. Metrics gain platform_jobs_total and platform_job_lag_seconds.

### Plugins
- The core plugin's script (every dashboard component) is about half its size: 133 KB instead of 280 KB, downloaded by every frame that draws a page. Its sources are now one file per component in `web/core`, built with `pnpm run build:core`.
- A plugin's connection (SQL Server, BigQuery, Snowflake, SQLite) counts the queries it runs at once across every server process, as the built-in connections do, instead of each process on its own. Its connector is told the bytes the platform keeps of an answer (`maxBytes`): SQL Server stops keeping rows there, and BigQuery and Snowflake read no further page or partition, instead of holding every row first.
- The contract a component is written against (what render(ctx) gets) is one file, `src/shared/component-context.ts`, with every member described. A plugin in plain JavaScript can be checked against it with one JSDoc line, as the core plugin now is (`plugins/tsconfig.json`, run by `pnpm run typecheck`).

## 0.2.1 — 2026-12-07

A security fix: update if team leads or organization admins you do not fully trust can set addresses, above all on a server in a cloud.

### Security
- Addresses that team leads and organization admins set (databases, applications, identity providers, a model's API) can no longer reach the machine's own metadata service, which hands out a cloud server's credentials. Applications were not checked at all, and the other checks missed the address written as IPv6 (`[::ffff:169.254.169.254]`), as a number for database addresses (`postgres://2852039166`), or behind a name. Now each address is refused in all of its forms and by what its name resolves to, and requests over HTTP (to applications and their sign-in, identity providers and model APIs) are checked again at every redirect: an application could otherwise name such an address as its sign-in server.
- [SECURITY.md](SECURITY.md) says how to report a vulnerability, how the platform is protected, what an installation should set up, and the known limits.

## 0.2.0 — 2026-12-07

The interface, reviewed screen by screen on phones, tablets and small and large computers. Components fit the room they get and never misstate their data, charts can be read and used from the keyboard, settings say when they are saved, the first steps take one click, and a dashboard speaks the language of whoever looks at it.

### Components
- A component whose data source is not loaded says so quietly under its title, instead of failing with a JavaScript error. A column renamed or dropped since the page was saved is named in the component's place, instead of drawing an empty chart.
- The core plugin ships sample data for every example, so `plugin preview plugins/core` and `plugin check plugins/core` draw all of its components.
- Charts never misstate their data:
  - line, combined and unsorted bar charts draw dates and numbers in their order, whatever order the rows came in, and an empty value as "–" (never "null");
  - a flow chart writes the names of its outcomes inside the chart, where they used to be cut off;
  - a histogram refuses amounts in several currencies, as the other charts do, and asks for at most 60 ranges;
  - a treemap says how many groups with a total of zero or less it leaves out, and keeps parents past its limit in "Other";
  - a map with no numbers shows the empty state instead of an "Infinity" scale;
  - the funnel uses the page's accent, draws no bar below zero, works out no rate from a negative stage, and refuses several currencies.
- Sorting a table puts empty cells last in both directions, instead of ranking them as zeros.
- Tables, pivot tables and trees wider than their block scroll in their own box: the first column stays, a shade shows there are more columns, and while it overflows the box is a named region the keyboard can scroll. Trees no longer lose their right-hand columns on phones. Text columns are no longer squeezed into tall cells, and "Total (n rows)" stays on one line.
- Table headers show they sort on hover; a search or a sort is announced to screen readers; Download stays at the right of the tools. Tree folds are 24 px chevrons, and Expand all / Collapse all appear only when something folds.
- Orange is never the only cue inside dashboards: a component that fails shows a warning sign and keeps its title (so several failed blocks say which is which), key figures in a warning or bad tone carry the sign and say it to screen readers, highlighted rows get a mark at their start and a word for screen readers, and warning chips carry the sign. "Several currencies" is now a neutral notice with an information sign, not an error.
- Heat maps, calendars and maps of values that cross zero use a two-sided scale (signal colour, surface, accent, even around zero), so a loss never reads as a small gain; each number in a heat map takes the colour that reads best on its cell.
- Elsewhere in the app: failed dataset runs and the two-step sign-in warnings carry the warning sign; closing a tab no longer turns orange; areas no longer get the palette's orange or red, and their library icons are legible on their tint.
- Key figures fit their card: a long amount gets smaller (down to 22 px), then is written short ($12.3M, keeping its currency), never on two lines nor over the next card; a row of figures shares one size; the exact value stays in the title and is what screen readers hear. A figure with no rows says so under its dash. Plugins get the short form as `ctx.compact`.

- Every bar keeps a readable name: whole when it fits under its bar, cut to its band, or slanted when long names share narrow bars. Names beside horizontal bars take a third of the width (80 to 180 px) and refit when the block changes width; the amounts at the bars' ends get the room they need.
- Money axes are short ($15K), so their ticks keep even gaps; a narrow value axis has fewer ticks.
- Two to four lines are named at their ends without a legend repeating them, cut to fit; on narrow blocks the legend comes back instead.
- A calendar of a few days still reads as one (at least eight weeks, square days), with one-letter months when the days are small.
- Charts can be used without a mouse: "Show the data as a table" under bars, lines and combined charts, and the chart takes the focus and walks its points with the arrow keys, the tooltip following.
- Heat maps, calendars, scatter plots and timelines tell the frame which cell, day, point or bar is under the pointer, so it can be selected and asked about.
- A 100 % stacked chart refuses negative parts and names the column. A scatter plot draws up to 3,000 points and says how many there were. Counts in charts' descriptions agree with their number ("1 value", "3 values").
- While data loads, line and combined charts wait as lines, and maps, scatter plots, sankeys, calendars, heat maps and timelines at their own height, so blocks do not jump.
- Tables and pivots take max-height: long ones scroll inside with their header and totals in view, on screens with a mouse at least 768 px wide.
- Accordions have a chevron at the right that turns when open; a profile card's name is its heading.

### Look and feel
- Dashboards share the app's foundations: field borders that read (3:1), the app's focus colour, corners that follow the design system's radius (controls 2 px inside cards, chips 4 px, data marks 2 px), and shadows in one ink. A chart's switch is selected as the app's segmented controls are (the surface on a sunken track), no longer a black block.
- Amber in dashboards is a deliberate warning colour (a light that says "watch", a change for the worse), apart from the orange of what is bad; both always come with a sign.
- In Windows high contrast mode, focused fields and selected items keep a visible outline.
- No more half-pixel font sizes or synthesized bold.
- A theme chosen in one tab applies in the others, and a phone's browser bar takes the frame's colour.
- Dashboards shows one primary "New dashboard" while the menu is in view.
- Dialogs (rows behind a figure, a piece of evidence, an enlarged chart) are one component: the same backdrop, focus kept inside and given back, Escape and backdrop clicks, and a press that starts inside does not close them.
- Every box to write in shares one style; text hidden for screen readers is hidden one way; spacing has 2 and 6 px steps; duplicated and restated rules were merged, and the studio's block tiles no longer share a name with the command palette.

### Navigation and pages
- One name per place: the library is "Dashboards" in the menu as in its tab and heading, settings are "Settings" everywhere, and "Connect Claude" is now "Claude desktop and Claude Code", apart from data connections.
- **Data** in the menu shows everyone in the team where its numbers come from, in one place: the datasets (certified first, with their connection and filters), the connections they may query, and the imported files. Leads manage them from there in the team's settings. It replaces the separate Files item and the leads-only shortcut to the datasets.
- Team settings are grouped as Team (General: region, design system), People (Members, Areas), Data (Connections, Database agents, Datasets, Scheduled extracts), Dashboards (Plugins, Components, Pages), Assistant (Guides, Applications) and Record (Activity). Region and design no longer sit above every section; agents and extracts have sections of their own. Counts of items waiting for review stand out from totals, and both are read as words.
- The organization's settings have a section menu like the team's: Teams and admins, Assistant, Security (two-step sign-in, single sign-on, directory sync, share links), Data and privacy, Design systems, Activity, instead of one long page.
- Settings switch to one column by the width they have, not the window's, and breadcrumbs are the same everywhere: a named list, with the current page last.
- Settings opens on the current team for its leads, and the team switcher offers "Team settings" and "Invite people". Settings tabs and windows are named after the team and the section ("Sales · Members"), or the organization.
- Shortcuts show ⌘ on a Mac, and Ctrl+K, Ctrl+B and Ctrl+J work with the focus inside a dashboard too.
- After going to a page from the menu or the search, its name is announced to screen readers and the focus is on its heading. On a phone the open menu takes the focus.
- The search finds Security and, for leads, the team's settings by any of their sections' names; "Ask the data a question" asks what was typed.
- Without the assistant, "New dashboard" still offers starting from a template, and organization admins can turn the assistant on from it.
- The top bar's search shrinks with the bar, leaving room for tabs on laptops.
- Security opens in a tab of its own, instead of taking over the Dashboards tab. An address that is no page shows "This page does not exist" in its own tab, and a dashboard that is gone names its tab so.
- The organization's settings page no longer scrolls the whole window under the frame (text hidden for screen readers was placed outside the page).
- Menus opened from the top bar open above a panel that covers the page (tablets); layers follow one scale.
- The "Ask about this dashboard" bar tucks into a corner button while the dashboard scrolls down, so it covers no chart, and comes back on the way up and at the end of the page. Keyboard hints are not shown on touch screens.
- A draft identical to the published version is tagged "Same as published", not "Unpublished changes".
- A side panel that covers the dashboard (tablets) is a dialog: it takes the focus, closes with Escape and gives the focus back to the button that opened it. Docked, Escape closes it too. Its tabs move with the arrow keys.
- The assistant's button rests like the others (its icon in the accent) instead of looking pressed.
- A filter's chips are a group named by the filter, its label stays beside the first row of chips, and the period's dates no longer touch the select.
- The Share panel starts with what is used most (a link), then who sees it, emails, other teams and templates.
- A shared or embedded dashboard sits on its own ground colour, not a grey slab on white. The More menu no longer shows a lone "No area" when the team has no areas.
- The editing tips fold to one line once hidden, and the studio's outline and properties are narrower, leaving the canvas closer to the readers' width.
- The dashboard's header follows the width the page has, not the window's: narrow, its buttons keep their icons (with titles) and Publish keeps its word; narrower, the breadcrumb goes and Comments and Share move into More. On wide screens it lines up with the content.
- While a side panel is docked on a 1024–1439 px window, the menu folds, so the dashboard keeps a usable width (560 px instead of 312 at 1024). Its button still shows it.
- Dialogs (rows behind a figure, evidence, an enlarged chart) are drawn above everything, outside the page that opens them.
- The Areas tab no longer says areas cannot limit data: it points to Access by area on each connection.


### Getting started, sign-in and accounts
- "Getting started" has a "Try with sample data" button that loads the sample and opens its dashboard in one click. While the steps show, the empty library below says one quiet line instead of a second call to action.
- Suggested questions and examples no longer talk about campaigns and leads: they fit any data, the sample shop's included.
- A dashboard described on the home page opens the wizard on the data step, with the first step done. Making the plan stays a click, and says it uses the assistant.
- The wizard says why "Next" is still off (a few more words, a file, a template, an idea, or the plan), next to the button and for screen readers. On phones its steps show as numbers with the current one named, and the ways to start keep only the chosen one's explanation.
- The two modes of the assistant are called Build and Ask everywhere; the analysis page no longer says "Only reads data" twice.
- "The assistant is off" offers organization admins a button to turn it on; everyone else is told who can. Empty states share one look.
- Security has a **Password** section: change it with the current one, without signing out. Your other sessions and personal tokens end; this one stays open. Wrong current passwords count against the sign-in brake. People who sign in only with single sign-on are told their provider looks after it.
- Sign-in puts the focus on the email, ties an error to the fields it is about, and goes back to the password after a wrong one; the keys reach the form before the brand's link and the language. Single sign-on by email domain comes after the password form.
- The first run of an installation (naming the organization and its first team) uses the sign-in page's frame instead of an empty app.
- The Connect page covers Claude Desktop too, with the block to add to its settings file, and shows the instructions with a `<token>` placeholder before the token exists.
- Files: each Delete button names its table, the actions column has a name, the table keeps Delete in view on phones, choosing a file uses the app's words and language, and the sample's button says "Load again" once it is loaded.
- A guide's link to a file the guide does not have is marked, with its sign, instead of turning into plain words. The overview counts "Reference files", and its hint fits guides written in the app.
- Talking freely with the assistant shows where it belongs, under New dashboard, with a way back to the other ways to start.
- The assistant's page fills the window down to a small margin; on the analysis page, the suggestions sit just above the box to type in on tall screens.
- On phones, the library's search has a row of its own. Home names its tab after the area shown.
- Texts that sent people to "Administration" now say "Settings", as the menu does.

### Settings
- The Settings home starts with the teams you manage; the installation's organizations, people and plugins follow, and a new organization's form opens from a button.
- Settings that save as soon as they change (a member's role, a plugin's switch, how long data is kept, how long a dataset's results are kept, the design system) say "Saved" beside them for a moment. The team's region saves only when something changed and the values make sense, and only saving is announced, not every key.
- One look for taking something away in a row (delete, remove, revoke): quiet, in the signal colour, always with its icon, and named after what it removes for screen readers. A connection or agent still in use shows why it cannot be deleted instead of a greyed button; the team's only lead cannot be removed or demoted, and says so. Making a new token for an agent or the directory asks as a dangerous step, since the running one stops.
- On phones, the row actions of wide tables stay in view at the right edge.
- Long explanations at the top of a section keep their first sentence in view; the rest folds under "How it works".
- Empty sections (areas, connections, applications, extracts, components, pages waiting for review) explain themselves with a sign and a title instead of one muted line.
- A component under review is in the address, so Back, a reload or a link opens it again.

### Language and accessibility
- Components inside a dashboard speak the viewer's language (their buttons, notes and descriptions), while numbers and dates keep the team's region; the frame's page language follows. Plugins' ctx.t does the same.
- The sample comes in the language of the person who loads it: the dashboard's words (title, filters, figures, chart titles and headers) and its data's (products, categories, stores and channels), with the same numbers in every language.
- What only a mouse could read in a hover title, a touch screen now shows: the value a figure's change is compared with (also read out to screen readers), the word beside a table's status light, and, on a tap, why a total is marked partial.
- The app's notices are announced reliably (live regions always in the page), sit above the dashboard's ask bar, and do not go while the pointer or the focus is on them.
- A "Skip to Ask about this dashboard" link, shown on focus, gets past the dashboard to the ask bar.
- In a guide's file tree, a row picked the moment the tree appears keeps the keyboard: the arrows go on from it, not from the open file.
- On the narrowest phones the tab switcher gives its icon's room to the title.
### Phones, tablets and short screens
- On touch screens fields are 16 px (iOS no longer zooms in on focus) and buttons, chips, menu items and tabs are at least 40 px tall; frame controls grow too. Keyboard hints are hidden.
- A phone held sideways gets the phone layout (the menu opens over the page), and on very short screens (a phone on its side, 200 % zoom) the dashboard's header no longer sticks, its description takes one line and the ask bar is a corner button.
- On a laptop's short screen (1280×720, 1366×768) the dashboard's heading is more compact.
- Nothing is cut off at 320 px (400 % zoom): the Home composer's switch wraps, settings labels go above their fields, and a select never grows past its box. Hidden screen-reader text inside a scrolling table no longer widens the page.
- Strips that scroll sideways (tabs, the settings menu on phones, the wizard's steps) fade at the edge that has more and keep the selected item in view.
- Safe areas: the phone sheet and the top bar keep clear of the home indicator and the notch; the sheet uses the visible screen height.
- Long descriptions keep to about 65 characters per line.

### Scaling
- Block widths follow the room their content needs (quarter 240 px, third 300, half 380, two-thirds 520): a block spans more before it would get narrower than that, so a narrower window never gives a block more room than a wider one did.
- Each dashboard block is a size container: columns inside it (grid-2, grid-3, grid-4), a table's search and a tree's bars follow the block's width, and plugins can use `@container block (…)` in their style sheets. Components get ctx.width() and ctx.size ('xs', 'sm', 'md', 'lg').
- A table in an analysis answer or a component preview taller than the space it gets scrolls inside, instead of being cut off with its paging out of reach.
- The app's breakpoints are one set (480, 640, 768, 900, 1024, 1100, 1280), written as ranges so an edge belongs to one side only, and shared with scripts in web/src/breakpoints.ts.

### Editing
- **All components…** in the studio opens a library of every component the team's dashboards can use (the platform's, plugins' and the team's own), grouped by what they show, with a search. Picking one starts a request in the assistant, as the quick tiles do. The studio used to offer five of the seventeen.
- The studio works in windows from 1024 to 1100 px wide (an iPad held sideways), where the picked block's properties used to appear below the whole dashboard. Up to 1100 px the outline folds under the header ("Outline · 5 blocks") and the properties float over the right of the canvas when a block is picked, without dimming it; Done and Publish stay in reach.
- On phones the properties are a sheet over the lower half of the screen, closed with an X, and a block picked on the canvas is brought above it.

### Downloads
- **Download › PDF** is drawn by the server, as the person sees the dashboard (version, filters and tab), on sheets of the team's paper size with a heading and page numbers, and no block cut in two when it fits on a sheet. It used to print the browser page, which lost table rows and whole blocks.
- Where the server has no browser (`PDF_BROWSER=off`), the browser prints the page as before, but first draws the dashboard at the width of a landscape sheet, so no rows are lost.

## 0.1.0 — 2026-12-06

The first version. Statzy is a self-hosted, open source platform where people create reports and dashboards from their own data by asking an AI assistant. They adjust them by talking or by touching, see where every number comes from, and get them to the people who need them.

### Start
- Install with Docker Compose, with PostgreSQL. Or run it with the embedded database, with nothing else to install.
- On the first sign-in, a welcome page sets up the organization and its first team.
- **Getting started** connects the data, adds the assistant's key and opens the creation wizard.
- Sample data gives a working dashboard without a database of your own.

### Create and adjust
- **Creation wizard.** Start by describing the report, attaching one you already receive (Excel, CSV, PDF or image), from a template, or by exploring the data.
  - The assistant answers with a plan in plain words before it builds anything.
  - You choose the format: panel, visual analysis, scrolling story or animated summary.
- **An assistant next to every dashboard.** It changes the page by talking. Every change is a draft that can be undone, and only a person publishes.
  - It can look at the dashboard as people see it, and fix what it finds.
- **Select and ask.** Click a figure, a cell or a bar to see where it comes from, and ask about it or change just that piece.
- **Edit by touching**, without AI: type over texts, move and resize blocks, and change each component's settings.
  - Undo and redo, with a full version history.
  - Several editors on the same draft, each seeing the others.
- **Components.**
  - Key figures, trends, progress, bar, line and combined charts, tables, pivot tables, trees.
  - Treemaps, flows, scatter charts, histograms, heat maps, calendars, timelines and maps.
  - The assistant can write a team's own component, which a team lead reviews.
- **Pages made elsewhere.** A report someone already has as a web page can be published as a dashboard, sandboxed, reading the team's data.
- **Look.**
  - Accent colors and density per dashboard.
  - Organization design systems, which can also be copied from a picture of an existing report.

### Trust the numbers
- Every figure says which row, dataset and query it comes from, and how fresh it is.
- **How to read it** describes each block and its rules in words.
- The assistant's assumptions stay in view until someone checks them.
- **Certified datasets**, dataset versions pinned on publishing, and a cache whose time is set per dataset.
- **Comments on blocks**, with mentions, replies and resolved threads.
- **Analysis assistant.** It answers questions about the data with evidence, findings and what it ruled out.
  - Its answers can be shared, compared with other investigations, or scheduled with an alert.

### Connect data
- **Built in:**
  - ClickHouse, PostgreSQL, MySQL and MariaDB;
  - imported files: CSV, Excel and JSON, read with DuckDB.
- **Plugins that ship with it:**
  - connectors for SQL Server, BigQuery, Snowflake and SQLite files on the server;
  - downloads as Excel workbooks.
- **Security of every connection:**
  - read-only;
  - SQL checked per dialect;
  - time and row limits;
  - queries at once per connection.
- **Data from other places:**
  - datasets built on other datasets;
  - datasets combined across connections;
  - scheduled extracts.
- **Business applications over MCP**, with each tool classified by a team lead. Actions run only when a person confirms them.
- **Database agents** reach databases in another network, calling out over HTTPS.

### Share and deliver
- **Links:** share links with a password and an expiry, and links other sites can show (embeds), signed if wanted.
- **Files:** PDF, image and CSV exports.
- **Email:** deliveries on a schedule, with the dashboard as PDF, and alerts on a threshold or when two figures should match. They can go to approved outside domains, with one-click unsubscribe.
- **Inside the organization:** dashboards shared with another team, with their data or as a template, and a gallery of the team's templates.

### Teams, access and sign-in
- Organizations, teams and areas.
- Roles per team, and access per person or per area.
- Row access by the database's own rules, with a database user per area.
- Single sign-on with OpenID Connect or SAML 2.0.
- Directory sync with SCIM.
- Two-step sign-in, which an organization can require.
- Personal tokens for MCP clients, and Statzy's own MCP server.
- An activity log, retention settings, Prometheus metrics and a health check.

### Extend
- Plugins add components, themes, connectors and export formats. The interface shows their texts in its language.
- A plugin kit in the command line: `plugin new`, `check`, `preview` and `guide`.
- A plugin gallery an installation admin installs from.

### The interface
- **The page as a canvas.** The menu sits beside the page. The button in the top bar, or Ctrl+B, shows or hides it, and the browser remembers the choice. On a phone it opens over the page.
- **A rounded page.** The page is a card inset in a frame, in the style of shadcn/ui.
- **Light and dark themes**, following the system or chosen per person, with no white flash while a dark page loads.
- **Controls in the style of shadcn/ui:**
  - selects with a raised, rounded list and a check by the chosen option, in Chromium-based browsers;
  - fields with a thin accent border and a soft halo while typing in them;
  - thin scrollbars.
- **Statzy's mark** on the sign-in pages, in the menu and while the app loads. Icons for the browser tab, for phones and for an installed app.
- **Accessibility:** every main page passes an automated WCAG 2.1 AA check in both themes.

### Languages
- English and Spanish, for the interface, the emails and the dashboards' components.

### Known limits
- **BigQuery** is tested with its emulator and **Snowflake** with a server that follows its documented API. Neither has been tested against a real account yet.
- **Single sign-on** is tested with Keycloak and with test providers, not yet with Microsoft Entra ID or Okta.
