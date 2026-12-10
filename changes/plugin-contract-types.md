---
section: Plugins
upgrade: false
---
The contract a component is written against (what render(ctx) gets) is one file, `src/shared/component-context.ts`, with every member described. A plugin in plain JavaScript can be checked against it with one JSDoc line, as the core plugin now is (`plugins/tsconfig.json`, run by `pnpm run typecheck`).
