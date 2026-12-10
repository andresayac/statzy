import { parseFormatSpec } from './template.js';

/**
 * The small languages some text attributes of components are written in: a
 * table's formats="revenue:money", lights="margin:up:0.3:0.15", ratios="ctr =
 * clicks / impressions * 100"… A string attribute says which with "syntax" in
 * its component's manifest. The same readers serve the page's check when it is
 * saved (a mistake is said then, not to every viewer as an error box) and the
 * component when it draws.
 */

export const ATTRIBUTE_SYNTAXES = [
  'column-formats',
  'name-formats',
  'column-pairs',
  'column-values',
  'input-columns',
  'lights',
  'compare',
  'ratios',
  'tones',
  'better',
  'dates',
  'colors',
] as const;
export type AttributeSyntax = (typeof ATTRIBUTE_SYNTAXES)[number];

/** Colours of the page a part can be given by name (a table's split-colors). */
export const PAGE_COLORS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'neutral', 'accent', 'good', 'bad', 'warn'];

const BETTER = ['up', 'down', 'none'];
const TONES = ['good', 'warn', 'bad'];

/** The items of a list attribute, as the frame gives them (ctx.list): comma separated, trimmed, none empty. */
export function listItems(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "name:rest", split at the first colon (at the last with `last`): null without a name before it. */
export function readPair(item: string, last = false): [string, string] | null {
  const i = last ? item.lastIndexOf(':') : item.indexOf(':');
  return i > 0 ? [item.slice(0, i).trim(), item.slice(i + 1).trim()] : null;
}

/** "column:value", or a column alone that is its own value. */
function readLoosePair(item: string): [string, string] {
  return readPair(item) ?? [item.trim(), item.trim()];
}

/** lights: column:up|down:good:warn, the thresholds numbers. */
export function readLight(item: string): { column: string; up: boolean; good: number; warn: number } | null {
  const parts = item.split(':').map((s) => s.trim());
  const good = Number(parts[2]);
  const warn = Number(parts[3]);
  if (parts.length !== 4 || !parts[0] || (parts[1] !== 'up' && parts[1] !== 'down') || parts[2] === '' || parts[3] === '' || !Number.isFinite(good) || !Number.isFinite(warn)) return null;
  return { column: parts[0], up: parts[1] === 'up', good, warn };
}

/** compare: column:previous_column, and up, down or none (the default) for which change is better. */
export function readCompare(item: string): { column: string; previous: string; better: 'up' | 'down' | 'none' } | null {
  const parts = item.split(':').map((s) => s.trim());
  const better = parts[2] || 'none';
  if (parts.length < 2 || parts.length > 3 || !parts[0] || !parts[1] || !BETTER.includes(better)) return null;
  return { column: parts[0], previous: parts[1], better: better as 'up' | 'down' | 'none' };
}

/** ratios: name = numerator / denominator, times a factor if any, each a column of the total row. */
export function readRatio(item: string): { name: string; num: string; den: string; factor: number } | null {
  const m = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*\/\s*([A-Za-z_]\w*)(?:\s*\*\s*([0-9]+(?:\.[0-9]+)?))?$/.exec(item);
  return m ? { name: m[1]!, num: m[2]!, den: m[3]!, factor: m[4] ? Number(m[4]) : 1 } : null;
}

/** tones: a status and good, warn or bad, split at the last colon (a status may have one). */
export function readTone(item: string): { name: string; tone: 'good' | 'warn' | 'bad' } | null {
  const p = readPair(item, true);
  return p && TONES.includes(p[1]) ? { name: p[0], tone: p[1] as 'good' | 'warn' | 'bad' } : null;
}

/** better: a figure's name and up, down or none, split at the last colon. */
export function readBetter(item: string): { name: string; better: 'up' | 'down' | 'none' } | null {
  const p = readPair(item, true);
  return p && BETTER.includes(p[1]) ? { name: p[0], better: p[1] as 'up' | 'down' | 'none' } : null;
}

/** A day as a page writes it: 2026-12-25, read from the start as the component reads it. */
export function isWrittenDay(item: string): boolean {
  return /^\d{4}-\d{2}-\d{2}/.test(item.trim());
}

/** The currency column a format reads (money:currency), if any. */
function currencyColumn(format: string): string[] {
  const spec = parseFormatSpec(format);
  return spec?.currency && 'path' in spec.currency ? [spec.currency.path.at(-1)!] : [];
}

interface SyntaxRule {
  /** How it is written, for the message when an item is not. */
  example: string;
  /**
   * An item, read: the columns of the data it names that must be there (as the
   * component checks them when it draws), or null when it is not written right.
   */
  read: (item: string) => string[] | null;
}

export const SYNTAX_RULES: Record<AttributeSyntax, SyntaxRule> = {
  // A format for a column the data does not have formats nothing: one list may serve several tables.
  'column-formats': {
    example: 'revenue:money, rate:pct',
    read: (item) => {
      const p = readPair(item);
      return p && parseFormatSpec(p[1]) ? currencyColumn(p[1]) : null;
    },
  },
  'name-formats': {
    example: 'Revenue:money0, Margin:ratio',
    read: (item) => {
      const p = readPair(item, true);
      return p && parseFormatSpec(p[1]) ? [] : null;
    },
  },
  'column-pairs': {
    example: 'campaign:campaign_id',
    read: (item) => readPair(item),
  },
  'column-values': {
    example: 'leads:all, contacted:contacted',
    read: (item) => [readLoosePair(item)[0]],
  },
  'input-columns': {
    example: 'campaign_ref, brand:brand_name',
    read: (item) => [readLoosePair(item)[1]],
  },
  lights: {
    example: 'margin:up:0.3:0.15, cpl:down:20:35',
    read: (item) => {
      const l = readLight(item);
      return l ? [l.column] : null;
    },
  },
  compare: {
    example: 'spend:spend_prev:none, cpc:cpc_prev:down',
    read: (item) => {
      const c = readCompare(item);
      return c ? [c.column, c.previous] : null;
    },
  },
  ratios: {
    example: 'ctr=clicks/impressions*100, cpc=spend/clicks',
    read: (item) => (readRatio(item) ? [] : null),
  },
  tones: {
    example: 'Paid:good, Late:warn, Failed:bad',
    read: (item) => (readTone(item) ? [] : null),
  },
  better: {
    example: 'Revenue:up, Cost:down',
    read: (item) => (readBetter(item) ? [] : null),
  },
  dates: {
    example: '2026-12-25, 2027-01-01',
    read: (item) => (isWrittenDay(item) ? [] : null),
  },
  colors: {
    example: `s6, s1, neutral (one of ${PAGE_COLORS.join(', ')})`,
    read: (item) => (PAGE_COLORS.includes(item) ? [] : null),
  },
};
