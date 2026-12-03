-- The schema, written once for both databases: `text`, `bigint` and `bytea` mean the same in SQLite.
-- Instants are milliseconds since the epoch, flags 0 or 1, and a column named `*_json` holds JSON text.
-- A `sealed_*` column holds what `sealing/` sealed. Each column stands on a line of its own.

CREATE TABLE installation (
  id text PRIMARY KEY,
  created_at bigint NOT NULL,
  moving_at bigint,
  moved_at bigint
);

-- Work claimed by one replica at a time. The token grows with every claim and is never given twice.
CREATE TABLE leases (
  name text PRIMARY KEY,
  holder text,
  fencing_token bigint NOT NULL,
  expires_at bigint NOT NULL
);

-- What replicas agree on and no other table holds.
CREATE TABLE host_state (
  name text PRIMARY KEY,
  value_json text NOT NULL
);

CREATE TABLE data_keys (
  id text PRIMARY KEY,
  kind text NOT NULL,
  encryption_key_id text NOT NULL,
  wrapped bytea NOT NULL,
  created_at bigint NOT NULL
);
CREATE UNIQUE INDEX data_keys_system ON data_keys (kind) WHERE kind = 'system';

-- The installation's own authority: one row, its key sealed under the control plane's own data key.
CREATE TABLE certificate_authority (
  id bigint PRIMARY KEY,
  certificate text NOT NULL,
  sealed_key bytea NOT NULL,
  created_at bigint NOT NULL
);

-- The key agents seal the inputs they hold to: one row, its private half sealed under the control plane's own
-- data key, so every replica and every backup has it.
CREATE TABLE sealing_key (
  id bigint PRIMARY KEY,
  public_key text NOT NULL,
  sealed_private_key bytea NOT NULL,
  created_at bigint NOT NULL
);

-- What an operator named for the address to be verified by, what new tokens name first.
CREATE TABLE address_certificates (
  ordinal bigint PRIMARY KEY,
  certificate text NOT NULL,
  set_at bigint NOT NULL,
  set_by_json text NOT NULL
);

