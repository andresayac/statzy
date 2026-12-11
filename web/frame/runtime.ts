/**
 * Runs inside the sandboxed dashboard frame (opaque origin, no network).
 * The parent page sends {type:'render', html, data, filters, theme, locale, tab, rev};
 * this script turns the template into DOM and asks plugin components to draw.
 * The frame can only ask the parent for two things: open a detail list
 * ({type:'drill'}) and download a data source ({type:'download'}). In
 * selection mode it also tells the parent what the person clicked
 * ({type:'select'}): which numbered element of the page, and the data it shows.
 * In edit mode it sends each change ({type:'edit', edit, rev}) with the rev of
 * the drawing it was made on. A drawing that throws is reported as {type:'error'}.
 */
import { FRAME_MAX_HEIGHT, type EditableTable, type RenderMessage } from '../../src/shared/frame-protocol.js';
import '@fontsource-variable/geist/index.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import './frame.css';
import {
  BINDING,
  bindingHeads,
  EACH,
  evaluate,
  exprRefs,
  WIDTHS,
  aggregate,
  compare,
  compactValue,
  formatValue,
  isAggregate,
  parseBinding,
  parseCondition,
  ACCENTS,
  cleanLook,
  currencyCodes,
  DEFAULT_CURRENCY,
  isCurrency,
  MONEY_FORMATS,
  parseFormatSpec,
  rowFilter,
  toNumber,
  type FormatSpec,
  type Look,
  kindOfType,
} from '../../src/shared/template.js';
import { PLATFORM_CONTRACT } from '../../src/shared/contract.js';
import { cleanDesign, DEFAULT_PALETTE, designVariables, MAX_PALETTE, themeColors, type DesignTokens } from '../../src/shared/design.js';
import { countUp, finishCounting, present, type Presenter } from './present.js';
import type { ColumnKind, ComponentContext, ComponentImpl, ComponentSize, DownloadView, SelectionPoint, Table, Theme } from '../../src/shared/component-context.js';
import { EVENT_KINDS, type TeamEvent } from '../../src/shared/api/events.js';
import { ALLOWED_TAGS, TEXT_TAGS, WIDTH_ORDER } from '../../src/shared/blocks.js';
import { linkHost, linkTarget } from '../../src/shared/links.js';
import { MESSAGES } from './messages.js';
import { pictureOf, SNAPSHOT_MAX_ELEMENTS, SNAPSHOT_MAX_SIDE, styledCopy } from './snapshot.js';
import { chartsLater, loadCharts, needsCharts } from './charts.js';
export type { ColumnKind, ComponentContext, ComponentImpl, ComponentSize, DownloadView, SelectionPoint, Table, Theme };

type Column = { name: string; type: string };

type SourcePayload = { columns: Column[]; rows: unknown[][]; truncated: boolean } | { error: string };
type DateRange = { from: string; to: string; preset: string; previous_from: string; previous_to: string };

/** A width as a size class, the same for every component (see ComponentContext.size). */
export function sizeOf(width: number): ComponentSize {
  return width < 320 ? 'xs' : width < 480 ? 'sm' : width < 720 ? 'md' : 'lg';
}


declare global {
  interface Window {
    platform: { version: number; defineComponent(tag: string, impl: ComponentImpl): void };
    echarts?: unknown;
  }
}

const TEMPLATE_ATTRS = new Set(['data-each', 'data-if', 'data-when', 'data-when-style', 'data-block', 'data-width', 'data-tab', 'data-description', 'data-if-off', 'data-when-off']);
/** The class the frame gives every component element (it is not part of the page). */
const COMPONENT_CLASS = 'pt-component';

/** The number in a value a message gets (a count, maybe already written as "1,234" or "1.234"). */
function countOf(value: string | number | undefined): number | null {
  if (typeof value === 'number') return value;
  if (value === undefined) return null;
  const digits = String(value).replace(/[^\d-]/g, '');
  return digits ? Number(digits) : null;
}

/**
 * A message of the frame in the page's language. {name} puts a value in; {name|one|other} picks the
 * word that agrees with the number in that value ("1 value", "3 values"), by the language's rules.
 */
function translate(key: string, vars: Record<string, string | number> = {}, fallback?: string): string {
  const text = MESSAGES[language]?.[key] ?? MESSAGES['en']![key] ?? fallback ?? key;
  const rules = new Intl.PluralRules(language);
  return text
    .replace(/\{(\w+)\|([^|}]*)\|([^}]*)\}/g, (_m, name: string, one: string, other: string) => {
      const n = countOf(vars[name]);
      return n !== null && rules.select(n) === 'one' ? one : other;
    })
    .replace(/\{(\w+)\}/g, (_m, name: string) => String(vars[name] ?? `{${name}}`));
}


/** Rows and columns a view sent to the page carries at most: a table reads 5,000 rows of a source. */
const VIEW_ROWS = 5_000;
const VIEW_COLUMNS = 100;

/** A view as the page gets it: plain values, in arrays, within bounds. */
function viewOf(view: DownloadView): { columns: string[]; headers: string[]; rows: unknown[][] } {
  const columns = (Array.isArray(view.columns) ? view.columns : []).slice(0, VIEW_COLUMNS).map(String);
  const headers = columns.map((c, i) => String(view.headers?.[i] ?? c));
  const plain = (v: unknown) => (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean' ? (v ?? null) : String(v));
  const rows = (Array.isArray(view.rows) ? view.rows : []).slice(0, VIEW_ROWS).map((r) => columns.map((c) => plain(r?.[c])));
  return { columns, headers, rows };
}

function toParent(message: Record<string, unknown>) {
  window.parent.postMessage(message, '*');
}

/** Values for a detail list's inputs: plain text, never formatted. */
function drillInputs(values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (v !== null && v !== undefined) out[k] = String(v);
  return out;
}

function openDrill(name: string, inputs: Record<string, unknown> = {}, title?: string) {
  toParent({ type: 'drill', name, inputs: drillInputs(inputs), ...(title ? { title } : {}) });
}

/** Makes an element open a detail list on click or with the keyboard. */
function makeDrillable(el: HTMLElement, open: () => void) {
  el.classList.add('pt-drill');
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  if (!el.title) el.title = translate('drill.hint');
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
}

/** Asks the page to set its filters to these values and, with a tab, to open it. */
function openFiltered(values: Record<string, unknown> = {}, tab?: string) {
  toParent({ type: 'filter', values: drillInputs(values), ...(tab ? { tab } : {}) });
}

/** Makes an element set the page's filters (and open a tab) on click or with the keyboard. */
function makeLink(el: HTMLElement, open: () => void) {
  el.classList.add('pt-filter-link');
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  if (!el.title) el.title = translate('link.hint');
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    open();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
}

/** Makes a link ask the page to open its address (in a new tab, after saying where it leads), on click or with Enter. */
function makeExternal(el: HTMLElement, url: URL) {
  el.classList.add('pt-link');
  el.tabIndex = 0;
  el.setAttribute('role', 'link');
  if (!el.title) el.title = translate('link.opens', { host: url.hostname });
  const open = () => toParent({ type: 'open-link', url: url.href });
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    open();
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      open();
    }
  });
}

const registry = new Map<string, ComponentImpl>();
window.platform = {
  // The contract components are written for (src/shared/contract.ts).
  version: PLATFORM_CONTRACT,
  // A plugin that registers wrongly is told so in the console, rather than its component silently missing.
  defineComponent(tag, impl) {
    if (typeof tag !== 'string' || !/^pt-[a-z][a-z0-9-]*$/.test(tag)) {
      console.warn(`defineComponent: "${String(tag)}" is not a component name; use pt- and lower-case letters, digits and dashes.`);
    } else if (!impl || typeof impl.render !== 'function') {
      console.warn(`defineComponent: <${tag}> needs an object with a render(ctx) function.`);
    } else if (registry.has(tag)) {
      console.warn(`defineComponent: <${tag}> is already defined; the first definition stays.`);
    } else {
      registry.set(tag, impl);
    }
  },
};

/**
 * What one drawing of the page knows: its data, and what each element and component was drawn from. render()
 * starts a new one for every page it draws, so nothing of the page before it stays.
 */
interface PageState {
  /** The page's data sources, by name. */
  tables: Map<string, Table>;
  /** What each drawn component asked to be undone before it is drawn again (its chart, its observers). */
  cleanups: Map<HTMLElement, (() => void)[]>;
  /** The components of the page, in its order, waiting to be drawn. */
  pending: HTMLElement[];
  /** What each column holds, per data source. */
  kinds: WeakMap<Table, Map<string, ColumnKind>>;
  /**
   * The currency codes in a column of some rows (or of one row), worked out once
   * per rows array: checking a code builds an Intl.NumberFormat, and a money
   * column would otherwise check every row each time a cell is formatted.
   */
  codeCache: WeakMap<object, Map<string, string[]>>;
  /** A data source with only the rows a where lets through, worked out once per source and condition. */
  filteredCache: WeakMap<Table, Map<string, Table>>;
  /** Data source of each row object. */
  rowSource: WeakMap<object, string>;
  /** The loop rows (outermost first) a drawn element was made with. */
  drawnRows: WeakMap<Element, Record<string, unknown>[]>;
  /** The template element a drawn element was made from. */
  templateOf: WeakMap<Element, Element>;
  /** Parts of components that show one data point. */
  marks: WeakMap<Element, SelectionPoint>;
  /** The data point under the pointer, per component. */
  hovered: WeakMap<Element, SelectionPoint | null>;
}

