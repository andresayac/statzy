import { Parser } from 'htmlparser2';

/**
 * A web page as the text the assistant reads: a report someone already has
 * as an HTML file (an email saved from the mail program, another tool's
 * export). Headings, paragraphs and lists become lines. A table of data
 * becomes rows of cells between "|"; a table that only lays the page out
 * (HTML emails are built from them) gives way to what it holds.
 *
 * Scripts and styles are left out, and so is what the page marks as hidden
 * in the tag itself: the assistant reads what the person sees, as far as a
 * file says so without a browser to draw it. What only code or a picture
 * shows (a chart on a canvas, an image) leaves a note in its place.
 *
 * The page is read as it arrives and no tree of it is built, and reading
 * stops once there is more text than was asked for, or where tags are nested
 * deeper than any page nests them: a file made to be costly (nested without
 * end, millions of empty cells) costs no more than its size.
 */

export interface PageText {
  /** The page's own title, or ''. */
  title: string;
  /** Its text, at most the characters asked for. */
  text: string;
  /** Letters and digits of the page's own words, not of the notes added here: a page that code draws has almost none. */
  letters: number;
  /** Characters of text in parts the page keeps hidden, left out. */
  hidden: number;
  /** Whether the page goes on after the text. */
  cut: boolean;
}

/** Rows of one table that are kept; the table says how many it has. */
export const MAX_TABLE_ROWS = 300;
export const MAX_TABLE_COLUMNS = 100;
/** Choices of a list that are named. */
const MAX_OPTIONS = 8;
const MAX_DRAWING_CHARS = 300;
const MAX_TITLE_CHARS = 300;
/** A table inside a cell with up to two rows and this much text lays out a figure and its label: its words stay in the cell. */
const TINY_TABLE_CHARS = 80;
/** A picture narrower or lower than this, in pixels, is a spacer, an icon or a tracking pixel. */
const MIN_PICTURE = 60;
const MAX_LIST_INDENT = 6;
/**
 * Tags inside tags, at most. The parser looks through its open tags at each
 * new one, so reading a page nested a million deep would take hours; real
 * pages, emails of tables inside tables among them, stay well under a hundred.
 */
export const MAX_DEPTH = 300;

/** Elements whose content is never the page's text. */
const SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'iframe', 'object', 'embed', 'video', 'audio', 'datalist']);
/** Elements that start and end a line. */
const BLOCKS = new Set([
  'address', 'article', 'aside', 'body', 'caption', 'center', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'header', 'hgroup', 'html', 'legend', 'main', 'menu', 'nav', 'section', 'summary', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
]);
/** Elements set apart by an empty line. */
const PARAGRAPHS = new Set(['p', 'blockquote', 'hr']);
const HEADING = /^h([1-6])$/;
/** Inputs that show no text of their own, or one that is not to be read. */
const NOT_FIELDS = new Set(['hidden', 'password', 'checkbox', 'radio', 'file', 'image', 'submit', 'reset', 'button', 'range', 'color']);
const SVG_TEXT = new Set(['text', 'title', 'desc']);
/** A style that hides the element, written in the tag. */
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)\b/i;
/** Characters that show nothing: control characters, soft hyphens, zero-width spaces and joiners, direction marks. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f­​-‏‪-‮⁠-⁤﻿]/g;
const NOT_LETTERS = /[^\p{L}\p{N}]/gu;
const CANVAS_NOTE = '[A chart or picture that the page’s code draws: not in this text.]';

/** Where text is being written: the page, or one cell of a table. */
interface Box {
  lines: string[];
  /** The line being written. */
  run: string;
  /** What the next line starts with: a heading's marks, a list item's dash. */
  lead: string;
}

interface Cell {
  box: Box;
  head: boolean;
  cols: number;
  rows: number;
  /** How deep in the page its tag is: the tag that closes at that depth is its own. */
  depth: number;
}

