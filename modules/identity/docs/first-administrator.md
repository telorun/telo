# The first administrator

An application with an `Accounts.Realm` uses [`Accounts.CreateFirstAdministrator`](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/), which creates a stored user and grants them the role, once. What follows is for an application wired from `identity` alone.

Here there is no bootstrap write. The first administrator is a **declared user listed first** in the verifier's `lookups`, before the store, with its hash read from `secrets:`:

```yaml
secrets:
  adminHash: { env: APP_ADMIN_HASH, type: string }
---
kind: Identity.PasswordVerifier
metadata: { name: passwords }
hasher: !ref hasher
lookups:
  - kind: Identity.DeclaredUsers
    users:
      admin: { passwordHash: !cel "secrets.adminHash" }
  - !ref users
```

Give `admin` its permissions with `Authz.DeclaredAssignments`. Because declared users are asked first, the administrator signs in while the store is down, and no stored `admin` can ever shadow it. Rotating the secret takes effect at the next deploy, and removing the entry revokes the administrator.

## Hashing the password once

Hash it with the same hasher the verifier uses and keep only the hash:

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

Put the printed hash in `APP_ADMIN_HASH`. The password itself is never written in a manifest.