function newPageState(tables = new Map<string, Table>()): PageState {
  const rowSource = new WeakMap<object, string>();
  for (const [name, table] of tables) for (const row of table.rows) rowSource.set(row, name);
  return {
    tables,
    cleanups: new Map(),
    pending: [],
    kinds: new WeakMap(),
    codeCache: new WeakMap(),
    filteredCache: new WeakMap(),
    rowSource,
    drawnRows: new WeakMap(),
    templateOf: new WeakMap(),
    marks: new WeakMap(),
    hovered: new WeakMap(),
  };
}

let pageState = newPageState();
/** The page's filters: date and number ranges by their fields, and what-if parameters as numbers (lists and searches feed the data only). */
let filters: Record<string, DateRange | { from: number | null; to: number | null } | number> = {};
/** The images the page shows (pt-image), as data: addresses by their id. */
let assets: Record<string, string> = Object.create(null) as Record<string, string>;
/** The team's calendar for the days the page shows (to members only), checked: days, words and kinds it knows. */
let events: TeamEvent[] = [];
const EVENT_KIND_SET = new Set<string>(EVENT_KINDS);

/** The events of a render message that are events: anything else is dropped. */
function eventsOf(list: unknown): TeamEvent[] {
  if (!Array.isArray(list)) return [];
  const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return list
    .filter((e): e is TeamEvent => {
      if (!e || typeof e !== 'object') return false;
      const x = e as Record<string, unknown>;
      return day(x['day']) && (x['end_day'] === null || x['end_day'] === undefined || day(x['end_day'])) && typeof x['label'] === 'string' && EVENT_KIND_SET.has(String(x['kind']));
    })
    .slice(0, 1000)
    .map((e) => ({ day: e.day, end_day: e.end_day ?? null, label: e.label.slice(0, 80), kind: e.kind }));
}
let locale = 'en-US';
/** The language of the components' words (en, es): the viewer's, which may differ from how numbers are written. */
let language = 'en';
/** What the person looking may change (see RenderMessage.edits). */
let edits: Record<string, EditableTable> = {};
/** Changes asked of the parent, by their number, waiting for its answer. */
const editsWaiting = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
let editCount = 0;
let currency = DEFAULT_CURRENCY;

function runCleanups(list: (() => void)[] | undefined) {
  for (const fn of list ?? []) {
    try {
      fn();
    } catch {
      // A component's cleanup failing must not stop the others.
    }
  }
}

// ---- column kinds ---------------------------------------------------------------


/** What a column holds: by its type, or, when the type names none of the kinds, by its first value. */
function columnKind(table: Table, column: string): ColumnKind {
  let known = pageState.kinds.get(table);
  if (!known) pageState.kinds.set(table, (known = new Map()));
  let kind = known.get(column);
  if (kind) return kind;
  kind = kindOfType(table.columns.find((c) => c.name === column)?.type ?? '') ?? 'text';
  if (kind === 'text') {
    const first = table.rows.find((r) => r[column] !== null && r[column] !== undefined && r[column] !== '')?.[column];
    if (typeof first === 'number') kind = 'number';
  }
  known.set(column, kind);
  return kind;
}

type Scope = Map<string, Record<string, unknown>>;

