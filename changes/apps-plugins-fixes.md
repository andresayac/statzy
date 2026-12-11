---
section: Fixes
upgrade: false
---
- An application at a public address is refused over plain `http://`: the key would travel unencrypted. `http://` stays for applications inside the network.
- A decision about an application's tool is for the version the page showed. If the server described the tool differently since, the decision is refused and the page asks to look again. Reading the tools again with a lead who has not connected their own account says so instead of failing.
- A call that is not tried because the application stopped answering a moment ago is logged as not run, and no longer counts toward the tool's calls of the day.
- When a sensitive tool fails with an error of the protocol, the error's text is no longer kept or shown to the assistant, and the conversation stays private, as it does when the tool answers.
- A live tile keeps every column of every record and nested values whole.
- An application's time limit covers connecting, reading the tools and the call together, not each step on its own.
- A confirmed action left running when the server stopped ends as failed after 15 minutes, and the assistant is told it may have run.
- Over MCP, `save_dashboard` refuses to replace an existing dashboard without `base_version`.
- The gallery checks each redirect before following it: never from https to http or a file, and at most five. A gallery read over https gives its plugins over https only. The admin page keeps a gallery's index for five minutes, and stops waiting for it after 10 seconds.
- A plugin is not installed if the server would skip it at its next start, for example when its server code sits beside the manifest. The admin page says which installed plugins the server skipped, and why. A new version that cannot take its place leaves the one before in place.
- `plugin check` reads a plugin's folder as the server does. It also checks the plugin against those installed in `DATA_DIR/plugins`, for tags, kinds of database, schemes and formats. A manifest with one tag twice, or one scheme in two of its connectors, is refused.
- `plugin pack` says which files it leaves out (`node_modules`, unknown kinds).
- A plugin's script may have dots in its path (`dist/v1.2/index.min.js`), and the frame asks for it at once. A plugin's `.jpg`, `.gif` and `.webp` pictures are served.
- `SERVER_PLUGINS` names that load nothing are written to the log.
