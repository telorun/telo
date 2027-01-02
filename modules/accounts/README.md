# Accounts

User accounts with password sign-in, as operations a route or a step calls: signing in and up, confirming an address, accepting an invitation, resetting and changing a password, changing an address; and what an administrator does: inviting people, creating, changing and deleting users, and making the first administrator. One `Accounts.Realm` names where users, sessions, invitations and mailed links are kept and how passwords are checked; every operation names its realm.

Written once here, so an application does not write it again:

- **Guessing is bounded.** Failed attempts are counted per identifier; once the budget is spent, attempts answer `throttled`.
- **Nobody learns who has an account.** Asking for a reset or a sign-up by email answers alike for every address, before the mail goes out.
- **A session alone never changes the sign-in address.** A new address needs the current password, and the previous one is told.
- **Losing access is immediate.** A reset ends every session, a change the other ones, and a sign-in racing a disabled account is undone.
- **Nobody escalates.** An administrator cannot change the account of somebody holding a permission they lack, or disable or delete their own.
- **Inviting creates no user.** Whoever is invited is listed among the invitations alone until they accept, with the address proved.
- **A mailed link works once, and only for the account it was sent for.** Opening it consumes nothing, so a mail scanner cannot use it up. Renaming or disabling the account voids it.

## Kinds

