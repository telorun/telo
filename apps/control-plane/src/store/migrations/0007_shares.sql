-- Shares (`telo run --share`): an account's stable public addresses for runs on its own machine, served by the
-- share relays of one target, and the hints another process's writes leave for this one's waiters.

-- A replica of the share relay (`telo-control-plane relay`): where its target's router leads a share's hosts (an IP
-- literal and a port), and a lease it renews with its shares' leases.
CREATE TABLE share_relays (
  id text PRIMARY KEY,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  address text NOT NULL,
  lease_expires_at bigint NOT NULL,
  created_at bigint NOT NULL
);
CREATE UNIQUE INDEX share_relays_address ON share_relays (address);
CREATE INDEX share_relays_target ON share_relays (target_id, lease_expires_at);

-- A share: its id is a label (`labels`), its target the one whose relays serve it, fixed at its creation, and its
-- hosts are under that target's default base domain as it was then. `epoch` is the fence of a run, moved by every
-- first connect; `connected_at` the last connect and `lease_expires_at` the end of the connection's lease, which
-- the relay holding its tunnel renews. `relay_id` is the relay its hosts lead to. `ports_json` the ports its last
-- run shares, `routes_json` how its target's router said each host stands.
CREATE TABLE shares (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name text NOT NULL,
  application text NOT NULL,
  target_id text NOT NULL REFERENCES targets (id) ON DELETE CASCADE,
  base_domain text NOT NULL,
  epoch bigint NOT NULL,
  connected_at bigint,
  lease_expires_at bigint,
  relay_id text,
  ports_json text NOT NULL,
  routes_json text NOT NULL,
  created_at bigint NOT NULL
);
CREATE UNIQUE INDEX shares_owner_name ON shares (owner_id, name);
CREATE INDEX shares_relay ON shares (relay_id, lease_expires_at);
CREATE INDEX shares_target ON shares (target_id);

-- SQLite alone: each topic a committed write hints, for the processes sharing the file. A process reads those
-- another one wrote once the database changed, and hints its own waiters.
CREATE TABLE store_hints (
  seq bigint PRIMARY KEY,
  writer text NOT NULL,
  topic text NOT NULL,
  at bigint NOT NULL
);
CREATE INDEX store_hints_at ON store_hints (at)
