---
section: Plugins
upgrade: false
---
The core plugin's script (every dashboard component) is about half its size: 133 KB instead of 280 KB, downloaded by every frame that draws a page. Its sources are now one file per component in `web/core`, built with `pnpm run build:core`.