/** A value the object holds itself: a column named "constructor" or "__proto__" never reaches Object's own. */
function own(obj: object | null | undefined, key: string): unknown {
  return obj && Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function lookup(path: string[], scope: Scope, agg?: string): unknown {
  const [head, ...rest] = path;
  if (!head) return undefined;
  if (head === 'filters') {
    const f = own(filters, rest[0] ?? '');
    // A what-if parameter is a number, read whole.
    if (typeof f === 'number') return rest.length === 1 ? f : undefined;
    return f && typeof f === 'object' ? own(f, rest[1] ?? '') : undefined;
  }
  const row = scope.get(head);
  if (row) return own(row, rest[0] ?? '');
  const table = pageState.tables.get(head);
  if (!table || table.error) return undefined;
  const column = rest[0] ?? '';
  if (agg) return aggregate(table.rows.map((r) => own(r, column)), agg as Parameters<typeof aggregate>[1]);
  return own(table.rows[0], column);
}

/** What a style may receive from the data: a plain number, or a short word such as #e05a2b or 45.5; anything else is 0. */
const STYLE_WORD = /^[\w#.%-]{1,40}$/;

function styleValue(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  if (typeof value === 'string' || typeof value === 'boolean') {
    const text = String(value).trim();
    return STYLE_WORD.test(text) ? text : '0';
  }
  return '0';
}

/**
 * Replaces bindings with formatted values. "style" never formats (a number in
 * the viewer's language, 45,5, would break the declaration): numbers stay plain
 * and other values pass only as one short word, else 0. "value" keeps plain
 * values (null becomes empty), for inputs.
 */
function fill(text: string, scope: Scope, mode: 'text' | 'style' | 'value' | 'url' = 'text'): string {
  BINDING.lastIndex = 0;
  return text.replace(BINDING, (_all, expr: string, pipes: string) => {
    const b = parseBinding(expr, pipes);
    if (typeof b === 'string') return mode === 'style' ? '0' : '';
    // A calculation: worked out from its figures, with numbers only.
    const value = b.expr ? evaluate(b.expr, (ref) => lookup(ref.path, scope, ref.aggregate)) : lookup(b.path, scope, b.aggregate);
    if (mode === 'style') return styleValue(value);
    // In a link's address each value is one piece of it: a / or a ? in the data never changes where it leads.
    if (mode === 'url') return value === null || value === undefined ? '' : encodeURIComponent(String(value));
    if (mode === 'value' && !b.format) return value === null || value === undefined ? '' : String(value);
    let code = currency;
    if (b.currency && 'code' in b.currency) code = b.currency.code;
    else if (b.currency) {
      const codes = bindingCurrencies(b.currency.path, scope, b.aggregate ? b.path[0] : undefined);
      // Amounts in different currencies are never added up into one figure.
      if (codes.length > 1) return mode === 'text' ? translate('money.mixed') : '';
      if (codes[0]) code = codes[0];
    }
    return formatValue(value, b.format, locale, code);
  });
}

/** The cut-off data source a binding combines the rows of (sum, avg, count…), if any. */
function partialSource(expr: string, pipes: string, scope: Scope): Table | null {
  const b = parseBinding(expr, pipes);
  if (typeof b === 'string') return null;
  // A calculation is partial when one of its figures is.
  const refs = b.expr ? exprRefs(b.expr) : [{ path: b.path, aggregate: b.aggregate }];
  for (const ref of refs) {
    if (!ref.aggregate || ref.aggregate === 'first') continue;
    const head = ref.path[0] ?? '';
    if (head === 'filters' || scope.has(head)) continue;
    const table = pageState.tables.get(head);
    if (table && !table.error && table.truncated) return table;
  }
  return null;
}

/**
 * Text with bindings, as nodes. A figure that combines the rows of a data source
 * that was cut off ({{orders.total|sum}} over the first 5,000 rows) is marked,
 * with the reason as its title, so it does not pass for the whole total.
 */
function fillNodes(text: string, scope: Scope): Node[] {
  const out: Node[] = [];
  let plain = '';
  let at = 0;
  BINDING.lastIndex = 0;
  for (const m of text.matchAll(BINDING)) {
    const index = m.index ?? 0;
    plain += text.slice(at, index);
    at = index + m[0].length;
    const value = fill(m[0], scope);
    const cut = partialSource(m[1] ?? '', m[2] ?? '', scope);
    if (!cut) {
      plain += value;
      continue;
    }
    if (plain) out.push(document.createTextNode(plain));
    plain = '';
    const mark = document.createElement('span');
    mark.className = 'pt-partial';
    mark.title = translate('data.truncatedTotal', { n: formatValue(cut.rows.length, 'int', locale) });
    // Without a pointer to hover, a tap shows why the figure is marked.
    mark.dataset['why'] = mark.title;
    mark.addEventListener('click', () => mark.classList.toggle('pt-open'));
    mark.textContent = value;
    out.push(mark);
  }
  plain += text.slice(at);
  if (plain || !out.length) out.push(document.createTextNode(plain));
  return out;
}

/**
 * The currencies a binding's currency column gives: the loop row's, or, when the
 * binding adds up the same data source, those of every row it adds up.
 */
function bindingCurrencies(path: string[], scope: Scope, aggregated: string | undefined): string[] {
  const [head, column] = path as [string, string];
  const row = scope.get(head);
  if (row) return codesOf(row, column);
  const table = pageState.tables.get(head);
  if (!table || table.error) return [];
  const rows = aggregated === head ? table.rows : table.rows[0];
  return rows ? codesOf(rows, column) : [];
}

type Row = Record<string, unknown>;

/** Formats as parsed, by their text: a table formats every cell with the same few. */
const specs = new Map<string, FormatSpec | null>();

function specOf(format: unknown): FormatSpec | null {
  if (typeof format !== 'string' || !format) return null;
  let spec = specs.get(format);
  if (spec === undefined) {
    spec = parseFormatSpec(format);
    if (specs.size >= 1000) specs.clear();
    specs.set(format, spec);
  }
  return spec;
}

function codesOf(rows: Row | Row[], column: string): string[] {
  let byColumn = pageState.codeCache.get(rows);
  if (!byColumn) pageState.codeCache.set(rows, (byColumn = new Map()));
  let codes = byColumn.get(column);
  if (!codes) {
    codes = currencyCodes(Array.isArray(rows) ? rows : [rows], column);
    byColumn.set(column, codes);
  }
  return codes;
}

/** The currencies of a component's money format over some rows (or one row). Not to be changed: it may be cached. */
function formatCurrencies(spec: FormatSpec | null, rows: Row | Row[] | undefined): readonly string[] {
  if (!spec || !MONEY_FORMATS.includes(spec.format)) return [];
  if (!spec.currency) return [currency];
  if ('code' in spec.currency) return [spec.currency.code];
  const codes = rows ? codesOf(rows, spec.currency.path.at(-1)!) : [];
  return codes.length ? codes : [currency];
}

function componentFormat(value: unknown, format: string | undefined, rows?: Row | Row[], short = false): string {
  const spec = specOf(format);
  const write = short ? compactValue : formatValue;
  if (!spec) return write(value, undefined, locale, currency);
  const codes = formatCurrencies(spec, rows);
  if (codes.length > 1) return translate('money.mixed');
  return write(value, spec.format, locale, codes[0] ?? currency);
}

function test(condition: string | null, scope: Scope): boolean {
  if (condition === null) return true;
  const c = parseCondition(condition);
  if (!c) return false;
  const right = c.right.kind === 'path' ? lookup(c.right.value, scope) : c.right.value;
  return compare(lookup(c.left, scope), c.op, right);
}

// ---- what each drawn element came from, for selections -----------------------


/** A loop draws at most this many rows (the page could hold thousands); a note says what is left out. */
const MAX_LOOP_ROWS = 500;
const INLINE_TAGS = new Set(['span', 'strong', 'em', 'b', 'i', 'small', 'code', 'mark', 'sup', 'sub']);

/** The note after a loop that left rows out, made to fit where the loop is: a table row, a list item, a line. */
function loopNote(src: Element, text: string): Node {
  const tag = src.tagName.toLowerCase();
  const row = () => {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 1000;
    td.className = 'pt-loop-more';
    td.textContent = text;
    tr.appendChild(td);
    return tr;
  };
  if (tag === 'tr') return row();
  if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
    const body = document.createElement('tbody');
    body.appendChild(row());
    return body;
  }
  const note = document.createElement(tag === 'li' || tag === 'td' || tag === 'th' ? tag : INLINE_TAGS.has(tag) ? 'span' : 'div');
  note.className = 'pt-loop-more';
  note.textContent = text;
  return note;
}

function renderNode(node: Node, scope: Scope): Node[] {
  if (node.nodeType === Node.TEXT_NODE) return fillNodes(node.nodeValue ?? '', scope);
  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const src = node as Element;
  const each = src.getAttribute('data-each');
  if (each) {
    const m = EACH.exec(each);
    const table = m ? pageState.tables.get(m[2]!) : undefined;
    if (!m || !table || table.error) return [];
    const rows = table.rows.length > MAX_LOOP_ROWS ? table.rows.slice(0, MAX_LOOP_ROWS) : table.rows;
    const out = rows.flatMap((row) => renderElement(src, new Map(scope).set(m[1]!, row)));
    const int = (n: number) => formatValue(n, 'int', locale);
    if (rows.length < table.rows.length) {
      out.push(loopNote(src, translate(table.truncated ? 'loop.cappedMore' : 'loop.capped', { n: int(rows.length), total: int(table.rows.length) })));
    } else if (table.truncated) {
      out.push(loopNote(src, translate('data.truncated', { n: int(rows.length) })));
    }
    return out;
  }
  return renderElement(src, scope);
}

function renderElement(src: Element, scope: Scope): Node[] {
  if (!test(src.getAttribute('data-if'), scope)) return [];
  const tag = src.tagName.toLowerCase();
  const isComponent = tag.startsWith('pt-');
  if (!isComponent && !ALLOWED_TAGS.has(tag)) return [];
  const el = document.createElement(tag);
  pageState.templateOf.set(el, src);
  if (scope.size) pageState.drawnRows.set(el, [...scope.values()]);
  let style = '';
  const drill: { name?: string; title?: string; inputs: Record<string, string> } = { inputs: {} };
  // data-filter-NAME="{{r.column}}" and data-open-tab="TAB": a click sets the page's filters and opens a tab.
  const link: { tab?: string; filters: Record<string, string>; any: boolean } = { filters: {}, any: false };
  let href: URL | null = null;
  for (const attr of Array.from(src.attributes)) {
    const name = attr.name.toLowerCase();
    if (TEMPLATE_ATTRS.has(name) || name.startsWith('on')) continue;
    if (!isComponent && name.startsWith('data-drill')) {
      if (name === 'data-drill') drill.name = attr.value;
      else if (name === 'data-drill-title') drill.title = fill(attr.value, scope);
      else drill.inputs[name.slice('data-drill-'.length)] = fill(attr.value, scope, 'value');
      continue;
    }
    if (!isComponent && (name === 'data-open-tab' || name.startsWith('data-filter-'))) {
      if (name === 'data-open-tab') link.tab = attr.value;
      else link.filters[name.slice('data-filter-'.length)] = fill(attr.value, scope, 'value');
      link.any = true;
      continue;
    }
    if (name === 'style') style = fill(attr.value, scope, 'style');
    // A link is never followed here (it could take this frame to another site): the page opens it, after saying where.
    else if (tag === 'a' && name === 'href') href = linkTarget(fill(attr.value, scope, 'url'), linkHost(attr.value) ?? '');
    else if (tag === 'a' && (name === 'target' || name === 'rel')) continue;
    else el.setAttribute(name, fill(attr.value, scope));
  }
  if (href) makeExternal(el, href);
  if (drill.name) {
    const { name: drillName, title, inputs } = drill;
    makeDrillable(el, () => openDrill(drillName, inputs, title));
  } else if (link.any) {
    const { filters, tab } = link;
    makeLink(el, () => openFiltered(filters, tab));
  }
  const when = src.getAttribute('data-when');
  if (when !== null && test(when, scope)) {
    const extra = fill(src.getAttribute('data-when-style') ?? '', scope, 'style');
    style = style ? `${style.replace(/;\s*$/, '')}; ${extra}` : extra;
  }
  if (style) el.setAttribute('style', style);
  if (isComponent) {
    // Every component is a block, whatever plugin it comes from: the style sheet targets this class.
    el.classList.add(COMPONENT_CLASS);
    pageState.pending.push(el);
    return [el];
  }
  for (const child of Array.from(src.childNodes)) for (const n of renderNode(child, scope)) el.appendChild(n);
  return [el];
}

function readTheme(mode: 'light' | 'dark'): Theme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    mode,
    color: {
      bg: v('--bg'),
      ink: v('--ink'),
      muted: v('--muted'),
      line: v('--line'),
      surface: v('--surface'),
      sunken: v('--sunken'),
      accent: v('--accent'),
      accentSoft: v('--accent-soft'),
      good: v('--good'),
      bad: v('--bad'),
      warn: v('--warn'),
    },
    series: shownSeries,
    // A single series is drawn in the page's accent (emerald unless the page or its design system chose another).
    single: v('--accent'),
    font: v('--font'),
  };
}

/**
 * A component that could not draw: its title stays, so a page with several
 * failed blocks says which one failed, and the message is a status screen
 * readers hear. The style sheet puts a warning sign before it.
 */
function errorBox(el: HTMLElement, message: string) {
  const title = el.querySelector<HTMLElement>(':scope > .pt-component-title')?.textContent ?? el.getAttribute('title')?.trim() ?? '';
  el.textContent = '';
  if (title) {
    const heading = document.createElement('div');
    heading.className = 'pt-component-title';
    heading.textContent = title;
    el.appendChild(heading);
  }
  const box = document.createElement('div');
  box.className = 'pt-error';
  box.setAttribute('role', 'status');
  box.textContent = message;
  el.appendChild(box);
}

/**
 * A component whose data source is not among the page's data (renamed or
 * removed since the page was written, or a preview without sample data): said
 * quietly in the component's place, under its title, instead of the component
 * failing on data it never got.
 */
function missingBox(el: HTMLElement, name: string) {
  el.textContent = '';
  const title = el.getAttribute('title')?.trim();
  if (title) {
    const heading = document.createElement('div');
    heading.className = 'pt-component-title';
    heading.textContent = title;
    el.appendChild(heading);
  }
  const box = document.createElement('div');
  box.className = 'pt-empty pt-missing';
  box.setAttribute('role', 'status');
  box.textContent = translate('data.missing', { name });
  el.appendChild(box);
}


