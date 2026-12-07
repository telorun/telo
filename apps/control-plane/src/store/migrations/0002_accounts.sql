-- Accounts of people, the sign-ins they hold, and what an authorization in progress needs.

-- `kind`: `owner` (the one account a sign-in code signs in as), `password` (made by `users add`) or `federated`
-- (made at a sign-in through the identity provider, its grant its trust's). `email` is lowercase.
CREATE TABLE accounts (
  id text PRIMARY KEY,
  kind text NOT NULL,
  email text,
  role text NOT NULL,
  project_ids_json text,
  stage_ids_json text,
  password_sealed bytea,
  password_salt bytea,
  password_iterations bigint,
  password_set_at bigint,
  issuer text,
  subject text,
  claims_json text,
  failed_sign_ins bigint NOT NULL,
  sign_in_wait_until bigint,
  failed_user_codes bigint NOT NULL,
  user_code_wait_until bigint,
  created_at bigint NOT NULL,
  last_sign_in_at bigint
);
CREATE UNIQUE INDEX accounts_email ON accounts (email);
CREATE UNIQUE INDEX accounts_subject ON accounts (issuer, subject);
CREATE UNIQUE INDEX accounts_owner ON accounts (kind) WHERE kind = 'owner';

CREATE TABLE account_invites (
  secret_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  used_at bigint
);
CREATE INDEX account_invites_account ON account_invites (account_id);

-- A sign-in's refresh token: never rotated, bound to the key its proofs are made with (`jkt`).
CREATE TABLE refresh_grants (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  secret_hash text NOT NULL UNIQUE,
  client_id text NOT NULL,
  jkt text NOT NULL,
  origin text,
  created_at bigint NOT NULL,
  last_used_at bigint NOT NULL,
  expires_at bigint NOT NULL
);
CREATE INDEX refresh_grants_account ON refresh_grants (account_id);
CREATE INDEX refresh_grants_origin ON refresh_grants (origin);

-- `kind`: `authorize` (an authorization code request) or `device` (a device's user code being verified).
CREATE TABLE oauth_requests (
  id text PRIMARY KEY,
  kind text NOT NULL,
  client_id text NOT NULL,
  redirect_uri text,
  state text,
  code_challenge text,
  dpop_jkt text,
  resources_json text NOT NULL,
  user_code text,
  identity_state text UNIQUE,
  identity_nonce text,
  identity_verifier text,
  account_id text REFERENCES accounts (id) ON DELETE CASCADE,
  consent_hash text,
  code_hash text UNIQUE,
  code_expires_at bigint,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL
);
CREATE INDEX oauth_requests_expiry ON oauth_requests (expires_at);

CREATE TABLE device_authorizations (
  device_code_hash text PRIMARY KEY,
  user_code text NOT NULL UNIQUE,
  client_id text NOT NULL,
  resources_json text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  polled_at bigint,
  account_id text REFERENCES accounts (id) ON DELETE CASCADE,
  approved_at bigint,
  denied_at bigint
);
CREATE INDEX device_authorizations_expiry ON device_authorizations (expires_at);

-- The keys access tokens are signed by: the newest signs, it and the one before are published.
CREATE TABLE signing_keys (
  id text PRIMARY KEY,
  public_jwk text NOT NULL,
  sealed_private_key bytea NOT NULL,
  created_at bigint NOT NULL
);

-- The page origins besides the control plane's own that may sign in.
CREATE TABLE origins (
  origin text PRIMARY KEY,
  created_at bigint NOT NULL
);