interface Table {
  depth: number;
  rows: Cell[][];
  row: Cell[] | null;
  rowDepth: number;
  cell: Cell | null;
  caption: Box | null;
  captionDepth: number;
  captionText: string;
  inHead: boolean;
  /** Rows with text after the ones kept. */
  more: number;
  /** A row had more cells than are kept. */
  wide: boolean;
  /** It holds another table that was written as one: it lays the page out. */
  nested: boolean;
  /** It holds a small table whose words went into its cell: it is the table of those figures, not one more of them. */
  absorbed: boolean;
}

const newBox = (): Box => ({ lines: [], run: '', lead: '' });
const tidy = (text: string): string => text.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);
const flat = (lines: string[]): string => lines.filter(Boolean).join(' ');

/** A colspan or rowspan: 1 unless it says more, and never more than the table keeps. */
function span(value: string | undefined, max: number): number {
  const n = parseInt(value ?? '', 10);
  return n >= 1 ? Math.min(n, max) : 1;
}

/** The rows as a grid: a cell that spans columns or rows leaves empty cells where it reaches, so columns stay in line. */
function grid(rows: Cell[][]): string[][] {
  /** Per column, the rows below that a cell above still covers. */
  const carry: number[] = [];
  return rows.map((row) => {
    const out: string[] = [];
    for (const cell of row) {
      while ((carry[out.length] ?? 0) > 0) {
        carry[out.length]!--;
        out.push('');
      }
      const text = flat(cell.box.lines);
      for (let k = 0; k < cell.cols && out.length < MAX_TABLE_COLUMNS; k++) {
        carry[out.length] = cell.rows - 1;
        out.push(k ? '' : text);
      }
    }
    // Columns after the row's last cell that a cell above still covers.
    for (let c = out.length; c < carry.length; c++) {
      if ((carry[c] ?? 0) <= 0) continue;
      while (out.length < c) out.push('');
      carry[c]!--;
      out.push('');
    }
    return out;
  });
}

