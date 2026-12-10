import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { manifest } from '../web/core/manifest/index.js';

/**
 * Writes what the core plugin's manifest (web/core/manifest) says, where it is read: plugins/core/plugin.json for
 * the platform, and web/core/column-attributes.ts for the components, which check those columns against their data
 * before they draw. Part of pnpm run build:core; test/core-build.test.ts fails when either is not what it writes.
 */

export const MANIFEST_FILE = 'plugins/core/plugin.json';
export const COLUMNS_FILE = 'web/core/column-attributes.ts';

/** plugin.json, as written. */
export function manifestJson(): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * The attributes of each component that name columns of its main data source, in the manifest's order. pt-table is
 * left out: its columns may name ratios it computes, and it checks its own.
 */
export function columnAttributes(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of manifest.components) {
    if (c.tag === 'pt-table') continue;
    const names = Object.entries(c.attributes)
      .filter(([, a]) => (a.type === 'column' || a.type === 'columns') && (!a.of || a.of === 'data'))
      .map(([name]) => name);
    if (names.length) out[c.tag] = names;
  }
  return out;
}

/** web/core/column-attributes.ts, as written. */
export function columnsSource(): string {
  const lines = Object.entries(columnAttributes()).map(([tag, names]) => `  '${tag}': [${names.map((n) => `'${n}'`).join(', ')}],`);
  return `// Written by scripts/core-manifest.ts from web/core/manifest (pnpm run build:core): change the manifest, not this.

/**
 * The attributes of each component that name columns of its data, as its manifest declares them. The server checks
 * them when a page is saved; a column renamed or dropped in the dataset since then is said here, in the component's
 * place, rather than drawn as a chart with nothing in it. pt-table is left out: it checks its own.
 */
export const COLUMN_ATTRIBUTES: Record<string, string[]> = {
${lines.join('\n')}
};
`;
}

function main() {
  writeFileSync(MANIFEST_FILE, manifestJson());
  writeFileSync(COLUMNS_FILE, columnsSource());
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
