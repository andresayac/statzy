/**
 * The messages between a dashboard's sandboxed frame (web/frame/runtime.ts)
 * and the page that holds it: the dashboard view, a shared link, an analysis
 * answer, a component's review, the studio's library, and the server's
 * browser (render.ts, the plugin kit's preview). Typed once here; no
 * dependencies, so the frame's bundle does not grow.
 */

import type { TeamEvent } from './api/events.js';

/** A data source as the frame gets it: its columns and rows, or why it could not be read. */
export type SourcePayload = { columns: { name: string; type: string }[]; rows: unknown[][]; truncated: boolean } | { error: string };

/** A date filter as the frame gets it: the range, its preset and the period it is compared with. */
export type FrameDateRange = { from: string; to: string; preset: string; previous_from: string; previous_to: string };

/** A table the page lets people change: the columns that name a row, and those that change. */
export interface EditableTable {
  key: string[];
  columns: string[];
}

/** What the page sends to draw: the page's markup, its data and filters, and how to draw it. */
export interface RenderMessage {
  type: 'render';
  html: string;
  data: Record<string, SourcePayload>;
  /** Each filter as resolved: a date range, the choices of a list, the text of a search, a range of numbers, a what-if parameter's number. */
  filters: Record<string, FrameDateRange | { from: number | null; to: number | null } | string[] | string | number>;
  theme: 'light' | 'dark';
  /** How numbers and dates are written (Intl). */
  locale: string;
  /** The viewer's language, for the components' own words; without it, the locale's. */
  language?: string;
  /** Active tab, when the page has tabs: only its blocks are drawn. */
  tab?: string;
  /** Blocks the assistant just changed: they are marked so people see what moved. */
  highlight?: string[];
  /** The images the page shows (pt-image), as data: addresses by their id. */
  assets?: Record<string, string>;
  /** The team's calendar for the days the page shows, for time charts that mark it: to members only, never on a share link. */
  events?: TeamEvent[];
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
   * Tables of the team's files the person looking may change from this page (its "edits"), by name. Left out when
   * they may not: a viewer, a shared link, paper.
   */
  edits?: Record<string, EditableTable>;
  /**
   * The host takes back 8 px around the frame (negative margins): the page keeps that room around its blocks, so
   * the rings and tabs drawn around them (changed, picked) are not cut off at the frame's edges.
   */
  bleed?: boolean;
}

/** Messages the frame sends to its page. */
export const FROM_FRAME = [
  'ready',
  'scripts-needed',
  'height',
  'rendered',
  'error',
  'drill',
  'filter',
  'open-link',
  'download',
  'select',
  'select-cleared',
  'select-mode',
  'shortcut',
  'focus',
  'edit',
  'edit-pick',
  'edit-key',
  'data-edit',
  'snapshot',
] as const;
export type FromFrameType = (typeof FROM_FRAME)[number];

/** Messages the page sends to its frame. */
export const TO_FRAME = ['scripts', 'render', 'data-edit-done', 'select-mode', 'edit-mode', 'presence', 'edit-pick', 'select-clear', 'snapshot', 'select-path'] as const;
export type ToFrameType = (typeof TO_FRAME)[number];

/** The tallest a frame grows (px): past it, its page scrolls inside. */
export const FRAME_MAX_HEIGHT = 30_000;

/** The type of a message from the frame, when it is one of the protocol's; null for anything else. */
export function frameMessageType(value: unknown): FromFrameType | null {
  const type = value && typeof value === 'object' ? (value as { type?: unknown }).type : undefined;
  return typeof type === 'string' && (FROM_FRAME as readonly string[]).includes(type) ? (type as FromFrameType) : null;
}
