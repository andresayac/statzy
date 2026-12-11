import type { Migration } from './types.js';

export default {
  version: 86,
  sql: `
-- An imported table can come from an address (a spreadsheet published as CSV) and be read from it again on a schedule.
-- source_url is sealed: an address can hold a key. source_id names the source in the jobs queue, and changes when the
-- address does, so a refresh queued for the old one finds nothing. next_refresh_at null: the refreshes are paused.
-- A failed refresh keeps its message in English and its code and values, which the web app words in the reader's language.
ALTER TABLE file_tables
  ADD COLUMN source_id uuid,
  ADD COLUMN source_url text,
  ADD COLUMN source_host text,
  ADD COLUMN source_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN refresh_minutes integer,
  ADD COLUMN next_refresh_at timestamptz,
  ADD COLUMN last_refresh_at timestamptz,
  ADD COLUMN refresh_status text CHECK (refresh_status IN ('ok', 'failed')),
  ADD COLUMN refresh_error text,
  ADD COLUMN refresh_error_code text,
  ADD COLUMN refresh_error_params jsonb;
CREATE UNIQUE INDEX file_tables_source ON file_tables (source_id) WHERE source_id IS NOT NULL;
CREATE INDEX file_tables_due ON file_tables (next_refresh_at) WHERE source_url IS NOT NULL AND next_refresh_at IS NOT NULL;
CREATE INDEX file_tables_source_by ON file_tables (source_by) WHERE source_by IS NOT NULL;
`,
} satisfies Migration;
