# AuthBasic

HTTP Basic authentication for an API: the user identifier and password a request carries are handed to a password checker, and the answer is the authenticated caller or a refusal that challenges the client to send credentials again.

## Kinds

| Kind | What it is |
| --- | --- |
| `AuthBasic.Verifier` | Extends `Auth.Verifier`. Takes `passwords` (any `Auth.PasswordVerifier`) and `realm`, and reads `basic` presentations only. See [verifier](./docs/verifier.md). |

The `auth` contract's shapes the verifier names (`AuthBasic.Presentation`, `AuthBasic.VerifierOutput`, …) are re-exported, so typing against them needs no import of `auth`.

The module checks no password itself. Pair it with an `Identity.PasswordVerifier` for users written in the manifest, wrap that in `Protection.PasswordThrottle` to bound guessing, or supply any other `Auth.PasswordVerifier`.

```yaml
imports:
  AuthBasic: oci://ghcr.io/telorun/auth-basic@<version>
  Identity: oci://ghcr.io/telorun/identity@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
---
kind: AuthBasic.Verifier
metadata: { name: basic }
realm: Orders
passwords:
  kind: Identity.PasswordVerifier
  hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
  lookups:
    - kind: Identity.DeclaredUsers
      users:
        alice: { passwordHash: !cel "secrets.aliceHash" }
```

Mount it with `authentication: { verifiers: [{ verifier: !ref basic, from: { kind: Http.FromBasic } }] }`. The handler reads `request.principal`.

Docs: [verifier](./docs/verifier.md)