/** The text of a web page, at most maxChars of it. */
export function pageText(html: string, maxChars: number): PageText {
  const root = newBox();
  const boxes: Box[] = [root];
  const tables: Table[] = [];
  /** How deep the tag being read is. */
  let depth = 0;
  // What is kept is counted as it is written (text, and a little for each cell, row and table):
  // past twice the text asked for, the rest of the page is not read.
  const budget = maxChars * 2;
  let used = 0;
  let full = false;
  /** The depth of the tag whose content is being left out, or 0. */
  let skipFrom = 0;
  let skipHidden = false;
  /** Inside something hidden, the depth of a script or style: its text is not text the page hides. */
  let codeFrom = 0;
  let hidden = 0;
  /** A row past the ones its table keeps: only whether it has text is noted. */
  let mutedRow: Table | null = null;
  let mutedSeen = false;
  let title: string | null = null;
  let inTitle = false;
  let svgFrom = 0;
  let svgText = 0;
  let drawing = '';
  let selectFrom = 0;
  let options: string[] = [];
  let optionCount = 0;
  let option: string | null = null;
  let optionChosen = false;
  let chosen = '';
  let pre = 0;
  let lists = 0;
  let letters = 0;

  /** The parser, once it reads: what it tells below may stop it. */
  const reading: { parser?: Parser } = {};
  /** Stops reading the page here. */
  const stop = () => {
    full = true;
    reading.parser?.pause();
  };
  const top = (): Box => boxes[boxes.length - 1]!;
  const spend = (n: number) => {
    used += n;
    if (used > budget) stop();
  };
  const flush = (b: Box = top()) => {
    const line = b.run.trimEnd();
    b.run = '';
    if (!line) return;
    b.lines.push(b.lead + line);
    b.lead = '';
    spend(1);
  };
  const gap = (b: Box = top()) => {
    if (b.lines.length && b.lines[b.lines.length - 1] !== '') b.lines.push('');
  };
  /** Words that stay in the line being written, apart from what is next to them. */
  const put = (text: string, b: Box = top()) => {
    if (b.run && !b.run.endsWith(' ')) b.run += ' ';
    b.run += `${text} `;
  };
  /** A note in the place of something that is not text. */
  const say = (note: string) => {
    put(note);
    spend(note.length + 2);
  };
  /** The page's own text. */
  const write = (data: string) => {
    const b = top();
    if (pre) {
      // As written: its line breaks are lines, its spaces stay.
      const parts = data.replace(INVISIBLE, '').split(/\r\n?|\n/);
      for (const [i, part] of parts.entries()) {
        if (i) flush(b);
        b.run += part;
      }
      letters += data.replace(NOT_LETTERS, '').length;
      spend(data.length);
      return;
    }
    let text = data.replace(INVISIBLE, '').replace(/\s+/g, ' ');
    if (!b.run || b.run.endsWith(' ')) text = text.trimStart();
    if (!text) return;
    b.run += text;
    letters += text.replace(NOT_LETTERS, '').length;
    spend(text.length);
  };

  /** Ends writing in a box (a cell, a caption), and in any left open inside it. */
  const leave = (b: Box) => {
    if (!boxes.includes(b)) return;
    while (boxes.length > 1) {
      const last = boxes.pop()!;
      flush(last);
      last.lead = '';
      if (last === b) return;
    }
  };
  const closeCell = (t: Table) => {
    if (!t.cell) return;
    leave(t.cell.box);
    t.cell = null;
  };
  const closeCaption = (t: Table) => {
    if (!t.caption) return;
    leave(t.caption);
    t.captionText = flat(t.caption.lines);
    t.caption = null;
  };
  const closeRow = (t: Table) => {
    closeCell(t);
    const row = t.row;
    t.row = null;
    // A row without a word (a spacer) is not a row of the table.
    if (row?.some((c) => c.box.lines.some(Boolean))) t.rows.push(row);
  };
  const closeTable = () => {
    const t = tables.pop()!;
    closeCaption(t);
    closeRow(t);
    const parent = tables[tables.length - 1];
    const into = top();
    const cells = grid(t.rows);
    let columns = 0;
    let chars = 0;
    for (const row of cells) {
      columns = Math.max(columns, row.length);
      for (const cell of row) chars += cell.length;
    }
    if (!cells.length) return;
    if (parent?.cell && !t.nested && !t.absorbed && !t.more && !t.captionText && cells.length <= 2 && chars <= TINY_TABLE_CHARS) {
      for (const row of cells) for (const cell of row) if (cell) put(cell, into);
      parent.absorbed = true;
      return;
    }
    if (parent) parent.nested = true;
    flush(into);
    into.lead = '';
    const kept = [t.more ? `first ${t.rows.length} of ${t.rows.length + t.more} rows` : '', t.wide ? `first ${MAX_TABLE_COLUMNS} columns` : ''].filter(Boolean).join(', ');
    if (t.nested || columns <= 1) {
      // It lays the page out (or is a list in one column): what its cells hold, in the page's order.
      if (t.captionText) into.lines.push(t.captionText);
      for (const row of t.rows) {
        for (const cell of row) {
          for (const line of cell.box.lines) {
            if (line) into.lines.push(line);
            else gap(into);
          }
        }
      }
      if (kept) into.lines.push(`[Table cut: ${kept}.]`);
      return;
    }
    gap(into);
    if (t.captionText || kept) into.lines.push(`Table${t.captionText ? `: ${t.captionText}` : ''}${kept ? ` (${kept})` : ''}`);
    // Its first rows are its header when every cell of them is one.
    let head = 0;
    while (head < t.rows.length && t.rows[head]!.every((c) => c.head)) head++;
    for (const [i, row] of cells.entries()) {
      into.lines.push(`| ${row.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`);
      if (i === head - 1 && head < cells.length) into.lines.push(`|${' --- |'.repeat(columns)}`);
    }
    gap(into);
  };

  const image = (a: Record<string, string>) => {
    const alt = a['alt'];
    // An empty alt says the picture adds nothing; none at all says nothing, and a picture of some size may be a chart.
    if (alt !== undefined) {
      if (tidy(alt)) say(`[image: ${clip(tidy(alt), 120)}]`);
      return;
    }
    const small = [a['width'], a['height']].some((v) => v !== undefined && parseInt(v, 10) < MIN_PICTURE);
    if (!small) say('[image]');
  };
  const field = (a: Record<string, string>) => {
    if (NOT_FIELDS.has((a['type'] ?? 'text').toLowerCase())) return;
    const value = tidy(a['value'] ?? '') || tidy(a['placeholder'] ?? '');
    if (value) say(`[field: ${clip(value, 80)}]`);
  };
  const skip = (isHidden = false) => {
    skipFrom = depth;
    skipHidden = isHidden;
  };

  const open = (name: string, a: Record<string, string>) => {
    depth++;
    if (full) return;
    if (depth > MAX_DEPTH) return stop();
    if (skipFrom) {
      if (skipHidden && !codeFrom && (name === 'script' || name === 'style' || name === 'template')) codeFrom = depth;
      return;
    }
    if (svgFrom) {
      if (SVG_TEXT.has(name.toLowerCase())) svgText++;
      return;
    }
    if (selectFrom) {
      if (name === 'option') {
        option = '';
        optionChosen = a['selected'] !== undefined;
      }
      return;
    }
    // The whole page is never taken as hidden: one that shows itself with code starts that way.
    if (name !== 'html' && name !== 'body' && (a['hidden'] !== undefined || HIDDEN.test(a['style'] ?? ''))) return skip(true);
    if (name === 'title') {
      if (title !== null) return skip();
      title = '';
      inTitle = true;
      return;
    }
    if (name === 'svg') {
      svgFrom = depth;
      svgText = 0;
      drawing = '';
      return;
    }
    if (name === 'select') {
      selectFrom = depth;
      options = [];
      optionCount = 0;
      option = null;
      chosen = '';
      return;
    }
    if (name === 'canvas') {
      say(CANVAS_NOTE);
      return skip();
    }
    if (SKIPPED.has(name)) return skip();
    if (name === 'img') return image(a);
    if (name === 'input') return field(a);
    if (name === 'br') return flush();

    if (name === 'table') {
      flush();
      tables.push({ depth, rows: [], row: null, rowDepth: 0, cell: null, caption: null, captionDepth: 0, captionText: '', inHead: false, more: 0, wide: false, nested: false, absorbed: false });
      return spend(8);
    }
    const t = tables[tables.length - 1];
    if (t) {
      if (name === 'thead') t.inHead = true;
      if (name === 'tr') {
        closeRow(t);
        if (t.rows.length >= MAX_TABLE_ROWS) {
          mutedRow = t;
          mutedSeen = false;
          return skip();
        }
        t.row = [];
        t.rowDepth = depth;
        return spend(2);
      }
      if (name === 'td' || name === 'th') {
        closeCell(t);
        t.row ??= [];
        if (t.row.length >= MAX_TABLE_COLUMNS) {
          t.wide = true;
          return skip();
        }
        t.cell = { box: newBox(), head: name === 'th' || t.inHead, cols: span(a['colspan'], MAX_TABLE_COLUMNS), rows: span(a['rowspan'], MAX_TABLE_ROWS), depth };
        t.row.push(t.cell);
        boxes.push(t.cell.box);
        return spend(3);
      }
      if (name === 'caption' && !t.caption && !t.cell) {
        t.caption = newBox();
        t.captionDepth = depth;
        boxes.push(t.caption);
        return;
      }
    }

    const heading = HEADING.exec(name);
    if (heading) {
      flush();
      gap();
      top().lead = `${'#'.repeat(Number(heading[1]))} `;
    } else if (name === 'li') {
      flush();
      top().lead = `${'  '.repeat(Math.min(Math.max(lists - 1, 0), MAX_LIST_INDENT))}- `;
    } else if (name === 'ul' || name === 'ol') {
      flush();
      lists++;
    } else if (name === 'pre') {
      flush();
      gap();
      pre++;
    } else if (PARAGRAPHS.has(name)) {
      flush();
      gap();
    } else if (BLOCKS.has(name)) {
      flush();
    }
  };

  const close = (name: string) => {
    const at = depth--;
    if (full) return;
    if (skipFrom) {
      if (at === codeFrom) codeFrom = 0;
      if (at !== skipFrom) return;
      skipFrom = 0;
      skipHidden = false;
      codeFrom = 0;
      if (mutedRow && mutedSeen) mutedRow.more++;
      mutedRow = null;
      return;
    }
    if (svgFrom) {
      if (at === svgFrom) {
        svgFrom = 0;
        // A drawing with words in it (a chart's labels and figures); one without is an icon.
        const words = tidy(drawing);
        if (words) say(`[drawing: ${clip(words, MAX_DRAWING_CHARS)}]`);
      } else if (SVG_TEXT.has(name.toLowerCase())) {
        svgText--;
        drawing += ' ';
      }
      return;
    }
    if (selectFrom) {
      if (at === selectFrom) {
        selectFrom = 0;
        if (optionCount) {
          const rest = optionCount - options.length;
          say(`[list of choices: ${options.join(', ')}${rest > 0 ? ` and ${rest} more` : ''}${chosen ? `; chosen: ${chosen}` : ''}]`);
        }
      } else if (name === 'option' && option !== null) {
        const text = clip(tidy(option), 80);
        option = null;
        if (text) {
          optionCount++;
          if (options.length < MAX_OPTIONS) options.push(text);
          if (optionChosen && !chosen) chosen = text;
        }
      }
      return;
    }
    if (inTitle) {
      inTitle = false;
      return;
    }
    const t = tables[tables.length - 1];
    if (t) {
      if (t.cell?.depth === at) return closeCell(t);
      if (t.caption && t.captionDepth === at) return closeCaption(t);
      if (t.row && t.rowDepth === at) return closeRow(t);
      if (t.depth === at) return closeTable();
      if (name === 'thead') t.inHead = false;
    }
    if (HEADING.test(name) || name === 'li') {
      flush();
      top().lead = '';
    } else if (name === 'ul' || name === 'ol') {
      flush();
      lists = Math.max(lists - 1, 0);
    } else if (name === 'pre') {
      flush();
      pre = Math.max(pre - 1, 0);
      gap();
    } else if (PARAGRAPHS.has(name)) {
      flush();
      gap();
    } else if (BLOCKS.has(name)) {
      flush();
    }
  };

  const text = (raw: string) => {
    if (full) return;
    // One run of text longer than everything that is kept: its start is enough.
    const data = raw.length > budget ? raw.slice(0, budget + 1) : raw;
    if (skipFrom) {
      if (mutedRow) mutedSeen ||= /\S/.test(data);
      else if (skipHidden && !codeFrom) hidden += data.replace(INVISIBLE, '').replace(/\s+/g, '').length;
      return;
    }
    if (inTitle) {
      if (title!.length < MAX_TITLE_CHARS) title += data;
    } else if (svgFrom) {
      if (svgText > 0 && drawing.length < MAX_DRAWING_CHARS * 2) drawing += data;
    } else if (selectFrom) {
      if (option !== null && option.length < 200) option += data;
    } else {
      write(data);
    }
  };

  const parser = new Parser({ onopentag: open, onclosetag: close, ontext: text });
  reading.parser = parser;
  parser.write(html);
  // Ending it closes the tags left open; a page whose reading stopped is left as it is.
  if (!full) parser.end();
  // A page cut short leaves tables open: they are written with what they have.
  while (tables.length) closeTable();
  flush(root);

  let body = root.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const cut = full || body.length > maxChars;
  if (body.length > maxChars) {
    // At the end of a line when one ends near there.
    const line = body.lastIndexOf('\n', maxChars);
    body = body.slice(0, line > maxChars * 0.9 ? line : maxChars).trimEnd();
  }
  return { title: clip(tidy(title ?? ''), MAX_TITLE_CHARS), text: body, letters, hidden, cut };
}
