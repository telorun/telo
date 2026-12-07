-- Source versions: a workspace as it is edited, built by a deployment's telo into an application archive.

-- Source archives, kept as archives are: a day, and as long as a kept deployment names them.
CREATE TABLE source_archives (
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  digest text NOT NULL,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  unpacked_bytes bigint NOT NULL,
  entries bigint NOT NULL,
  entry text NOT NULL,
  stored_at bigint NOT NULL,
  PRIMARY KEY (project_id, digest)
);

-- The application archive a source was built into by one telo and kernel, kept in `archives`: built once.
CREATE TABLE source_builds (
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  source_digest text NOT NULL,
  telo text NOT NULL,
  kernel text NOT NULL,
  archive_digest text NOT NULL,
  built_at bigint NOT NULL,
  PRIMARY KEY (project_id, source_digest, telo, kernel)
);

-- The source a deployment is built from, and the digest of the runtime's artifact for its platform, which its
-- closure's key and its build's are made of.
ALTER TABLE deployments ADD COLUMN source_digest text;
ALTER TABLE deployments ADD COLUMN runtime_digest text;
CREATE INDEX deployments_source ON deployments (project_id, source_digest);
