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
} from '../../src/shared/template.js';
import { PLATFORM_CONTRACT } from '../../src/shared/contract.js';
import { cleanDesign, DEFAULT_PALETTE, designVariables, MAX_PALETTE, themeColors, type DesignTokens } from '../../src/shared/design.js';
import { countUp, finishCounting, present, type Presenter } from './present.js';

type Column = { name: string; type: string };

/** What a column holds, whatever database it came from. */
export type ColumnKind = 'number' | 'date' | 'datetime' | 'text';
type SourcePayload = { columns: Column[]; rows: unknown[][]; truncated: boolean } | { error: string };
type DateRange = { from: string; to: string; preset: string; previous_from: string; previous_to: string };

interface RenderMessage {
  type: 'render';
  html: string;
  data: Record<string, SourcePayload>;
  filters: Record<string, DateRange>;
  theme: 'light' | 'dark';
  /** How numbers and dates are written (Intl). */
  locale: string;
  /** The viewer's language, for the components' own words; without it, the locale's. */
  language?: string;
  /** Active tab, when the page has tabs: only its blocks are drawn. */
  tab?: string;
  /** Blocks the assistant just changed: they are marked so people see what moved. */
  highlight?: string[];
  /** Format, accent and density of the page. */
  look?: unknown;
  /** Tokens of the design system it is drawn with: colors, type, corners, cards and tables. Left out: the platform's look. */
  design?: unknown;
  /** Currency of the money formats (ISO 4217). */
  currency?: string;
  /** The data is still on its way: draw the page's blocks with placeholders where the data goes. */
  skeleton?: boolean;
  /** The version of the dashboard being drawn; edits made on it carry it back. */
  rev?: number;
  /** Drawn for paper or a picture: a story or a summary shows everything at once, nothing moving. */
  still?: boolean;
  /** The most of the frame's height its host shows: past it, the page scrolls inside the frame, so nothing is cut off unseen. */
  maxHeight?: number;
  /**
   * Tables of the team's files the person looking may change from this page (its "edits"), by name: the columns
   * that name a row and those that change. Left out when they may not: a viewer, a shared link, paper.
   */
  edits?: Record<string, EditableTable>;
  /**
   * The host takes back 8 px around the frame (negative margins): the page keeps that room around its blocks, so
   * the rings and tabs drawn around them (changed, picked) are not cut off at the frame's edges.
   */
  bleed?: boolean;
}

/** A table the page lets people change: the columns that name a row, and those that change. */
export interface EditableTable {
  key: string[];
  columns: string[];
}

/** A data point inside a component: a table cell, a bar. */
export interface SelectionPoint {
  label?: string;
  column?: string;
  row?: Record<string, unknown>;
}

