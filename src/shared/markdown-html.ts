/**
 * Text written by hand, in Markdown, as a page's HTML: only the elements a page
 * may use (src/shared/blocks.ts), every character of the text escaped, and a
 * link only when the page may have it (https, its site written out); any other
 * link keeps its words. Bindings ({{sales.revenue|money}}) pass as written, so
 * a text can carry live figures; saving checks them like any page.
 */

import { linkHost } from './links.js';
import { parseInline, parseMarkdown, type Align, type MdBlock } from './markdown.js';

const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (text: string) => escapeText(text).replace(/"/g, '&quot;');

/**
 * A line's marks: bold, italic, inline code and links. Its bindings are set aside first, so a * or _ in one
 * ({{a.x*b.y}}, {{r.lead_id}}) is never read as a mark, and put back as written, in a link's address too.
 */
function inline(text: string): string {
  const kept: string[] = [];
  const masked = text.replace(/[\uE000\uE001]/g, '').replace(/\{\{[^{}]*\}\}/g, (binding) => `\uE000${kept.push(binding) - 1}\uE001`);
  const back = (s: string) => s.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => kept[Number(i)] ?? '');
  return parseInline(masked)
    .map((span) => {
      const words = escapeText(back(span.text));
      if (span.kind === 'strong') return `<strong>${words}</strong>`;
      if (span.kind === 'em') return `<em>${words}</em>`;
      if (span.kind === 'code') return `<code>${words}</code>`;
      if (span.kind === 'link') {
        const href = back(span.href);
        return !span.image && linkHost(href) ? `<a href="${escapeAttr(href)}">${words}</a>` : words;
      }
      return words;
    })
    .join('');
}

/** A heading: # is the block's title size (h2), ## a part of it (h3), deeper ones h4. */
const headingTag = (level: number) => (level <= 1 ? 'h2' : level === 2 ? 'h3' : 'h4');

const alignStyle = (align: Align) => (align ? ` style="text-align: ${align}"` : '');

function blocks(list: MdBlock[], indent: string): string[] {
  return list.map((b) => {
    switch (b.kind) {
      case 'heading':
        return `${indent}<${headingTag(b.level)}${b.level <= 1 ? ' class="title"' : ''}>${inline(b.text)}</${headingTag(b.level)}>`;
      case 'paragraph':
        return `${indent}<p>${b.lines.map(inline).join(' ')}</p>`;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const items = b.items.map((item) => {
          const children = item.children.length ? `\n${blocks(item.children, `${indent}    `).join('\n')}\n${indent}  ` : '';
          return `${indent}  <li>${inline(item.text)}${children}</li>`;
        });
        return `${indent}<${tag}>\n${items.join('\n')}\n${indent}</${tag}>`;
      }
      case 'table': {
        const head = b.head.map((cell, i) => `<th${alignStyle(b.align[i] ?? null)}>${inline(cell)}</th>`).join('');
        const rows = b.rows.map((row) => `${indent}    <tr>${row.map((cell, i) => `<td${alignStyle(b.align[i] ?? null)}>${inline(cell)}</td>`).join('')}</tr>`);
        return `${indent}<table class="table">\n${indent}  <thead><tr>${head}</tr></thead>\n${indent}  <tbody>\n${rows.join('\n')}\n${indent}  </tbody>\n${indent}</table>`;
      }
      case 'code':
        // No <pre> in a page: the lines keep their breaks and spaces with white-space.
        return `${indent}<p style="white-space: pre-wrap"><code>${escapeText(b.text)}</code></p>`;
      case 'quote':
        return `${indent}<blockquote>\n${blocks(b.blocks, `${indent}  `).join('\n')}\n${indent}</blockquote>`;
      case 'rule':
        return `${indent}<hr>`;
    }
  });
}

/** Markdown as the HTML of a block's content (what goes inside its <section>), indented two spaces. */
export function markdownToHtml(markdown: string): string {
  // The block's own <section> starts the first line two spaces in: the rest follow it.
  return blocks(parseMarkdown(markdown.replace(/\r\n?/g, '\n')), '  ')
    .join('\n')
    .replace(/^ {2}/, '');
}
