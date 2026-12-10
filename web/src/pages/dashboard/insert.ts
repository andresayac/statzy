import type { ComponentAttribute, ComponentSpec } from '../../api';
import { listItems, SYNTAX_RULES, type AttributeSyntax } from '../../../../src/shared/attribute-syntax';

/**
 * A block added by hand from the studio's library: the component's example
 * turned to the page's data. The data source becomes the one chosen; each
 * column the component needs is a column of that source of the kind it
 * expects (a number for a value, a date for a day, a text for a name); what
 * only fits the example's data (its headers, its tones) is left out, for the
 * block's controls to set, unless the component needs it: then the example's,
 * when what it names is in this data. Saving checks it like any draft.
 */

export interface Column {
  name: string;
  type: string;
}

type Kind = 'number' | 'time' | 'text';

const NUMBER = /int|float|double|decimal|numeric|real|number|money/i;
const TIME = /date|time/i;
const kindOf = (type: string): Kind => (TIME.test(type) ? 'time' : NUMBER.test(type) ? 'number' : 'text');

/** Attributes that take a measure, a moment, whatever the component. */
const MEASURES = new Set(['value', 'y', 'bars', 'lines', 'size', 'goal', 'compare', 'compare-value', 'from', 'to', 'visitors', 'conversions', 'amount', 'target']);
const MOMENTS = new Set(['date', 'day', 'start', 'end', 'time', 'at']);
/** Attributes that list columns to show side by side, as a table's. */
const LISTS = new Set(['columns', 'fields']);
/** Components whose x is time, and those whose x is a measure. */
const TIME_X = new Set(['pt-line-chart', 'pt-combo-chart', 'pt-sparkline', 'pt-pace', 'pt-metric-list']);
const NUMBER_X = new Set(['pt-scatter']);
/** Components that take one sentence or so more room than a third of the page. */
const FULL = new Set(['pt-table', 'pt-pivot', 'pt-tree', 'pt-board', 'pt-timeline', 'pt-month', 'pt-cohort', 'pt-sankey', 'pt-status', 'pt-calendar', 'pt-feed']);
const SMALL = new Set(['pt-kpi', 'pt-sparkline', 'pt-progress', 'pt-pace']);

/** What kind of column an attribute of a component expects. */
function wanted(tag: string, name: string): Kind {
  if (MEASURES.has(name)) return 'number';
  if (MOMENTS.has(name)) return 'time';
  if (name === 'x') return TIME_X.has(tag) ? 'time' : NUMBER_X.has(tag) ? 'number' : 'text';
  return 'text';
}

/** A column of the kind asked for that the block does not use yet; else any unused one; else the first. */
function pick(columns: Column[], kind: Kind, used: Set<string>): string | undefined {
  const free = columns.filter((c) => !used.has(c.name));
  const found = free.find((c) => kindOf(c.type) === kind) ?? (kind === 'text' ? free.find((c) => kindOf(c.type) === 'time') : undefined) ?? free[0] ?? columns[0];
  if (found) used.add(found.name);
  return found?.name;
}

/** How wide a new block of a component starts. */
export function widthFor(tag: string): 'full' | 'half' | 'third' {
  return FULL.has(tag) ? 'full' : SMALL.has(tag) ? 'third' : 'half';
}

/** A name not taken by a block of the page: "Sales", "Sales 2"… */
export function freeName(wish: string, taken: readonly string[]): string {
  const base = wish.replace(/\s+/g, ' ').trim().slice(0, 56) || 'Block';
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base} ${i}`)) return `${base} ${i}`;
}

/** The name a new data source reading `dataset` takes in the page: the dataset's, or with a number when the page uses it for another. */
export function sourceName(dataset: string, page: Record<string, { dataset: string }>): string {
  const base = dataset.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, '_$&').slice(0, 56);
  if (!page[base] || page[base].dataset === dataset) return base;
  for (let i = 2; ; i++) {
    const name = `${base}_${i}`;
    if (!page[name] || page[name].dataset === dataset) return name;
  }
}

/** The value an attribute gets when nothing on the page says otherwise. */
function settled(attr: ComponentAttribute, example: string | null, title: string): string | null {
  switch (attr.type) {
    case 'string':
      return title;
    case 'enum':
      return example && attr.values?.includes(example) ? example : (attr.values?.[0] ?? null);
    case 'number':
      return example ?? (attr.min !== undefined ? String(attr.min) : '1');
    case 'boolean':
      return '';
    case 'format':
      return example && !example.includes(':') ? example : 'num';
    default:
      return null;
  }
}

/** Whether a value written in a small language reads right, naming only columns of this data. */
function fits(syntax: AttributeSyntax, value: string, columns: Column[]): boolean {
  const items = listItems(value);
  return (
    items.length > 0 &&
    items.every((item) => {
      const named = SYNTAX_RULES[syntax].read(item);
      return named !== null && named.every((c) => columns.some((col) => col.name === c));
    })
  );
}

const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The markup of a block's content: the component of `spec` reading `source`,
 * with `columns` (the source's, with their types). Null when the example has
 * no element of the component to start from.
 */
export function blockContent(spec: ComponentSpec & { example: string }, source: string, columns: Column[], title: string): string | null {
  const doc = new DOMParser().parseFromString(`<body>${spec.example}</body>`, 'text/html');
  const el = doc.body.querySelector(spec.tag);
  if (!el) return null;
  const used = new Set<string>();
  const attrs: [string, string][] = [];
  const names = Object.entries(spec.attributes);
  // The data first, then what reads it, in the manifest's order.
  for (const [name, attr] of names) {
    const fromExample = el.getAttribute(name);
    if (attr.type === 'data') {
      if (attr.required || fromExample !== null) attrs.push([name, source]);
    } else if (attr.type === 'column') {
      // A column the component needs, or one its example shows (a chart's series stays out: it splits it in lines).
      if (!attr.required) continue;
      const column = pick(columns, wanted(spec.tag, name), used);
      if (column) attrs.push([name, column]);
    } else if (attr.type === 'columns') {
      if (!attr.required && fromExample === null) continue;
      // A table's columns: all of them, up to a dozen. A chart's series or a tree's levels: what fits, one to start with.
      if (LISTS.has(name)) attrs.push([name, columns.slice(0, 12).map((c) => c.name).join(',')]);
      else {
        const column = pick(columns, wanted(spec.tag, name), used);
        if (column) attrs.push([name, column]);
      }
    } else if (name === 'title' && attr.type === 'string') {
      attrs.push([name, title]);
    } else if (attr.type === 'string' && attr.syntax) {
      if (attr.required && fromExample !== null && fits(attr.syntax, fromExample, columns)) attrs.push([name, fromExample]);
    } else if (attr.type === 'format' && fromExample !== null) {
      const value = settled(attr, fromExample, title);
      if (value !== null) attrs.push([name, value]);
    } else if (attr.required) {
      const value = settled(attr, fromExample, title);
      if (value !== null) attrs.push([name, value]);
    }
  }
  const tag = `<${spec.tag}${attrs.map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escape(v)}"`)).join('')}></${spec.tag}>`;
  // What wraps it in the example (a row of figures) stays around it; anything else beside it goes.
  const wrapper = el.parentElement && el.parentElement !== doc.body ? el.parentElement : null;
  if (!wrapper) return tag;
  const opening = wrapper.outerHTML.slice(0, wrapper.outerHTML.indexOf('>') + 1);
  return `${opening}${tag}</${wrapper.tagName.toLowerCase()}>`;
}
