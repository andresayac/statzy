import { describe, expect, it } from 'vitest';
import { parseFragment, release } from '../scripts/release.js';

/** Changelog entries kept one file per change in changes/, and gathered by the release script. */

const CHANGELOG = `# Changelog

Intro.

## Unreleased

### Security
- A hole closed.

### Fixes
- A bug fixed,
  over two lines.

## 0.2.1 — 2026-12-07

### Security
- Older.
`;

describe('a release', () => {
  it('reads a fragment: its section, whether it needs action on upgrade, and its text on one line', () => {
    expect(parseFragment('a.md', '---\nsection: Data\nupgrade: true\n---\nDatasets can be\nwritten by hand.\n')).toEqual({
      file: 'a.md',
      section: 'Data',
      upgrade: true,
      text: 'Datasets can be written by hand.',
    });
    expect(() => parseFragment('b.md', 'No front matter')).toThrow(/front matter/);
    expect(() => parseFragment('c.md', '---\nupgrade: false\n---\nText')).toThrow(/section/);
    expect(() => parseFragment('d.md', '---\nsection: Data\n---\n  \n')).toThrow(/says nothing/);
  });

  it('makes the version’s section from Unreleased and the fragments, what to do on upgrade first, and empties Unreleased', () => {
    const out = release(CHANGELOG, '0.3.0', '2026-12-10', [
      { file: 'x.md', section: 'Fixes', upgrade: false, text: 'Another fix.' },
      { file: 'y.md', section: 'Install', upgrade: true, text: 'Set NEW_SETTING.' },
    ]);
    expect(out).toBe(`# Changelog

Intro.

## Unreleased

## 0.3.0 — 2026-12-10

### Upgrade notes
- Set NEW_SETTING.

### Security
- A hole closed.

### Fixes
- A bug fixed,
  over two lines.
- Another fix.

### Install
- Set NEW_SETTING.

## 0.2.1 — 2026-12-07

### Security
- Older.
`);
  });

  it('refuses to make an empty release', () => {
    expect(() => release('# Changelog\n\n## Unreleased\n\n## 0.1.0 — 2026-01-01\n- x\n', '0.2.0', '2026-12-10', [])).toThrow(/Nothing to release/);
  });
});
