CREATE TABLE code_problems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_versions(id),
  node_id uuid NOT NULL REFERENCES taxonomy_nodes(id),
  problem_code text NOT NULL,
  public_json jsonb NOT NULL,
  private_encrypted text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_version_id, problem_code)
);

CREATE INDEX code_problems_node_idx ON code_problems(pack_version_id, node_id);
GRANT SELECT ON code_problems TO vidhwan_app;
