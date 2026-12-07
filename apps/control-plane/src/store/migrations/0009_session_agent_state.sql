-- What is observed of a session's agent, an optional member that never fails its session. `agent_state` is what its
-- front said last since it was started fresh: `starting`, `running`, `available`, `unanswered`, `exited` or
-- `start_failed` (`agent_front_reason` why); `agent_starts` counts its process's starts since then, and
-- `agent_ended_json` its process's last ending (`{ code }` or `{ signal }`). `agent_code` and `agent_reason` are why its
-- agent does not give it to the front, null while it does. `agent_runtime_reason` is why its telo could not be had,
-- asked again at `agent_runtime_retry_at`, after a pause of `agent_runtime_pause` milliseconds.
ALTER TABLE sessions ADD COLUMN agent_state text NOT NULL DEFAULT 'starting';
ALTER TABLE sessions ADD COLUMN agent_front_reason text;
ALTER TABLE sessions ADD COLUMN agent_starts bigint NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN agent_ended_json text;
ALTER TABLE sessions ADD COLUMN agent_code text;
ALTER TABLE sessions ADD COLUMN agent_reason text;
ALTER TABLE sessions ADD COLUMN agent_runtime_reason text;
ALTER TABLE sessions ADD COLUMN agent_runtime_retry_at bigint;
ALTER TABLE sessions ADD COLUMN agent_runtime_pause bigint NOT NULL DEFAULT 0;
