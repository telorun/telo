# Refusals, codes and the log

An expected refusal is an answer with a `reason`. Invalid input and an outage are codes. Every code an operation raises is declared, so `telo check` tells whether a router's `catches:` cover them.

## Invalid input

`ERR_INPUT_INVALID` with `data.issues`, judged before anything is read, counted, written or redeemed. The one exception is the [password policy](./passwords-and-addresses.md#the-password-policy) for [the first administrator](./first-administrator.md), judged only while nobody holds the role.

| Input | Issue |
| --- | --- |
| a new password under `minLength` | `/password` or `/newPassword`, `minLength`, `{ limit }` |
| a new password lacking a required kind of character | `/password` or `/newPassword`, `pattern`, `{ pattern }`; one issue for each kind |
| an `email`, or an `identifier` holding `@`, that is no address | `/email` or `/identifier`, `format` |
| an `identifier` without `@` that is blank, over 256 characters or with a control character | `/identifier`, `pattern` or `maxLength` |
| no `token` in `CreateFirstAdministrator` where the realm has `setup.firstRun.token` | `/token`, `required` |
| a `token` in `CreateFirstAdministrator` where the realm asks for none | `/token`, `invalid` |
| a `username` holding `@`, blank, over 256 characters or with a control character | `/username`, `pattern` or `maxLength` |
| `persistent: true` over sessions declaring none | `/persistent`, `invalid` |

A new password's issues come the length first, then the missing kinds in this order:

| Kind of character | `params.pattern` |
| --- | --- |
| `letter` | `\p{L}` |
| `uppercase` | `\p{Lu}` |
| `lowercase` | `\p{Ll}` |
| `digit` | `\p{Nd}` |
| `symbol` | `[^\p{L}\p{M}\p{Nd}]` |

A pointer names the operation's input, not the member of a request that a route's `inputs:` read it from.

## Codes

| Code | When |
| --- | --- |
| `ERR_ACCOUNTS_PERMISSION_NOT_HELD` | The person acted on holds a permission the actor lacks; `data.permissions` lists them. |
| `ERR_ACCOUNTS_SELF_LOCKOUT` | An actor disabling or deleting themselves. |
| `ERR_IDENTITY_IDENTIFIER_EXISTS`, `ERR_IDENTITY_USER_NOT_FOUND` | An administrator named or invited a taken identifier, or named a user who is not there. |
| `ERR_ACCOUNTS_INVITATION_NOT_FOUND` | Revoking an invitation that was accepted, revoked or removed. |
| `ERR_IDENTITY_CURSOR_INVALID` | A `cursor` of `ListInvitations` that belongs to another listing. |
| `ERR_MAIL_REJECTED`, `ERR_MAIL_NOT_SENT`, `ERR_MAIL_UNAVAILABLE` | An invitation's mail failed. The invitation is kept, to be sent again. |
| `ERR_AUTHZ_LOOKUP_UNAVAILABLE`, `ERR_AUTHZ_STORE_UNAVAILABLE`, `ERR_AUTHZ_STORE_INCONSISTENT` | A role or assignment could not be read or written. |
| `ERR_PASSWORD_TOO_LONG` | A new password longer than the hasher takes: over 72 bytes with bcrypt and no pepper. |
| `ERR_IDENTITY_STORE_UNAVAILABLE` | The users or invitations could not be read or written. |
| `ERR_SESSION_STORE_UNAVAILABLE`, `ERR_SESSION_CONTENDED` | The sessions could not be reached, or kept changing. |
| `ERR_ONE_TIME_STORE_UNAVAILABLE`, `ERR_ONE_TIME_CONTENDED` | The realm's `store` could not be reached, or kept changing; another call held the setup, from `CreateFirstAdministrator`, or the address's invitation for a minute. |
| `ERR_IDENTITY_STORE_INCONSISTENT`, `ERR_SESSION_STORE_INCONSISTENT` | A store answered what its contract rules out. Repeating does not help. |
| `ERR_CRYPTO_UNSUPPORTED_HASH` | A stored hash is in an encoding the hasher does not know. |

## Diagnostics

`telo check` reports each as `RESOURCE_RULE_VIOLATED` naming the rule. A library handed the realm, the policy or the store cannot be judged there, and is refused when the application starts:

| Rule | At start | When |
| --- | --- | --- |
| `ACCOUNTS_CAPABILITY_MISSING` | `ERR_ACCOUNTS_CAPABILITY_MISSING` | An operation over a realm without the part it needs. |
| `ACCOUNTS_SETUP_ROLE_UNKNOWN` | `ERR_ACCOUNTS_SETUP_ROLE_UNKNOWN` | `administration.setup.role` is no role the manifest declares. |
| `ACCOUNTS_SETUP_STORE_MISSING` | `ERR_ACCOUNTS_SETUP_STORE_MISSING` | The policy lists no assignment store to write the first assignment to. |
| `ONE_TIME_NAME_DUPLICATE` | `ERR_ONE_TIME_NAME_DUPLICATE` | Two realms with `email` claim one `name` on one `store`. |
| `ACCOUNTS_REALM_NAME_DUPLICATE` | `ERR_ACCOUNTS_REALM_NAME_DUPLICATE` | Two realms with `email.invitations` claim one `name` on one invitation store. |

## The log

Every change of an account, and every invitation sent, revoked or accepted, writes one `accounts.change` record at `info`, never with an address, a password or a token. An acceptance is recorded as soon as the user is made, so the record stands where removing the invitation then fails. Finishing that call, like removing any invitation left beside a user, writes none:

| Attribute | Value |
| --- | --- |
| `accounts.realm` | The realm's `name`. |
| `accounts.operation` | The operation: `signUp`, `completeSignUp`, `acceptInvitation`, `resetPassword`, `changePassword`, `confirmEmail`, `sendInvitation`, `revokeInvitation`, `createUser`, `updateUser`, `setUserPassword`, `deleteUser`, `endUserSessions` or `createFirstAdministrator`. |
| `accounts.subject` | The person changed; absent for `sendInvitation` and `revokeInvitation`, when there is no user yet. |
| `accounts.invitation` | The invitation's id, for those two and `acceptInvitation`. |
| `accounts.actor.issuer`, `accounts.actor.subject` | Who acted: an administrator's `by`, else the person themself with a null issuer. |

Signing in and asking for a mail change nothing and write none, and neither does an administrator's call that found nothing to change.

`accounts.setup.identifier_taken`, at `warn` with `accounts.realm`, says the first administrator was not made because the identifier has another user. A `warn` naming the realm and `error.type` says an invitation was not removed after its address got an account.
