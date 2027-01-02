# The account and user APIs

Both are mounts for an `Http.Server`. Paths below are beneath the mount's path.

## `AccountsUi.AccountApi`

| Field | | |
|---|---|---|
| `realm` | required | the `Accounts.Realm` |
| `cookie` | required | the `HttpDispatch.Cookie` holding the session token |
| `budget` | optional | a `RateLimit.Budget` of attempts per client address ([below](#the-budget-per-address)) |
| `returnTo` | `/` | the path the browser goes to after signing in or out |

Mount it with `authentication: { anonymous: allow }`. Public routes check no session, so an expired cookie never blocks signing in again; session routes check it themselves.

| Route | Access | Does | Needs |
|---|---|---|---|
| `GET /session` | a session when there is one | `{ user, permissions }`; a dead cookie is nobody, and is cleared | |
| `GET /continue` | public | redirects to `returnTo` | |
| `POST /sign-in` `{ identifier, password, persistent? }` | public | 204 with the cookie | |
| `POST /sign-out` | session | 204, clearing the cookie, also for a dead one | |
| `POST /sign-up` `{ email }` | public | mails a link, 204 | `signUp`, `email` |
| `POST /sign-up` `{ username, password }` | public | 204 with the cookie | `signUp`, no `email` |
| `POST /sign-up/complete` `{ token, password, name? }` | public | 204 with the cookie | `signUp`, `email` |
| `POST /invitation/accept` `{ token, password, name? }` | public | 204 with the cookie | `email.invitations`, `administration` |
| `POST /password/reset-request` `{ email }` | public | 204, alike for every address | `email` |
| `POST /password/reset` `{ token, password }` | public | 204 | `email` |
| `POST /email/confirm` `{ token }` | public | 204 | `email` |
| `GET /password/policy` | public | `{ minLength, requiredCharacters }`, what a new password must be; outside the budget per address | |
| `GET /setup` | public | `{ open }` | `administration.setup.firstRun` |
| `POST /setup` `{ identifier, password, name?, token }`, `token` exactly where the realm has `setup.firstRun.token` | public | 204 | `administration.setup.firstRun` |
| `GET /profile`, `PATCH /profile` `{ name }` | session | the person's own user | |
| `POST /email/change` `{ email, currentPassword }` | session | mails a link to the new address, 204; a wrong current password is 400 `mismatch`, too many of them 429 | `email` |
| `POST /password/change` `{ currentPassword, newPassword }` | session | 204, ending the other sessions | |
| `GET /sessions` | session | `{ sessions: [{ id, createdAt, lastSeenAt, userAgent, address, current }] }` | |
| `DELETE /sessions/{id}`, `POST /sessions/end-others` | session | 204 | |

A route whose needs the realm lacks is not there (404).

## `AccountsUi.UserAdminApi`

Takes `realm`, which needs `administration`. Its policy declares `users.read` and `users.manage`; a policy lacking one is `VALUE_UNKNOWN`. A caller nobody authenticated is refused on every route but `GET /-/effective-permissions`, which answers them an empty list, so mount it behind a session verifier.

| Route | Permission | Does |
|---|---|---|
| `GET /?search=&disabled=&sort=&limit=&cursor=` | `users.read` | `{ rows, total, next }`; `sort` is `identifier`, `name` or `createdAt`, `-` before it for descending |
| `GET /{subject}` | `users.read` | one user |
| `GET /-/effective-permissions` | any caller | `{ permissions }`: every permission the caller holds under the policy, in name order; `[]` for somebody nobody authenticated |
| `POST /` `{ identifier, password, name? }` | `users.manage` | creates a user, 201 |
| `PATCH /{subject}` `{ identifier?, name?, disabled? }` | `users.manage` | the user; only `name` may be null |
| `DELETE /{subject}` | `users.manage` | 204 |
| `PUT /{subject}/password` `{ password }` | `users.manage` | 204, signing the person out everywhere |
| `DELETE /{subject}/sessions` | `users.manage` | 204 |
| `GET /-/password-policy` | `users.manage` | `{ minLength, requiredCharacters }`, what a new password must be |

A user is answered as `Identity.User` with `disabled`.

### Invitations

These routes are there when the realm has `email.invitations`. Somebody invited is not a user: they are in no answer of the routes above until they accept.

| Route | Permission | Does |
|---|---|---|
| `GET /invitations?search=&expired=&sort=&limit=&cursor=` | `users.read` | `{ rows, total, next }`; `sort` is `email`, `name` or `sentAt`, `-` before it for descending, and newest first when omitted |
| `POST /invitations` `{ email, name? }` | `users.manage` | invites by mail, 201 with the invitation; for an address already invited, mails a new link and ends the earlier one |
| `DELETE /invitations/{id}` | `users.manage` | 204; the link stops working |

An invitation is answered as `Accounts.Invitation`: `{ id, email, name, invitedBy, createdAt, sentAt, expiresAt, expired }`.

## Refusals

A refused request is a 400 problem with the reason in `data.reason` and its text in `detail`; `throttled` is 429.

```json
{ "type": "about:blank", "title": "Bad Request", "status": 400, "detail": "The name or the password is not right.", "data": { "reason": "invalidCredentials" } }
```

Invalid input is the server's 400 validation problem with each finding beneath `/body`, so a form marks the field; a password that breaks the realm's [password policy](https://hub.telo.run/module/oci/ghcr.io/telorun/accounts/) is `/body/password` or `/body/newPassword`, one issue for each broken rule, and the mailed link it came with still works. Where kinds of character are missing, `detail` names each in the caller's language.

The operations' error codes answer with their `code`, `data` and a text:

| Status | Codes |
|---|---|
| 400 | `ERR_INPUT_INVALID`, `ERR_PASSWORD_TOO_LONG`, `ERR_IDENTITY_CURSOR_INVALID` |
| 403 | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` (`data.permissions`), `ERR_ACCOUNTS_SELF_LOCKOUT` |
| 404 | `ERR_IDENTITY_USER_NOT_FOUND`, `ERR_ACCOUNTS_INVITATION_NOT_FOUND` (the invitation was accepted, revoked or removed) |
| 409 | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| 500 | a store that broke its contract, `ERR_CRYPTO_UNSUPPORTED_HASH` |
| 503 | `ERR_MAIL_REJECTED`, `ERR_MAIL_NOT_SENT`, `ERR_MAIL_UNAVAILABLE` (the invitation is kept and listed, but its mail may not have been sent), and a store that cannot be reached or writes that kept colliding |

## The budget per address

`budget` bounds four routes per client address, sharing one count. A unit is taken before the operation runs and comes back on any error:

| Route | The unit also comes back |
|---|---|
| `POST /sign-in` | when a session starts |
| `POST /setup` | when the administrator is created |
| `POST /sign-up`, `POST /password/reset-request` | never |

A spent budget is 429 with `data.reason: throttled` and `Retry-After`. Nothing else spends it, so people signing in from one office spend nothing. Omitted, nothing is bounded per address; the realm's `passwords.budget` still bounds each identifier.

The address is `request.ip`. Behind a proxy set `Http.Server.trustProxy` to the number of proxies in front, or every visitor is the proxy, sharing one budget. Several replicas share a store such as Redis, or each allows the whole budget.
