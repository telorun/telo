# Idempotency

`Idempotency.Once` — run a body **at most once** per key, across retries and process restarts.

## Why use this

- **No double-execution window** — the "has this already run?" check and the claim are one atomic store operation. A replay-only cache followed by a separate lock reopens exactly the gap this closes.
- **Results replay** — a repeat call returns the stored result instead of re-running the body, so a client retry is safe rather than expensive.
- **Failures stay retryable** — a body that throws frees the key, and its own error is what you get even when the store cannot free the key. The next call through the same guard frees it first; a call from another process hears `in-flight` until `claimTtl` passes.
- **A dead holder frees the key** — the claim is time-bounded, so a process that dies mid-body cannot wedge the operation forever.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Idempotency.Once` | Wraps a body and runs it at most once per key against a `KvStore.Store`. |

## Example

```yaml
kind: KvStoreSql.Store
metadata: { name: store }
connection: !ref db
---
kind: Idempotency.Once
metadata: { name: chargeOnce }
store: !ref store
claimTtl: "2m"     # how long one caller may hold the key while running
ttl: "24h"         # how long a completed result is remembered
invoke: !ref chargePayment
```

Called from a step, with a **deterministic** key so a retry targets the same logical operation:

```yaml
- name: charge
  invoke: !ref chargeOnce
  inputs:
    key: !cel "'charge:' + inputs.orderId"
    inputs:
      amount: !cel "inputs.amount"
```

The forwarded `inputs` is typed by the body's input contract and `result` by its output contract: a missing required field is `CONTRACT_INPUTS_MISMATCH` under `telo check` and `ERR_INPUT_INVALID` at the claim's own dispatch, and a field the contract marks `x-telo-sensitive` is `[redacted]` in the claim's traced inputs and result. A body with no statically resolvable contract leaves `inputs` unconstrained, and its forwarded value is withheld whole from traces.

## Fields

| Field | Purpose |
| --- | --- |
| `store` | The `KvStore.Store` holding claims and settled results. |
| `claimTtl` | A duration: how long one caller may hold the key while its body runs. Renewed on a heartbeat while in flight, so this bounds a **dead** holder, not a slow one. |
| `ttl` | A duration: how long a completed result is remembered and replayed. |
| `invoke` | The body run at most once per key. |

## Result

```yaml
{ executed, state, result?, holder? }
```

| `state` | Meaning |
| --- | --- |
| `fresh` | This call claimed the key and ran the body. `result` is what it returned. |
| `replayed` | The key was already settled. `result` is the stored value; the body did not run. |
| `in-flight` | Another caller holds the key, or held it when it died. The body did not run and there is no result yet. |

Branch on `state`, not on `executed` alone — `replayed` and `in-flight` both report `executed: false` but mean opposite things: one has an answer, the other has none yet.

```yaml
- name: charge
  invoke: !ref chargeOnce
  inputs: { key: !cel "inputs.requestId" }
- name: respond
  invoke: !ref reply
  inputs:
    status: !cel "steps.charge.result.state == 'in-flight' ? 409 : 200"
