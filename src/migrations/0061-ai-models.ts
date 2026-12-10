import type { Migration } from './types.js';

export default {
  version: 61,
  sql: `
-- Several model providers per organization (each with its own key), the models
-- of each, and which model does each task. organization_ai keeps the teams'
-- monthly limit; its provider, key, model and price columns are copied here
-- and emptied, and go in a later release.
CREATE TABLE ai_providers (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('anthropic', 'openai')),
  base_url text,
  api_key_sealed text NOT NULL,
  key_hint text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE ai_models (
  id uuid PRIMARY KEY,
  provider_id uuid NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  -- As the provider writes it.
  model text NOT NULL,
  label text NOT NULL DEFAULT '',
  -- US dollars per million tokens; NULL for a Claude model, whose prices the platform knows.
  price_input double precision,
  price_output double precision,
  -- People may choose it for a conversation, when more than one model is offered.
  offered boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, model)
);

-- Which model does each task. An organization has every role or none.
CREATE TABLE ai_model_roles (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('build', 'plan', 'analysis', 'scheduled', 'vision')),
  model_id uuid NOT NULL REFERENCES ai_models(id),
  PRIMARY KEY (organization_id, role)
);

-- The offered models a team may choose; none listed: every offered model.
CREATE TABLE team_ai_models (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  model_id uuid NOT NULL REFERENCES ai_models(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, model_id)
);

-- The model a person chose for a conversation; NULL follows its task's model.
ALTER TABLE conversations ADD COLUMN model_id uuid REFERENCES ai_models(id) ON DELETE SET NULL;

ALTER TABLE ai_usage ADD COLUMN provider text;
-- The task it was for: build, plan, analysis, scheduled, vision.
ALTER TABLE ai_usage ADD COLUMN purpose text;

-- Today's key and model become one provider and one model that does every task.
INSERT INTO ai_providers (id, organization_id, name, kind, base_url, api_key_sealed, key_hint, created_at, updated_at)
SELECT gen_random_uuid(), a.organization_id, CASE a.provider WHEN 'openai' THEN 'OpenAI-compatible' ELSE 'Anthropic' END,
       a.provider, a.base_url, a.api_key_sealed, a.key_hint, a.updated_at, a.updated_at
  FROM organization_ai a WHERE a.api_key_sealed IS NOT NULL;
INSERT INTO ai_models (id, provider_id, model, price_input, price_output)
SELECT gen_random_uuid(), p.id, a.model, a.price_input, a.price_output
  FROM organization_ai a JOIN ai_providers p ON p.organization_id = a.organization_id;
INSERT INTO ai_model_roles (organization_id, role, model_id)
SELECT p.organization_id, r.role, m.id
  FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
 CROSS JOIN (VALUES ('build'), ('plan'), ('analysis'), ('scheduled'), ('vision')) AS r(role);

ALTER TABLE organization_ai ALTER COLUMN api_key_sealed DROP NOT NULL;
ALTER TABLE organization_ai ALTER COLUMN key_hint DROP NOT NULL;
ALTER TABLE organization_ai ALTER COLUMN model DROP NOT NULL;
-- The key is kept in one place only.
UPDATE organization_ai SET api_key_sealed = NULL, key_hint = NULL, model = NULL, base_url = NULL, price_input = NULL, price_output = NULL;
`,
} satisfies Migration;
