import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The app keeps every open tab's page in the document (hidden when not in
 * front), so the same page can be there twice. An id written as a fixed text
 * (id="ai-key", htmlFor="ai-key") is then there twice too, and a label or a
 * description points at the hidden copy: clicking the label focuses a field
 * nobody sees. Ids that tie a label, a hint or a title to their element come
 * from useId() instead. Only the app's own frame, which is there once, keeps
 * fixed ids.
 */

/** There once, whatever the tabs: the shell's skip-link target, its menu and search list; #apps is an address's anchor. */
const ONCE = new Set(['main', 'app-menu', 'palette-list', 'apps']);

const TIES = ['id', 'htmlFor', 'aria-describedby', 'aria-labelledby', 'aria-controls', 'labelledBy', 'describedBy'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

describe('ids in the web app', () => {
  it('are made per page with useId, not written as fixed texts', () => {
    const root = join(__dirname, '../../web/src');
    const fixed: string[] = [];
    for (const file of files(root)) {
      const text = readFileSync(file, 'utf8');
      for (const attr of TIES) {
        const plain = new RegExp(`\\s${attr}="([a-z][\\w-]*)"`, 'g');
        for (const m of text.matchAll(plain)) if (!ONCE.has(m[1]!)) fixed.push(`${relative(root, file)}: ${attr}="${m[1]}"`);
        // A fixed text inside an expression: aria-describedby={wrong ? 'login-error' : undefined}, or `x-${n}` with no useId prefix.
        const expr = new RegExp(`\\s${attr}=\\{([^}\\n]*)\\}`, 'g');
        for (const m of text.matchAll(expr)) {
          for (const s of m[1]!.matchAll(/'([a-z][\w-]*)'|`([a-z][\w-]*-)\$\{/g)) fixed.push(`${relative(root, file)}: ${attr}={…${s[1] ?? s[2]}…}`);
        }
      }
    }
    // The tab bar and the search are the shell's own, there once.
    expect(fixed.filter((f) => !/^(shell|tabs)\.tsx:/.test(f))).toEqual([]);
  });
});
