# Administering accounts

What an administrator's route or step calls, each over a realm with `administration`. `by` is an `Authz.Actor`, who is acting: map it from the request's principal, never from a request body. Who may call at all is the route's to decide, with `Authz.Authorize` over the realm's policy.

| Operation | Inputs | Answer | Refusals |
| --- | --- | --- | --- |
| `Accounts.CreateUser` | `identifier`, `password`, `name?`, `by` | the user | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `Accounts.UpdateUser` | `subject`, `identifier?`, `name?`, `disabled?`, `by` | the user | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `Accounts.SetUserPassword` | `subject`, `password`, `by` | the user | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `Accounts.DeleteUser` | `subject`, `by` | `{ deleted }` | `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, `ERR_ACCOUNTS_SELF_LOCKOUT` |
| `Accounts.EndUserSessions` | `subject`, `by` | `{ ended }` | `ERR_ACCOUNTS_PERMISSION_NOT_HELD` |
| `Accounts.SendInvitation` | `email`, `name?`, `lang?`, `by` | the invitation | `ERR_IDENTITY_IDENTIFIER_EXISTS` |
| `Accounts.ListInvitations` | `search?`, `expired?`, `sort?`, `limit?`, `cursor?` | `{ invitations, total, next }` | `ERR_IDENTITY_CURSOR_INVALID` |
| `Accounts.RevokeInvitation` | `id`, `by` | the invitation it ended | `ERR_ACCOUNTS_INVITATION_NOT_FOUND` |

"The user" is an `Identity.User`, never with a password hash. The last three need `email.invitations` too, and "the invitation" is an [`Accounts.Invitation`](#invitations). Reading and listing users is `Identity.GetUser` and `Identity.ListUsers` over the realm's store. Giving and taking roles is `Authz.Assign` and `Authz.Unassign`.

```yaml
kind: Telo.Sequence
metadata: { name: endTerm }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [subject, by], properties: { subject: { type: string }, by: !ref Authz.Actor } }
steps:
  - name: disabled
    invoke: { kind: Accounts.UpdateUser, realm: !ref realm }
    inputs: { subject: !cel "inputs.subject", disabled: true, by: !cel "inputs.by" }
```

## Rules every call keeps

- **No escalation.** Nobody changes the account of somebody holding a permission they lack under `administration.policy`: `ERR_ACCOUNTS_PERMISSION_NOT_HELD`, whose `data.permissions` lists them, and nothing changes. An actor the policy knows nothing of holds nothing.
- **Nobody disables or deletes themselves**: `ERR_ACCOUNTS_SELF_LOCKOUT`.
- **Losing access is immediate.** Disabling, deleting and setting a password end every session of the person once the change is stored. If ending them fails, repeat the call: it finishes what is left.
- **A deleted user leaves no stored role.** `DeleteUser` takes the person's assignments out of every assignment store of the policy before deleting them, so a call cut short leaves somebody still listed who can be deleted again. For a subject the user store does not hold it removes no assignment, ends their sessions and answers `{ deleted: false }`.

## Invitations

Inviting somebody creates no user. An invitation is a record of its own in `email.invitations.store`, and the person becomes a user when they [accept it](./signing-up.md#from-an-invitation). Until then they are in no list of users, a password reset mails them nothing, and they may sign up with the address like anybody.

```yaml
- name: invited
  invoke: { kind: Accounts.SendInvitation, realm: !ref realm }
  inputs: { email: !cel "inputs.email", name: !cel "inputs.name", by: !cel "inputs.by" }
```

An `Accounts.Invitation` holds:

| Field | Meaning |
| --- | --- |
| `id` | `inv_` and 22 letters and digits; it stays when the invitation is sent again. |
| `email`, `name` | Who was invited; `name` is null when none was given. |
| `invitedBy` | Who sent it last, as `{ issuer, subject }`. |
| `createdAt`, `sentAt`, `expiresAt` | When it was first sent, last sent, and when its link stops working. |
| `expired` | Whether the link no longer works. |

It never holds the link: the store keeps a digest of it, and only the mail the link itself.

- **Sending** waits for the mail, so a mail that fails is the caller's error. The invitation is kept by then: send it again. An address with an account, a disabled one included, is `ERR_IDENTITY_IDENTIFIER_EXISTS`.
- **Sending to the same address again**, at once if need be, keeps the one invitation, mails a new link and ends the earlier one. A `name` given replaces the stored one; left out, it stays.
- **Listing** answers the last sent first. `search` keeps those whose address or name contains it, `expired` only the expired ones or only the others, and `sort` takes `by` (`email`, `name` or `sentAt`) and `direction`.
- **Revoking** ends the invitation and its link. One that was accepted, revoked or removed is `ERR_ACCOUNTS_INVITATION_NOT_FOUND`. To correct a mistyped address, revoke its invitation and send another.
- **An expired invitation** stays listed, marked, for 30 days, in which it can be sent again or revoked. Then it is gone.

Sending, accepting and revoking one address take turns through the realm's `store`, so an invitation is either accepted or revoked, whatever replica each runs on. A call that waits a minute raises `ERR_ONE_TIME_CONTENDED`. A process killed meanwhile holds the turn for up to 30 seconds.

Whoever gains the address in another way ends its invitation: `CreateUser`, `UpdateUser`, `CompleteSignUp`, `ConfirmEmail` and `CreateFirstAdministrator`. If removing it fails, the operation still succeeds and the failure is logged at `warn`. An invitation left beside a user this way, or by `Identity.CreateUser` called by itself, is removed the next time it is sent or accepted.

A second realm over the same `users` keeps its own invitation to that address. Its link is `linkInvalid` by then, unless whoever opens it enters the password the account already has, which signs them in as signing in would. The invitation goes the next time it is sent or accepted, or 30 days after it expires.

## Changing a user

`UpdateUser` leaves what is omitted. A null `name` clears it. A new `identifier` is not marked as proven, and the person signs in with it from then on; their sessions stay.

## What stays

- Assignments declared in the manifest, with `Authz.DeclaredAssignments`, are not stored, so `DeleteUser` removes none of them.
- `Identity.DeleteUser` called by itself removes the user and no role, and ends no session.
- An `identifier` written through `Identity.UpdateUser` takes effect with no mail to prove it, and none of the checks above. `Accounts.RequestEmailChange` is how a person changes their own with proof.
