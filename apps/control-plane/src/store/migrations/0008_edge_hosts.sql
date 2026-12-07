-- The label each target was given once for its edge's host, `<label>.<default base domain>` (`edgeHost`): one of
-- `labels`, kept there for good, so no environment, session or share host is ever it.
CREATE TABLE edge_labels (
  target_id text PRIMARY KEY REFERENCES targets (id) ON DELETE CASCADE,
  label text NOT NULL UNIQUE REFERENCES labels (label),
  created_at bigint NOT NULL
);
