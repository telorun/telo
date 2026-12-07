-- The intermediate each target's edge issues from for its base domains: the request of a key that never leaves
-- the machine, and the certificate the installation's authority last signed for it, null while it signs none.
CREATE TABLE edge_intermediates (
  target_id text PRIMARY KEY REFERENCES targets (id) ON DELETE CASCADE,
  request text NOT NULL,
  -- SHA-256 of the request's public key, lowercase hex: a request of the same key changes nothing.
  public_key_sha256 text NOT NULL,
  certificate text,
  -- SHA-256 of the authority that signed it (DER), and the base domains it is constrained to, as JSON.
  issuer_sha256 text,
  domains_json text,
  -- The control plane's own hosts it is constrained to never sign for, as JSON: a change of them signs it again.
  excluded_json text,
  not_after bigint,
  requested_at bigint NOT NULL
);