| Kind | What it is |
| --- | --- |
| `Accounts.Realm` | One set of accounts: `name`, `users`, `sessions`, `store`, `passwords`, and the optional `email`, `signUp` and `administration`. See [the realm](./docs/realm.md). |
| `Accounts.SignIn` | Identifier and password in, a session out. See [signing in](./docs/signing-in.md). |
| `Accounts.SignUp` | An account under a username. Needs `signUp`. See [signing up](./docs/signing-up.md). |
| `Accounts.RequestSignUp`, `Accounts.CompleteSignUp` | An account under an address confirmed by mail. Need `signUp` and `email`. |
| `Accounts.AcceptInvitation` | An invited person becomes a user. Needs `email.invitations` and `administration`. |
| `Accounts.RequestPasswordReset`, `Accounts.ResetPassword` | A forgotten password. Need `email`. See [passwords and addresses](./docs/passwords-and-addresses.md). |
| `Accounts.ChangePassword` | A signed-in person changes theirs. |
| `Accounts.GetPasswordPolicy` | What a new password must be, for a form to say before somebody types. See [the password policy](./docs/passwords-and-addresses.md#the-password-policy). |
| `Accounts.RequestEmailChange`, `Accounts.ConfirmEmail` | Another address to sign in with, given the current password. Need `email`. |
| `Accounts.SendInvitation`, `Accounts.ListInvitations`, `Accounts.RevokeInvitation` | An administrator invites people by mail, sees who has not accepted yet and takes an invitation back. Need `administration` and `email.invitations`. See [invitations](./docs/administration.md#invitations). |
| `Accounts.Invitation` | The shape of a pending invitation. |
| `Accounts.CreateUser` | An administrator creates a user with a password. Needs `administration`. See [administering accounts](./docs/administration.md). |
| `Accounts.UpdateUser`, `Accounts.SetUserPassword`, `Accounts.DeleteUser`, `Accounts.EndUserSessions` | Renames, disables, resets, deletes or signs out a user. Need `administration`. |
| `Accounts.CreateFirstAdministrator` | The first holder of the administrator role. Needs `administration.setup`. See [the first administrator](./docs/first-administrator.md). |
| `Accounts.GetSetupStatus` | Whether the administrator role is still unheld, for a page deciding to show its first-run screen. Needs `administration.setup`. See [the first administrator](./docs/first-administrator.md#whether-setup-is-open). |
| `Accounts.Translations` | The wording of the built-in mails, in English and [14 languages](./docs/mails.md#languages). |
| `Accounts.MailRequest` | The shape a [mail composer](./docs/mails.md#a-composer-of-your-own) of your own takes. |

An operation over a realm without the part it needs is refused by `telo check`, as [`ACCOUNTS_CAPABILITY_MISSING`](./docs/refusals.md#diagnostics).

## Example

Sign-in and a forgotten password behind two routes:

```yaml
kind: Telo.Application
metadata: { name: Desk, version: 1.0.0 }
imports:
  Accounts: oci://ghcr.io/telorun/accounts@<version>
  CacheMemory: oci://ghcr.io/telorun/cache-memory@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  Identity: oci://ghcr.io/telorun/identity@<version>
  KvStoreMemory: oci://ghcr.io/telorun/kv-store-memory@<version>
  Mail: oci://ghcr.io/telorun/mail@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  Session: oci://ghcr.io/telorun/session@<version>
variables:
  smtpHost: { env: SMTP_HOST, type: string, default: localhost }
ports:
  http: { env: PORT, default: 8080, protocol: http }
needs: { site: { kind: Telo.PublicUrl, parameters: { port: http, primary: true } } }
targets: [!ref server]
---
kind: Identity.MemoryUserStore
metadata: { name: users }
---
kind: KvStoreMemory.Store
metadata: { name: records }
---
kind: Session.Sessions
metadata: { name: sessions }
store: !ref records
name: web
idleTimeout: 30m
absoluteLifetime: 12h
---
kind: Accounts.Realm
metadata: { name: realm }
name: desk
users: !ref users
sessions: !ref sessions
store: !ref records
passwords:
  hasher: { kind: Crypto.PasswordHash }
  budget: { kind: RateLimit.Budget, store: { kind: CacheMemory.Store }, limit: 10, window: 15m }
email:
  transport: { kind: Mail.Smtp, host: !cel "variables.smtpHost", port: 587, from: desk@acme.example }
  linkBaseUrl: !cel "trimSuffix(string(needs.site.url), '/') + '/sign-in'"
---
kind: Http.Api
metadata: { name: accountRoutes }
catches:
  - when: !cel "error.code == 'ERR_INPUT_INVALID'"
    status: 400
    content: { application/problem+json: {} }
  - status: 503
    content: { application/problem+json: {} }
routes:
  - request:
      path: /sign-in
      method: POST
      schema:
        body: { type: object, required: [name, password], properties: { name: { type: string }, password: { type: string } } }
    handler: { kind: Accounts.SignIn, realm: !ref realm }
    inputs: { identifier: !cel "request.body.name", password: !cel "request.body.password", address: !cel "request.ip" }
    returns:
      - { status: 200, when: !cel "result.signedIn", content: { application/json: { body: { token: !cel "result.token" } } } }
      - { status: 401, content: { application/json: { body: { reason: !cel "result.?reason.orValue('')" } } } }
  - request:
      path: /password/reset-request
      method: POST
      schema: { body: { type: object, required: [email], properties: { email: { type: string } } } }
    handler: { kind: Accounts.RequestPasswordReset, realm: !ref realm }
    inputs: { email: !cel "request.body.email", lang: !cel "request.lang" }
    returns: [{ status: 202 }]
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /api, mount: !ref accountRoutes, authentication: { anonymous: allow } }]
```

The mailed link opens `/sign-in/reset-password/<token>`, a page of the application's own that hands the token and the new password to `Accounts.ResetPassword`. Memory stores lose everybody at a restart; a durable deployment uses [`identity-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-sqlite/) or [`identity-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/identity-postgres/) for `users` and a shared key/value store for the rest.

Docs: [the realm](./docs/realm.md) · [administering accounts](./docs/administration.md) · [the first administrator](./docs/first-administrator.md) · [signing in](./docs/signing-in.md) · [signing up](./docs/signing-up.md) · [passwords and addresses](./docs/passwords-and-addresses.md) · [mails and links](./docs/mails.md) · [refusals, codes and the log](./docs/refusals.md)
