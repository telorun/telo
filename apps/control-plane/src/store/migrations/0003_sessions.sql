-- Editor sessions: the directory of the session model. A session is an account's workspace placed on one target
-- for life; its id is a label (`labels`), so no session, share or environment host is ever another's.

-- How many sessions a target takes at once; 0 takes none.
ALTER TABLE targets ADD COLUMN sessions_max bigint NOT NULL DEFAULT 0;

-- `status`: `starting`, `running`, `suspended`, `failed` or `stopped` (deleted: kept until its agent removed it).
-- `workload_created_at` is when its workload was last made, what its front's lifetime counts from. The session
-- agent's token is minted per workload and sealed under `keys.system`; what its agent is sent of it (its secrets
-- and token, sealed to that agent) is kept as it was sealed, with the telo it runs on. `front_*` is the front its agent reported
-- last, `front_seq` the last of its events taken, `agent_running` whether that front says the session agent runs. `event_seq` is the last event written to `session_events`.
CREATE TABLE sessions (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  workspace text NOT NULL,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  base_domain text NOT NULL,
  status text NOT NULL,
  status_message text,
  agent_name text,
  agent_token_sealed bytea,
  agent_sealed_json text,
  agent_runtime_json text,
  config_json text NOT NULL,
  workload_created_at bigint NOT NULL,
  front_json text,
  front_instance text,
  front_seq bigint NOT NULL,
  agent_running bigint NOT NULL DEFAULT 0,
  routes_json text NOT NULL,
  event_seq bigint NOT NULL,
  created_at bigint NOT NULL,
  last_active_at bigint NOT NULL,
  suspended_at bigint,
  ended_at bigint
);
CREATE UNIQUE INDEX sessions_owner_workspace ON sessions (owner_id, workspace) WHERE status <> 'stopped';
CREATE INDEX sessions_target ON sessions (target_id, status);
CREATE INDEX sessions_owner ON sessions (owner_id, status);

-- One row per application of a session, in order. Its run is desired state keyed by `run_id`: `run_wanted`
-- `running` or `stopped`, its environment kept only as it was sealed to the target's agent. `slot` is what its front
-- said last (`pending` until it said `ready`), `run_state` whether its run is live (`running`) or `ended`;
-- `lost_reason` is why a live run went away with its workload, told when the app is next `ready`.
CREATE TABLE session_apps (
  session_id text NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  name text NOT NULL,
  position bigint NOT NULL,
  spec_json text NOT NULL,
  runtime_json text,
  reloads bigint NOT NULL,
  slot text NOT NULL,
  run_id text,
  run_wanted text,
  run_io text,
  run_cols bigint,
  run_rows bigint,
  run_env_json text,
  run_state text,
  run_generation bigint NOT NULL,
  lost_reason text,
  announced_json text,
  open_generation bigint,
  open_seen_json text NOT NULL,
  PRIMARY KEY (session_id, name)
);

-- What a session's event stream replays, its last `SESSION_EVENTS_KEPT`.
CREATE TABLE session_events (
  session_id text NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  event_json text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (session_id, seq)
);

-- Open requests held behind routing announced before them, judged once it settled or `ROUTING_WAIT_SECONDS`
-- passed.
CREATE TABLE session_opens (
  session_id text NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  app text NOT NULL,
  generation bigint NOT NULL,
  url text NOT NULL,
  held_at bigint NOT NULL,
  PRIMARY KEY (session_id, seq)
);
