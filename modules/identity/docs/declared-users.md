# Identity.DeclaredUsers

A user lookup over users written in the manifest. It only answers "who holds this identifier"; checking a password is [`Identity.PasswordVerifier`](./verifier.md)'s job, so the one declared-user list and a [stored one](./store-contract.md) are checked alike.

```yaml
kind: Identity.DeclaredUsers
metadata: { name: staff }
users:
  alice:
    passwordHash: !cel "secrets.aliceHash"
    claims: { team: billing }
  bob:
    passwordHash: !cel "secrets.bobHash"
    subject: user-bob
```

| Field | Meaning |
| --- | --- |
| `users` | The users by identifier, at least one. |
| `users.<id>.passwordHash` | The stored hash, as `Crypto.PasswordHash` writes it; any format it verifies is accepted. |
| `users.<id>.subject` | The caller's stable id; the identifier when omitted. A subject may begin `usr_`: the prefix is a naming convention of stored users, not a reservation. |
| `users.<id>.claims` | Carried on the principal; empty when omitted. |

Roles and scopes are not part of a user. What a caller may do is assigned by `Authz.DeclaredAssignments` and decided by `Authz.RbacPolicy`, so it holds for callers who have no user record here.

## Keys are in normal form

Every presented identifier is normalized with `Auth.normalizeIdentifier` before any lookup, so a key that the function would change could never be matched. Such a key is refused:

- `telo check` reports `IDENTITY_IDENTIFIER_NOT_NORMALIZED` at the key, naming the form to write (`identifier 'Alice' is not in normal form; write 'alice'`);
- a manifest run without the check fails when the resource is created with `ERR_IDENTITY_IDENTIFIER_NOT_NORMALIZED`, naming the form to write.

A key must also be a valid identifier: at least one character that is not white space, no control or format character, at most 256 characters. Anything else is `SCHEMA_VIOLATION`. See the [identifier normal form](https://hub.telo.run/module/oci/ghcr.io/telorun/auth/).

## Declared users are fixed

A declared user is never disabled and its hash is never upgraded: removing the entry revokes it, and a new hash arrives with the next deploy.

## Producing a `passwordHash`

Never write a password in a manifest. Hash it once with `Crypto.PasswordHash` and keep only the hash:

```yaml
kind: Telo.Sequence
metadata: { name: mint }
steps:
  - name: hashed
    invoke: !ref hasher
    inputs: { op: hash, password: !cel "variables.password" }
  - name: print
    invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "steps.hashed.result.hash" }
```

Put the printed hash in the environment and bind it from `secrets:`, so it stays out of the repository and changes with the deployment:

```yaml
secrets:
  aliceHash: { env: ALICE_PASSWORD_HASH, type: string }
```

The entry then reads `passwordHash: !cel "secrets.aliceHash"`. A hash is not the password, but a leaked one can be attacked offline, so treat it as a secret. A `pepper` on the hasher is applied at hashing and at verification alike.
