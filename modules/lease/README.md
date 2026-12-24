# Lease

`Lease.Critical` — a **declarative critical section** over a [`KvStore.Store`](https://hub.telo.run/module/oci/ghcr.io/telorun/kv-store/). It wraps a body and owns the whole `acquire → run → release` lifecycle around it, so a manifest never issues imperative acquire/release calls — the same decorator shape as `Cache.View` (wraps caching) and `Sql.Transaction` (wraps begin/commit/rollback).

## Why use this

- **At most one holder per `key`** — a conversation, a job name, a tenant, a resource id. A second attempt while one is active does **not** run the body; it reports the current holder so the caller can branch (skip, or return 409).
- **Self-healing** — leases are time-bounded (`ttl`). If a holder dies without releasing, the lease frees on expiry; no stuck locks. A release that fails never changes the outcome of the body: it is logged, and the lease is freed by the next call through the same resource or on expiry.
- **Race-free & shareable** — the atomic gate is the store's conditional write (`putIfAbsent`, via `KeyedClaim`), so the mutex is correct across concurrent callers and shared across instances when the store is (`KvStoreSql.Store`, `KvStoreRedis.Store`; `KvStoreMemory.Store` is single-process). The store is durable and non-evicting by contract — resting mutual exclusion on a cache would let an evicted record admit a second holder.
- **No imperative actions** — there is no `Acquire`/`Release` kind to misuse. The lifecycle is structural.
- **Fails closed** — a missing or empty `key` is refused rather than collapsed into one shared lease. The refusal is logged at `warn`: `{ acquired: false }` is also what genuine contention returns, so nothing else would distinguish it from a body that legitimately skipped.
- **Observable** — a release that fails logs at `warn`, with the store's failure; cancellation logs at `info`; contention, acquire and release log at `debug`, each carrying `lease.key` and `lease.holder`. Contention is `debug` because it is the steady state of a mutex, not an anomaly: the cross-replica pattern below produces N−1 contended calls on every tick, forever. When you are asking "why did nothing happen", raise this module's import to `level: debug`.

> **`lease.key` and `lease.holder` are on those records.** A lease key is typically a conversation, tenant or resource id. A cancellation and a failed release emit them at the default level; redact them at the root with `logging.redact.paths: ["lease.key", "lease.holder"]` if that is not acceptable.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `Lease.Critical` | Operation | Run a body under a keyed lease, auto-managing acquire/release. |

`ttl` is a duration (`30s`, `10m`, `1h30m`); a malformed literal is refused by `telo check`, an integer is milliseconds, and a computed value is written `!cel "duration('10m')"`.

## Two modes

**Synchronous (default)** — acquire → run `invoke` inline → release on return **or** error. Returns `{ acquired: true, result }`, or `{ acquired: false, holder }` if the lease is held.

```yaml
kind: Lease.Critical
metadata: { name: nightlyReport }
store: !ref Claims
ttl: 10m
invoke: !ref buildReport
# invoked with { key: "report", inputs: {...} }
#   acquired → { acquired: true, result }
#   held     → { acquired: false, holder }   # a concurrent cron tick SKIPS
```
Use for cron-overlap prevention, migrations, singleflight, idempotent handlers.

**Detached (`detach: true`)** — acquire → dispatch `invoke` **detached**, hold the lease across it, release on the detached body's **terminal**. Returns `{ acquired }` *synchronously* (no `result`). The lease resource must own the detach so the hold can outlive the call while the acquire outcome is still returned in time to branch (e.g. 200 vs 409).

```yaml
kind: Lease.Critical
metadata: { name: perConversation }
store: !ref Claims
ttl: 5m
detach: true
invoke: !ref turnRunner
# POST handler invokes it with { key: conversationId, holder: turnId, inputs: {...} }
#   acquired → 200 { turnId }   (turnRunner runs detached; lease frees on its terminal)
#   held     → 409 { holder }   (holder = the in-flight turn id)
```
Use for "at most one background operation per key" — a per-conversation agent turn, a per-tenant reconciliation, a per-resource webhook processor.

## Cancelling a detached body (`op: cancel`)

A running detached body can be ended early by invoking the same `Lease.Critical` with `op: cancel`:

```yaml
# abort handler invokes it with { op: cancel, key: conversationId, holder: turnId }
#   running & holder matches → { cancelled: true, holder }
#   idle key / holder mismatch → { cancelled: false, holder? }
```

The body runs under a lease-owned cancellation scope, so the cancel trips its cancellation token: every honoring leaf (a model call, a `Timer.Delay`, a fetch) aborts, the body reaches its terminal, and the lease releases as usual. The `holder` guard makes the cancel safe against races — a stale caller naming an old turn id cannot kill a newer occupant of the key. A body ending because it was cancelled is an expected terminal, not a failure.

Cancellation state is **process-local**: the cancel must reach the same instance that dispatched the body (a shared store spans the *lease* across instances, not the cancel).

## The forwarded payload is typed by the body

`inputs` is typed by the body's input contract (the instance's `inputType`, else its kind's) and `result` by its output contract. A call missing a field the body requires is `CONTRACT_INPUTS_MISMATCH` under `telo check` and `ERR_INPUT_INVALID` at the lease's own dispatch, before the lease is acquired. A field the contract marks `x-telo-sensitive` is `[redacted]` in the lease's traced inputs and result, not only in the body's. A body whose contract cannot be resolved statically (a kind-only dispatch) leaves `inputs` unconstrained, and its forwarded value is withheld whole from traces.

## `holder`

The optional `holder` input is an opaque token identifying this holder; it's returned to a loser (so a 409 can name the in-flight operation). A unique one is generated when omitted. It is only a name: each acquisition is told apart by a token of its own, so a stale holder whose lease already expired and was taken over cannot release the new owner's lease, even when both passed the same `holder`.

## Composition

`Lease.Critical` handles only mutual exclusion; it composes with the other coordination primitives rather than absorbing them. A resumable, cost-bounded background operation wires: `Lease.Critical` (one turn per key) + `RateLimit.Budget` (reserve/settle cost) + `RecordStream.Journal` (resumable stream) + `Run.Detach` semantics (built into the detach mode).

## The body runs inside the lease's zone

Dispatching through `invoke:` establishes a `Lease.Critical` [execution
zone](https://telo.run/extend/execution-zones) around the body, in both the
inline and the detached mode. "You are inside my body" is exactly the relation
zones express, and a lease is one — held for the body's duration, released at
its terminal.

The zone is **uncorrelated**: what a lease holds is a key it minted, not a
resource a pointer could name.

It declares one attribute, `noSuspend`, with the reason a consumer will quote:

> the lease expires on its own TTL and is renewed only while this body runs, so a
> body that parked here would resume after another holder had already been
> granted the same key

That is what a durable run reads to refuse parking inside a critical section —
the failure it prevents is silent, because a lapsed lease looks exactly like a
lease that was never contended. Note what is deliberately **not** declared:
`idempotent`. A lease excludes concurrent holders; it says nothing about whether
running the body a second time is a no-op.
