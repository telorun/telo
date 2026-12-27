# Declared tokens

`AuthBearer.DeclaredTokens` accepts a fixed set of bearer tokens written in the manifest, each entry naming the caller it belongs to. It suits an API with a few known callers and no authorization server. A caller is withdrawn by removing its entry; nothing expires, is stored or is recorded as used.

```yaml
kind: Telo.Application
metadata: { name: Assistant }
imports:
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
secrets:
  aliceToken: { env: ALICE_TOKEN, type: string, minLength: 16 }
  reportsToken: { env: REPORTS_TOKEN, type: string, minLength: 16 }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
---
kind: AuthBearer.DeclaredTokens
metadata: { name: tokens }
tokens:
  - { token: !cel "secrets.aliceToken", subject: alice, scopes: [orders:read, orders:write] }
  - { token: !cel "secrets.reportsToken", subject: reports, scopes: [orders:read] }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /
    mount: !ref api
    authentication:
      verifiers:
        - verifier: !ref tokens
          from: { kind: Http.FromAuthorization, schemes: [Bearer] }
```

| Key | Meaning |
| --- | --- |
| `token` | What the caller sends, at least 16 characters. Generate it (`openssl rand -hex 32`) and read it from `secrets:`; a literal in a committed file is readable by everyone who can read the file. |
| `subject` | The caller's `subject`, declared once. |
| `scopes` | The scopes the token grants; none when omitted. |

## The caller

The principal has the entry's `subject` and `scopes`, `kind: user`, a null `issuer` and the verifier's name as `via`; every other member is empty or null. Two verifiers of one application that both have no issuer share one namespace of subjects, so give their callers different subjects.

## Answers

Only `token` presentations are accepted: a credential source presenting anything else, such as `Http.FromBasic`, is `CONTRACT_INPUTS_MISMATCH` at `telo check`. An unknown token is refused with the reason `unknown` and a `Bearer` challenge carrying `error="invalid_token"`.

A presented token is compared with every entry by SHA-256 digest in constant time. The verifier keeps digests only, and its reading publishes its `challenges`: never a token, and no `issuer`.

## Checks

| Rule | Refused when |
| --- | --- |
| `AUTH_BEARER_TOKEN_DUPLICATE` | Two entries declare one `token`. |
| `AUTH_BEARER_SUBJECT_DUPLICATE` | Two entries declare one `subject`. |

`telo check` reports both at the entry (as `RESOURCE_RULE_VIOLATED` carrying the rule) when the values are literals. A value that is an expression is known only at start, so `telo check` notes that the rule did not run (`RESOURCE_RULE_SKIPPED`), and there the same repeats are `ERR_AUTH_BEARER_TOKEN_DUPLICATE` and `ERR_AUTH_BEARER_SUBJECT_DUPLICATE`; the refusal names the entries, never the token. A token under 16 characters is `SCHEMA_VIOLATION` at `telo check` when it is a literal, and refused at start otherwise. Declare `minLength: 16` on the secret as well, so a short one is refused by the name of its environment variable.

For keys issued and revoked while the application runs, or kept in the manifest as digests, use the `api-key` module; for tokens from an authorization server, use [`AuthBearer.Jwt`](./jwt.md) or [`AuthBearer.Introspection`](./introspection.md).
