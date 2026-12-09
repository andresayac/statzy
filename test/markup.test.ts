import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isTag, type ChildNode } from 'domhandler';
import { parseDocument } from 'htmlparser2';
import { MAX_MARKUP_DEPTH, MarkupTooDeep, parseMarkup } from '../src/markup.js';
import { splitBlocks, validateDashboard } from '../src/dashboards/validate.js';

/** Markup read within a depth: htmlparser2's cost grows with the square of how deep tags nest. */

/** The deepest element of a tree. */
const depthOf = (nodes: ChildNode[]): number => Math.max(0, ...nodes.filter(isTag).map((n) => 1 + depthOf(n.children)));

describe('reading markup within a depth', () => {
  it('reads what parseDocument reads, as long as it nests no deeper than the limit', () => {
    const html = '<section data-block="A"><h2>Sales</h2><table><tr><td>1<td>2</table><p>one<p>two<br><img src="x.png"></section>';
    const options = { withStartIndices: true, withEndIndices: true, lowerCaseTags: true, lowerCaseAttributeNames: true };
    expect(JSON.stringify(parseMarkup(html, options).children, ['name', 'attribs', 'data', 'children', 'startIndex', 'endIndex'])).toBe(
      JSON.stringify(parseDocument(html, options).children, ['name', 'attribs', 'data', 'children', 'startIndex', 'endIndex']),
    );
    const xml = `<r>${'<a>'.repeat(MAX_MARKUP_DEPTH - 1)}x${'</a>'.repeat(MAX_MARKUP_DEPTH - 1)}</r>`;
    expect(depthOf(parseMarkup(xml, { xmlMode: true }).children)).toBe(MAX_MARKUP_DEPTH);
  });

  it('refuses one element past the limit, whether it is closed or not', () => {
    expect(() => parseMarkup('<a>'.repeat(MAX_MARKUP_DEPTH + 1), { xmlMode: true })).toThrow(MarkupTooDeep);
    expect(() => parseMarkup(`${'<div>'.repeat(MAX_MARKUP_DEPTH + 1)}${'</div>'.repeat(MAX_MARKUP_DEPTH + 1)}`)).toThrow(
      expect.objectContaining({ code: 'markup.too_deep', params: { p1: MAX_MARKUP_DEPTH } }),
    );
  });

  it('counts what stays open: empty elements and the tags HTML closes by itself do not add up', () => {
    const many = 20_000;
    expect(() => parseMarkup(`<div>${'<br>'.repeat(many)}${'<p>x'.repeat(many)}${'<li>y'.repeat(many)}</div>`)).not.toThrow();
    expect(() => parseMarkup(`<r>${'<a/>'.repeat(many)}</r>`, { xmlMode: true })).not.toThrow();
  });

  it('stops at the limit, so a megabyte of opening tags is refused at once', () => {
    const started = performance.now();
    expect(() => parseMarkup('<a>'.repeat(340_000), { xmlMode: true })).toThrow(MarkupTooDeep);
    expect(() => parseMarkup('<div>'.repeat(200_000))).toThrow(MarkupTooDeep);
    // Read whole, the first took about 15 seconds.
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('tells whoever saves a page nested that deep what to change, without reading it whole', () => {
    const html = `<section data-block="Sales">${'<b>'.repeat(66_000)}</section>`;
    const started = performance.now();
    const result = validateDashboard({ title: 'Deep', data: {}, html }, { datasets: new Map(), components: new Map() });
    expect(performance.now() - started).toBeLessThan(500);
    expect(result).toMatchObject({ ok: false, errors: ['Block "Sales": Elements are nested more than 100 levels deep. Use fewer levels.'] });
    // Deep before any block: the page is named.
    expect(validateDashboard({ title: 'Deep', data: {}, html: '<b>'.repeat(400) }, { datasets: new Map(), components: new Map() }).errors).toEqual([
      'html: Elements are nested more than 100 levels deep. Use fewer levels.',
    ]);
    expect(() => splitBlocks(html)).toThrow(MarkupTooDeep);
  });

  it('is how the server builds every tree: nothing in it reads markup with the parser’s own readers', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    const src = resolve(import.meta.dirname, '../src');
    const inSrc = (found: string[]) => found.map((f) => f.slice(src.length + 1).replaceAll('\\', '/')).sort();
    const sources = files(src).map((file) => ({ file, text: readFileSync(file, 'utf8') }));
    // Called, not named in a comment: a reader without a depth would bring the cost back.
    const unbounded = sources.filter((s) => /\b(?:parseDocument|parseDOM|parseFeed|createDocumentStream|createDomStream)\s*\(/.test(s.text));
    expect(inSrc(unbounded.map((s) => s.file))).toEqual([]);
    // Two files use the parser at all, each within a depth of its own: the tree, and a web page read as text.
    expect(inSrc(sources.filter((s) => /from 'htmlparser2'/.test(s.text)).map((s) => s.file))).toEqual(['markup.ts', 'page-text.ts']);
  });
});