function filtered(table: Table, where: string): Table {
  let byWhere = pageState.filteredCache.get(table);
  if (!byWhere) pageState.filteredCache.set(table, (byWhere = new Map()));
  let out = byWhere.get(where);
  if (!out) {
    out = { ...table, rows: table.rows.filter(rowFilter(where)) };
    byWhere.set(where, out);
  }
  return out;
}

function drawComponent(el: HTMLElement, theme: Theme) {
  const tag = el.tagName.toLowerCase();
  const impl = registry.get(tag);
  if (!impl) {
    errorBox(el, translate('component.missing', { tag }));
    return;
  }
  const undo: (() => void)[] = [];
  pageState.cleanups.set(el, undo);
  const dataName = (attribute = 'data') => el.getAttribute(attribute) ?? undefined;
  const ctx: ComponentContext = {
    el,
    attr: (name) => el.getAttribute(name) ?? undefined,
    number: (name, fallback) => {
      const n = Number(el.getAttribute(name));
      return el.hasAttribute(name) && Number.isFinite(n) ? n : fallback;
    },
    bool: (name, fallback) => {
      if (!el.hasAttribute(name)) return fallback;
      const value = el.getAttribute(name);
      return value === '' || value === 'true';
    },
    list: (name) =>
      (el.getAttribute(name) ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    data: (attribute) => {
      const name = dataName(attribute);
      const table = name ? pageState.tables.get(name) : undefined;
      // where="is_total == 0": the component's data is only the rows that match, whatever the component.
      const where = el.getAttribute('where');
      if (!table || table.error || !where || (attribute !== undefined && attribute !== 'data')) return table;
      return filtered(table, where);
    },
    kind: (column, attribute) => {
      const name = dataName(attribute);
      const table = name ? pageState.tables.get(name) : undefined;
      return table && typeof column === 'string' ? columnKind(table, column) : 'text';
    },
    toNumber,
    aggregate: (values, fn) => aggregate(Array.isArray(values) ? values : [], fn && isAggregate(fn) ? fn : 'first'),
    isFormat: (format) => specOf(format) !== null,
    format: componentFormat,
    compact: (value, format, rows) => componentFormat(value, format, rows, true),
    currencies: (format, rows) => formatCurrencies(specOf(format), rows).slice(),
    resolveFormat: (format, rows) => {
      const spec = specOf(format);
      if (!spec || !MONEY_FORMATS.includes(spec.format)) return format;
      const codes = formatCurrencies(spec, rows);
      return codes.length > 1 ? null : `${spec.format}:${codes[0] ?? currency}`;
    },
    test: (condition, row) => {
      const c = typeof condition === 'string' ? parseCondition(condition) : null;
      if (!c) return false;
      const right = c.right.kind === 'path' ? own(row, c.right.value[0] ?? '') : c.right.value;
      return compare(own(row, c.left[0] ?? ''), c.op, right);
    },
    theme,
    locale,
    libs: { echarts: window.echarts },
    width: () => Math.round(el.getBoundingClientRect().width),
    get size() {
      return sizeOf(Math.round(el.getBoundingClientRect().width));
    },
    onResize: (callback) => {
      // A ResizeObserver reports once as soon as it observes: that is the size the
      // component was just drawn at, not a change. Only real changes call back,
      // at most once per frame.
      let width = Math.round(el.getBoundingClientRect().width);
      let height = -1;
      let frame = 0;
      const ro = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const box = entry.borderBoxSize?.[0];
        const w = Math.round(box ? box.inlineSize : entry.contentRect.width);
        const h = Math.round(box ? box.blockSize : entry.contentRect.height);
        // The first report only counts if the width moved since drawing (the height
        // grows as the component adds its notes).
        const changed = height < 0 ? w !== width : w !== width || h !== height;
        width = w;
        height = h;
        if (!changed || frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (el.isConnected) callback();
        });
      });
      ro.observe(el);
      undo.push(() => {
        ro.disconnect();
        cancelAnimationFrame(frame);
      });
    },
    showError: (message) => errorBox(el, message),
    drill: (name, inputs, title) => openDrill(name, inputs, title),
    setFilters: (values, tab) => openFiltered(values, tab),
    editable: (name) => (Object.hasOwn(edits, name) ? { key: [...edits[name]!.key], columns: [...edits[name]!.columns] } : undefined),
    saveEdit: (name, key, values) => askEdit(name, key, values),
    download: (source, view) => toParent({ type: 'download', source, ...(view ? { view: viewOf(view) } : {}) }),
    asset: (id) => (typeof id === 'string' && Object.hasOwn(assets, id) ? assets[id]! : null),
    events: () => events.map((e) => ({ ...e })),
    t: translate,
    mark: (part, point) => {
      if (part instanceof Element && point && typeof point === 'object') pageState.marks.set(part, point);
    },
    hover: (point) => pageState.hovered.set(el, point && typeof point === 'object' ? point : null),
  };
  const named = el.getAttribute('data');
  if (named && !pageState.tables.has(named)) {
    missingBox(el, named);
    return;
  }
  const source = ctx.data();
  if (source?.error) {
    errorBox(el, source.error);
    return;
  }
  try {
    const cleanup = impl.render(ctx);
    if (typeof cleanup === 'function') undo.push(cleanup);
  } catch (err) {
    errorBox(el, translate('component.failed', { message: err instanceof Error ? err.message : String(err) }));
  }
}

/**
 * A component while its data is on the way: what it will look like, without
 * numbers. Titles and labels are known already, so they are shown as they are.
 */
/** Charts whose own height is not the usual 280 px when the page gives none (see each plugin). */
const SKELETON_HEIGHTS: Record<string, number> = {
  'pt-map': 360,
  'pt-sankey': 320,
  'pt-scatter': 320,
  'pt-calendar': 200,
  'pt-heatmap': 220,
  'pt-timeline': 200,
  // A month of six weeks and the day picked under it.
  'pt-month': 560,
  // Its three figures and its sentence above a chart of 220 px.
  'pt-pace': 320,
};

/** Components drawn as rows (tables and lists): while their data is on the way, a few rows of grey. */
const SKELETON_ROWS = new Set([
  'pt-table',
  'pt-tree',
  'pt-pivot',
  'pt-profile',
  'pt-leaderboard',
  'pt-breakdown',
  'pt-dumbbell',
  'pt-waterfall',
  'pt-feed',
  'pt-status',
  'pt-cohort',
  'pt-boxplot',
  'pt-board',
  'pt-metric-list',
  'pt-diverging',
  'pt-abtest',
]);

function drawSkeleton(el: HTMLElement) {
  const tag = el.tagName.toLowerCase();
  const piece = (kind: string, style?: string) => {
    const s = document.createElement('span');
    s.className = `pt-skel ${kind}`;
    if (style) s.setAttribute('style', style);
    return s;
  };
  const box = (kind: string, style?: string) => {
    const d = document.createElement('div');
    d.className = kind;
    if (style) d.setAttribute('style', style);
    return d;
  };
  el.textContent = '';
  if (tag === 'pt-kpi' || tag === 'pt-sparkline') {
    const card = box('kpi');
    const label = document.createElement('span');
    label.className = 'kpi-label';
    label.textContent = el.getAttribute('label') ?? '';
    card.append(label, piece('pt-skel-value'), piece('pt-skel-note'));
    el.appendChild(card);
    return;
  }
  const title = el.getAttribute('title');
  if (title) {
    const h = box('pt-component-title');
    h.textContent = title;
    el.appendChild(h);
  }
  if (SKELETON_ROWS.has(tag)) {
    const rows = box('pt-skel-table');
    for (const width of [100, 94, 97, 90, 95, 88]) rows.appendChild(piece('pt-skel-row', `width: ${width}%`));
    el.appendChild(rows);
    return;
  }
  if (tag === 'pt-progress') {
    const rows = box('pt-skel-table');
    for (const width of [100, 100]) rows.appendChild(piece('pt-skel-row', `width: ${width}%`));
    el.appendChild(rows);
    return;
  }
  const n = Number(el.getAttribute('height'));
  // The height the chart takes by itself, so the block does not jump when the data arrives.
  const height = el.hasAttribute('height') && Number.isFinite(n) && n > 0 ? n : (SKELETON_HEIGHTS[tag] ?? 280);
  if (tag === 'pt-line-chart' || tag === 'pt-combo-chart') {
    // A line's shape: a few grid lines and a soft curve across them.
    const lines = box('pt-skel-lines', `height: ${height}px`);
    for (let i = 0; i < 4; i++) lines.appendChild(piece('pt-skel-grid'));
    const curve = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    curve.setAttribute('viewBox', '0 0 100 40');
    curve.setAttribute('preserveAspectRatio', 'none');
    curve.setAttribute('class', 'pt-skel-curve');
    curve.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M0 30 C 12 26, 18 14, 30 18 S 48 30, 60 20 S 82 8, 100 12');
    curve.appendChild(path);
    lines.appendChild(curve);
    el.appendChild(lines);
    return;
  }
  if (tag === 'pt-bar-chart') {
    const horizontal = el.getAttribute('orientation') === 'horizontal';
    const bars = box(`pt-skel-bars ${horizontal ? 'is-across' : 'is-up'}`, `height: ${height}px`);
    for (const size of horizontal ? [92, 80, 71, 58, 44, 31] : [56, 74, 63, 88, 47, 69, 81, 60]) {
      bars.appendChild(piece('pt-skel-bar', horizontal ? `width: ${size}%` : `height: ${size}%`));
    }
    el.appendChild(bars);
    return;
  }
  el.appendChild(piece('pt-skel-area', `height: ${height}px`));
}

