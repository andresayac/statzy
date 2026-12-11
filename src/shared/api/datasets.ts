/** Datasets as the API gives them, beyond their query: what the daily check of their columns found. */

/**
 * ok: the columns it was saved with; changed: some are gone or have another type; failed: it no longer runs;
 * billed: its connection charges for every query, so the daily check leaves it out; unused: nothing reads it.
 */
export type SchemaStatus = 'ok' | 'changed' | 'failed' | 'billed' | 'unused' | 'checking';

/** What the last check of a dataset's columns found, against the ones saved with it. */
export interface SchemaCheck {
  status: SchemaStatus;
  checked_at: string | null;
  /** Columns saved with it that it no longer gives. */
  missing: string[];
  /** Columns whose type is another now. */
  changed: { name: string; was: string; now: string }[];
  /** Columns it gives now that it was not saved with. */
  added: { name: string; type: string }[];
  /** Why it failed: the database's words. */
  detail: string | null;
}
