/** Datasets written and fixed by hand: one in full, a query tried, a dataset saved. */

import type { SchemaCheck } from '../../../src/shared/api/datasets';
import type { ParamDeclaration } from '../../../src/shared/params';
export type { SchemaCheck, SchemaStatus } from '../../../src/shared/api/datasets';
import { enc, request } from './client';

/** One dataset in full, with the dashboards that read it. */
export interface DatasetDetail {
  name: string;
  certified: boolean;
  certified_by?: string | null;
  certified_at?: string;
  description: string;
  connection: string;
  parameters: ParamDeclaration[];
  /** Each output column, with what it means when someone wrote or accepted it. */
  columns: { name: string; type: string; note?: string }[];
  /** Notes the assistant suggested that nobody accepted yet, by column. */
  suggested_notes?: Record<string, string>;
  /** How fresh its data should be, and what the last check found. */
  freshness?: Freshness;
  /** Whether it still gives the columns it was saved with: the daily check's finding, once there is one. */
  schema?: SchemaCheck;
  sql: string;
  built_on?: string[];
  version: number;
  updated_at: string;
  used_by: { name: string; title: string }[];
  /** An editor or a lead: may try and change its query. */
  can_edit: boolean;
}

/** How fresh a dataset's data must be (the column that dates its rows, within hours), and the last check's finding. */
export interface Freshness {
  column: string;
  within_hours: number;
  status: 'ok' | 'late' | 'empty' | 'failed' | 'checking' | null;
  newest: string | null;
  rows: number | null;
  checked_at: string | null;
  detail: string | null;
}

/** The first rows of a query tried, and how long it took. */
export interface QueryPreview {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  row_count: number;
  truncated: boolean;
  elapsed_ms: number;
  note?: string;
}

/** What saving a dataset did: created or updated, its version, and what to tell the person. */
export interface SavedDataset {
  name: string;
  status: 'created' | 'updated';
  version: number;
  certified: boolean;
  built_on?: string[];
  note?: string;
  connection: string;
  columns: { name: string; type: string }[];
  preview_rows: unknown[][];
}

export const datasets = {
  get: (name: string) => request<DatasetDetail>('GET', `/api/datasets/${enc(name)}`),
  /** Tries a query with the parameters' values: its first rows, at most 200. */
  preview: (input: { connection?: string; sql: string; params?: Record<string, unknown>; max_rows?: number }) =>
    request<QueryPreview>('POST', '/api/datasets/preview', input),
  /** Saves a dataset: the query runs once to check it; a changed query is a new version. */
  save: (name: string, input: { description: string; connection?: string; sql: string; parameters: ParamDeclaration[]; create?: boolean }) =>
    request<SavedDataset>('PUT', `/api/datasets/${enc(name)}`, input),
  /** How fresh its data must be; null stops checking. The answer is the first check's finding. */
  freshness: (name: string, freshness: { column: string; within_hours: number } | null) =>
    request<{ name: string; freshness: Freshness | null }>('PUT', `/api/datasets/${enc(name)}/freshness`, { freshness }),
  checkFreshness: (name: string) => request<{ freshness: Freshness }>('POST', `/api/datasets/${enc(name)}/freshness/check`),
  /** Checks its columns now, as the daily check does (also on a connection that charges for queries). */
  checkSchema: (name: string) => request<{ schema: SchemaCheck }>('POST', `/api/datasets/${enc(name)}/schema/check`),
  /** What its columns mean: notes written or accepted (null takes one away), and suggestions dismissed. */
  notes: (name: string, input: { notes: Record<string, string | null>; dismiss?: string[] }) =>
    request<{ name: string; column_notes: Record<string, string>; suggested_notes: Record<string, string> }>('PUT', `/api/datasets/${enc(name)}/notes`, input),
};