function toTable(payload: SourcePayload): Table {
  if ('error' in payload) return { columns: [], rows: [], truncated: false, error: payload.error };
  const names = payload.columns.map((c) => c.name);
  return {
    columns: payload.columns,
    truncated: payload.truncated,
    rows: payload.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]]))),
  };
}

// ---- selection mode ------------------------------------------------------------

let selecting = false;
/** The selected element and its numbered ancestors, from the block down. */
let chain: HTMLElement[] = [];
let chainIndex = -1;
let chainPoint: { part: Element; point: SelectionPoint } | null = null;
/** The data point is selected, not only the element around it. */
let pointSelected = false;
let hoverBox: HTMLDivElement | null = null;
let selectBox: HTMLDivElement | null = null;

const NODE = 'data-pt-node';

function box(kind: 'hover' | 'select'): HTMLDivElement {
  const current = kind === 'hover' ? hoverBox : selectBox;
  if (current?.isConnected) return current;
  const b = document.createElement('div');
  b.className = `pt-select-${kind}`;
  b.setAttribute('aria-hidden', 'true');
  document.body.appendChild(b);
  if (kind === 'hover') hoverBox = b;
  else selectBox = b;
  return b;
}

function place(b: HTMLDivElement, target: Element | null) {
  if (!target) {
    b.hidden = true;
    return;
  }
  const r = target.getBoundingClientRect();
  b.hidden = false;
  b.style.top = `${r.top + window.scrollY - 3}px`;
  b.style.left = `${r.left + window.scrollX - 3}px`;
  b.style.width = `${r.width + 6}px`;
  b.style.height = `${r.height + 6}px`;
}

/** The element a pointer event is on, and the component data point under it if any. */
function pick(target: EventTarget | null): { el: HTMLElement; part: Element | null; point: SelectionPoint | null } | null {
  const start = target instanceof Element ? target : null;
  const el = start?.closest<HTMLElement>(`[${NODE}]`) ?? null;
  if (!el) return null;
  for (let e: Element | null = start; e && e !== el.parentElement; e = e.parentElement) {
    const point = pageState.marks.get(e);
    if (point) return { el, part: e, point };
  }
  const point = el.tagName.toLowerCase().startsWith('pt-') ? (pageState.hovered.get(el) ?? null) : null;
  return { el, part: null, point };
}

function plainRow(row: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!row) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row).slice(0, 30)) {
    out[k] = v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : String(v);
  }
  return out;
}

/** Data sources an element reads: its loops, its component attributes and the bindings in its template. */
function sourcesOf(el: HTMLElement): string[] {
  const out = new Set<string>();
  for (const row of pageState.drawnRows.get(el) ?? []) {
    const s = pageState.rowSource.get(row);
    if (s) out.add(s);
  }
  for (const attr of Array.from(el.attributes)) if (pageState.tables.has(attr.value)) out.add(attr.value);
  const src = pageState.templateOf.get(el);
  if (src) {
    BINDING.lastIndex = 0;
    for (const m of src.outerHTML.matchAll(BINDING)) {
      const b = parseBinding(m[1] ?? '', m[2] ?? '');
      if (typeof b === 'string') continue;
      for (const head of bindingHeads(b)) if (pageState.tables.has(head)) out.add(head);
    }
  }
  return [...out];
}

/** A component's attributes as the page wrote them (filled in), without the class the frame adds. */
function pageAttributes(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) {
    if (a.name !== 'class') out[a.name] = a.value;
    else {
      const kept = a.value.split(/\s+/).filter((c) => c && c !== COMPONENT_CLASS).join(' ');
      if (kept) out['class'] = kept;
    }
  }
  return out;
}

function sendSelection() {
  const el = chain[chainIndex];
  if (!el) return;
  const point = pointSelected && chainIndex === chain.length - 1 ? chainPoint : null;
  const block = el.closest('[data-block]');
  // A cell shows its own text; a point of a chart has no element of its own, so its label stands for it.
  // A drawing's text is its axis labels: it says nothing about what was selected.
  const drawing = Boolean(el.querySelector('svg, canvas'));
  const shown = point ? (point.part === el ? (point.point.label ?? '') : (point.part as HTMLElement).innerText) : drawing ? '' : el.innerText;
  const text = (shown ?? '').replace(/\s+/g, ' ').trim();
  place(box('select'), point ? point.part : el);
  toParent({
    type: 'select',
    selection: {
      node: Number(el.getAttribute(NODE)),
      block: block?.getAttribute('data-block') ?? '',
      tag: el.tagName.toLowerCase(),
      text: text.slice(0, 300),
      rows: (pageState.drawnRows.get(el) ?? []).map((r) => plainRow(r)),
      sources: sourcesOf(el),
      attributes: el.tagName.toLowerCase().startsWith('pt-') ? pageAttributes(el) : {},
      ...(point ? { point: { ...point.point, row: plainRow(point.point.row) } } : {}),
      // Wider selections the person can switch to: the numbered ancestors, from the block down.
      path: [
        ...chain.map((e, i) => ({ node: Number(e.getAttribute(NODE)), tag: e.tagName.toLowerCase(), current: !point && i === chainIndex })),
        ...(chainPoint ? [{ node: Number(chain.at(-1)!.getAttribute(NODE)), tag: 'point', current: Boolean(point) }] : []),
      ],
    },
  });
}

function select(target: EventTarget | null) {
  const found = pick(target);
  if (!found) return;
  chain = [];
  for (let e: HTMLElement | null = found.el; e; e = e.parentElement?.closest<HTMLElement>(`[${NODE}]`) ?? null) {
    chain.unshift(e);
    if (e.hasAttribute('data-block')) break;
  }
  chainIndex = chain.length - 1;
  chainPoint = found.point ? { part: found.part ?? found.el, point: found.point } : null;
  pointSelected = Boolean(chainPoint);
  sendSelection();
}

function clearSelection(tell: boolean) {
  chain = [];
  chainIndex = -1;
  chainPoint = null;
  pointSelected = false;
  if (selectBox) selectBox.hidden = true;
  if (tell) toParent({ type: 'select-cleared' });
}

function setSelecting(on: boolean) {
  selecting = on;
  document.documentElement.classList.toggle('pt-selecting', on);
  if (!on && hoverBox) hoverBox.hidden = true;
  updateStill();
}

document.addEventListener(
  'mousemove',
  (e) => {
    if (!selecting) return;
    const found = pick(e.target);
    place(box('hover'), found ? (found.part ?? found.el) : null);
  },
  true,
);

document.addEventListener(
  'click',
  (e) => {
    if (!selecting) return;
    // In selection mode a click selects; links, detail lists and buttons wait.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    select(e.target);
  },
  true,
);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selecting) {
    setSelecting(false);
    toParent({ type: 'select-mode', on: false });
  }
  // The app's shortcuts (search, the menu, the assistant) work with the focus inside the dashboard too: the frame
  // passes them on, as the app has no keys of its own here. Ctrl+B and Ctrl+J are left to a field being typed in.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
    const key = e.key.toLowerCase();
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || Boolean(e.target.closest('input, textarea, select')));
    if (key === 'k' || ((key === 'b' || key === 'j') && !typing)) {
      e.preventDefault();
      toParent({ type: 'shortcut', key });
    }
  }
});

// ---- edit mode: typing over texts and arranging blocks -----------------------


let editing = false;
let typing: { el: HTMLElement; node: number; before: string } | null = null;
let bar: HTMLDivElement | null = null;
let barBlock: HTMLElement | null = null;
let dropLine: HTMLDivElement | null = null;
let dragging: { block: HTMLElement; target: HTMLElement | null; place: 'before' | 'after' } | null = null;
let pendingRender: RenderMessage | null = null;
/** The block picked in edit mode: the parent shows its properties. */
let picked: string | null = null;

/** Marks the picked block; with scroll, the parent scrolls it into view. */
/** Blocks other people edit now, with their names (several on one block are listed together). */
let others: { block: string; name: string }[] = [];

/** Marks the blocks others edit, with who: so two people do not change the same block without knowing. */
function markOthers() {
  for (const block of blocks()) {
    const names = others.filter((o) => o.block === block.getAttribute('data-block')).map((o) => o.name);
    block.classList.toggle('pt-other', names.length > 0);
    if (names.length) block.setAttribute('data-other-label', translate('block.otherEditing', { names: names.join(', ') }));
    else block.removeAttribute('data-other-label');
  }
}