-- What was backed up, so that the older ones can be deleted where they were put.
CREATE TABLE backups (
  id text PRIMARY KEY,
  kind text NOT NULL,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX backups_created ON backups (created_at);

CREATE TABLE targets (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  driver text,
  settings_json text NOT NULL,
  settings_generation bigint NOT NULL,
  facts_json text,
  sealed_credentials bytea,
  credentials_set_at bigint,
  grants_json text NOT NULL,
  update_mode text NOT NULL,
  status text NOT NULL,
  checked_at bigint,
  checks_json text,
  test_requested_at bigint,
  allowed_project_ids_json text,
  default_base_domain text,
  -- Grows with every change of what it is wanted to run.
  desired_revision bigint NOT NULL,
  -- A cursor of its agent's at or below this may have missed a removal, and is answered with a listing.
  desired_horizon bigint NOT NULL,
  -- The run and `completeSince` of the newest full pass its agent reported.
  complete_run text,
  complete_since bigint,
  -- 1 while its agent is asked to carry everything again (`resendAll`), and the report first asked.
  resend_wanted bigint NOT NULL,
  resend_run text,
  resend_sequence bigint,
  -- 1 for the target of the machine the control plane runs on, whose agent enrolls by itself.
  local bigint NOT NULL,
  -- Set from its deletion until its agent says it removed everything; only then is the row gone.
  deleted_at bigint,
  -- The teardown its agent is asked for (null for none, 1 with its volumes and identity), and when the agent
  -- said it was done.
  teardown_purge bigint,
  teardown_answered_at bigint,
  -- Set while it is drained: where what runs there moves, since when and by whom, and when it was last asked,
  -- before which a failed move is tried again.
  drain_to_target_id text,
  drain_started_at bigint,
  drain_started_by_json text,
  drain_attempt_at bigint,
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

-- The one agent of a target, its secret as a hash. Revoking or replacing it deletes the row; the target
-- keeps its facts.
CREATE TABLE agents (
  id text PRIMARY KEY,
  target_id text NOT NULL UNIQUE REFERENCES targets (id) ON DELETE CASCADE,
  secret_hash text NOT NULL,
  sealing_key_json text NOT NULL,
  software_version text NOT NULL,
  generation bigint NOT NULL,
  features_json text NOT NULL,
  enrollment_id text NOT NULL,
  enrolled_at bigint NOT NULL,
  first_used_at bigint,
  last_seen_at bigint,
  observed_run text,
  observed_sequence bigint
);

-- What a target is wanted to hold, each item as it is sent. An absent one is listed until its agent said
-- so. Whatever changes an item raises its generation.
CREATE TABLE desired_items (
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  kind text NOT NULL,
  id text NOT NULL,
  generation bigint NOT NULL,
  present bigint NOT NULL,
  item_json text NOT NULL,
  -- The target's revision it last changed at.
  changed_at_revision bigint NOT NULL,
  -- 0 for the marker a removed item leaves until its agent acknowledged it.
  listed bigint NOT NULL,
  -- Its length as it is sent.
  item_bytes bigint NOT NULL,
  -- The last report this item's current content could have been missed by: its carrier, or the last report
  -- taken before it was written; and the status a report said (a preparation's).
  observed_run text,
  observed_sequence bigint,
  observed_status text,
  PRIMARY KEY (target_id, kind, id)
);
CREATE INDEX desired_items_changed ON desired_items (target_id, changed_at_revision);

-- What a target's agent holds that nothing here accounts for, and the report that last carried it.
CREATE TABLE orphans (
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  kind text NOT NULL,
  id text NOT NULL,
  of_names text NOT NULL,
  why text,
  -- A volume another target is bound to: the generation and copy it said it holds, until its environment is judged.
  held_json text,
  observed_run text NOT NULL,
  observed_sequence bigint NOT NULL,
  PRIMARY KEY (target_id, kind, id)
);

CREATE TABLE enrollments (
  id text PRIMARY KEY,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  secret_hash text NOT NULL UNIQUE,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  used_at bigint
);
CREATE INDEX enrollments_target ON enrollments (target_id);

CREATE TABLE base_domains (
  id text PRIMARY KEY,
  domain text NOT NULL UNIQUE,
  target_id text REFERENCES targets (id) ON DELETE SET NULL,
  -- Its place among the target's.
  target_ordinal bigint NOT NULL,
  verified_at bigint,
  last_check_at bigint,
  last_check_code text,
  -- The drained target it was handed over from, whose later drains name where it went.
  drained_from_target_id text,
  created_at bigint NOT NULL
);
CREATE INDEX base_domains_target ON base_domains (target_id);

CREATE TABLE default_placement (
  id bigint PRIMARY KEY,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  set_at bigint NOT NULL,
  set_by_json text NOT NULL
);

CREATE TABLE projects (
  id text PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  default_stage_id text,
  had_stage bigint NOT NULL,
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE stages (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  ordinal bigint NOT NULL,
  protected bigint NOT NULL,
  target_id text NOT NULL REFERENCES targets (id),
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE INDEX stages_target ON stages (target_id);

CREATE TABLE apps (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  source_type text NOT NULL,
  source_path text,
  source_name text,
  source_ref text,
  deleted_at bigint,
  restorable_until bigint,
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE UNIQUE INDEX apps_live_slug ON apps (project_id, slug) WHERE deleted_at IS NULL;
CREATE INDEX apps_deleted ON apps (restorable_until) WHERE deleted_at IS NOT NULL;

-- Every label ever given, kept when its environment is destroyed: an address is never another's.
CREATE TABLE labels (
  label text PRIMARY KEY,
  created_at bigint NOT NULL
);

CREATE TABLE environments (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  app_id text NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
  stage_id text NOT NULL REFERENCES stages (id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES targets (id),
  label text NOT NULL UNIQUE,
  -- The base domain its default addresses are under: its target's default when it was first given one, kept
  -- wherever it moves.
  base_domain text,
  -- The drained target it was moved off, and when.
  moved_from_target_id text,
  moved_at bigint,
  data_key_id text NOT NULL REFERENCES data_keys (id),
  sealed_seed bytea NOT NULL,
  replicas bigint NOT NULL CHECK (replicas >= 1),
  cpu_millicores bigint NOT NULL,
  memory_mib bigint NOT NULL,
  start_seconds bigint NOT NULL,
  drain_seconds bigint NOT NULL,
  stop_seconds bigint NOT NULL,
  suspended bigint NOT NULL,
  values_revision bigint NOT NULL,
  deployment_sequence bigint NOT NULL,
  current_deployment_id text,
  latest_deployment_id text,
  desired_generation bigint NOT NULL,
  -- Who changed an address that is still to be rolled out, and why the last such rollout failed.
  address_change_by_json text,
  address_error_json text,
  health text NOT NULL,
  health_checked_at bigint,
  ready_replicas bigint,
  scale_status text NOT NULL,
  scale_error_code text,
  -- 1 from a restore until its agent's report settled what runs: values written meanwhile are kept.
  awaiting_adoption bigint NOT NULL,
  -- Why what its agent runs could not be adopted, and at which generation: `{ generation, why }`.
  adoption_refusal_json text,
  -- After a restore: the target its own target's agent says it runs on now, which has not reported it since, and
  -- the highest generation any agent reported of it; what it is sent next is above that.
  moved_named_target_id text,
  generation_floor bigint,
  deleted_at bigint,
  deleted_with_app bigint NOT NULL,
  restorable_until bigint,
  version bigint NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE UNIQUE INDEX environments_live ON environments (app_id, stage_id) WHERE deleted_at IS NULL;
CREATE INDEX environments_app ON environments (app_id);
CREATE INDEX environments_stage ON environments (stage_id);
CREATE INDEX environments_project ON environments (project_id);
CREATE INDEX environments_target ON environments (target_id);
CREATE INDEX environments_moved_from ON environments (moved_from_target_id) WHERE moved_from_target_id IS NOT NULL;
CREATE INDEX environments_deleted ON environments (restorable_until) WHERE deleted_at IS NOT NULL;

-- What an agent last reported of an environment: its instances, its routes and what it serves.
CREATE TABLE environment_observations (
  environment_id text PRIMARY KEY REFERENCES environments (id) ON DELETE CASCADE,
  generation bigint NOT NULL,
  observed_json text NOT NULL,
  observed_at bigint NOT NULL,
  observed_run text NOT NULL,
  observed_sequence bigint NOT NULL
);

-- The names of an awaiting environment's values set or unset since the restore: they keep what was written.
CREATE TABLE restore_value_writes (
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  -- `variable` or `need`.
  kind text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (environment_id, kind, name)
);

CREATE TABLE variables (
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  name text NOT NULL,
  secret bigint NOT NULL,
  sealed_value bytea NOT NULL,
  fingerprint text NOT NULL,
  bytes bigint NOT NULL,
  updated_at bigint NOT NULL,
  updated_by_json text NOT NULL,
  PRIMARY KEY (environment_id, name)
);

CREATE TABLE need_values (
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  need text NOT NULL,
  fields_json text NOT NULL,
  sealed_values bytea NOT NULL,
  fingerprint text NOT NULL,
  bytes bigint NOT NULL,
  updated_at bigint NOT NULL,
  updated_by_json text NOT NULL,
  PRIMARY KEY (environment_id, need)
);

-- Blobs to delete once delete_after has passed: an upload that may never finish, or one nothing names.
CREATE TABLE blob_garbage (
  blob_key text PRIMARY KEY,
  delete_after bigint NOT NULL
);

CREATE TABLE archives (
  project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  digest text NOT NULL,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  unpacked_bytes bigint NOT NULL,
  entries bigint NOT NULL,
  application_name text NOT NULL,
  application_version text,
  entry text NOT NULL,
  built_by text NOT NULL,
  stored_at bigint NOT NULL,
  PRIMARY KEY (project_id, digest)
);

CREATE TABLE closures (
  closure_key text PRIMARY KEY,
  digest text NOT NULL,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  unpacked_bytes bigint NOT NULL,
  files bigint NOT NULL,
  telo text NOT NULL,
  kernel text NOT NULL,
  platform_json text NOT NULL,
  entry text NOT NULL,
  application_json text NOT NULL,
  inputs_json text NOT NULL,
  needs_json text NOT NULL,
  -- What its check found that refuses nothing.
  warnings_json text NOT NULL,
  stored_at bigint NOT NULL
);

-- Closures being made. One is given to an agent, and to another when that one is gone.
CREATE TABLE preparations (
  id text PRIMARY KEY,
  closure_key text NOT NULL UNIQUE,
  archive_project_id text,
  archive_digest text,
  version_json text NOT NULL,
  runtime_json text NOT NULL,
  platform_json text NOT NULL,
  contract bigint NOT NULL,
  entry text NOT NULL,
  target_id text REFERENCES targets (id) ON DELETE SET NULL,
  agent_id text,
  fencing_token bigint NOT NULL,
  assigned_at bigint,
  created_at bigint NOT NULL
);
CREATE INDEX preparations_target ON preparations (target_id);

-- The last token given out for a key, which outlives the preparation: one is never given twice.
CREATE TABLE preparation_tokens (
  closure_key text PRIMARY KEY,
  fencing_token bigint NOT NULL
);

CREATE TABLE deployments (
  id text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  project_id text NOT NULL,
  app_id text NOT NULL,
  -- Where it runs: its environment's target when it left the queue, or the one a drain moves it to.
  target_id text NOT NULL,
  sequence bigint NOT NULL,
  trigger_name text NOT NULL,
  status text NOT NULL,
  version_json text NOT NULL,
  archive_digest text,
  telo text NOT NULL,
  kernel text NOT NULL,
  runtime_json text,
  provenance_json text,
  origin_json text,
  source_deployment_id text,
  resolved_at bigint,
  application_json text,
  inputs_json text,
  needs_json text,
  ports_json text,
  platform_json text,
  closure_key text,
  closure_digest text,
  -- What it was given: volumes by place, addresses by need, and what its agent is sent but for its values.
  mounts_json text,
  addresses_json text,
  deployed_json text,
  values_revision bigint NOT NULL,
  replicas bigint NOT NULL,
  cpu_millicores bigint NOT NULL,
  memory_mib bigint NOT NULL,
  start_seconds bigint NOT NULL,
  drain_seconds bigint NOT NULL,
  stop_seconds bigint NOT NULL,
  error_json text,
  event_sequence bigint NOT NULL,
  fencing_token bigint NOT NULL,
  -- Who asks the network for it, and until when; the fencing token grows with every claim.
  worker text,
  worker_until bigint,
  -- When it came to its status, which the waits of each are counted from.
  status_at bigint NOT NULL,
  -- Found running after a restore: its values are its agent's alone.
  adopted bigint NOT NULL,
  -- Its version and closure are kept: it serves, is needed, or is among the newest healthy ones.
  version_kept bigint NOT NULL,
  created_by_json text NOT NULL,
  created_at bigint NOT NULL,
  started_at bigint,
  finished_at bigint,
  UNIQUE (environment_id, sequence)
);
CREATE INDEX deployments_unfinished ON deployments (environment_id) WHERE finished_at IS NULL;
CREATE INDEX deployments_archive ON deployments (project_id, archive_digest);
CREATE INDEX deployments_app ON deployments (app_id, created_at);
CREATE INDEX deployments_closure ON deployments (closure_key);

-- The values a deployment took. An erased one keeps its name and loses the rest.
CREATE TABLE deployment_variables (
  deployment_id text NOT NULL REFERENCES deployments (id) ON DELETE CASCADE,
  name text NOT NULL,
  secret bigint NOT NULL,
  sealed_value bytea,
  fingerprint text,
  PRIMARY KEY (deployment_id, name)
);

CREATE TABLE deployment_needs (
  deployment_id text NOT NULL REFERENCES deployments (id) ON DELETE CASCADE,
  need text NOT NULL,
  fields_json text NOT NULL,
  sealed_values bytea NOT NULL,
  fingerprint text NOT NULL,
  PRIMARY KEY (deployment_id, need)
);

-- The values of a deployment as they are sent, which nothing here can open again.
CREATE TABLE deployment_seals (
  deployment_id text PRIMARY KEY REFERENCES deployments (id) ON DELETE CASCADE,
  sealing_key text NOT NULL,
  enc text NOT NULL,
  ciphertext text NOT NULL
);

CREATE TABLE deployment_events (
  deployment_id text NOT NULL REFERENCES deployments (id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  recorded_at bigint NOT NULL,
  status text NOT NULL,
  message text NOT NULL,
  code text,
  detail text,
  PRIMARY KEY (deployment_id, seq)
);

-- A volume outlives its environment, so nothing of the model deletes one.
CREATE TABLE volumes (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  app_id text NOT NULL,
  environment_id text NOT NULL,
  target_id text NOT NULL REFERENCES targets (id),
  need text,
  access text NOT NULL,
  size_mib bigint NOT NULL,
  capacity_mib bigint,
  offering text,
  directory text,
  state text NOT NULL,
  generation bigint NOT NULL,
  -- The report that last carried it.
  observed_run text,
  observed_sequence bigint,
  -- Whether a version that served has mounted it.
  used bigint NOT NULL,
  detached_at bigint,
  detached_from text,
  deletes_at bigint,
  -- When its target said, ahead of a restored store, that it holds none of it: never sent there present again,
  -- mounted by nothing, and kept until it is adopted with its environment where another target holds it, its target
  -- runs a deployment not mounting it, its environment is deleted (then bound where its only complete copy is), or
  -- it is deleted.
  unheld_at bigint,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE INDEX volumes_environment ON volumes (environment_id);
CREATE INDEX volumes_project ON volumes (project_id);
CREATE INDEX volumes_target ON volumes (target_id);

CREATE TABLE domains (
  id text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  domain text NOT NULL UNIQUE,
  challenge_value text NOT NULL,
  assign_need text,
  assign_use text,
  verified_at bigint,
  last_check_at bigint,
  last_check_code text,
  next_check_at bigint,
  record_missing_since bigint,
  detached_at bigint,
  expires_at bigint,
  -- 1 where its last check found it a zone's apex, which can hold no CNAME; null until a check could tell.
  apex bigint,
  created_at bigint NOT NULL
);
CREATE INDEX domains_environment ON domains (environment_id);
CREATE INDEX domains_check ON domains (next_check_at);

CREATE TABLE address_assignments (
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  need text NOT NULL,
  host text NOT NULL UNIQUE,
  use_as text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (environment_id, need, host)
);

-- A port of the machine given to a public need where the target has no domain.
CREATE TABLE address_ports (
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  port bigint NOT NULL,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  need text NOT NULL,
  PRIMARY KEY (target_id, port),
  -- One per target: a machine port an environment had where it ran before is forwarded until that target goes.
  UNIQUE (target_id, environment_id, need)
);

CREATE TABLE log_tails (
  id text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  -- The batch expected next, and the piece it is kept as next.
  next_sequence bigint NOT NULL,
  next_piece bigint NOT NULL,
  kept_bytes bigint NOT NULL,
  expires_at bigint NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX log_tails_target ON log_tails (target_id);

-- Output that arrived and was not read yet.
CREATE TABLE log_pieces (
  log_tail_id text NOT NULL REFERENCES log_tails (id) ON DELETE CASCADE,
  piece bigint NOT NULL,
  entries_json text NOT NULL,
  bytes bigint NOT NULL,
  PRIMARY KEY (log_tail_id, piece)
);

CREATE TABLE trusts (
  id text PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL,
  issuer text NOT NULL,
  claims_json text NOT NULL,
  jwks_json text,
  ca text,
  role text NOT NULL,
  project_ids_json text,
  stage_ids_json text,
  created_by_json text NOT NULL,
  created_at bigint NOT NULL,
  last_used_at bigint
);
CREATE INDEX trusts_issuer ON trusts (issuer);

CREATE TABLE tokens (
  id text PRIMARY KEY,
  name text NOT NULL,
  role text NOT NULL,
  project_ids_json text,
  stage_ids_json text,
  secret_hash text NOT NULL UNIQUE,
  principal_json text NOT NULL,
  trust_id text REFERENCES trusts (id) ON DELETE CASCADE,
  created_by_json text NOT NULL,
  created_at bigint NOT NULL,
  last_used_at bigint,
  expires_at bigint
);
CREATE INDEX tokens_trust ON tokens (trust_id);

CREATE TABLE sign_in_codes (
  secret_hash text PRIMARY KEY,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  used_at bigint
);

CREATE TABLE audit_entries (
  id text PRIMARY KEY,
  recorded_at bigint NOT NULL,
  actor_id text NOT NULL,
  actor_json text NOT NULL,
  action text NOT NULL,
  target_type text,
  target_id text,
  project_id text,
  client_address text,
  user_agent text,
  metadata_json text NOT NULL
);
CREATE INDEX audit_entries_recorded ON audit_entries (recorded_at, id);

CREATE TABLE idempotency_keys (
  principal_id text NOT NULL,
  request text NOT NULL,
  idempotency_key text NOT NULL,
  fingerprint text NOT NULL,
  status bigint NOT NULL,
  resource_id text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (principal_id, request, idempotency_key)
);
CREATE INDEX idempotency_keys_created ON idempotency_keys (created_at);

CREATE TABLE telo_releases (
  version text PRIMARY KEY,
  kernels_json text NOT NULL,
  published bigint NOT NULL,
  stored bigint NOT NULL,
  -- Its signed envelope, verified again whenever it is used.
  envelope text
);

-- What the registry and source mirrors hold, each under the name it is asked by.
CREATE TABLE mirror_entries (
  name text PRIMARY KEY,
  digest text,
  media_type text,
  -- What the upstream told it apart by.
  etag text,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  -- Part of a telo release: the last to be evicted.
  release bigint NOT NULL,
  -- A release's version tag whose release the control plane verified: answered without asking its registry.
  verified bigint NOT NULL,
  stored_at bigint NOT NULL,
  last_used_at bigint NOT NULL
);
CREATE INDEX mirror_entries_used ON mirror_entries (last_used_at);

-- An environment's addresses a target answers by handing each request to the edge of the target it runs on now.
CREATE TABLE forwards (
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  -- The move this forward is the cut-over of, until it ends; null after.
  deployment_id text,
  -- 0 while the edge is only asked whether it is reached, 1 once the routes are written.
  routes_written bigint NOT NULL,
  -- The generation its item was last written at, which a report must reach, and when it was written.
  generation bigint NOT NULL,
  written_at bigint NOT NULL,
  -- What the target's agent said of it last.
  reported_generation bigint,
  reported_state text,
  reported_from_json text,
  reported_message text,
  created_at bigint NOT NULL,
  PRIMARY KEY (target_id, environment_id)
);
CREATE INDEX forwards_environment ON forwards (environment_id);

-- One address a forward answers, and what the control plane's own DNS checks found of it.
CREATE TABLE forward_routes (
  target_id text NOT NULL,
  environment_id text NOT NULL,
  -- `host:<host>` or `port:<port>`.
  address text NOT NULL,
  need text NOT NULL,
  use_as text NOT NULL,
  at_json text NOT NULL,
  certificate_json text NOT NULL,
  -- 1 while the name leads to the target, 0 once it leads elsewhere, null before it was checked or where it is
  -- not judged.
  resolves_here bigint,
  checked_at bigint,
  -- Since when it has led elsewhere without a break.
  away_since bigint,
  -- The longest time to live of any answer for it since the forward began, in seconds.
  longest_ttl bigint NOT NULL,
  -- 1 once a check found every address it leads to the destination's.
  seen_there bigint NOT NULL,
  PRIMARY KEY (target_id, environment_id, address),
  FOREIGN KEY (target_id, environment_id) REFERENCES forwards (target_id, environment_id) ON DELETE CASCADE
);

-- A certificate an environment's host is to try again now: what its route's `certificateAttempt` is, only rising.
CREATE TABLE certificate_attempts (
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  host text NOT NULL,
  attempt bigint NOT NULL,
  PRIMARY KEY (environment_id, host)
);

-- A volume's files copied from one target to another through this store, round after round, for the move of its
-- environment. Copying back is the same copy's next round with the targets the other way round.
CREATE TABLE volume_copies (
  id text PRIMARY KEY,
  volume_id text NOT NULL,
  environment_id text NOT NULL,
  -- The move it is copied for; null for an environment running nothing, whose binding moves once it is verified.
  deployment_id text,
  sender_target_id text NOT NULL,
  receiver_target_id text NOT NULL,
  -- The round asked for; a restore moves it far ahead, so no round after it is taken for one before it.
  round bigint NOT NULL,
  -- 1 for the round after which the receiver starts what mounts the volume.
  final_round bigint NOT NULL,
  -- 1 once it copies back to the target the environment moved from.
  back bigint NOT NULL,
  -- 1 once the receiver is sent its side, after the room check.
  receiving bigint NOT NULL,
  -- When the round was asked for, and how long the one before it took to be verified.
  round_asked_at bigint NOT NULL,
  last_round_ms bigint,
  -- When its rounds were short enough, or no shorter, or many enough to cut over; 1 where they were not short.
  converged_at bigint,
  forced bigint NOT NULL,
  -- When the destination held the environment ready for the cut-over, and when the source was told to stop it.
  ready_at bigint,
  stopped_at bigint,
  -- When the receiver last verified a round, and when its progress was last told.
  verified_at bigint,
  progress_at bigint,
  -- How many rounds were asked for, a restore's move of `round` not counted: what `VOLUME_COPY_ROUNDS` is held to.
  rounds_asked bigint NOT NULL,
  -- The round the receiver verified last.
  verified_round bigint,
  sender_used_mib bigint,
  receiver_used_mib bigint,
  -- The highest chunk number stored, ever, and that chunk's digest; a restore moves it far ahead.
  highest_chunk bigint NOT NULL,
  highest_digest text,
  applied_chunk bigint NOT NULL,
  ended_at bigint,
  created_at bigint NOT NULL
);
CREATE INDEX volume_copies_volume ON volume_copies (volume_id);
CREATE INDEX volume_copies_deployment ON volume_copies (deployment_id);

-- A chunk of a copy stored until its receiver asks past it, at most `VOLUME_COPY_WINDOW` of a copy at once.
CREATE TABLE volume_copy_chunks (
  copy_id text NOT NULL REFERENCES volume_copies (id) ON DELETE CASCADE,
  number bigint NOT NULL,
  digest text NOT NULL,
  blob_key text NOT NULL,
  bytes bigint NOT NULL,
  stored_at bigint NOT NULL,
  PRIMARY KEY (copy_id, number)
);
