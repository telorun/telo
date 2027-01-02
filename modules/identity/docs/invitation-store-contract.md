# Invitation store contract

Keeps the people invited by address who have no account yet. An invitation is a record of its own: it is not a user, and a store of invitations is not a user store. The interface is exported as `@telorun/identity`. A store is **recognised by its methods**, never by its class or by having imported this module. It keeps records and answers **outcomes**; whoever owns the flow over it decides what an invitation means, mints its link, sends its mail and owns the codes. A failure of the storage itself is thrown as it arrives.

A store kind extends `Identity.InvitationStore`, a `Telo.Provider`. Every method takes the calling invocation's context last.

A store holds the invitations of any number of **realms**, each a set of accounts with a durable name. Every call names the `realm` it works on: a read answers that realm's records only, and a delete naming another realm's `id` is `absent` and deletes nothing. Two stores over the same records see the same realms.

## The contract generation

`abi()` answers `invitation_store-1`, synchronously. A store with every method that answers another generation, or has no `abi()`, is `ERR_IDENTITY_STORE_ABI_UNSUPPORTED` with `data` `{ abi, supported }`, when the kind resolving it is created and before anything is read.

## The record

`{ realm, id, email, name, tokenDigest, invitedBy: { issuer, subject }, createdAt, sentAt, expiresAt }`. `name` is null when none was given, `issuer` null for the application's own principals. `tokenDigest` is a digest of the link's secret; the secret is never stored. `invitedBy` is whoever sent it last.

There is **at most one record per realm and address**. The address arrives in normal form (`Auth.normalizeIdentifier`) and is compared as an exact string.

## Methods

| Method | Answers |
| --- | --- |
| `abi()` | `invitation_store-1`. |
| `saveInvitation({ realm, id, email, foldedEmail, name?, foldedName?, tokenDigest, invitedBy, sentAt, expiresAt, keptUntil })` | `{ outcome: "saved", invitation }`. |
| `findInvitation(key, at)` | `key` is `{ realm, id }`, `{ realm, email }` or `{ realm, tokenDigest }`. `{ outcome: "found", invitation }` or `{ outcome: "absent" }`. |
| `listInvitations({ realm, limit, sort, after?, search?, expired?, at })` | `{ outcome: "page", invitations, total, next? }`, or `{ outcome: "cursorInvalid" }` for an `after` it cannot read as its own. |
| `deleteInvitation({ realm, id })` | `{ outcome: "deleted" }` or `{ outcome: "absent" }`. |

## Saving

A save is **one atomic write per realm and address**: sendings of one address at once in one realm, from any number of replicas, leave one record with one id.

- The address has a record whose `keptUntil` is after the request's `sentAt`: its `id` and `createdAt` stay, its `name` stays unless the request gives one (`name` and `foldedName` come together), and everything else is replaced. The earlier `tokenDigest` finds nothing from then on.
- Otherwise the request becomes a new record under its own `id`, with `createdAt` equal to `sentAt` and nothing carried over.

## Time

- **Every instant is the caller's.** A store reads no clock to judge one: `sentAt`, `expiresAt`, `keptUntil` and `at` arrive in the request.
- A record whose `keptUntil <= at` is **absent from every read**, whether or not the store has reclaimed it. Reclaiming only frees space.
- An expired record (`expiresAt <= at`) is still answered; the caller judges it.

## Listing

| Member | Meaning |
| --- | --- |
| `limit` | 1 to 1000. |
| `search` | Present only when non-empty: folded (`foldForSearch`); keeps records whose `foldedEmail` or `foldedName` contains it, as literal text. |
| `expired` | Present only to narrow: `true` keeps those with `expiresAt <= at`, `false` the others. |
| `sort` | `{ by: "email" \| "name" \| "sentAt", direction: "ascending" \| "descending" }`. `name` orders by `foldedName`. Ties are broken by address in the same direction, and records without a name come after every named one in both directions. |
| `after` | The `next` of an earlier page of the same `search`, `expired` and `sort`. |

`total` counts every record of the realm that the filters match, on every page. `next` is a string of the store's own, present only when more matches follow. A tail is untrusted on every call: one the store cannot read is `cursorInvalid` before any read.

## Reading a store

A kind that owns a flow over an invitation store resolves it with `resolveInvitationStore(ctx, ref, describe)` and reads it through `new StoredInvitations(store, realm, describe)`, bound to one realm:

| Method | Does |
| --- | --- |
| `save({ email, name?, tokenDigest, invitedBy, sentAt, expiresAt, keptUntil })` | Takes the address and name as typed (a blank or null name counts as left out), mints `inv_` and 22 base-62 characters for a new record and answers the record kept. |
| `find(key, at)` | The record or null; `{ email }` takes the address as typed. |
| `list({ limit?, cursor?, search?, expired?, sort?, at })` | `{ invitations, total, next }`, 100 at most by default, by `sentAt` descending. It owns the cursor: one issued for another search, filter or order is `ERR_IDENTITY_CURSOR_INVALID`. |
| `delete(id)` | Whether there was one. |

A store that throws is `ERR_IDENTITY_STORE_UNAVAILABLE` (a cancellation passes through), and an answer this contract rules out is `ERR_IDENTITY_STORE_INCONSISTENT`, naming no address and no digest. An answer naming another realm is `ERR_IDENTITY_STORE_INCONSISTENT`. A record holds the digest of its link, so it never leaves that kind whole.

## Running the contract suite

The behaviour every store promises is one fixture library, `tests/__fixtures__/invitation-store-suite`, taking an empty `Identity.InvitationStore` as `invitations` and a second store over the same records as `replica` (the same one where a store cannot be shared).

## Identity.MemoryInvitationStore

Keeps its records on its own instance: one process, lost at exit, each replica holding its own. It takes no fields and fits development, tests and single-instance applications.