function markPicked(scroll: boolean) {
  let found: HTMLElement | null = null;
  for (const block of blocks()) {
    const on = editing && picked !== null && block.getAttribute('data-block') === picked;
    block.classList.toggle('pt-picked', on);
    if (on && !found) found = block;
  }
  if (scroll && found) toParent({ type: 'focus', top: found.getBoundingClientRect().top + window.scrollY });
}

/** The dashboard version on screen: an edit names it, so the parent can tell an edit of an older drawing. */
let shownRev: number | undefined;

function sendEdit(edit: Record<string, unknown>) {
  toParent({ type: 'edit', edit, ...(shownRev !== undefined ? { rev: shownRev } : {}) });
}

/** Fixed text: no data in it, no other elements, not repeated by a loop. */
function canType(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.hasAttribute(NODE) || !TEXT_TAGS.has(el.tagName.toLowerCase()) || pageState.drawnRows.has(el)) return false;
  const src = pageState.templateOf.get(el);
  if (!src || !src.childNodes.length) return false;
  return Array.from(src.childNodes).every((n) => n.nodeType === Node.TEXT_NODE) && !(src.textContent ?? '').includes('{{');
}

function markTypeable() {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[${NODE}]`))) el.classList.toggle('pt-edit-text', editing && canType(el));
}

function blocks(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.pt-page > .pt-block'));
}

function barButton(label: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** The toolbar of the block under the pointer: move, width, copy, remove. */
function showBar(block: HTMLElement) {
  if (barBlock === block && bar?.isConnected) return place2(block);
  bar?.remove();
  barBlock = block;
  const name = block.getAttribute('data-block') ?? '';
  const all = blocks();
  const i = all.indexOf(block);
  const b = document.createElement('div');
  b.className = 'pt-edit-bar';
  b.setAttribute('role', 'toolbar');
  b.setAttribute('aria-label', translate('edit.block', { name }));
  const handle = barButton(translate('edit.drag'), '⠿', () => undefined);
  handle.classList.add('pt-edit-handle');
  handle.addEventListener('pointerdown', (e) => startDrag(e, block));
  b.appendChild(handle);
  if (i > 0) b.appendChild(barButton(translate('edit.up'), '↑', () => sendEdit({ op: 'move', block: name, target: all[i - 1]!.getAttribute('data-block'), place: 'before' })));
  if (i < all.length - 1) b.appendChild(barButton(translate('edit.down'), '↓', () => sendEdit({ op: 'move', block: name, target: all[i + 1]!.getAttribute('data-block'), place: 'after' })));
  const width = document.createElement('select');
  width.title = translate('edit.width');
  width.setAttribute('aria-label', translate('edit.width'));
  for (const w of WIDTH_ORDER) {
    const o = document.createElement('option');
    o.value = w;
    o.textContent = translate(`width.${w}`);
    width.appendChild(o);
  }
  width.value = block.getAttribute('data-width') ?? 'full';
  width.addEventListener('change', () => sendEdit({ op: 'width', block: name, width: width.value }));
  b.appendChild(width);
  b.appendChild(barButton(translate('edit.duplicate'), '⧉', () => sendEdit({ op: 'duplicate', block: name })));
  b.appendChild(barButton(translate('edit.remove'), '✕', () => sendEdit({ op: 'remove', block: name })));
  document.body.appendChild(b);
  bar = b;
  place2(block);
}

function place2(block: HTMLElement) {
  if (!bar) return;
  const r = block.getBoundingClientRect();
  bar.style.top = `${r.top + window.scrollY + 6}px`;
  bar.style.left = `${r.right + window.scrollX - bar.offsetWidth - 6}px`;
}

function hideBar() {
  bar?.remove();
  bar = null;
  barBlock = null;
}

/** Where a dragged block would land: before or after the block under the pointer. */
function dropAt(x: number, y: number): { target: HTMLElement; place: 'before' | 'after' } | null {
  for (const block of blocks()) {
    if (block === dragging?.block) continue;
    const r = block.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    // Narrow blocks sit side by side: left half means before. Full-width ones stack: top half means before.
    const narrow = r.width < document.documentElement.clientWidth * 0.8;
    const before = narrow ? x < r.left + r.width / 2 : y < r.top + r.height / 2;
    return { target: block, place: before ? 'before' : 'after' };
  }
  return null;
}

function showDrop(target: HTMLElement | null, placeAt: 'before' | 'after') {
  if (!target) {
    if (dropLine) dropLine.hidden = true;
    return;
  }
  if (!dropLine?.isConnected) {
    dropLine = document.createElement('div');
    dropLine.className = 'pt-drop-line';
    document.body.appendChild(dropLine);
  }
  const r = target.getBoundingClientRect();
  const narrow = r.width < document.documentElement.clientWidth * 0.8;
  dropLine.hidden = false;
  if (narrow) {
    dropLine.style.top = `${r.top + window.scrollY}px`;
    dropLine.style.height = `${r.height}px`;
    dropLine.style.width = '4px';
    dropLine.style.left = `${(placeAt === 'before' ? r.left - 8 : r.right + 4) + window.scrollX}px`;
  } else {
    dropLine.style.left = `${r.left + window.scrollX}px`;
    dropLine.style.width = `${r.width}px`;
    dropLine.style.height = '4px';
    dropLine.style.top = `${(placeAt === 'before' ? r.top - 8 : r.bottom + 4) + window.scrollY}px`;
  }
}

/** Ends the drag under way: drops the block (true) or leaves everything as it was (false). */
let endDrag: ((drop: boolean) => void) | null = null;

function startDrag(e: PointerEvent, block: HTMLElement) {
  if (e.button !== 0) return;
  e.preventDefault();
  endDrag?.(false);
  dragging = { block, target: null, place: 'after' };
  block.classList.add('pt-dragging');
  document.documentElement.classList.add('pt-drag-active');
  const move = (ev: PointerEvent) => {
    if (!dragging) return;
    const at = dropAt(ev.clientX, ev.clientY);
    dragging.target = at?.target ?? null;
    dragging.place = at?.place ?? 'after';
    showDrop(dragging.target, dragging.place);
  };
  const end = (drop: boolean) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', cancel);
    document.documentElement.classList.remove('pt-drag-active');
    block.classList.remove('pt-dragging');
    if (dropLine) dropLine.hidden = true;
    const d = dragging;
    dragging = null;
    endDrag = null;
    // A drawing that arrived meanwhile has other blocks: the drop no longer means anything.
    if (drop && d?.target && block.isConnected && d.target.isConnected) {
      sendEdit({ op: 'move', block: block.getAttribute('data-block'), target: d.target.getAttribute('data-block'), place: d.place });
    }
  };
  const up = () => end(true);
  // The browser took the pointer (a scroll, a system gesture): nothing moves.
  const cancel = () => end(false);
  endDrag = end;
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', cancel);
}

function startTyping(el: HTMLElement) {
  if (typing?.el === el) return;
  finishTyping(true);
  // Finishing the earlier text may have drawn a waiting update: this element is gone.
  if (!el.isConnected) return;
  typing = { el, node: Number(el.getAttribute(NODE)), before: el.textContent ?? '' };
  try {
    el.contentEditable = 'plaintext-only';
  } catch {
    el.contentEditable = 'true';
  }
  el.spellcheck = true;
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function finishTyping(save: boolean) {
  const t = typing;
  if (!t) return;
  typing = null;
  t.el.contentEditable = 'false';
  const text = (t.el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!save || !text || text === t.before.replace(/\s+/g, ' ').trim()) t.el.textContent = t.before;
  else sendEdit({ op: 'text', node: t.node, text });
  if (pendingRender) {
    const msg = pendingRender;
    pendingRender = null;
    applyRender(msg);
  }
}

function setEditing(on: boolean) {
  editing = on;
  document.documentElement.classList.toggle('pt-editing', on);
  if (!on) {
    finishTyping(true);
    hideBar();
  }
  updateStill();
  markTypeable();
}

document.addEventListener(
  'mousemove',
  (e) => {
    if (!editing || dragging) return;
    const block = (e.target instanceof Element ? e.target.closest<HTMLElement>('.pt-block') : null) ?? null;
    if (block) showBar(block);
    else if (!(e.target instanceof Element && e.target.closest('.pt-edit-bar'))) hideBar();
  },
  true,
);

document.addEventListener(
  'click',
  (e) => {
    if (!editing) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target || target.closest('.pt-edit-bar')) return;
    if (typing && typing.el.contains(target)) return;
    // In edit mode a click never follows a link or opens a detail list.
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    let block = target.closest<HTMLElement>('.pt-block');
    const name = block?.getAttribute('data-block') ?? null;
    const text = target.closest(`[${NODE}]`);
    if (text && canType(text)) startTyping(text);
    else finishTyping(true);
    // Finishing a text may have drawn a waiting update: the block is the new one of the same name.
    if (block && !block.isConnected) block = blocks().find((b) => b.getAttribute('data-block') === name) ?? null;
    // On touch screens there is no hover: a tap shows the block's bar.
    if (block) {
      showBar(block);
      picked = block.getAttribute('data-block');
      markPicked(false);
      toParent({ type: 'edit-pick', block: picked });
    }
  },
  true,
);

/** Fields whose keys belong to what is typed in them: Ctrl+Z there undoes the typing, not the dashboard. */
function isField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest('input, select, textarea')));
}

document.addEventListener(
  'keydown',
  (e) => {
    if (dragging && e.key === 'Escape') {
      e.preventDefault();
      endDrag?.(false);
      return;
    }
    if (typing) {
      // While an input method composes a character, Enter and Escape belong to it.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finishTyping(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finishTyping(false);
      }
      return;
    }
    // In selection and edit mode a click on a figure never opens its detail list; nor do Enter and Space.
    if ((selecting || editing) && (e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.closest('.pt-drill, .pt-link, .pt-filter-link')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (selecting) select(e.target);
      return;
    }
    if (!editing || isField(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      toParent({ type: 'edit-key', key: e.shiftKey ? 'redo' : 'undo' });
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      toParent({ type: 'edit-key', key: 'redo' });
    }
  },
  true,
);

document.addEventListener('focusout', (e) => {
  if (typing && e.target === typing.el) finishTyping(true);
});

window.addEventListener('resize', () => {
  if (barBlock) place2(barBlock);
  const el = chain[chainIndex];
  if (el && selectBox && !selectBox.hidden) place(selectBox, pointSelected && chainPoint ? chainPoint.part : el);
});

/** Variables a design system may set on the page; the style sheet has the platform's. */
const DESIGN_VARIABLES = ['--font', '--display', '--radius', '--accent', '--accent-soft', ...Array.from({ length: MAX_PALETTE }, (_, i) => `--s${i + 1}`)];

/**
 * The page's look and design system for the style sheet: format, density,
 * cards and tables as attributes; type, corners and colors as variables. An
 * accent the page picks itself goes over the system's.
 */
function applyLook(look: Look, design: DesignTokens | null, mode: 'light' | 'dark') {
  const root = document.documentElement;
  root.dataset['theme'] = mode;
  root.dataset['format'] = look.format ?? 'panel';
  root.dataset['density'] = look.density ?? 'comfortable';
  root.dataset['cards'] = design?.cards ?? 'border';
  root.dataset['tables'] = design?.tables ?? 'lines';
  for (const name of DESIGN_VARIABLES) root.style.removeProperty(name);
  if (design) for (const [name, value] of Object.entries(designVariables(design, mode, !look.accent))) root.style.setProperty(name, value);
  if (look.accent && (look.accent !== 'emerald' || design)) {
    const [accent, soft] = ACCENTS[look.accent][mode];
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-soft', soft);
  }
  shownSeries = design ? themeColors(design, mode).series : [...DEFAULT_PALETTE[mode]];
}

/** The theme, look and design system the page is drawn in. */
let shownMode: 'light' | 'dark' = 'light';
let shownLook: Look = {};
let shownDesign: DesignTokens | null = null;
/** Colors of chart series, in order. */
let shownSeries: string[] = [...DEFAULT_PALETTE.light];
/** A print turned the dark page light; it goes back afterwards. */
let printing = false;
/** The components of the drawing on screen. */
let drawn: HTMLElement[] = [];

/** What moves a story or a summary on screen; null for the other formats. */
let presenter: Presenter | null = null;
/** The parent asked for a drawing for paper or a picture. */
let drawnStill = false;
/** The page is being printed, or pictured as an image. */
let printingPage = false;
let snapshotting = false;

/** Whether everything shows at once, nothing moving: while editing or selecting, on paper and in pictures. */
function isStill(): boolean {
  return drawnStill || editing || selecting || printingPage || snapshotting;
}

function updateStill() {
  const still = isStill();
  document.documentElement.classList.toggle('pt-still', still);
  if (still) finishCounting();
  presenter?.setStill(still);
}

/**
 * A block of a story or a summary comes in: its charts are drawn again, so they animate, and its figures count up.
 * Charts drawn a moment ago (fresh) are animating already.
 */
function enter(block: HTMLElement, fresh = false) {
  const theme = readTheme(shownMode);
  if (!fresh) for (const el of drawn) if (el.isConnected && block.contains(el) && el.querySelector('svg, canvas')) redraw(el, theme);
  for (const figure of Array.from(block.querySelectorAll<HTMLElement>('.kpi-value, .big'))) countUp(figure, locale);
}

function startPresenter(page: HTMLElement, msg: RenderMessage, waiting: boolean) {
  const format = shownLook.format;
  if (format !== 'story' && format !== 'short') return;
  presenter = present(format, page, blocks(), { enter, t: translate }, {
    still: isStill(),
    waiting,
    highlight: waiting ? [] : (msg.highlight ?? []),
    tab: typeof msg.tab === 'string' ? msg.tab : '',
  });
}

window.addEventListener('beforeprint', () => {
  printingPage = true;
  updateStill();
});
window.addEventListener('afterprint', () => {
  printingPage = false;
  updateStill();
});

/** Draws one component again, in another theme: its own cleanups first. */
function redraw(el: HTMLElement, theme: Theme) {
  runCleanups(pageState.cleanups.get(el));
  pageState.cleanups.delete(el);
  el.textContent = '';
  drawComponent(el, theme);
}

/**
 * Printing from the dark theme: the style sheet turns the page light on paper,
 * but drawings (charts) carry the colors they were drawn with, so they are drawn
 * again in the light theme and back in the dark one after printing.
 */
function drawIn(mode: 'light' | 'dark') {
  applyLook(shownLook, shownDesign, mode);
  const theme = readTheme(mode);
  for (const el of drawn) if (el.isConnected && el.querySelector('svg, canvas')) redraw(el, theme);
}

window.addEventListener('beforeprint', () => {
  if (shownMode !== 'dark' || printing || !drawn.length) return;
  printing = true;
  drawIn('light');
});

window.addEventListener('afterprint', () => {
  if (!printing) return;
  printing = false;
  // The colors are read from the style sheet: wait until it is no longer the one for paper.
  const paper = window.matchMedia('print');
  if (paper.matches) paper.addEventListener('change', () => drawIn(shownMode), { once: true });
  else drawIn(shownMode);
});

/** The editable tables a render message gives, as plain lists of column names. */
function editsOf(given: unknown): Record<string, EditableTable> {
  const out: Record<string, EditableTable> = Object.create(null);
  if (!given || typeof given !== 'object') return out;
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  for (const [name, def] of Object.entries(given as Record<string, unknown>)) {
    if (!def || typeof def !== 'object') continue;
    const key = names((def as { key?: unknown }).key);
    const columns = names((def as { columns?: unknown }).columns);
    if (key.length && columns.length) out[name] = { key, columns };
  }
  return out;
}

/** Only text, numbers, yes/no and empty go to the parent: the values of a row, not whatever a component holds. */
function plainCells(values: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(values ?? {})) {
    if (v === null || v === undefined) out[k] = null;
    else if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'bigint') out[k] = String(v);
  }
  return out;
}

/** A change for the parent to save (it alone reaches the platform), settled by its answer. */
function askEdit(name: string, key: Record<string, unknown>, values: Record<string, unknown>): Promise<void> {
  if (!Object.hasOwn(edits, name)) return Promise.reject(new Error(translate('edit.notAllowed')));
  const id = ++editCount;
  return new Promise<void>((resolve, reject) => {
    editsWaiting.set(id, { resolve, reject });
    toParent({ type: 'data-edit', id, name, key: plainCells(key), values: plainCells(values) });
  });
}

function render(msg: RenderMessage) {
  presenter?.stop();
  presenter = null;
  finishCounting();
  for (const list of pageState.cleanups.values()) runCleanups(list);
  drawn = [];
  printing = false;
  locale = msg.locale || 'en-US';
  scrollPast = typeof msg.maxHeight === 'number' && msg.maxHeight > 0 ? Math.min(MAX_FRAME_HEIGHT, msg.maxHeight) : MAX_FRAME_HEIGHT;
  language = (msg.language || locale).split('-')[0]!.toLowerCase() || 'en';
  // Screen readers read the page in the language of its words.
  document.documentElement.lang = language;
  document.documentElement.classList.toggle('pt-bleed', msg.bleed === true);
  currency = isCurrency(msg.currency) ? msg.currency : DEFAULT_CURRENCY;
  edits = editsOf(msg.edits);
  // Bindings read a date filter's fields; a list's choices or a search's text ride along under their names.
  filters = (msg.filters ?? {}) as typeof filters;
  // Only images, as data: addresses: the frame loads nothing from anywhere.
  assets = Object.create(null) as Record<string, string>;
  if (msg.assets && typeof msg.assets === 'object') {
    for (const [id, url] of Object.entries(msg.assets as Record<string, unknown>)) {
      if (typeof url === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url)) assets[id] = url;
    }
  }
  events = eventsOf(msg.events);
  pageState = newPageState(new Map(Object.entries(msg.data ?? {}).map(([k, v]) => [k, toTable(v)])));
  // A new drawing has new elements: an earlier selection no longer points at anything.
  if (chain.length) clearSelection(true);
  hoverBox = null;
  selectBox = null;
  typing = null;
  // A drag under way was over the old blocks: it ends without moving anything.
  endDrag?.(false);
  dragging = null;
  document.documentElement.classList.remove('pt-drag-active');
  bar = null;
  barBlock = null;
  dropLine = null;
  shownRev = typeof msg.rev === 'number' && Number.isFinite(msg.rev) ? msg.rev : undefined;
  const mode = msg.theme === 'dark' ? 'dark' : 'light';
  shownMode = mode;
  shownLook = cleanLook(msg.look);
  shownDesign = cleanDesign(msg.design);
  applyLook(shownLook, shownDesign, mode);
  drawnStill = msg.still === true;
  updateStill();

  const template = new DOMParser().parseFromString(`<body>${msg.html}</body>`, 'text/html').body;
  const page = document.createElement('main');
  page.className = msg.skeleton ? 'pt-page pt-skeleton' : 'pt-page';
  if (msg.skeleton) page.setAttribute('aria-busy', 'true');
  for (const node of Array.from(template.children)) {
    const block = node.getAttribute('data-block');
    if (node.tagName.toLowerCase() !== 'section' || block === null) continue;
    if (msg.tab && node.getAttribute('data-tab') !== msg.tab) continue;
    const width = node.getAttribute('data-width');
    const note = node.getAttribute('data-description')?.trim();
    for (const rendered of renderElement(node, new Map())) {
      const el = rendered as HTMLElement;
      el.classList.add('pt-block');
      el.setAttribute('data-block', block);
      el.setAttribute('data-width', width && width in WIDTHS ? width : 'full');
      if (note && !msg.skeleton) {
        el.classList.add('pt-has-note');
        el.prepend(blockNote(note));
      }
      if (!msg.skeleton && msg.highlight?.includes(block)) {
        el.classList.add('pt-changed');
        el.setAttribute('data-changed-label', translate('block.changed'));
      }
      page.appendChild(el);
    }
  }
  document.body.replaceChildren(page);
  if (msg.skeleton) {
    for (const el of pageState.pending) drawSkeleton(el);
    startPresenter(page, msg, true);
    reportHeight();
    return;
  }
  const theme = readTheme(mode);
  drawn = pageState.pending.slice();
  for (const el of drawn) drawComponent(el, theme);
  startPresenter(page, msg, false);
  if (editing) markTypeable();
  markPicked(false);
  markOthers();
  reportHeight();
  // The parent scrolls the first changed block into view.
  const changed = page.querySelector<HTMLElement>('.pt-changed');
  if (changed) toParent({ type: 'focus', top: changed.getBoundingClientRect().top + window.scrollY });
}

/**
 * The ⓘ of a block with a description: what it measures and how to read it.
 * A click opens the text above the block's content, so the frame grows with it.
 */
function blockNote(text: string): HTMLElement {
  const details = document.createElement('details');
  details.className = 'pt-note';
  const summary = document.createElement('summary');
  summary.setAttribute('aria-label', translate('block.note'));
  summary.title = translate('block.note');
  summary.textContent = 'i';
  const p = document.createElement('p');
  p.textContent = text;
  details.append(summary, p);
  return details;
}

/** The page as a PNG image (snapshot.ts), or a reason in the page's language why it cannot be made. */
async function snapshot(copied: () => void = () => undefined): Promise<string> {
  const page = document.querySelector<HTMLElement>('.pt-page');
  if (!page) throw new Error(translate('snapshot.empty'));
  // Too much to copy: a clear refusal instead of a frozen tab or a blank image.
  const count = page.getElementsByTagName('*').length + 1;
  if (count > SNAPSHOT_MAX_ELEMENTS) throw new Error(translate('snapshot.tooBig', { n: formatValue(count, 'int', locale) }));
  const width = Math.ceil(document.documentElement.clientWidth);
  const height = contentHeight();
  if (height > SNAPSHOT_MAX_SIDE || width > SNAPSHOT_MAX_SIDE) throw new Error(translate('snapshot.tooTall'));
  let clone: HTMLElement;
  try {
    clone = styledCopy(page);
  } finally {
    copied();
  }
  const url = await pictureOf(clone, width, height);
  if (!url) throw new Error(translate('snapshot.noCanvas'));
  return url;
}

/** The parent never makes the frame taller than this; a longer page scrolls inside the frame. */
const MAX_FRAME_HEIGHT = FRAME_MAX_HEIGHT;
/** The height past which the page scrolls inside: the host's cap, when it shows less than the most. */
let scrollPast = MAX_FRAME_HEIGHT;

/**
 * The height of what is drawn. The document's scrollHeight never drops below the
 * frame's own height, so a page that got shorter would keep its old height.
 */
function contentHeight(): number {
  return Math.ceil((document.body ?? document.documentElement).getBoundingClientRect().height);
}

let lastHeight = 0;
function reportHeight() {
  // Nothing drawn yet: the parent keeps its placeholder height.
  if (!document.querySelector('.pt-page')) return;
  const height = contentHeight();
  document.documentElement.classList.toggle('pt-doc-scroll', height > scrollPast);
  if (height !== lastHeight) {
    lastHeight = height;
    toParent({ type: 'height', height });
  }
}

new ResizeObserver(() => reportHeight()).observe(document.documentElement);

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window.parent) return;
  const control = event.data as { type?: string; on?: unknown; depth?: unknown } | undefined;
  if (control?.type === 'data-edit-done') {
    const answer = event.data as { id?: unknown; ok?: unknown; error?: unknown };
    const waiting = typeof answer.id === 'number' ? editsWaiting.get(answer.id) : undefined;
    if (!waiting) return;
    editsWaiting.delete(answer.id as number);
    if (answer.ok === true) waiting.resolve();
    else waiting.reject(new Error(typeof answer.error === 'string' && answer.error ? answer.error.slice(0, 300) : translate('edit.failed')));
    return;
  }
  if (control?.type === 'select-mode') {
    setSelecting(control.on === true);
    return;
  }
  if (control?.type === 'edit-mode') {
    setEditing(control.on === true);
    markPicked(false);
    return;
  }
  if (control?.type === 'presence') {
    const list = (control as { others?: unknown }).others;
    others = Array.isArray(list)
      ? list
          .slice(0, 20)
          .filter((o): o is { block: string; name: string } => typeof o?.block === 'string' && typeof o?.name === 'string')
          .map((o) => ({ block: o.block.slice(0, 60), name: o.name.slice(0, 60) }))
      : [];
    markOthers();
    return;
  }
  if (control?.type === 'edit-pick') {
    const block = (control as { block?: unknown }).block;
    picked = typeof block === 'string' ? block : null;
    markPicked(true);
    return;
  }
  if (control?.type === 'select-clear') {
    clearSelection(false);
    return;
  }
  if (control?.type === 'snapshot') {
    // A story or a summary is pictured whole, every chapter and every scene: still while it is copied.
    snapshotting = true;
    updateStill();
    const copied = () => {
      if (!snapshotting) return;
      snapshotting = false;
      updateStill();
    };
    snapshot(copied)
      .finally(copied)
      .then(
      (url) => window.parent.postMessage({ type: 'snapshot', url }, '*'),
      (err: unknown) => window.parent.postMessage({ type: 'snapshot', error: err instanceof Error ? err.message : String(err) }, '*'),
    );
    return;
  }
  if (control?.type === 'select-path' && typeof control.depth === 'number') {
    // One step past the elements is the data point inside the last one.
    if (control.depth === chain.length && chainPoint) {
      chainIndex = chain.length - 1;
      pointSelected = true;
    } else if (chain[control.depth]) {
      chainIndex = control.depth;
      pointSelected = false;
    } else return;
    sendSelection();
    return;
  }
  const msg = event.data as RenderMessage | undefined;
  if (!msg || msg.type !== 'render' || typeof msg.html !== 'string') return;
  // Drawing again would throw away what the person is typing: it waits until they finish.
  if (typing) {
    pendingRender = msg;
    return;
  }
  applyRender(msg);
});

let chartsAsked = false;
/** The page that waits for the chart library, the latest one sent. */
let chartsWaiting: RenderMessage | null = null;

function applyRender(msg: RenderMessage) {
  // A page with charts waits for the chart library, asked for once; meanwhile the latest page sent is the one drawn.
  if (!window.echarts && !chartsAsked && needsCharts(msg.html, registry)) {
    const file = chartsLater();
    if (file) {
      chartsAsked = true;
      chartsWaiting = msg;
      void loadCharts(file).then(() => {
        const waiting = chartsWaiting;
        chartsWaiting = null;
        if (waiting) applyRender(waiting);
      });
      return;
    }
  }
  if (chartsWaiting) {
    chartsWaiting = msg;
    return;
  }
  try {
    render(msg);
    window.parent.postMessage({ type: 'rendered' }, '*');
  } catch (err) {
    window.parent.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) }, '*');
  }
}

// Started by the frame's bootstrap (scripts posted by the parent), which says
// "ready" itself once every script ran; loaded by address, it says so here.
if (!(window as unknown as { __ptBoot?: boolean }).__ptBoot) {
  window.addEventListener('DOMContentLoaded', () => window.parent.postMessage({ type: 'ready' }, '*'));
}
