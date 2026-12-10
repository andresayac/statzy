import type { Migration } from './types.js';

export default {
  version: 78,
  sql: `
-- The activity log read by date as well as by id: filters and exports (audit.ts).
CREATE INDEX audit_log_org_time ON audit_log (organization_id, created_at);

-- Where an organization sends its activity log as it grows (audit-sink.ts): an address and a signing key, sealed,
-- and how far it got. Entries not sent yet are kept past the retention until they are.
CREATE TABLE organization_audit_sinks (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  host text NOT NULL,
  secret text NOT NULL,
  last_sent_id bigint NOT NULL DEFAULT 0,
  sending_until timestamptz,
  last_ok_at timestamptz,
  last_error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
} satisfies Migration;
