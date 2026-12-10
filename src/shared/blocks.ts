/**
 * What a dashboard's page is made of, the same for the server that checks it
 * (dashboards/validate.ts, touch.ts), the frame that draws it and the studio
 * that edits it: the elements it may use, those whose text a person types
 * over, and a block's widths.
 */

import { WIDTHS, type Width } from './template.js';

/** The elements a page may be written with: the server refuses any other, and the frame draws only these. */
export const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'section', 'div', 'span', 'p', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'small', 'br', 'hr', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'figure', 'figcaption', 'blockquote', 'code',
  'header', 'footer', 'article', 'details', 'summary', 'sup', 'sub', 'mark', 'a',
]);

/** Elements whose text a person can type over in the studio (the server checks it again). */
export const TEXT_TAGS: ReadonlySet<string> = new Set(['h1', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'em', 'b', 'i', 'small', 'mark', 'li', 'summary', 'figcaption', 'caption', 'th', 'td', 'blockquote', 'a']);

/** A block's widths, widest first: what making it wider or narrower steps through. */
export const WIDTH_ORDER = Object.keys(WIDTHS) as readonly Width[];
