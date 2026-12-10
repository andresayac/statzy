/**
 * Cuts a release: `pnpm run release 0.3.0`.
 *
 * The changelog's Unreleased section and the entries waiting in changes/ become
 * the section of the new version, with what people upgrading must do first
 * (Upgrade notes). The fragments are deleted, package.json and the README's
 * status line get the version, and the command to tag it is printed. Nothing
 * is committed, tagged or pushed: that is for whoever runs it.
 */
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SECTIONS = ['Upgrade notes', 'Security', 'Assistant', 'Dashboards', 'Components', 'Data', 'Sharing', 'Administration', 'Plugins', 'Install', 'Fixes'];

export interface Fragment {
  file: string;
  section: string;
  upgrade: boolean;
  text: string;
}

/** A fragment file: front matter (section, upgrade) and its text. */
export function parseFragment(file: string, source: string): Fragment {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  if (!m) throw new Error(`${file}: it needs a front matter between --- lines (section, upgrade).`);
  const fields = Object.fromEntries(
    m[1]!
      .split(/\r?\n/)
      .map((line) => /^(\w+):\s*(.*)$/.exec(line.trim()))
      .filter((x): x is RegExpExecArray => x !== null)
      .map((x) => [x[1]!, x[2]!.trim()]),
  );
  const section = fields['section'] ?? '';
  if (!section || section === 'Upgrade notes') throw new Error(`${file}: "section" must name a section, such as ${SECTIONS.slice(1, 4).join(', ')}.`);
  const text = m[2]!.trim().replace(/\s*\n\s*/g, ' ');
  if (!text) throw new Error(`${file}: it says nothing.`);
  return { file, section, upgrade: fields['upgrade'] === 'true', text };
}

/** The Unreleased section as subsections in order: [title, entries]. */
function sectionsOf(unreleased: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current = 'Changes';
  for (const line of unreleased.split('\n')) {
    const head = /^### (.+)$/.exec(line);
    if (head) {
      current = head[1]!.trim();
      if (!out.has(current)) out.set(current, []);
    } else if (line.startsWith('- ')) {
      if (!out.has(current)) out.set(current, []);
      out.get(current)!.push(line);
    } else if (line.trim() && out.get(current)?.length) {
      // A line that continues the entry above it.
      const list = out.get(current)!;
      list[list.length - 1] += `\n${line}`;
    }
  }
  return out;
}

/** The changelog with the release's section in place of Unreleased, which starts empty again. */
export function release(changelog: string, version: string, date: string, fragments: Fragment[]): string {
  const start = changelog.indexOf('\n## Unreleased');
  if (start < 0) throw new Error('CHANGELOG.md has no "## Unreleased" section.');
  const bodyStart = changelog.indexOf('\n', start + 1) + 1;
  const next = changelog.indexOf('\n## ', bodyStart);
  const end = next < 0 ? changelog.length : next + 1;
  const sections = sectionsOf(changelog.slice(bodyStart, end));
  // Sections written by hand keep their order; a fragment's new section goes after them.
  for (const f of fragments) sections.set(f.section, [...(sections.get(f.section) ?? []), `- ${f.text}`]);
  // What people upgrading must do comes first, also repeated under its own section.
  const upgrade = [...fragments.filter((f) => f.upgrade).map((f) => `- ${f.text}`), ...(sections.get('Upgrade notes') ?? [])];
  sections.delete('Upgrade notes');
  const ordered = [...(upgrade.length ? [['Upgrade notes', upgrade] as const] : []), ...sections].filter(([, entries]) => entries.length);
  if (!ordered.length) throw new Error('Nothing to release: the Unreleased section and changes/ are empty.');
  const body = ordered.map(([title, entries]) => `### ${title}\n${entries.join('\n')}\n`).join('\n');
  return `${changelog.slice(0, start)}\n## Unreleased\n\n## ${version} — ${date}\n\n${body}\n${changelog.slice(end)}`;
}

function main() {
  const version = process.argv[2] ?? '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    console.error('Usage: pnpm run release <version>, such as 0.3.0');
    process.exit(1);
  }
  const root = resolve(import.meta.dirname, '..');
  const dir = join(root, 'changes');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort() : [];
  const fragments = files.map((f) => parseFragment(f, readFileSync(join(dir, f), 'utf8')));
  const date = new Date().toISOString().slice(0, 10);
  const changelogPath = join(root, 'CHANGELOG.md');
  writeFileSync(changelogPath, release(readFileSync(changelogPath, 'utf8'), version, date, fragments));
  for (const f of files) unlinkSync(join(dir, f));
  const pkgPath = join(root, 'package.json');
  const pkg = readFileSync(pkgPath, 'utf8');
  writeFileSync(pkgPath, pkg.replace(/"version": "[^"]+"/, `"version": "${version}"`));
  const readmePath = join(root, 'README.md');
  writeFileSync(readmePath, readFileSync(readmePath, 'utf8').replace(/^Version \d+\.\d+\.\d+,/m, `Version ${version},`));
  console.log(`Released ${version} in CHANGELOG.md (${fragments.length} entries from changes/), package.json and README.md.`);
  console.log(`Review the diff, commit it, then: git tag -a v${version} -m "Statzy ${version}"`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
