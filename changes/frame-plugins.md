---
section: Plugins
upgrade: false
---
A component says whether it draws with the chart library: `charts: false` next to `render` lets a page of such components start without loading it; `charts: true`, or no key, has it loaded first. The frame's script is split into its texts (`web/frame/messages.ts`), the page's picture (`snapshot.ts`) and the chart library's loading (`charts.ts`), and what one drawing knows is one object, made anew for each page.
