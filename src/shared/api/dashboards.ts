/**
 * The HTTP API's contract (see access.ts): dashboards as the library and the
 * page read them, and the changes made by touching a page.
 */

import type { Look, Width } from '../template.js';

/** The rows a data source gave a page, or why it gave none. */
export type SourceData = { columns: { name: string; type: string }[]; rows: unknown[][]; truncated: boolean } | { error: string };

/** An image uploaded to a dashboard (GET /api/dashboards/:name/assets): its id is what pt-image's src names. */
export interface AssetInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  created_at: string;
}

/** A block of a template's page, as its picture in the gallery draws it: no data. */
export interface LayoutBlock {
  label: string;
  width: Width;
  kind: 'figures' | 'chart' | 'table' | 'text';
}

/** A change made by touching the dashboard, without AI (POST /api/dashboards/:name/edit). */
export type TouchEdit =
  | { op: 'text'; node: number; text: string }
  | { op: 'move'; block: string; target: string; place: 'before' | 'after' }
  | { op: 'width'; block: string; width: Width }
  | { op: 'duplicate'; block: string }
  | { op: 'remove'; block: string }
  | { op: 'look'; look: Look }
  | { op: 'assumptions'; keep: string[] }
  /** A component's attributes set by hand: a value each, or null to take one out. */
  | { op: 'attrs'; node: number; attrs: Record<string, string | null> }
  /** What a block measures and how to read it; empty takes it out. */
  | { op: 'describe'; block: string; text: string }
  /** A rule of the page switched off, or on again. */
  | { op: 'rule'; node: number; rule: 'if' | 'when'; on: boolean }
  /** A block added by hand from the library: after a block (or last), on a source of the page or a new one on a dataset. */
  | { op: 'insert'; block: string; after: string | null; width: Width; tab?: string; html: string; source?: { name: string; dataset: string } };
