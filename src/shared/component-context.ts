/**
 * What a component of a dashboard receives from the frame, and what it gives
 * back: the contract every plugin's components are written against (the core
 * plugin's included, checked by web/core/tsconfig.json). The frame
 * (web/frame/runtime.ts) makes the context; types only.
 */

import type { TeamEvent } from './api/events.js';
import type { EditableTable } from './frame-protocol.js';

type Column = { name: string; type: string };

/** What a column holds, whatever database it came from. */
export type ColumnKind = 'number' | 'date' | 'datetime' | 'text';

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
  /** An image uploaded to the dashboard, by its id (an attribute of type asset), as a data: address; null when it has none. */
  asset(id: string | undefined): string | null;
  /**
   * The team's calendar for the days the page shows (launches, incidents, campaigns, holidays, notes), in order of
   * their day: empty where the page is seen through a share link or an embed, or drawn on paper.
   */
  events(): TeamEvent[];
  /** Interface text in the page's language. Plugins pass a fallback for keys the platform does not know. */
  t(key: string, vars?: Record<string, string | number>, fallback?: string): string;
  /** Says which data a part of the component shows (a cell, a bar), so a person can select it. */
  mark(part: Element, point: SelectionPoint): void;
  /** For drawings without an element per data point (charts): the point under the pointer, or null. */
  hover(point: SelectionPoint | null): void;
}

export type ComponentSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ComponentImpl {
  /** Draws the component. May return a cleanup function. */
  render(ctx: ComponentContext): void | (() => void);
  /**
   * Whether it draws with ctx.libs.echarts. A page whose components all say false starts without the chart library
   * (about a megabyte to read); left out, the frame loads it before drawing a page with this component.
   */
  charts?: boolean;
}

/** What a component shows of a data source, to download as it is: column names, their headers, and the rows. */
export interface DownloadView {
  columns: string[];
  headers?: string[];
  rows: Record<string, unknown>[];
}
