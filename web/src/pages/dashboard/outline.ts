import { kindOf } from '../SelectionCard';
import { WIDTH_ORDER } from '../../../../src/shared/blocks';
import type { Width } from '../../../../src/shared/template';

export const WIDTHS = WIDTH_ORDER;
export type { Width };

/** A block of the page as the outline lists it. */
export interface OutlineBlock {
  name: string;
  label: string;
  kind: string;
  width: Width;
  tab: string | null;
  /** What it measures and how to read it (data-description). */
  description: string | null;
}

/** The blocks of a page, in order, read from its markup without running anything in it. */
export function outlineOf(html: string): OutlineBlock[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out: OutlineBlock[] = [];
  for (const el of Array.from(doc.body.children)) {
    const name = el.getAttribute('data-block');
    if (el.tagName.toLowerCase() !== 'section' || !name) continue;
    const heading = el.querySelector('h1, h2, h3, h4')?.textContent?.replace(/\s+/g, ' ').trim();
    const components = Array.from(el.querySelectorAll('*')).filter((x) => x.tagName.includes('-'));
    const custom = components[0]?.tagName.toLowerCase();
    // The name people read on the page: a heading, else the title a chart or a table draws, else the figures' labels.
    // data-block is the block's id ("Revenue by day"), often in another language than the page.
    const titled = components.map((c) => c.getAttribute('title')?.trim()).find(Boolean);
    const labels = components.map((c) => c.getAttribute('label')?.trim()).filter((l): l is string => Boolean(l));
    const figures = labels.length ? `${labels.slice(0, 3).join(', ')}${labels.length > 3 ? '…' : ''}` : '';
    const plain = el.querySelector('table') ? 'table' : el.querySelector('ul, ol') ? 'ul' : 'p';
    const width = el.getAttribute('data-width');
    out.push({
      name,
      label: heading || titled || figures || name,
      kind: kindOf(custom ?? plain),
      width: (WIDTHS as readonly string[]).includes(width ?? '') ? (width as Width) : 'full',
      tab: el.getAttribute('data-tab'),
      description: el.getAttribute('data-description')?.trim() || null,
    });
  }
  return out;
}