export interface Table {
  columns: Column[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  error?: string;
}

export interface Theme {
  mode: 'light' | 'dark';
  color: Record<'ink' | 'muted' | 'line' | 'surface' | 'sunken' | 'accent' | 'accentSoft' | 'good' | 'bad' | 'warn' | 'bg', string>;
  /** Categorical palette, in order. Validated for color vision deficiency in both modes. */
  series: string[];
  /** Color of a chart with a single series: the page's accent. */
  single: string;
  font: string;
}

/** What a component receives. It may read its attributes and its data, and draw inside `el`. */
export interface ComponentContext {
  el: HTMLElement;
  attr(name: string): string | undefined;
  number(name: string, fallback: number): number;
  bool(name: string, fallback: boolean): boolean;
  list(name: string): string[];
  /** The data source named by an attribute (default "data"). */
  data(attribute?: string): Table | undefined;
  /**
   * What a column of the data source holds: "number", "date", "datetime" or "text".
   * Read from its type in ClickHouse's or DuckDB's words (Nullable(Int32), BIGINT,
   * DECIMAL(18,3), TIMESTAMP…), or from its values when the type says nothing.
   */
  kind(column: string, attribute?: string): ColumnKind;
  /** A value as a number, or null: numbers, numeric text, and true/false as 1/0. */
  toNumber(value: unknown): number | null;
  /** Combines values: sum, avg, min, max, count, first or last (the default, and for unknown names: first). */
  aggregate(values: unknown[], fn?: string): unknown;
  /** Whether a format is one the platform knows ("num", "money:EUR", "money:currency"…), to refuse a wrong one clearly. */
  isFormat(format: string): boolean;
  /** Evaluates a condition such as "leads == 0" against one row of data. */
  test(condition: string, row: Record<string, unknown>): boolean;
  /**
   * Formats a value. money and money0 may name their currency: "money:EUR", or
   * "money:currency" to read it from that column of `rows` (the row of the value,
   * or every row an aggregate covers). Rows in several currencies give "Mixed
   * currencies" instead of a figure that adds them up.
   */
  format(value: unknown, format?: string, rows?: Record<string, unknown> | Record<string, unknown>[]): string;
  /** The same value in its short form ($1.2M, 12.3K), for a figure too wide for its box. */
  compact(value: unknown, format?: string, rows?: Record<string, unknown> | Record<string, unknown>[]): string;
  /** The currencies a money format uses over some rows: one code, several, or none for other formats. */
  currencies(format: string | undefined, rows: Record<string, unknown>[]): string[];
  /** A format with its currency fixed for these rows ("money:COP"), or null when they mix currencies. */
  resolveFormat(format: string | undefined, rows: Record<string, unknown>[]): string | undefined | null;
  theme: Theme;
  locale: string;
  /** Shared libraries the frame provides. */
  libs: { echarts?: unknown };
  /** The component's width in pixels, as it is drawn now: for choices that depend on the room it has. */
  width(): number;
  /**
   * The same as a size: 'xs' under 320 px, 'sm' under 480, 'md' under 720, 'lg' from there. Read it again in
   * onResize; a style sheet can use @container block (width < 480px) instead.
   */
  readonly size: ComponentSize;
  onResize(callback: () => void): void;
  showError(message: string): void;
  /** Opens a detail list declared in the page's "drill", with values for its inputs. */
  drill(name: string, inputs?: Record<string, unknown>, title?: string): void;
  /**
   * Sets the page's filters, by name, to these values and, with a tab, opens it: the page is drawn again with them.
   * A list filter gets that one choice, a search filter that text, a date range that day (YYYY-MM-DD). For a view of
   * one person, client or day. Only right after the person clicked or typed.
   */
  setFilters(values: Record<string, unknown>, tab?: string): void;
  /**
   * A table the page lets people change (its "edits"), when the person looking may change it: the columns that
   * name a row and those that change. Undefined otherwise: a viewer, a shared link, paper.
   */
  editable(name: string): EditableTable | undefined;
  /**
   * Asks to change a row of an editable table: the values of its key, and the new values. Settles once it is
   * saved (the page is then drawn again with the data as it is now), or fails with the reason, in the viewer's
   * language. A row that does not exist yet is added.
   */
  saveEdit(name: string, key: Record<string, unknown>, values: Record<string, unknown>): Promise<void>;
  /**
   * Asks the platform to download a data source of the page as CSV: the whole
   * source, or with a view, what the component shows of it (its rows, in its
   * order, with its columns and their headers).
   */
  download(source: string, view?: DownloadView): void;
  /** Interface text in the page's language. Plugins pass a fallback for keys the platform does not know. */
  t(key: string, vars?: Record<string, string | number>, fallback?: string): string;
  /** Says which data a part of the component shows (a cell, a bar), so a person can select it. */
  mark(part: Element, point: SelectionPoint): void;
  /** For drawings without an element per data point (charts): the point under the pointer, or null. */
  hover(point: SelectionPoint | null): void;
}

export type ComponentSize = 'xs' | 'sm' | 'md' | 'lg';

/** A width as a size class, the same for every component (see ComponentContext.size). */
export function sizeOf(width: number): ComponentSize {
  return width < 320 ? 'xs' : width < 480 ? 'sm' : width < 720 ? 'md' : 'lg';
}

export interface ComponentImpl {
  /** Draws the component. May return a cleanup function. */
  render(ctx: ComponentContext): void | (() => void);
}

declare global {
  interface Window {
    platform: { version: number; defineComponent(tag: string, impl: ComponentImpl): void };
    echarts?: unknown;
  }
}

const ALLOWED_TAGS = new Set([
  'section', 'div', 'span', 'p', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'small', 'br', 'hr', 'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'figure', 'figcaption', 'blockquote', 'code',
  'header', 'footer', 'article', 'details', 'summary', 'sup', 'sub', 'mark',
]);
const TEMPLATE_ATTRS = new Set(['data-each', 'data-if', 'data-when', 'data-when-style', 'data-block', 'data-width', 'data-tab', 'data-description', 'data-if-off', 'data-when-off']);
/** The class the frame gives every component element (it is not part of the page). */
const COMPONENT_CLASS = 'pt-component';

/** Text of the components' own controls, by language. */
const MESSAGES: Record<string, Record<string, string>> = {
  en: {
    'data.empty': 'No data for this selection.',
    'data.missing': 'No data source named “{name}” is loaded.',
    'block.changed': 'Changed by the assistant',
    'block.otherEditing': '{names} editing',
    'block.note': 'About this block',
    'edit.block': 'Block {name}',
    'edit.drag': 'Drag to move',
    'edit.up': 'Move up',
    'edit.down': 'Move down',
    'edit.width': 'Width',
    'edit.duplicate': 'Duplicate',
    'edit.remove': 'Remove',
    'width.full': 'Full width',
    'width.two-thirds': 'Two thirds',
    'width.half': 'Half',
    'width.third': 'One third',
    'width.quarter': 'One quarter',
    'data.truncated': 'Showing the first {n} rows; the data source returned more.',
    'data.truncatedTotal': 'Computed from the first {n} rows only; the data source returned more.',
    'loop.capped': 'Showing the first {n} of {total} rows.',
    'loop.cappedMore': 'Showing the first {n} of {total} rows; the data source returned more.',
    'table.search': 'Search',
    'table.searchLabel': 'Search the table',
    'table.noMatch': 'No rows match the search.',
    'table.shown': 'Showing {shown} of {total} rows.',
    'table.showMore': 'Show {n} more',
    'table.capped': 'Showing the first {shown} of {total} rows. Download the CSV to see them all.',
    'table.download': 'Download data',
    'table.total': 'Total ({n} {n|row|rows})',
    'table.name': 'Table',
    'table.highlighted': 'Highlighted',
    'table.scrolls': '{title}, scrolls sideways',
    'table.sortedUp': 'Sorted by {column}, ascending',
    'table.sortedDown': 'Sorted by {column}, descending',
    'table.matches': 'Rows that match: {n}',
    'money.mixed': 'Mixed currencies',
    'money.mixedChart': 'These amounts are in several currencies, so they are not drawn together. Show each currency apart, or convert them to one in the dataset.',
    'tree.expandAll': 'Expand all',
    'tree.collapseAll': 'Collapse all',
    'tree.expand': 'Expand {label}',
    'tree.collapse': 'Collapse {label}',
    'tree.rowLevel': 'Level {n}',
    'tree.level': 'Level',
    'tree.value': 'Value',
    'tree.pctTotal': '% of total',
    'tree.pctParent': '% of parent',
    'chart.unavailable': 'Charts are not available in this frame.',
    'chart.other': 'Other',
    'chart.limited': 'Showing the first {n} of {total} categories.',
    'chart.line': 'Line chart',
    'chart.bar': 'Bar chart',
    'chart.points': '{n} {n|point|points}, from {from} to {to}',
    'chart.categories': '{n} {n|category|categories}, from {from} to {to}',
    'chart.onePoint': 'One point, {at}',
    'chart.oneCategory': 'One category, {at}',
    'chart.series': '{name}: first {first}, last {last}, lowest {min} ({minAt}), highest {max} ({maxAt})',
    'chart.showTable': 'Show the data as a table',
    'chart.hideTable': 'Hide the table',
    'delta.up': 'Up {value}',
    'delta.down': 'Down {value}',
    'delta.same': 'No change',
    'delta.better': 'better',
    'delta.worse': 'worse',
    'delta.was': 'Before: {value}',
    'kpi.previous': 'vs previous period',
    'chart.combo': 'Bar and line chart',
    'spark.since': 'since {from}',
    'spark.aria': '{label}: {n} {n|point|points}, from {first} to {last}',
    'progress.of': '{value} of {goal}',
    'progress.left': '{value} to go',
    'progress.reached': 'Goal reached',
    'progress.over': '{value} over',
    'progress.limitLeft': '{value} left',
    'progress.limitOver': 'Over the limit by {value}',
    'progress.aria': '{pct} of the goal',
    'progress.noGoal': 'Set goal (a column of the data) or target (a number).',
    'progress.noGoalValue': 'No goal',
    'progress.limited': 'Showing {n} of {total} groups.',
    'pivot.total': 'Total',
    'pivot.columnsLimited': 'Showing {n} of {total} columns; the totals count them all.',
    'pivot.rowsLimited': 'Showing {n} of {total} rows.',
    'drill.hint': 'Show the rows behind this figure',
    'link.hint': 'Filter the page by this',
    'edit.cell': 'Change {column}: {value}',
    'edit.saving': 'Saving…',
    'edit.failed': 'It could not be saved. Try again.',
    'edit.notAllowed': 'This page does not let you change that.',
    'component.missing': 'The component <{tag}> is not available.',
    'component.failed': 'This component failed to draw: {message}',
    'attr.column': '{attribute}: "{column}" is not a column of the data source.',
    'attr.format': '{attribute}: "{format}" is not a format.',
    'attr.ratio': 'ratios: "{item}" is not valid. Write name=numerator/denominator with columns from totals, e.g. ctr=clicks/impressions*100.',
    'attr.compare': 'compare: "{item}" is not valid. Write column:previous_column:better, with better up, down or none.',
    'attr.pair': '{attribute}: "{item}" is not valid. Write pairs separated by a colon, e.g. {example}.',
    'snapshot.empty': 'Nothing is drawn yet.',
    'snapshot.tooBig': 'This page has too many parts ({n}) to save as an image. Save it as PDF, or download its data as CSV.',
    'snapshot.tooTall': 'This page is too long to save as an image. Save it as PDF.',
    'snapshot.noCanvas': 'The browser cannot draw the image.',
    'chart.treemap': 'Treemap',
    'chart.sankey': 'Flow between stages',
    'chart.scatter': 'Scatter chart',
    'chart.histogram': 'Histogram',
    'chart.heatmap': 'Heat map',
    'chart.calendar': 'Calendar',
    'chart.timeline': 'Timeline',
    'chart.largest': '{n} {n|group|groups}; the largest: {list}',
    'treemap.leftOut': 'Groups with a total of zero or less, not shown: {n}.',
    'sankey.aria': '{n} {n|stage|stages}; the largest flows: {list}',
    'sankey.loop': 'Some flows go back to an earlier stage ({from} → {to}), so they cannot be drawn as stages. Name the stages so each appears once.',
    'sankey.tooMany': 'Too many stages to draw ({n}); at most {max}. Group the smaller ones in the dataset.',
    'chart.percentNegative': 'Shares of 100 % need values of zero or more; {column} has negative ones. Draw it stacked without percent instead.',
    'scatter.aria': '{n} {n|point|points} of {y} against {x}',
    'scatter.limited': 'Showing the first {n} of {total} points.',
    'histogram.range': '{from} – {to}',
    'histogram.rows': '{n} {n|row|rows}',
    'histogram.aria': '{n} {n|value|values} in {bins} {bins|range|ranges}, from {from} to {to}; most in {top} ({count})',
    'heatmap.aria': '{y} rows by {x} columns, from {low} to {high}; the highest in {at}',
    'heatmap.limited': 'Showing {x} of {xs} columns and {y} of {ys} rows.',
    'calendar.aria': '{n} {n|day|days} from {from} to {to}; the highest on {top} ({value})',
    'calendar.limited': 'Showing the last 53 weeks of the data.',
    'timeline.aria': '{n} {n|item|items} of {people} {people|person|people}, from {from} to {to}',
    'timeline.limited': 'Showing {n} of {total} people.',
    'profile.limited': 'Showing {n} of {total}.',
    'pivot.subtotal': 'Subtotal {name}',
    'light.good': 'On target',
    'light.warn': 'Watch',
    'light.bad': 'Off target',
    'attr.lights': 'lights: "{item}" is not valid. Write column:better:good:warn, with better up or down and two numbers, e.g. margin:up:0.3:0.15.',
    'table.splitColors': 'split-colors: give one colour per part ({parts} parts, {colors} colours).',
    'table.splitColor': 'split-colors: "{item}" is not a colour. Use s1 to s8 (the palette), neutral, accent, good, bad or warn.',
    'table.splitAfter': 'split-after: "{column}" is not one of the columns shown.',
    'delta.points': '{value} pts',
    'table.split': 'Split',
    'table.splitOne': 'split: name two columns or more. One column alone is a bar: use bars.',
    'pace.neededWork': 'From now on it needs {value} a working day.',
    'pace.leftWork': '{value} a working day left to stay within it.',
    'pace.weekdays': 'Counts Monday to Friday.',
    'pace.monSat': 'Counts Monday to Saturday.',
    'pace.holidaysOut': 'Leaves out {n} {n|holiday|holidays}.',
    'pace.holiday': 'holidays: "{value}" is not a day. Write YYYY-MM-DD.',
    'forecast.noteWeekday': 'Forecast: each day is the average of the same weekday over the last {n} weeks; the band is where 8 values in 10 would fall.',
    'forecast.daily': 'forecast-by="weekday" needs one point a day, on consecutive days, and at least a week of them.',
    'histogram.mark': 'marks: "{item}" is not a mark. Write median, mean or a percentile such as p90.',
    'histogram.over': '{share} of the rows ({n}) are over {limit}.',
    'histogram.under': '{share} of the rows ({n}) are under {limit}.',
    'timeline.today': 'today: "{value}" is not a day. Write YYYY-MM-DD or now.',
    'timeline.todayLine': 'Today',
    'timeline.done': '{pct} done',
    'timeline.lateOne': 'Past its end and not done',
    'timeline.late': 'Past their end and not done ({n}): {list}.',
    'month.previous': 'Previous month',
    'month.next': 'Next month',
    'month.events': '{n} {n|event|events}',
    'month.none': 'Nothing this day.',
    'month.month': 'month: "{value}" is not a month. Write YYYY-MM or a date.',
    'scenario.reaches': '{name} gets there by {at}.',
    'scenario.misses': '{name} does not get there by {at}.',
    'scenario.note': 'Scenarios, each growing by the same share every point from the last value: {list}.',
    'abtest.pBelow': 'p < {p}',
    'abtest.control': 'Control',
    'abtest.of': '{x} of {n}',
    'abtest.n': 'n = {n}',
    'abtest.points': '{n} pts',
    'abtest.range': '{low} to {high}',
    'abtest.better': '{name} does better than {control}: {lift} ({range}, {level} % interval).',
    'abtest.worse': '{name} does worse than {control}: {lift} ({range}, {level} % interval).',
    'abtest.unclear': 'No clear difference between {name} and {control} yet: the {level} % interval ({range}) takes in no change.',
    'abtest.p': 'p = {p}',
    'abtest.few': 'Few cases in {list}: the intervals are only a rough guide.',
    'abtest.key': 'Each bar is the {level} % interval of the change against the control: when it does not cross the middle line, the difference is unlikely to be chance.',
    'abtest.measure': 'Name conversions (with visitors), or mean and sd.',
    'abtest.twice': '{name} has more than one row: with mean and sd, give one row per variant.',
    'abtest.counts': '{name} has more conversions than visitors, or a negative count.',
    'abtest.noControl': 'control: no variant is called "{name}".',
    'abtest.one': 'Only one variant: an A/B test needs two or more.',
    'forecast.name': 'Forecast',
    'forecast.note': 'Forecast: a straight line through the {n} points; the band is where 8 values in 10 would fall.',
    'diverging.net': 'Net change',
    'diverging.gain': 'Biggest gain: {name} ({value}).',
    'diverging.drop': 'Biggest drop: {name} ({value}).',
    'chart.target': 'Target',
    'chart.limit': 'Limit',
    'chart.targetAria': 'A line at {name}: {value}.',
    'chart.pace': 'Pace toward a target',
    'pace.sofar': 'So far',
    'pace.through': 'through {date}',
    'pace.projected': 'At this pace',
    'pace.atEnd': 'by {date}',
    'pace.even': 'Even pace',
    'pace.reaches': 'At this pace it reaches the target on {date}.',
    'pace.short': 'At this pace it ends {value} short of the target.',
    'pace.reached': 'Target reached on {date}.',
    'pace.needed': 'From now on it needs {value} a day.',
    'pace.over': 'At this pace it goes over on {date}, ending {value} over.',
    'pace.overSince': 'Over the limit since {date}.',
    'pace.under': 'At this pace it ends {value} under.',
    'pace.left': '{value} a day left to stay within it.',
    'pace.range': 'end is before start.',
    'pace.outside': 'Days outside {from} – {to} are left out: {n}.',
    'board.items': '{n} {n|item|items}',
    'board.days': '{n} {n|day|days}',
    'board.more': '+{n} more',
    'board.stagesLimited': 'Showing {n} of {total} stages.',
    'scatter.mean': 'mean',
    'scatter.line': '{attribute}: "{value}" is not valid. Write a number, median or mean.',
    'scatter.cut': 'a line at {name} {value}',
    'status.strip': '{n} {n|day|days}, {from} to {to}: {list}',
    'status.share': 'Share of days: {statuses}',
    'status.none': 'No data',
    'cohort.size': 'Size',
    'cohort.average': 'Average',
    'cohort.limited': 'Showing the last {n} of {total} cohorts.',
    'cohort.periodsLimited': 'Showing the first {n} of {total} periods.',
    'box.median': 'median',
    'box.aria': 'from {low} to {high}; half of them between {q1} and {q3}',
    'box.far': '{n} {n|value|values} far from the rest',
    'box.key': 'Each box holds the middle half of the values, with a line at the median. The whiskers reach the rest; dots are values far from the others.',
    'chart.breakdown': 'Parts of a whole',
    'breakdown.total': 'Total',
    'breakdown.negative': 'Parts of a whole need values of zero or more; {column} has negative ones. Draw it as a bar chart instead.',
    'leader.all': 'Show all {n}',
    'leader.less': 'Show fewer',
    'leader.up': 'Up {n} {n|place|places}',
    'leader.down': 'Down {n} {n|place|places}',
    'leader.same': 'Same place as before',
    'leader.new': 'New',
    'dumbbell.from': 'Before',
    'dumbbell.to': 'After',
    'waterfall.total': 'Total',
    'waterfall.running': 'running total {total}',
    'short.label': 'Animated summary',
    'short.play': 'Play',
    'short.pause': 'Pause',
    'short.replay': 'Play again',
    'short.previous': 'Previous scene',
    'short.next': 'Next scene',
    'short.scene': 'Scene {n} of {total}',
  },
  es: {
    'data.empty': 'No hay datos para esta selección.',
    'data.missing': 'No hay ninguna fuente de datos «{name}» cargada.',
    'block.changed': 'Cambiado por el asistente',
    'block.otherEditing': '{names} lo edita',
    'block.note': 'Sobre este bloque',
    'edit.block': 'Bloque {name}',
    'edit.drag': 'Arrastra para mover',
    'edit.up': 'Subir',
    'edit.down': 'Bajar',
    'edit.width': 'Ancho',
    'edit.duplicate': 'Duplicar',
    'edit.remove': 'Quitar',
    'width.full': 'Ancho completo',
    'width.two-thirds': 'Dos tercios',
    'width.half': 'Mitad',
    'width.third': 'Un tercio',
    'width.quarter': 'Un cuarto',
    'data.truncated': 'Se muestran las primeras {n} filas; hay más.',
    'data.truncatedTotal': 'Calculado solo con las primeras {n} filas; hay más.',
    'loop.capped': 'Se muestran las primeras {n} de {total} filas.',
    'loop.cappedMore': 'Se muestran las primeras {n} de {total} filas; hay más.',
    'table.search': 'Buscar',
    'table.searchLabel': 'Buscar en la tabla',
    'table.noMatch': 'Ninguna fila coincide con la búsqueda.',
    'table.shown': 'Se muestran {shown} de {total} filas.',
    'table.showMore': 'Ver {n} más',
    'table.capped': 'Se muestran las primeras {shown} de {total} filas. Descarga el CSV para verlas todas.',
    'table.download': 'Descargar datos',
    'table.total': 'Total ({n} {n|fila|filas})',
    'table.name': 'Tabla',
    'table.highlighted': 'Destacada',
    'table.scrolls': '{title}, se desplaza de lado',
    'table.sortedUp': 'Ordenada por {column}, de menor a mayor',
    'table.sortedDown': 'Ordenada por {column}, de mayor a menor',
    'table.matches': 'Filas que coinciden: {n}',
    'money.mixed': 'Varias monedas',
    'money.mixedChart': 'Estos importes están en varias monedas, así que no se dibujan juntos. Muestra cada moneda por separado o conviértelas a una en el dataset.',
    'tree.expandAll': 'Desplegar todo',
    'tree.collapseAll': 'Plegar todo',
    'tree.expand': 'Desplegar {label}',
    'tree.collapse': 'Plegar {label}',
    'tree.rowLevel': 'Nivel {n}',
    'tree.level': 'Nivel',
    'tree.value': 'Valor',
    'tree.pctTotal': '% del total',
    'tree.pctParent': '% del nivel',
    'chart.unavailable': 'Los gráficos no están disponibles en este marco.',
    'chart.other': 'Otros',
    'chart.limited': 'Se muestran las primeras {n} de {total} categorías.',
    'chart.line': 'Gráfico de líneas',
    'chart.bar': 'Gráfico de barras',
    'chart.points': '{n} {n|punto|puntos}, de {from} a {to}',
    'chart.categories': '{n} {n|categoría|categorías}, de {from} a {to}',
    'chart.onePoint': 'Un punto, {at}',
    'chart.oneCategory': 'Una categoría, {at}',
    'chart.series': '{name}: primero {first}, último {last}, mínimo {min} ({minAt}), máximo {max} ({maxAt})',
    'chart.showTable': 'Ver los datos como tabla',
    'chart.hideTable': 'Ocultar la tabla',
    'delta.up': 'Sube {value}',
    'delta.down': 'Baja {value}',
    'delta.same': 'Sin cambio',
    'delta.better': 'mejor',
    'delta.worse': 'peor',
    'delta.was': 'Antes: {value}',
    'kpi.previous': 'frente al periodo anterior',
    'chart.combo': 'Gráfico de barras y líneas',
    'spark.since': 'desde {from}',
    'spark.aria': '{label}: {n} {n|punto|puntos}, de {first} a {last}',
    'progress.of': '{value} de {goal}',
    'progress.left': 'faltan {value}',
    'progress.reached': 'Objetivo alcanzado',
    'progress.over': '{value} por encima',
    'progress.limitLeft': 'quedan {value}',
    'progress.limitOver': 'Supera el límite en {value}',
    'progress.aria': '{pct} del objetivo',
    'progress.noGoal': 'Indica goal (una columna de los datos) o target (un número).',
    'progress.noGoalValue': 'Sin objetivo',
    'progress.limited': 'Se muestran {n} de {total} grupos.',
    'pivot.total': 'Total',
    'pivot.columnsLimited': 'Se muestran {n} de {total} columnas; los totales las cuentan todas.',
    'pivot.rowsLimited': 'Se muestran {n} de {total} filas.',
    'drill.hint': 'Ver las filas que hay detrás de esta cifra',
    'link.hint': 'Filtrar el tablero por esto',
    'edit.cell': 'Cambiar {column}: {value}',
    'edit.saving': 'Guardando…',
    'edit.failed': 'No se pudo guardar. Inténtalo de nuevo.',
    'edit.notAllowed': 'Esta página no te deja cambiar eso.',
    'component.missing': 'El componente <{tag}> no está disponible.',
    'component.failed': 'Este componente no se pudo dibujar: {message}',
    'attr.column': '{attribute}: "{column}" no es una columna de los datos.',
    'attr.format': '{attribute}: "{format}" no es un formato.',
    'attr.ratio': 'ratios: "{item}" no es válido. Escribe nombre=numerador/denominador con columnas de totals, p. ej. ctr=clicks/impressions*100.',
    'attr.compare': 'compare: "{item}" no es válido. Escribe columna:columna_anterior:mejor, con mejor up, down o none.',
    'attr.pair': '{attribute}: "{item}" no es válido. Escribe pares separados por dos puntos, p. ej. {example}.',
    'snapshot.empty': 'Todavía no hay nada dibujado.',
    'snapshot.tooBig': 'Esta página tiene demasiadas partes ({n}) para guardarla como imagen. Guárdala como PDF o descarga sus datos en CSV.',
    'snapshot.tooTall': 'Esta página es demasiado larga para guardarla como imagen. Guárdala como PDF.',
    'snapshot.noCanvas': 'El navegador no puede dibujar la imagen.',
    'chart.treemap': 'Mapa de rectángulos',
    'chart.sankey': 'Flujo entre etapas',
    'chart.scatter': 'Gráfico de dispersión',
    'chart.histogram': 'Histograma',
    'chart.heatmap': 'Mapa de calor',
    'chart.calendar': 'Calendario',
    'chart.timeline': 'Línea de tiempo',
    'chart.largest': '{n} {n|grupo|grupos}; los mayores: {list}',
    'treemap.leftOut': 'Grupos con un total de cero o menos, sin mostrar: {n}.',
    'sankey.aria': '{n} {n|etapa|etapas}; los mayores flujos: {list}',
    'sankey.loop': 'Algunos flujos vuelven a una etapa anterior ({from} → {to}), así que no se pueden dibujar como etapas. Nombra las etapas para que cada una aparezca una sola vez.',
    'sankey.tooMany': 'Demasiadas etapas para dibujar ({n}); como mucho {max}. Agrupa las menores en el dataset.',
    'chart.percentNegative': 'Las partes de un 100 % necesitan valores de cero o más; {column} tiene negativos. Dibújalo apilado sin porcentaje.',
    'scatter.aria': '{n} {n|punto|puntos} de {y} frente a {x}',
    'scatter.limited': 'Se muestran los primeros {n} de {total} puntos.',
    'histogram.range': '{from} – {to}',
    'histogram.rows': '{n} {n|fila|filas}',
    'histogram.aria': '{n} {n|valor|valores} en {bins} {bins|tramo|tramos}, de {from} a {to}; la mayoría en {top} ({count})',
    'heatmap.aria': '{y} filas por {x} columnas, de {low} a {high}; el más alto en {at}',
    'heatmap.limited': 'Se muestran {x} de {xs} columnas y {y} de {ys} filas.',
    'calendar.aria': '{n} {n|día|días} del {from} al {to}; el más alto el {top} ({value})',
    'calendar.limited': 'Se muestran las últimas 53 semanas de los datos.',
    'timeline.aria': '{n} {n|elemento|elementos} de {people} {people|persona|personas}, del {from} al {to}',
    'timeline.limited': 'Se muestran {n} de {total} personas.',
    'profile.limited': 'Se muestran {n} de {total}.',
    'pivot.subtotal': 'Subtotal {name}',
    'light.good': 'En objetivo',
    'light.warn': 'Vigilar',
    'light.bad': 'Fuera de objetivo',
    'attr.lights': 'lights: «{item}» no es válido. Escribe columna:mejor:bueno:aviso, con mejor up o down y dos números, p. ej. margin:up:0.3:0.15.',
    'table.splitColors': 'split-colors: indica un color por parte ({parts} partes, {colors} colores).',
    'table.splitColor': 'split-colors: «{item}» no es un color. Usa s1 a s8 (la paleta), neutral, accent, good, bad o warn.',
    'table.splitAfter': 'split-after: «{column}» no es una de las columnas que se muestran.',
    'delta.points': '{value} p. p.',
    'table.split': 'Reparto',
    'table.splitOne': 'split: indica dos columnas o más. Una sola es una barra: usa bars.',
    'pace.neededWork': 'Desde hoy necesita {value} por día laborable.',
    'pace.leftWork': 'Quedan {value} por día laborable para no pasarse.',
    'pace.weekdays': 'Cuenta de lunes a viernes.',
    'pace.monSat': 'Cuenta de lunes a sábado.',
    'pace.holidaysOut': 'Deja fuera {n} {n|festivo|festivos}.',
    'pace.holiday': 'holidays: «{value}» no es un día. Escribe AAAA-MM-DD.',
    'forecast.noteWeekday': 'Previsión: cada día es la media del mismo día de la semana de las últimas {n} semanas; la banda es donde caerían 8 de cada 10 valores.',
    'forecast.daily': 'forecast-by="weekday" necesita un punto por día, en días seguidos, y al menos una semana.',
    'histogram.mark': 'marks: «{item}» no es una marca. Escribe median, mean o un percentil como p90.',
    'histogram.over': 'El {share} de las filas ({n}) supera {limit}.',
    'histogram.under': 'El {share} de las filas ({n}) está por debajo de {limit}.',
    'timeline.today': 'today: «{value}» no es un día. Escribe AAAA-MM-DD o now.',
    'timeline.todayLine': 'Hoy',
    'timeline.done': '{pct} hecho',
    'timeline.lateOne': 'Pasada su fecha de fin y sin terminar',
    'timeline.late': 'Pasada su fecha de fin y sin terminar ({n}): {list}.',
    'month.previous': 'Mes anterior',
    'month.next': 'Mes siguiente',
    'month.events': '{n} {n|evento|eventos}',
    'month.none': 'Nada este día.',
    'month.month': 'month: «{value}» no es un mes. Escribe AAAA-MM o una fecha.',
    'scenario.reaches': '{name} llega en {at}.',
    'scenario.misses': '{name} no llega antes de {at}.',
    'scenario.note': 'Escenarios, cada uno creciendo la misma parte en cada punto desde el último valor: {list}.',
    'abtest.pBelow': 'p < {p}',
    'abtest.control': 'Control',
    'abtest.of': '{x} de {n}',
    'abtest.n': 'n = {n}',
    'abtest.points': '{n} p. p.',
    'abtest.range': 'de {low} a {high}',
    'abtest.better': '{name} funciona mejor que {control}: {lift} ({range}, intervalo del {level} %).',
    'abtest.worse': '{name} funciona peor que {control}: {lift} ({range}, intervalo del {level} %).',
    'abtest.unclear': 'Aún no hay una diferencia clara entre {name} y {control}: el intervalo del {level} % ({range}) incluye que no cambie nada.',
    'abtest.p': 'p = {p}',
    'abtest.few': 'Pocos casos en {list}: los intervalos son solo orientativos.',
    'abtest.key': 'Cada barra es el intervalo del {level} % del cambio frente al control: si no cruza la línea del medio, es poco probable que la diferencia sea casualidad.',
    'abtest.measure': 'Indica conversions (con visitors), o mean y sd.',
    'abtest.twice': '{name} tiene más de una fila: con mean y sd, da una fila por variante.',
    'abtest.counts': '{name} tiene más conversiones que visitantes, o un recuento negativo.',
    'abtest.noControl': 'control: ninguna variante se llama «{name}».',
    'abtest.one': 'Solo hay una variante: un test A/B necesita dos o más.',
    'forecast.name': 'Previsión',
    'forecast.note': 'Previsión: una línea recta por los {n} puntos; la banda es donde caerían 8 de cada 10 valores.',
    'diverging.net': 'Cambio neto',
    'diverging.gain': 'Mayor subida: {name} ({value}).',
    'diverging.drop': 'Mayor bajada: {name} ({value}).',
    'chart.target': 'Objetivo',
    'chart.limit': 'Límite',
    'chart.targetAria': 'Una línea en {name}: {value}.',
    'chart.pace': 'Ritmo hacia un objetivo',
    'pace.sofar': 'Hasta ahora',
    'pace.through': 'hasta el {date}',
    'pace.projected': 'A este ritmo',
    'pace.atEnd': 'al {date}',
    'pace.even': 'Ritmo constante',
    'pace.reaches': 'A este ritmo llega al objetivo el {date}.',
    'pace.short': 'A este ritmo se queda a {value} del objetivo.',
    'pace.reached': 'Objetivo alcanzado el {date}.',
    'pace.needed': 'Desde hoy necesita {value} al día.',
    'pace.over': 'A este ritmo lo supera el {date} y acaba {value} por encima.',
    'pace.overSince': 'Por encima del límite desde el {date}.',
    'pace.under': 'A este ritmo acaba {value} por debajo.',
    'pace.left': 'Quedan {value} al día para no pasarse.',
    'pace.range': 'end es anterior a start.',
    'pace.outside': 'Se dejan fuera los días que no están entre {from} y {to}: {n}.',
    'board.items': '{n} {n|elemento|elementos}',
    'board.days': '{n} {n|día|días}',
    'board.more': '+{n} más',
    'board.stagesLimited': 'Se muestran {n} de {total} etapas.',
    'scatter.mean': 'media',
    'scatter.line': '{attribute}: «{value}» no es válido. Escribe un número, median o mean.',
    'scatter.cut': 'una línea en {name} {value}',
    'status.strip': '{n} {n|día|días}, del {from} al {to}: {list}',
    'status.share': 'Parte de los días: {statuses}',
    'status.none': 'Sin datos',
    'cohort.size': 'Tamaño',
    'cohort.average': 'Media',
    'cohort.limited': 'Se muestran las últimas {n} de {total} cohortes.',
    'cohort.periodsLimited': 'Se muestran los primeros {n} de {total} periodos.',
    'box.median': 'mediana',
    'box.aria': 'de {low} a {high}; la mitad entre {q1} y {q3}',
    'box.far': '{n} {n|valor|valores} lejos del resto',
    'box.key': 'Cada caja contiene la mitad central de los valores, con una línea en la mediana. Los bigotes llegan al resto; los puntos son valores alejados de los demás.',
    'chart.breakdown': 'Partes de un todo',
    'breakdown.total': 'Total',
    'breakdown.negative': 'Las partes de un todo necesitan valores de cero o más; {column} tiene negativos. Dibújalo como gráfico de barras.',
    'leader.all': 'Ver todos ({n})',
    'leader.less': 'Ver menos',
    'leader.up': 'Sube {n} {n|puesto|puestos}',
    'leader.down': 'Baja {n} {n|puesto|puestos}',
    'leader.same': 'Mismo puesto que antes',
    'leader.new': 'Nuevo',
    'dumbbell.from': 'Antes',
    'dumbbell.to': 'Después',
    'waterfall.total': 'Total',
    'waterfall.running': 'acumulado {total}',
    'short.label': 'Resumen animado',
    'short.play': 'Reproducir',
    'short.pause': 'Pausar',
    'short.replay': 'Volver a ver',
    'short.previous': 'Escena anterior',
    'short.next': 'Escena siguiente',
    'short.scene': 'Escena {n} de {total}',
  },
  pt: {
    'data.empty': 'Não há dados para esta seleção.',
    'data.missing': 'Nenhuma fonte de dados «{name}» está carregada.',
    'block.changed': 'Alterado pelo assistente',
    'block.otherEditing': '{names} editando',
    'block.note': 'Sobre este bloco',
    'edit.block': 'Bloco {name}',
    'edit.drag': 'Arraste para mover',
    'edit.up': 'Mover para cima',
    'edit.down': 'Mover para baixo',
    'edit.width': 'Largura',
    'edit.duplicate': 'Duplicar',
    'edit.remove': 'Remover',
    'width.full': 'Largura inteira',
    'width.two-thirds': 'Dois terços',
    'width.half': 'Metade',
    'width.third': 'Um terço',
    'width.quarter': 'Um quarto',
    'data.truncated': 'Mostrando as primeiras {n} linhas; a fonte de dados retornou mais.',
    'data.truncatedTotal': 'Calculado só com as primeiras {n} linhas; a fonte de dados retornou mais.',
    'loop.capped': 'Mostrando as primeiras {n} de {total} linhas.',
    'loop.cappedMore': 'Mostrando as primeiras {n} de {total} linhas; a fonte de dados retornou mais.',
    'table.search': 'Buscar',
    'table.searchLabel': 'Buscar na tabela',
    'table.noMatch': 'Nenhuma linha corresponde à busca.',
    'table.shown': 'Mostrando {shown} de {total} linhas.',
    'table.showMore': 'Mostrar mais {n}',
    'table.capped': 'Mostrando as primeiras {shown} de {total} linhas. Baixe o CSV para ver todas.',
    'table.download': 'Baixar dados',
    'table.total': 'Total ({n} {n|linha|linhas})',
    'table.name': 'Tabela',
    'table.highlighted': 'Destacada',
    'table.scrolls': '{title}, rola para os lados',
    'table.sortedUp': 'Ordenada por {column}, crescente',
    'table.sortedDown': 'Ordenada por {column}, decrescente',
    'table.matches': 'Linhas que correspondem: {n}',
    'money.mixed': 'Moedas diferentes',
    'money.mixedChart': 'Estes valores estão em várias moedas, então não são desenhados juntos. Mostre cada moeda à parte, ou converta-as para uma só no dataset.',
    'tree.expandAll': 'Expandir tudo',
    'tree.collapseAll': 'Recolher tudo',
    'tree.expand': 'Expandir {label}',
    'tree.collapse': 'Recolher {label}',
    'tree.rowLevel': 'Nível {n}',
    'tree.level': 'Nível',
    'tree.value': 'Valor',
    'tree.pctTotal': '% do total',
    'tree.pctParent': '% do nível',
    'chart.unavailable': 'Os gráficos não estão disponíveis neste quadro.',
    'chart.other': 'Outros',
    'chart.limited': 'Mostrando as primeiras {n} de {total} categorias.',
    'chart.line': 'Gráfico de linhas',
    'chart.bar': 'Gráfico de barras',
    'chart.points': '{n} {n|ponto|pontos}, de {from} a {to}',
    'chart.categories': '{n} {n|categoria|categorias}, de {from} a {to}',
    'chart.onePoint': 'Um ponto, {at}',
    'chart.oneCategory': 'Uma categoria, {at}',
    'chart.series': '{name}: primeiro {first}, último {last}, menor {min} ({minAt}), maior {max} ({maxAt})',
    'chart.showTable': 'Mostrar os dados como tabela',
    'chart.hideTable': 'Ocultar a tabela',
    'delta.up': 'Subiu {value}',
    'delta.down': 'Caiu {value}',
    'delta.same': 'Sem mudança',
    'delta.better': 'melhor',
    'delta.worse': 'pior',
    'delta.was': 'Antes: {value}',
    'kpi.previous': 'vs período anterior',
    'chart.combo': 'Gráfico de barras e linhas',
    'spark.since': 'desde {from}',
    'spark.aria': '{label}: {n} {n|ponto|pontos}, de {first} a {last}',
    'progress.of': '{value} de {goal}',
    'progress.left': 'faltam {value}',
    'progress.reached': 'Meta atingida',
    'progress.over': '{value} acima',
    'progress.limitLeft': 'restam {value}',
    'progress.limitOver': 'Passou do limite em {value}',
    'progress.aria': '{pct} da meta',
    'progress.noGoal': 'Defina goal (uma coluna dos dados) ou target (um número).',
    'progress.noGoalValue': 'Sem meta',
    'progress.limited': 'Mostrando {n} de {total} grupos.',
    'pivot.total': 'Total',
    'pivot.columnsLimited': 'Mostrando {n} de {total} colunas; os totais contam todas.',
    'pivot.rowsLimited': 'Mostrando {n} de {total} linhas.',
    'drill.hint': 'Ver as linhas por trás deste número',
    'link.hint': 'Filtrar a página por isto',
    'edit.cell': 'Alterar {column}: {value}',
    'edit.saving': 'Salvando…',
    'edit.failed': 'Não foi possível salvar. Tente de novo.',
    'edit.notAllowed': 'Esta página não deixa você alterar isso.',
    'component.missing': 'O componente <{tag}> não está disponível.',
    'component.failed': 'Este componente não pôde ser desenhado: {message}',
    'attr.column': '{attribute}: "{column}" não é uma coluna da fonte de dados.',
    'attr.format': '{attribute}: "{format}" não é um formato.',
    'attr.ratio': 'ratios: "{item}" não é válido. Escreva nome=numerador/denominador com colunas de totals, ex.: ctr=clicks/impressions*100.',
    'attr.compare': 'compare: "{item}" não é válido. Escreva coluna:coluna_anterior:melhor, com melhor up, down ou none.',
    'attr.pair': '{attribute}: "{item}" não é válido. Escreva pares separados por dois-pontos, ex.: {example}.',
    'snapshot.empty': 'Ainda não há nada desenhado.',
    'snapshot.tooBig': 'Esta página tem partes demais ({n}) para salvar como imagem. Salve-a como PDF, ou baixe os dados em CSV.',
    'snapshot.tooTall': 'Esta página é longa demais para salvar como imagem. Salve-a como PDF.',
    'snapshot.noCanvas': 'O navegador não consegue desenhar a imagem.',
    'chart.treemap': 'Treemap',
    'chart.sankey': 'Fluxo entre etapas',
    'chart.scatter': 'Gráfico de dispersão',
    'chart.histogram': 'Histograma',
    'chart.heatmap': 'Mapa de calor',
    'chart.calendar': 'Calendário',
    'chart.timeline': 'Linha do tempo',
    'chart.largest': '{n} {n|grupo|grupos}; os maiores: {list}',
    'treemap.leftOut': 'Grupos com total zero ou menor, não mostrados: {n}.',
    'sankey.aria': '{n} {n|etapa|etapas}; os maiores fluxos: {list}',
    'sankey.loop': 'Alguns fluxos voltam a uma etapa anterior ({from} → {to}), então não podem ser desenhados como etapas. Dê nome às etapas para que cada uma apareça uma só vez.',
    'sankey.tooMany': 'Etapas demais para desenhar ({n}); no máximo {max}. Agrupe as menores no dataset.',
    'chart.percentNegative': 'Partes de 100 % precisam de valores zero ou maiores; {column} tem negativos. Desenhe-o empilhado sem porcentagem.',
    'scatter.aria': '{n} {n|ponto|pontos} de {y} contra {x}',
    'scatter.limited': 'Mostrando os primeiros {n} de {total} pontos.',
    'histogram.range': '{from} – {to}',
    'histogram.rows': '{n} {n|linha|linhas}',
    'histogram.aria': '{n} {n|valor|valores} em {bins} {bins|faixa|faixas}, de {from} a {to}; a maioria em {top} ({count})',
    'heatmap.aria': '{y} linhas por {x} colunas, de {low} a {high}; o maior em {at}',
    'heatmap.limited': 'Mostrando {x} de {xs} colunas e {y} de {ys} linhas.',
    'calendar.aria': '{n} {n|dia|dias} de {from} a {to}; o maior em {top} ({value})',
    'calendar.limited': 'Mostrando as últimas 53 semanas dos dados.',
    'timeline.aria': '{n} {n|item|itens} de {people} {people|pessoa|pessoas}, de {from} a {to}',
    'timeline.limited': 'Mostrando {n} de {total} pessoas.',
    'profile.limited': 'Mostrando {n} de {total}.',
    'pivot.subtotal': 'Subtotal {name}',
    'light.good': 'Na meta',
    'light.warn': 'Atenção',
    'light.bad': 'Fora da meta',
    'attr.lights': 'lights: «{item}» não é válido. Escreva coluna:melhor:bom:aviso, com melhor up ou down e dois números, ex.: margin:up:0.3:0.15.',
    'table.splitColors': 'split-colors: indique uma cor por parte ({parts} partes, {colors} cores).',
    'table.splitColor': 'split-colors: «{item}» não é uma cor. Use s1 a s8 (a paleta), neutral, accent, good, bad ou warn.',
    'table.splitAfter': 'split-after: «{column}» não é uma das colunas mostradas.',
    'delta.points': '{value} p.p.',
    'table.split': 'Distribuição',
    'table.splitOne': 'split: indique duas colunas ou mais. Uma só é uma barra: use bars.',
    'pace.neededWork': 'A partir de hoje precisa de {value} por dia útil.',
    'pace.leftWork': 'Restam {value} por dia útil para não passar.',
    'pace.weekdays': 'Conta de segunda a sexta.',
    'pace.monSat': 'Conta de segunda a sábado.',
    'pace.holidaysOut': 'Deixa de fora {n} {n|feriado|feriados}.',
    'pace.holiday': 'holidays: «{value}» não é um dia. Escreva AAAA-MM-DD.',
    'forecast.noteWeekday': 'Previsão: cada dia é a média do mesmo dia da semana das últimas {n} semanas; a faixa é onde cairiam 8 de cada 10 valores.',
    'forecast.daily': 'forecast-by="weekday" precisa de um ponto por dia, em dias seguidos, e de pelo menos uma semana.',
    'histogram.mark': 'marks: «{item}» não é uma marca. Escreva median, mean ou um percentil como p90.',
    'histogram.over': '{share} das linhas ({n}) passam de {limit}.',
    'histogram.under': '{share} das linhas ({n}) ficam abaixo de {limit}.',
    'timeline.today': 'today: «{value}» não é um dia. Escreva AAAA-MM-DD ou now.',
    'timeline.todayLine': 'Hoje',
    'timeline.done': '{pct} feito',
    'timeline.lateOne': 'Passou do fim e não terminou',
    'timeline.late': 'Passaram do fim e não terminaram ({n}): {list}.',
    'month.previous': 'Mês anterior',
    'month.next': 'Próximo mês',
    'month.events': '{n} {n|evento|eventos}',
    'month.none': 'Nada neste dia.',
    'month.month': 'month: «{value}» não é um mês. Escreva AAAA-MM ou uma data.',
    'scenario.reaches': '{name} chega em {at}.',
    'scenario.misses': '{name} não chega até {at}.',
    'scenario.note': 'Cenários, cada um crescendo a mesma parte a cada ponto desde o último valor: {list}.',
    'abtest.pBelow': 'p < {p}',
    'abtest.control': 'Controle',
    'abtest.of': '{x} de {n}',
    'abtest.n': 'n = {n}',
    'abtest.points': '{n} p.p.',
    'abtest.range': 'de {low} a {high}',
    'abtest.better': '{name} funciona melhor que {control}: {lift} ({range}, intervalo de {level} %).',
    'abtest.worse': '{name} funciona pior que {control}: {lift} ({range}, intervalo de {level} %).',
    'abtest.unclear': 'Ainda não há uma diferença clara entre {name} e {control}: o intervalo de {level} % ({range}) inclui nenhuma mudança.',
    'abtest.p': 'p = {p}',
    'abtest.few': 'Poucos casos em {list}: os intervalos são apenas indicativos.',
    'abtest.key': 'Cada barra é o intervalo de {level} % da mudança em relação ao controle: se não cruza a linha do meio, é pouco provável que a diferença seja acaso.',
    'abtest.measure': 'Indique conversions (com visitors), ou mean e sd.',
    'abtest.twice': '{name} tem mais de uma linha: com mean e sd, dê uma linha por variante.',
    'abtest.counts': '{name} tem mais conversões que visitantes, ou uma contagem negativa.',
    'abtest.noControl': 'control: nenhuma variante se chama «{name}».',
    'abtest.one': 'Só há uma variante: um teste A/B precisa de duas ou mais.',
    'forecast.name': 'Previsão',
    'forecast.note': 'Previsão: uma linha reta pelos {n} pontos; a faixa é onde cairiam 8 de cada 10 valores.',
    'diverging.net': 'Variação líquida',
    'diverging.gain': 'Maior alta: {name} ({value}).',
    'diverging.drop': 'Maior queda: {name} ({value}).',
    'chart.target': 'Meta',
    'chart.limit': 'Limite',
    'chart.targetAria': 'Uma linha em {name}: {value}.',
    'chart.pace': 'Ritmo em direção à meta',
    'pace.sofar': 'Até agora',
    'pace.through': 'até {date}',
    'pace.projected': 'Neste ritmo',
    'pace.atEnd': 'em {date}',
    'pace.even': 'Ritmo constante',
    'pace.reaches': 'Neste ritmo atinge a meta em {date}.',
    'pace.short': 'Neste ritmo fica {value} abaixo da meta.',
    'pace.reached': 'Meta atingida em {date}.',
    'pace.needed': 'A partir de hoje precisa de {value} por dia.',
    'pace.over': 'Neste ritmo ultrapassa em {date} e termina {value} acima.',
    'pace.overSince': 'Acima do limite desde {date}.',
    'pace.under': 'Neste ritmo termina {value} abaixo.',
    'pace.left': 'Restam {value} por dia para não passar.',
    'pace.range': 'end é anterior a start.',
    'pace.outside': 'Os dias fora de {from} – {to} ficam de fora: {n}.',
    'board.items': '{n} {n|item|itens}',
    'board.days': '{n} {n|dia|dias}',
    'board.more': '+{n} mais',
    'board.stagesLimited': 'Mostrando {n} de {total} etapas.',
    'scatter.mean': 'média',
    'scatter.line': '{attribute}: «{value}» não é válido. Escreva um número, median ou mean.',
    'scatter.cut': 'uma linha em {name} {value}',
    'status.strip': '{n} {n|dia|dias}, de {from} a {to}: {list}',
    'status.share': 'Parte dos dias: {statuses}',
    'status.none': 'Sem dados',
    'cohort.size': 'Tamanho',
    'cohort.average': 'Média',
    'cohort.limited': 'Mostrando as últimas {n} de {total} coortes.',
    'cohort.periodsLimited': 'Mostrando os primeiros {n} de {total} períodos.',
    'box.median': 'mediana',
    'box.aria': 'de {low} a {high}; metade entre {q1} e {q3}',
    'box.far': '{n} {n|valor|valores} longe dos demais',
    'box.key': 'Cada caixa contém a metade central dos valores, com uma linha na mediana. Os bigodes alcançam o restante; os pontos são valores distantes dos demais.',
    'chart.breakdown': 'Partes de um todo',
    'breakdown.total': 'Total',
    'breakdown.negative': 'As partes de um todo precisam de valores de zero ou mais; {column} tem negativos. Desenhe como gráfico de barras.',
    'leader.all': 'Ver todos ({n})',
    'leader.less': 'Ver menos',
    'leader.up': 'Sobe {n} {n|posição|posições}',
    'leader.down': 'Desce {n} {n|posição|posições}',
    'leader.same': 'Mesma posição de antes',
    'leader.new': 'Novo',
    'dumbbell.from': 'Antes',
    'dumbbell.to': 'Depois',
    'waterfall.total': 'Total',
    'waterfall.running': 'acumulado {total}',
    'short.label': 'Resumo animado',
    'short.play': 'Reproduzir',
    'short.pause': 'Pausar',
    'short.replay': 'Ver de novo',
    'short.previous': 'Cena anterior',
    'short.next': 'Próxima cena',
    'short.scene': 'Cena {n} de {total}',
  },
  fr: {
    'data.empty': 'Aucune donnée pour cette sélection.',
    'data.missing': 'Aucune source de données « {name} » n’est chargée.',
    'block.changed': 'Modifié par l’assistant',
    'block.otherEditing': '{names} en cours de modification',
    'block.note': 'À propos de ce bloc',
    'edit.block': 'Bloc {name}',
    'edit.drag': 'Faites glisser pour déplacer',
    'edit.up': 'Monter',
    'edit.down': 'Descendre',
    'edit.width': 'Largeur',
    'edit.duplicate': 'Dupliquer',
    'edit.remove': 'Retirer',
    'width.full': 'Pleine largeur',
    'width.two-thirds': 'Deux tiers',
    'width.half': 'Moitié',
    'width.third': 'Un tiers',
    'width.quarter': 'Un quart',
    'data.truncated': 'Affichage des {n} premières lignes ; la source de données en a renvoyé davantage.',
    'data.truncatedTotal': 'Calculé uniquement sur les {n} premières lignes ; la source de données en a renvoyé davantage.',
    'loop.capped': 'Affichage des {n} premières lignes sur {total}.',
    'loop.cappedMore': 'Affichage des {n} premières lignes sur {total} ; la source de données en a renvoyé davantage.',
    'table.search': 'Rechercher',
    'table.searchLabel': 'Rechercher dans le tableau',
    'table.noMatch': 'Aucune ligne ne correspond à la recherche.',
    'table.shown': 'Affichage de {shown} lignes sur {total}.',
    'table.showMore': 'Afficher {n} de plus',
    'table.capped': 'Affichage des {shown} premières lignes sur {total}. Téléchargez le CSV pour toutes les voir.',
    'table.download': 'Télécharger les données',
    'table.total': 'Total ({n} {n|ligne|lignes})',
    'table.name': 'Tableau',
    'table.highlighted': 'Mise en évidence',
    'table.scrolls': '{title}, défile horizontalement',
    'table.sortedUp': 'Trié par {column}, croissant',
    'table.sortedDown': 'Trié par {column}, décroissant',
    'table.matches': 'Lignes correspondantes : {n}',
    'money.mixed': 'Devises multiples',
    'money.mixedChart': 'Ces montants sont dans plusieurs devises : ils ne sont donc pas dessinés ensemble. Affichez chaque devise à part, ou convertissez-les en une seule dans le jeu de données.',
    'tree.expandAll': 'Tout déplier',
    'tree.collapseAll': 'Tout replier',
    'tree.expand': 'Déplier {label}',
    'tree.collapse': 'Replier {label}',
    'tree.rowLevel': 'Niveau {n}',
    'tree.level': 'Niveau',
    'tree.value': 'Valeur',
    'tree.pctTotal': '% du total',
    'tree.pctParent': '% du niveau',
    'chart.unavailable': 'Les graphiques ne sont pas disponibles dans ce cadre.',
    'chart.other': 'Autres',
    'chart.limited': 'Affichage des {n} premières catégories sur {total}.',
    'chart.line': 'Graphique en courbes',
    'chart.bar': 'Graphique à barres',
    'chart.points': '{n} {n|point|points}, de {from} à {to}',
    'chart.categories': '{n} {n|catégorie|catégories}, de {from} à {to}',
    'chart.onePoint': 'Un point, {at}',
    'chart.oneCategory': 'Une catégorie, {at}',
    'chart.series': '{name} : premier {first}, dernier {last}, minimum {min} ({minAt}), maximum {max} ({maxAt})',
    'chart.showTable': 'Afficher les données sous forme de tableau',
    'chart.hideTable': 'Masquer le tableau',
    'delta.up': 'En hausse de {value}',
    'delta.down': 'En baisse de {value}',
    'delta.same': 'Sans changement',
    'delta.better': 'mieux',
    'delta.worse': 'moins bien',
    'delta.was': 'Avant : {value}',
    'kpi.previous': 'vs période précédente',
    'chart.combo': 'Graphique à barres et courbes',
    'spark.since': 'depuis {from}',
    'spark.aria': '{label} : {n} {n|point|points}, de {first} à {last}',
    'progress.of': '{value} sur {goal}',
    'progress.left': 'reste {value}',
    'progress.reached': 'Objectif atteint',
    'progress.over': '{value} au-delà',
    'progress.limitLeft': 'reste {value}',
    'progress.limitOver': 'Dépasse la limite de {value}',
    'progress.aria': '{pct} de l’objectif',
    'progress.noGoal': 'Indiquez goal (une colonne des données) ou target (un nombre).',
    'progress.noGoalValue': 'Pas d’objectif',
    'progress.limited': 'Affichage de {n} groupes sur {total}.',
    'pivot.total': 'Total',
    'pivot.columnsLimited': 'Affichage de {n} colonnes sur {total} ; les totaux les comptent toutes.',
    'pivot.rowsLimited': 'Affichage de {n} lignes sur {total}.',
    'drill.hint': 'Voir les lignes derrière ce chiffre',
    'link.hint': 'Filtrer la page selon ceci',
    'edit.cell': 'Modifier {column} : {value}',
    'edit.saving': 'Enregistrement…',
    'edit.failed': 'L’enregistrement a échoué. Réessayez.',
    'edit.notAllowed': 'Cette page ne vous permet pas de modifier cela.',
    'component.missing': 'Le composant <{tag}> n’est pas disponible.',
    'component.failed': 'Ce composant n’a pas pu être dessiné : {message}',
    'attr.column': '{attribute} : « {column} » n’est pas une colonne de la source de données.',
    'attr.format': '{attribute} : « {format} » n’est pas un format.',
    'attr.ratio': 'ratios : « {item} » n’est pas valide. Écrivez nom=numérateur/dénominateur avec des colonnes de totals, par ex. ctr=clicks/impressions*100.',
    'attr.compare': 'compare : « {item} » n’est pas valide. Écrivez colonne:colonne_précédente:meilleur, avec meilleur up, down ou none.',
    'attr.pair': '{attribute} : « {item} » n’est pas valide. Écrivez des paires séparées par deux-points, par ex. {example}.',
    'snapshot.empty': 'Rien n’est encore dessiné.',
    'snapshot.tooBig': 'Cette page compte trop d’éléments ({n}) pour être enregistrée en image. Enregistrez-la en PDF, ou téléchargez ses données en CSV.',
    'snapshot.tooTall': 'Cette page est trop longue pour être enregistrée en image. Enregistrez-la en PDF.',
    'snapshot.noCanvas': 'Le navigateur ne peut pas dessiner l’image.',
    'chart.treemap': 'Treemap',
    'chart.sankey': 'Flux entre étapes',
    'chart.scatter': 'Nuage de points',
    'chart.histogram': 'Histogramme',
    'chart.heatmap': 'Carte de chaleur',
    'chart.calendar': 'Calendrier',
    'chart.timeline': 'Frise chronologique',
    'chart.largest': '{n} {n|groupe|groupes} ; les plus grands : {list}',
    'treemap.leftOut': 'Groupes dont le total est nul ou négatif, non affichés : {n}.',
    'sankey.aria': '{n} {n|étape|étapes} ; les plus grands flux : {list}',
    'sankey.loop': 'Certains flux reviennent à une étape antérieure ({from} → {to}) : ils ne peuvent donc pas être dessinés en étapes. Nommez les étapes pour que chacune n’apparaisse qu’une fois.',
    'sankey.tooMany': 'Trop d’étapes à dessiner ({n}) ; {max} au maximum. Regroupez les plus petites dans le jeu de données.',
    'chart.percentNegative': 'Les parts de 100 % exigent des valeurs nulles ou positives ; {column} en a des négatives. Dessinez-le plutôt empilé sans pourcentage.',
    'scatter.aria': '{n} {n|point|points} de {y} par rapport à {x}',
    'scatter.limited': 'Affichage des {n} premiers points sur {total}.',
    'histogram.range': '{from} – {to}',
    'histogram.rows': '{n} {n|ligne|lignes}',
    'histogram.aria': '{n} {n|valeur|valeurs} en {bins} {bins|intervalle|intervalles}, de {from} à {to} ; la plupart dans {top} ({count})',
    'heatmap.aria': '{y} lignes par {x} colonnes, de {low} à {high} ; le plus élevé en {at}',
    'heatmap.limited': 'Affichage de {x} colonnes sur {xs} et de {y} lignes sur {ys}.',
    'calendar.aria': '{n} {n|jour|jours} du {from} au {to} ; le plus élevé le {top} ({value})',
    'calendar.limited': 'Affichage des 53 dernières semaines des données.',
    'timeline.aria': '{n} {n|élément|éléments} de {people} {people|personne|personnes}, du {from} au {to}',
    'timeline.limited': 'Affichage de {n} personnes sur {total}.',
    'profile.limited': 'Affichage de {n} sur {total}.',
    'pivot.subtotal': 'Sous-total {name}',
    'light.good': 'Dans l’objectif',
    'light.warn': 'À surveiller',
    'light.bad': 'Hors objectif',
    'attr.lights': 'lights : « {item} » n’est pas valide. Écrivez colonne:meilleur:bon:alerte, avec meilleur up ou down et deux nombres, par ex. margin:up:0.3:0.15.',
    'table.splitColors': 'split-colors : indiquez une couleur par partie ({parts} parties, {colors} couleurs).',
    'table.splitColor': 'split-colors : « {item} » n’est pas une couleur. Utilisez s1 à s8 (la palette), neutral, accent, good, bad ou warn.',
    'table.splitAfter': 'split-after : « {column} » n’est pas une des colonnes affichées.',
    'delta.points': '{value} pts',
    'table.split': 'Répartition',
    'table.splitOne': 'split : indiquez deux colonnes ou plus. Une seule est une barre : utilisez bars.',
    'pace.neededWork': 'Désormais, il faut {value} par jour ouvré.',
    'pace.leftWork': 'Il reste {value} par jour ouvré pour rester dans la limite.',
    'pace.weekdays': 'Compte du lundi au vendredi.',
    'pace.monSat': 'Compte du lundi au samedi.',
    'pace.holidaysOut': 'Sans {n} {n|jour férié|jours fériés}.',
    'pace.holiday': 'holidays : « {value} » n’est pas un jour. Écrivez AAAA-MM-JJ.',
    'forecast.noteWeekday': 'Prévision : chaque jour est la moyenne du même jour de la semaine sur les {n} dernières semaines ; la bande est là où tomberaient 8 valeurs sur 10.',
    'forecast.daily': 'forecast-by="weekday" demande un point par jour, sur des jours consécutifs, et au moins une semaine.',
    'histogram.mark': 'marks : « {item} » n’est pas un repère. Écrivez median, mean ou un centile comme p90.',
    'histogram.over': '{share} des lignes ({n}) dépassent {limit}.',
    'histogram.under': '{share} des lignes ({n}) sont sous {limit}.',
    'timeline.today': 'today : « {value} » n’est pas un jour. Écrivez AAAA-MM-JJ ou now.',
    'timeline.todayLine': 'Aujourd’hui',
    'timeline.done': '{pct} fait',
    'timeline.lateOne': 'Échéance passée, pas terminé',
    'timeline.late': 'Échéance passée, pas terminés ({n}) : {list}.',
    'month.previous': 'Mois précédent',
    'month.next': 'Mois suivant',
    'month.events': '{n} {n|événement|événements}',
    'month.none': 'Rien ce jour-là.',
    'month.month': 'month : « {value} » n’est pas un mois. Écrivez AAAA-MM ou une date.',
    'scenario.reaches': '{name} y arrive en {at}.',
    'scenario.misses': '{name} n’y arrive pas avant {at}.',
    'scenario.note': 'Scénarios, chacun croissant de la même part à chaque point depuis la dernière valeur : {list}.',
    'abtest.pBelow': 'p < {p}',
    'abtest.control': 'Contrôle',
    'abtest.of': '{x} sur {n}',
    'abtest.n': 'n = {n}',
    'abtest.points': '{n} pts',
    'abtest.range': 'de {low} à {high}',
    'abtest.better': '{name} fait mieux que {control} : {lift} ({range}, intervalle à {level} %).',
    'abtest.worse': '{name} fait moins bien que {control} : {lift} ({range}, intervalle à {level} %).',
    'abtest.unclear': 'Pas encore de différence nette entre {name} et {control} : l’intervalle à {level} % ({range}) inclut l’absence de changement.',
    'abtest.p': 'p = {p}',
    'abtest.few': 'Peu de cas dans {list} : les intervalles ne sont qu’indicatifs.',
    'abtest.key': 'Chaque barre est l’intervalle à {level} % du changement par rapport au contrôle : si elle ne traverse pas la ligne du milieu, la différence a peu de chances d’être due au hasard.',
    'abtest.measure': 'Indiquez conversions (avec visitors), ou mean et sd.',
    'abtest.twice': '{name} a plus d’une ligne : avec mean et sd, donnez une ligne par variante.',
    'abtest.counts': '{name} a plus de conversions que de visiteurs, ou un nombre négatif.',
    'abtest.noControl': 'control : aucune variante ne s’appelle « {name} ».',
    'abtest.one': 'Une seule variante : un test A/B en demande deux ou plus.',
    'forecast.name': 'Prévision',
    'forecast.note': 'Prévision : une droite passant par les {n} points ; la bande est là où tomberaient 8 valeurs sur 10.',
    'diverging.net': 'Variation nette',
    'diverging.gain': 'Plus forte hausse : {name} ({value}).',
    'diverging.drop': 'Plus forte baisse : {name} ({value}).',
    'chart.target': 'Objectif',
    'chart.limit': 'Limite',
    'chart.targetAria': 'Une ligne à {name} : {value}.',
    'chart.pace': 'Rythme vers un objectif',
    'pace.sofar': 'Jusqu’ici',
    'pace.through': 'au {date}',
    'pace.projected': 'À ce rythme',
    'pace.atEnd': 'au {date}',
    'pace.even': 'Rythme régulier',
    'pace.reaches': 'À ce rythme, l’objectif est atteint le {date}.',
    'pace.short': 'À ce rythme, il manque {value} pour l’objectif.',
    'pace.reached': 'Objectif atteint le {date}.',
    'pace.needed': 'Désormais, il faut {value} par jour.',
    'pace.over': 'À ce rythme, la limite est dépassée le {date}, de {value} à la fin.',
    'pace.overSince': 'Au-dessus de la limite depuis le {date}.',
    'pace.under': 'À ce rythme, il reste {value} de marge à la fin.',
    'pace.left': 'Il reste {value} par jour pour rester dans la limite.',
    'pace.range': 'end est avant start.',
    'pace.outside': 'Les jours hors de {from} – {to} sont laissés de côté : {n}.',
    'board.items': '{n} {n|élément|éléments}',
    'board.days': '{n} {n|jour|jours}',
    'board.more': '+{n} de plus',
    'board.stagesLimited': 'Affichage de {n} étapes sur {total}.',
    'scatter.mean': 'moyenne',
    'scatter.line': '{attribute} : « {value} » n’est pas valide. Écrivez un nombre, median ou mean.',
    'scatter.cut': 'une ligne à {name} {value}',
    'status.strip': '{n} {n|jour|jours}, du {from} au {to} : {list}',
    'status.share': 'Part des jours : {statuses}',
    'status.none': 'Pas de données',
    'cohort.size': 'Taille',
    'cohort.average': 'Moyenne',
    'cohort.limited': 'Affichage des {n} dernières cohortes sur {total}.',
    'cohort.periodsLimited': 'Affichage des {n} premières périodes sur {total}.',
    'box.median': 'médiane',
    'box.aria': 'de {low} à {high} ; la moitié entre {q1} et {q3}',
    'box.far': '{n} {n|valeur|valeurs} loin des autres',
    'box.key': 'Chaque boîte contient la moitié centrale des valeurs, avec un trait à la médiane. Les moustaches atteignent le reste ; les points sont des valeurs éloignées des autres.',
    'chart.breakdown': 'Parties d’un tout',
    'breakdown.total': 'Total',
    'breakdown.negative': 'Les parties d’un tout demandent des valeurs de zéro ou plus ; {column} en a de négatives. Dessinez-le en barres.',
    'leader.all': 'Tout afficher ({n})',
    'leader.less': 'Afficher moins',
    'leader.up': 'Monte de {n} {n|place|places}',
    'leader.down': 'Descend de {n} {n|place|places}',
    'leader.same': 'Même place qu’avant',
    'leader.new': 'Nouveau',
    'dumbbell.from': 'Avant',
    'dumbbell.to': 'Après',
    'waterfall.total': 'Total',
    'waterfall.running': 'cumul {total}',
    'short.label': 'Résumé animé',
    'short.play': 'Lecture',
    'short.pause': 'Pause',
    'short.replay': 'Revoir',
    'short.previous': 'Scène précédente',
    'short.next': 'Scène suivante',
    'short.scene': 'Scène {n} sur {total}',
  },
};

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

/** What a component shows of a data source, to download as it is: column names, their headers, and the rows. */
export interface DownloadView {
  columns: string[];
  headers?: string[];
  rows: Record<string, unknown>[];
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

let tables = new Map<string, Table>();
let filters: Record<string, DateRange> = {};
let locale = 'en-US';
/** The language of the components' words (en, es): the viewer's, which may differ from how numbers are written. */
let language = 'en';
/** What the person looking may change (see RenderMessage.edits). */
let edits: Record<string, EditableTable> = {};
/** Changes asked of the parent, by their number, waiting for its answer. */
const editsWaiting = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
let editCount = 0;
let currency = DEFAULT_CURRENCY;
/** What each drawn component asked to be undone before it is drawn again (its chart, its observers). */
let cleanups = new Map<HTMLElement, (() => void)[]>();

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

/** ClickHouse wraps types in Nullable(…) and LowCardinality(…), in either order. */
const WRAPPER = /^(?:Nullable|LowCardinality)\((.*)\)$/i;
/** Number types in ClickHouse's words (Int32, UInt64, Float64, Decimal(18, 3)) and DuckDB's (INTEGER, BIGINT, DOUBLE, DECIMAL(18,3)). */
const NUMBER_TYPE =
  /^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64)|BFloat16|Decimal(?:32|64|128|256)?|TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|VARINT|BIGNUM|NUMERIC|FLOAT|REAL|DOUBLE)(?:\s*\(.*\))?$/i;
