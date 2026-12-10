import type { Migration } from './types.js';

export default {
  version: 28,
  sql: `
-- Email domains an organization lets scheduled deliveries go to outside the
-- team. None (the default): deliveries go to members only.
ALTER TABLE organizations ADD COLUMN delivery_domains text[] NOT NULL DEFAULT '{}';
-- People outside the team a delivery goes to, by address, each with the key
-- of their link to stop receiving it.
CREATE TABLE dashboard_schedule_guests (
  schedule_id uuid NOT NULL REFERENCES dashboard_schedules(id) ON DELETE CASCADE,
  email text NOT NULL,
  token text NOT NULL UNIQUE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, email)
);
-- Members get that link too.
ALTER TABLE dashboard_schedule_recipients ADD COLUMN token text;
UPDATE dashboard_schedule_recipients SET token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
ALTER TABLE dashboard_schedule_recipients ALTER COLUMN token SET NOT NULL;
CREATE UNIQUE INDEX dashboard_schedule_recipients_token ON dashboard_schedule_recipients (token);
`,
} satisfies Migration;
