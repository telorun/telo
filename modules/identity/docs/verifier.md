# Identity.PasswordVerifier

An `Auth.PasswordVerifier`: `{ identifier, password }` in, `{ principal }` or `{ refused: true, reason }` out. `AuthBasic.Verifier` and `Protection.PasswordThrottle` name it as their `passwords`.

```yaml
kind: Identity.PasswordVerifier
metadata: { name: passwords }
hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
lookups:
  - !ref staff        # Identity.DeclaredUsers, listed first
  - !ref users        # a store from an engine module
```

`lookups` is an ordered list of `Identity.UserLookup` (at least one) and `hasher` the `Crypto.PasswordHash` that verifies each password.

## Lookups are asked in order

The presented identifier is normalized, then the lookups are asked **one at a time, in order, stopping at the first that knows it**. That lookup decides; a lookup after it is never asked. So:

- a sign-up can never make a declared user's login fail: if `admin` is declared and a stored `admin` is created, the declared password signs in and the stored one is a `mismatch`;
- a declared administrator signs in while the store is down or hanging, because the store is never asked.

List declared users first. A lookup that was asked and could not be read fails the login with `ERR_IDENTITY_LOOKUP_UNAVAILABLE` (the lookup's failure as `cause`, which a transport answers as a failure, not a 401). A cancellation and a durable suspension pass through unchanged, and a lookup receives the login's invocation context, so the deadline and cancellation of the login reach the read.

## What it answers

| Situation | Answer |
| --- | --- |
| No lookup knows the identifier, or the identifier is not valid | `unknown` |
| The user has no password hash, or the password is wrong | `mismatch` |
| The password matched and the user is disabled | `disabled` |
| The password matched | `{ principal }` |

`disabled` is answered only once the password matched, so it never confirms to someone without the password that an account exists. The refusal differs from the others only in `reason`, which a transport keeps from the client.

The principal has `subject` and `claims` from the record, `issuer` null, `kind: user`, empty `scopes`, `roles` and `permissions`, `amr: [pwd]`, `authenticatedAt` now and `via` the verifier's name. What the caller may do comes from a policy, never from the user record.

## No user enumeration, and what timing still shows

Every attempt costs exactly one hasher verification: for an unknown identifier, an invalid one and a user with no hash it is run against a dummy hash the verifier makes once when it is created, with the hasher's own algorithm and parameters, so the work done is that of a wrong password.

Two limits are stated rather than hidden:

- **After a hasher change.** The statement holds for hashes made at the hasher's configured parameters. After you raise the cost, a wrong password for a user not yet re-hashed costs the old parameters until that user's next successful login upgrades the hash. Until then an attacker timing wrong passwords can tell an old-cost user from a new-cost one.
- **Which lookup holds the user.** A declared login is faster than a stored one by the stored lookup's read, so response time tells declared from stored users.

## Upgrading weak hashes

When `Crypto.PasswordHash` reports that the matched hash is weaker than the configured one and the user came from a store, the verifier replaces the hash with one conditional write on the old hash. A concurrent `SetPassword` wins: the write finds the hash changed and does nothing. A disabled user is upgraded too. The write is awaited inside the login's dispatch. A failed write never fails the login: the old hash stays and the next login tries again. It is one `warn` record with `event_name` `identity.password_rehash.failed`, its `error` the write's failure and its attributes the user's `subject` alone — never the identifier, the password or any hash. Being written inside the dispatch, it carries the login's trace and span ids. A declared user is never upgraded.