```

## Errors

| Code | Cause |
| --- | --- |
| `ERR_INPUT_INVALID` | `key` was absent or empty. It identifies the operation, so a blank key would merge unrelated calls onto one record. |
| `ERR_CLAIM_LOST` | The body **ran**, but its claim had lapsed, so the result could not be recorded — a later call may run it again. Raise `claimTtl`. |
| whatever the body fails with | Passed through unchanged, and the key freed. A route calling `Once` catches the body's own codes. |
| whatever the store fails with | Before the body started nothing ran, so the call can be repeated. While the result was being recorded the body **ran**; see below. |

`ERR_CLAIM_LOST` is worth understanding, because it is the one case where the
at-most-once guarantee is already broken by the time you hear about it. The claim
is never released once the body has run: releasing it there — or reporting `fresh`
as though the record were durable — would be the double execution this kind exists
to prevent.

When the store fails while the result is being recorded, the call raises the store's error; the next call through the same guard records the result and replays it. For a call from another process the key is `in-flight` until `claimTtl` passes, and the body can then run again.

## Choosing the two durations

`claimTtl` should sit comfortably above the body's worst-case duration. Too short and a genuinely slow body can have its key taken over and the work done twice; there is no value that is safe if the body can outrun every heartbeat, so size it against the real upper bound.

Every outcome is logged: a replay and an in-flight collision at `info`, a fresh run and the retryable release after a failed body at `debug`, and a lost claim at `error`. Both suppressed paths return successfully, so without the record nothing marks that the body did not run. `ERR_CLAIM_LOST` is logged as well as thrown — the at-most-once guarantee breaking must stay visible regardless of what the caller does with the error.

> **`idempotency.key` is on those records, including the `info` ones**, and an idempotency key is supplied by the caller — often a request id, sometimes a user or tenant id. Redact it at the root if that is not acceptable:
>
> ```yaml
> logging:
>   redact:
>     paths: ["idempotency.key"]
> ```

A store that fails to free the key of a failed body, or to record a result, is logged at `warn` with the key and the store's failure; the first also carries the body's code as `error.type`.

A heartbeat that fails to renew is logged at `warn` with the key. It is not fatal on its own — a later beat may succeed — but it is a store *write* failing, which is an infrastructure fault, and it is the leading indicator of an `ERR_CLAIM_LOST`. It is `warn` rather than `debug` precisely because a level you have to raise in advance is no use here: by the time anyone is diagnosing the lost claim, the store failure that caused it is long over.

`ttl` should cover the window in which a caller could retry — a client's retry budget, a webhook sender's redelivery schedule. Once it lapses the key is new again and the operation may legitimately run once more.

## At most once, not exactly once

This kind guarantees the body runs **at most** once per key. Exactly-once against an external system additionally requires that the key be deterministic (so a retry names the same operation) and that the remote side reconcile — a payment provider's own idempotency key, an upstream dedupe window. `Idempotency.Once` is what makes the client half of that possible: a stable key, durably recorded.

## What a guard clears, and what it does not

Placed around a send, `Once` ends a redelivery or a durable re-run for `telo check`: a queue handler that may be delivered again, or a durable body re-run after a crash, is accepted when its `key` is stable (an input, `delivery.messageId`; not `uuidv4()` and not a value read from `steps.*`, which every run recomputes — except at a durable step's own `inputs:`, which are recorded, so any value but null is stable there). It clears only a repeat that follows the guarded body's **completion**: a body that fails frees the key, so whoever runs the send next runs it again.

Under a `retry` — on its own step, on a sequence holding it, or on a queue worker — `Once` with a stable key covers a send whose kind says which failures prove that nothing was sent (`Mail.Smtp`, a text message, an unkeyed POST):

- once it returned, the send is settled: a later step's failure runs the attempt again, and `Once` replays the result;
- when it failed, the body's own failure decides. One after which nothing was sent is repeated, and so is one of the guard itself before the send started, such as its store being down. Any other ends the retry, `ERR_CLAIM_LOST` after a completed send included.

Around anything else that is unsafe to repeat, such as an enqueue without an `id`, a `retry` is refused with the guard or without it. A failure whose outcome is unknown, such as a connection lost after the provider accepted the message, is made repeatable only by the provider's own key. The guarantee is as durable as `store`: a process-local store is forgotten by a restart or a second replica.

`state: in-flight` means another caller holds the key, or held it when it died, and the body did not run. Ask again after the claim's time: `defer:` in a queue handler, a `while:` loop around `Durable.Sleep` in a durable body. A crash after the send and before the claim settled still runs the body again once the claim lapses, which for mail over SMTP and for text messages nothing closes. A mail send inside `IdempotencySql.Once` is accepted by the check, but its effect is not in the database, so use this kind for it.

## Relationship to `Lease.Critical`

Both take a keyed claim from the same store, and they are not the same thing:

| | `Lease.Critical` | `Idempotency.Once` |
| --- | --- | --- |
| Question | "Is anyone else doing this **right now**?" | "Has this **ever** been done?" |
| After success | Releases — the next caller runs again | Settles — the next caller replays |
| Use for | Cron-overlap prevention, singleflight, migrations | Payments, outbound webhooks, mail |

Use a lease to stop concurrent work. Use idempotency to stop repeated work.

## The body runs inside an idempotent zone

Dispatching through `invoke:` establishes an `Idempotency.Once` [execution
zone](https://telo.run/extend/execution-zones) around the body — uncorrelated,
since the claim is on a key rather than on a resource a pointer could name.

It declares two attributes:

| Attribute    | Reason a consumer quotes                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| `idempotent` | the claim settles the key with this body's result, so a second execution after a completed one replays it rather than running the body; a failed body frees the key and runs again.   |
| `noSuspend`  | the claim is renewed on a heartbeat only while this body runs, so a parked body resumes after the key was released.  |

`idempotent` here is **earned rather than asserted**: the claim is what makes
re-execution a no-op, so a consumer collapsing the region to one record is
relying on a mechanism, not on an author's word. (The other way to declare it —
taking the author's word for a body that is naturally an upsert — is a different
kind, so which one you got stays visible in the manifest.)
