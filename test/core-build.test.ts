import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { build, type Rolldown } from 'vite';

/*
 * The core plugin's script (plugins/core/index.js) is built from web/core and kept in the repository, so the plugin
 * folder works as it is: in the image, for an agent, from a gallery. It must be the build of the sources as they are:
 * after changing them, pnpm run build:core.
 */

describe('the core plugin’s script', () => {
  it('is the build of web/core as it is now', async () => {
    const result = (await build({ configFile: 'vite.core.config.ts', logLevel: 'silent', build: { write: false } })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    const outputs = Array.isArray(result) ? result : [result];
    const chunk = outputs.flatMap((o) => o.output).find((o) => o.type === 'chunk' && o.fileName === 'index.js');
    expect(chunk && chunk.type === 'chunk').toBe(true);
    const built = chunk && chunk.type === 'chunk' ? chunk.code : '';
    expect(readFileSync('plugins/core/index.js', 'utf8') === built, 'plugins/core/index.js is not the build of web/core: run pnpm run build:core').toBe(true);
  }, 60_000);
});
