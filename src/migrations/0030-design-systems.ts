import type { Migration } from './types.js';

export default {
  version: 30,
  sql: `
-- Design systems of an organization: colors, type and component styles its
-- dashboards are drawn with. slug is the id dashboards name in their look.
CREATE TABLE design_systems (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  tokens jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, slug)
);
-- The one a team's dashboards use unless they pick another.
ALTER TABLE teams ADD COLUMN design_system_id uuid REFERENCES design_systems(id) ON DELETE SET NULL;
`,
} satisfies Migration;
