import type { Migration } from './types.js';

export default {
  version: 19,
  sql: `
-- Every query a dataset had. A save that changes the query, parameters or
-- connection adds a version; the datasets row keeps the latest (version).
ALTER TABLE datasets ADD COLUMN version integer NOT NULL DEFAULT 1;
CREATE TABLE dataset_versions (
  dataset_id uuid NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  version integer NOT NULL,
  sql text NOT NULL,
  parameters jsonb NOT NULL DEFAULT '[]',
  columns jsonb NOT NULL DEFAULT '[]',
  -- A connection a published dashboard still reads cannot be deleted; older versions lose theirs.
  connection_id uuid REFERENCES connections(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dataset_id, version)
);
INSERT INTO dataset_versions (dataset_id, version, sql, parameters, columns, connection_id, created_by, created_at)
SELECT id, 1, sql, parameters, columns, connection_id, updated_by, updated_at FROM datasets;

-- The dataset versions a published version of a dashboard reads, set when it is
-- published: {"<dataset name>": {"id": "<dataset id>", "version": <n>}}.
ALTER TABLE dashboard_versions ADD COLUMN dataset_pins jsonb;
UPDATE dashboard_versions v
   SET dataset_pins = COALESCE((
     SELECT jsonb_object_agg(ds.name, jsonb_build_object('id', ds.id, 'version', ds.version))
       FROM datasets ds
      WHERE ds.team_id = d.team_id
        AND (EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(v.doc->'data') = 'object' THEN v.doc->'data' ELSE '{}'::jsonb END) e
                      WHERE e.value->>'dataset' = ds.name)
          OR EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(v.doc->'drill') = 'object' THEN v.doc->'drill' ELSE '{}'::jsonb END) e
                      WHERE e.value->>'dataset' = ds.name))
   ), '{}'::jsonb)
  FROM dashboards d
 WHERE d.id = v.dashboard_id AND v.version = d.published_version;

-- What a version changed from the one before (blocks added, changed, removed;
-- settings), stored when it is saved so the history does not read every page.
-- Older versions get it the first time the history lists them.
ALTER TABLE dashboard_versions ADD COLUMN changes jsonb;
`,
} satisfies Migration;