const DATE_TYPE = /^Date(?:32)?$/i;
const DATETIME_TYPE = /^(?:DateTime(?:64)?(?:\s*\(.*\))?|TIMESTAMP(?:_S|_MS|_NS)?(?: WITH TIME ZONE)?|TIMESTAMPTZ)$/i;

function kindOfType(type: string): ColumnKind | null {
  let t = type.trim();
  for (let m = WRAPPER.exec(t); m; m = WRAPPER.exec(t)) t = m[1]!.trim();
  if (NUMBER_TYPE.test(t)) return 'number';
  if (DATE_TYPE.test(t)) return 'date';
  if (DATETIME_TYPE.test(t)) return 'datetime';
  return null;
}

let kinds = new WeakMap<Table, Map<string, ColumnKind>>();

/** What a column holds: by its type, or, when the type names none of the kinds, by its first value. */
function columnKind(table: Table, column: string): ColumnKind {
  let known = kinds.get(table);
  if (!known) kinds.set(table, (known = new Map()));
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
    return f && typeof f === 'object' ? own(f, rest[1] ?? '') : undefined;
  }
  const row = scope.get(head);
  if (row) return own(row, rest[0] ?? '');
  const table = tables.get(head);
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
function fill(text: string, scope: Scope, mode: 'text' | 'style' | 'value' = 'text'): string {
  BINDING.lastIndex = 0;
  return text.replace(BINDING, (_all, expr: string, pipes: string) => {
    const b = parseBinding(expr, pipes);
    if (typeof b === 'string') return mode === 'style' ? '0' : '';
    // A calculation: worked out from its figures, with numbers only.
    const value = b.expr ? evaluate(b.expr, (ref) => lookup(ref.path, scope, ref.aggregate)) : lookup(b.path, scope, b.aggregate);
    if (mode === 'style') return styleValue(value);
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
    const table = tables.get(head);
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
  const table = tables.get(head);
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

/**
 * The currency codes in a column of some rows (or of one row), worked out once
 * per rows array: checking a code builds an Intl.NumberFormat, and a money
 * column would otherwise check every row each time a cell is formatted.
 */
let codeCache = new WeakMap<object, Map<string, string[]>>();

function codesOf(rows: Row | Row[], column: string): string[] {
  let byColumn = codeCache.get(rows);
  if (!byColumn) codeCache.set(rows, (byColumn = new Map()));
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

const pending: HTMLElement[] = [];

// ---- what each drawn element came from, for selections -----------------------

/** Data source of each row object, set when the data arrives. */
let rowSource = new WeakMap<object, string>();
/** The loop rows (outermost first) a drawn element was made with. */
let drawnRows = new WeakMap<Element, Record<string, unknown>[]>();
/** The template element a drawn element was made from. */
let templateOf = new WeakMap<Element, Element>();
/** Parts of components that show one data point. */
let marks = new WeakMap<Element, SelectionPoint>();
/** The data point under the pointer, per component. */
let hovered = new WeakMap<Element, SelectionPoint | null>();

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
    const table = m ? tables.get(m[2]!) : undefined;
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
  templateOf.set(el, src);
  if (scope.size) drawnRows.set(el, [...scope.values()]);
  let style = '';
  const drill: { name?: string; title?: string; inputs: Record<string, string> } = { inputs: {} };
  // data-filter-NAME="{{r.column}}" and data-open-tab="TAB": a click sets the page's filters and opens a tab.
  const link: { tab?: string; filters: Record<string, string>; any: boolean } = { filters: {}, any: false };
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
    else el.setAttribute(name, fill(attr.value, scope));
  }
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
    pending.push(el);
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

/** A data source with only the rows a where lets through, worked out once per source and condition. */
let filteredCache = new WeakMap<Table, Map<string, Table>>();

function filtered(table: Table, where: string): Table {
  let byWhere = filteredCache.get(table);
  if (!byWhere) filteredCache.set(table, (byWhere = new Map()));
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
  cleanups.set(el, undo);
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
      const table = name ? tables.get(name) : undefined;
      // where="is_total == 0": the component's data is only the rows that match, whatever the component.
      const where = el.getAttribute('where');
      if (!table || table.error || !where || (attribute !== undefined && attribute !== 'data')) return table;
      return filtered(table, where);
    },
    kind: (column, attribute) => {
      const name = dataName(attribute);
      const table = name ? tables.get(name) : undefined;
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
    t: translate,
    mark: (part, point) => {
      if (part instanceof Element && point && typeof point === 'object') marks.set(part, point);
    },
    hover: (point) => hovered.set(el, point && typeof point === 'object' ? point : null),
  };
  const named = el.getAttribute('data');
  if (named && !tables.has(named)) {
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
    const point = marks.get(e);
    if (point) return { el, part: e, point };
  }
  const point = el.tagName.toLowerCase().startsWith('pt-') ? (hovered.get(el) ?? null) : null;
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
  for (const row of drawnRows.get(el) ?? []) {
    const s = rowSource.get(row);
    if (s) out.add(s);
  }
  for (const attr of Array.from(el.attributes)) if (tables.has(attr.value)) out.add(attr.value);
  const src = templateOf.get(el);
  if (src) {
    BINDING.lastIndex = 0;
    for (const m of src.outerHTML.matchAll(BINDING)) {
      const b = parseBinding(m[1] ?? '', m[2] ?? '');
      if (typeof b === 'string') continue;
      for (const head of bindingHeads(b)) if (tables.has(head)) out.add(head);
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
      rows: (drawnRows.get(el) ?? []).map((r) => plainRow(r)),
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

/** Elements whose text a person can type over (the server checks it again). */
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'em', 'b', 'i', 'small', 'mark', 'li', 'summary', 'figcaption', 'caption', 'th', 'td', 'blockquote']);
const WIDTH_ORDER = ['full', 'two-thirds', 'half', 'third', 'quarter'] as const;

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
  if (!(el instanceof HTMLElement) || !el.hasAttribute(NODE) || !TEXT_TAGS.has(el.tagName.toLowerCase()) || drawnRows.has(el)) return false;
  const src = templateOf.get(el);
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
    if ((selecting || editing) && (e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.closest('.pt-drill')) {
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
  runCleanups(cleanups.get(el));
  cleanups.delete(el);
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
  for (const list of cleanups.values()) runCleanups(list);
  cleanups = new Map();
  pending.length = 0;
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
  filters = msg.filters ?? {};
  tables = new Map(Object.entries(msg.data ?? {}).map(([k, v]) => [k, toTable(v)]));
  kinds = new WeakMap();
  codeCache = new WeakMap();
  filteredCache = new WeakMap();
  rowSource = new WeakMap();
  for (const [name, table] of tables) for (const row of table.rows) rowSource.set(row, name);
  drawnRows = new WeakMap();
  templateOf = new WeakMap();
  marks = new WeakMap();
  hovered = new WeakMap();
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
    for (const el of pending) drawSkeleton(el);
    startPresenter(page, msg, true);
    reportHeight();
    return;
  }
  const theme = readTheme(mode);
  drawn = pending.slice();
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

/** The image copies the style of every element: past these, it is refused with a reason rather than left to fail. */
const SNAPSHOT_MAX_ELEMENTS = 20_000;
/** Browsers do not draw a canvas much taller than this. */
const SNAPSHOT_MAX_SIDE = 32_000;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Properties every browser passes from an element to its children: a child that has its parent's value needs none of its own. */
const INHERITED = new Set([
  'color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-variant', 'font-variant-ligatures',
  'font-variant-caps', 'font-variant-numeric', 'font-variant-east-asian', 'font-variant-alternates', 'font-variant-position',
  'font-feature-settings', 'font-kerning', 'font-optical-sizing', 'font-variation-settings', 'font-size-adjust', 'font-palette',
  'font-synthesis', 'font-synthesis-weight', 'font-synthesis-style', 'font-synthesis-small-caps', 'line-height', 'letter-spacing',
  'word-spacing', 'text-align', 'text-align-last', 'text-indent', 'text-transform', 'text-rendering', 'text-shadow', 'white-space',
  'white-space-collapse', 'text-wrap', 'text-wrap-mode', 'text-wrap-style', 'word-break', 'overflow-wrap', 'word-wrap', 'hyphens',
  'line-break', 'direction', 'writing-mode', 'text-orientation', 'visibility', 'cursor', 'pointer-events', 'caret-color',
  'accent-color', 'color-scheme', 'list-style-type', 'list-style-position', 'list-style-image', 'border-collapse', 'border-spacing',
  'caption-side', 'empty-cells', 'quotes', 'tab-size', 'orphans', 'widows', 'image-rendering', 'print-color-adjust',
  '-webkit-print-color-adjust', '-webkit-font-smoothing', '-webkit-text-fill-color', '-webkit-text-stroke-color',
  '-webkit-text-stroke-width', '-webkit-locale', 'text-underline-position', 'text-decoration-skip-ink', 'text-emphasis-color',
  'text-emphasis-position', 'text-emphasis-style', 'ruby-position', 'paint-order', 'fill', 'fill-opacity', 'fill-rule', 'stroke',
  'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'text-anchor', 'clip-rule', 'color-interpolation', 'color-interpolation-filters', 'shape-rendering',
  'marker-start', 'marker-mid', 'marker-end',
]);

/**
 * What each tag looks like with none of the page's styles: elements in a shadow
 * root (the page's style sheet does not reach it) under a host that resets
 * what they inherit, as the image's own document will.
 */
function styleBaselines() {
  const host = document.createElement('div');
  host.style.cssText = 'all: initial; position: absolute; left: -100000px; top: 0; width: 1000px;';
  const root = host.attachShadow({ mode: 'open' });
  const svg = document.createElementNS(SVG_NS, 'svg');
  root.appendChild(svg);
  document.body.appendChild(host);
  const known = new Map<string, CSSStyleDeclaration>();
  return {
    of(el: Element): CSSStyleDeclaration {
      const inSvg = el.namespaceURI === SVG_NS;
      const key = `${inSvg ? 'svg:' : ''}${el.localName}`;
      let css = known.get(key);
      if (!css) {
        const probe = inSvg ? document.createElementNS(SVG_NS, el.localName) : document.createElement(el.localName);
        (inSvg && el.localName !== 'svg' ? svg : root).appendChild(probe);
        css = getComputedStyle(probe);
        known.set(key, css);
      }
      return css;
    },
    remove: () => host.remove(),
  };
}

type Baselines = ReturnType<typeof styleBaselines>;

/**
 * Writes the properties the copy would not get by itself: those that differ from
 * what it inherits (for inherited ones) or from its tag's plain look (for the rest).
 * Writing all of them, on every element, made the image too heavy to draw.
 */
function writeStyles(css: CSSStyleDeclaration, to: CSSStyleDeclaration, base: CSSStyleDeclaration, parent: CSSStyleDeclaration | null) {
  for (let i = 0; i < css.length; i++) {
    const prop = css.item(i);
    if (prop === 'content') continue;
    const value = css.getPropertyValue(prop);
    const inherits = parent ? parent.getPropertyValue(prop) : base.getPropertyValue(prop);
    if (INHERITED.has(prop) ? value === inherits : value === inherits && value === base.getPropertyValue(prop)) continue;
    to.setProperty(prop, value);
  }
}

function copyStyles(from: Element, to: Element, parent: CSSStyleDeclaration | null, baselines: Baselines) {
  const css = getComputedStyle(from);
  const style = (to as HTMLElement | SVGElement).style;
  if (style) writeStyles(css, style, baselines.of(from), parent);
  for (let i = 0; i < from.children.length; i++) {
    const b = to.children[i];
    if (b) copyStyles(from.children[i]!, b, css, baselines);
  }
  // Text the style sheet adds (the warning sign before a note) is not in the page: the copy gets it as text.
  if (!(from instanceof HTMLElement)) return;
  for (const which of ['::before', '::after'] as const) {
    const pseudo = getComputedStyle(from, which);
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(pseudo.content);
    if (!m) continue;
    const span = document.createElement('span');
    span.textContent = m[1]!.replace(/\\(.)/g, '$1');
    writeStyles(pseudo, span.style, baselines.of(span), css);
    if (which === '::before') to.insertBefore(span, to.firstChild);
    else to.appendChild(span);
  }
}

/**
 * The page as a PNG image: a copy of it with its computed styles written in,
 * drawn through an SVG on a canvas. Nothing leaves the frame but the image.
 * The frame cannot load anything, so text uses the system's fonts.
 */
async function snapshot(copied: () => void = () => undefined): Promise<string> {
  const page = document.querySelector<HTMLElement>('.pt-page');
  if (!page) throw new Error(translate('snapshot.empty'));
  // Too much to copy: a clear refusal instead of a frozen tab or a blank image.
  const count = page.getElementsByTagName('*').length + 1;
  if (count > SNAPSHOT_MAX_ELEMENTS) throw new Error(translate('snapshot.tooBig', { n: formatValue(count, 'int', locale) }));
  const width = Math.ceil(document.documentElement.clientWidth);
  const height = contentHeight();
  if (height > SNAPSHOT_MAX_SIDE || width > SNAPSHOT_MAX_SIDE) throw new Error(translate('snapshot.tooTall'));
  const clone = page.cloneNode(true) as HTMLElement;
  const baselines = styleBaselines();
  try {
    copyStyles(page, clone, null, baselines);
  } finally {
    baselines.remove();
    // The copy has every style it needs: the page on screen may move again.
    copied();
  }
  // Controls only for the screen (selection boxes, edit bars) are left out of the image.
  clone.querySelectorAll('.pt-select-hover, .pt-select-select, .pt-edit-bar, .pt-drop-line, .pt-player').forEach((n) => n.remove());
  const background = getComputedStyle(document.body).backgroundColor;
  const xml = new XMLSerializer().serializeToString(clone);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<foreignObject x="0" y="0" width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;background:${background};padding:0;margin:0">${xml}</div>` +
    `</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  // Twice the resolution, within what browsers allow for one canvas.
  const scale = Math.max(1, Math.min(2, 16_000 / height, 16_000 / width));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(translate('snapshot.noCanvas'));
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

/** The parent never makes the frame taller than this; a longer page scrolls inside the frame. */
const MAX_FRAME_HEIGHT = 30_000;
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
  document.documentElement.classList.toggle('pt-scroll', height > scrollPast);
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

function applyRender(msg: RenderMessage) {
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
