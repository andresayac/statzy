/** Datasets written and fixed by hand: one in full, a query tried, a dataset saved. */

import type { ParamDeclaration } from '../../../src/shared/params';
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
  sql: string;
  built_on?: string[];
  version: number;
  updated_at: string;
  used_by: { name: string; title: string }[];
  /** An editor or a lead: may try and change its query. */
  can_edit: boolean;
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
  save: (name: string, input: { description: string; connection?: string; sql: string; parameters: ParamDeclaration[] }) =>
    request<SavedDataset>('PUT', `/api/datasets/${enc(name)}`, input),
  /** What its columns mean: notes written or accepted (null takes one away), and suggestions dismissed. */
  notes: (name: string, input: { notes: Record<string, string | null>; dismiss?: string[] }) =>
    request<{ name: string; column_notes: Record<string, string>; suggested_notes: Record<string, string> }>('PUT', `/api/datasets/${enc(name)}/notes`, input),
};
