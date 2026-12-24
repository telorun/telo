# Store contract

This page is normative for two kinds of implementation: a **storage backend** (a kind extending `Alerting.Store`) and a **remote manager** (a kind extending `Alerting.Manager` that reaches an alert manager over the network). Both are written against TypeScript interfaces the module ships through its `exports.code` specifier:

```ts
import { isAlertingStore, storeSettingsOf, type AlertingStore, type AlertingTransaction } from "@telorun/alerting";
```

Importing them is optional: the manager recognises a store, and the operations a manager, by their methods alone (`isAlertingStore`, `isAlertingManager`).

## The division of labour

**A store stores.** Routing, grouping, inhibition, silencing, pacing, escalation, every error code, every retry decision and every event are decided by the manager and the dispatcher, once, for every backend. A store method answers data or an outcome, never an error code; a failure of the storage itself is thrown, and the manager lets it propagate.

**A store reads no clock.** Every instant it is handed is the caller's, in milliseconds since the Unix epoch, read once per operation from the kernel's clock. A store that compared against its own clock would break a shifted clock (`TELO_HOST_CLOCK_START`) and disagree across replicas.

## The store

A store's kind extends `Alerting.Store` and keeps its schema's `retention` (`resolvedAlerts`, `silences`, `notifications`, each a duration, default `120h`). Its instance implements:

- `settings()` — the retention in milliseconds; `storeSettingsOf(resource)` reads it off the store's declaration with the defaults applied.
- `transaction(zone, body, ctx?)` — runs `body` in one transaction and answers what it returns.
  - A throw from `body` rolls back every write it made through the transaction, deliveries included.
  - `zone` is the zone the caller opened around a change (absent outside one). A store whose writes ride a database connection **binds the transaction to that zone**, so a `Domain.Handler` the caller announces from inside `body` — through the zone's context — runs its own statements in the same transaction. Each event-announcing slot of the alerting kinds provides its zone under the key `/manager/store`, which names the store. A store kind whose writes ride a connection declares `x-telo-zone-enlists` on that reference (`/connection`), so the zone is keyed on the connection too and a handler's statements and outbox enqueues on it join the transaction; the alerting kinds name no connection.
  - A call made while a zone this store bound is ambient in `ctx` (find it with `ctx.zonesFor(this, ctx)`) joins that transaction instead of opening a new one.
  - Transactions are serializable over the rows they read with `lock: true`: a locked row read by one transaction is not read locked by another until the first ends. That is what makes each change, and each announcement of it, happen once across replicas.

A SQL backend opens the transaction on its connection and binds it in one step (`connection.runInTransaction(bind => { bind(zone); … })`), reads `lock: true` rows `FOR UPDATE` (or under the database's equivalent serialization), and skips rows another transaction holds when leasing (`SKIP LOCKED`).

## The transaction

Every write is visible to later reads in the same transaction. An absent query criterion matches everything.

**Alerts** — `alerts({ ids?, firing?, group?, endedBy?, lock? })`, `putAlerts(alerts)` (insert or replace by `id`), `deleteAlerts(ids)`. `firing: true` is `resolvedAt` null, `false` the opposite; `group` matches alerts whose `groups` contains it; `endedBy` matches firing alerts with `endsAt <= endedBy`.

**Groups** — `groups({ ids?, lock? })`, `putGroups`, `deleteGroups`, and `leaseGroups({ owner, now, leaseMs, limit })`: up to `limit` groups with `dueAt <= now` whose lease is absent or expired, oldest `dueAt` first; each gets `lease = { owner, token: previous token + 1, expiresAt: now + leaseMs }` and is answered. A row another transaction holds locked is passed over.

**Silences** — `silences({ ids?, endedUnannouncedBy?, lock? })`, `putSilences`. `endedUnannouncedBy` matches silences with `endsAt <= endedUnannouncedBy` and `endAnnounced` false.

**The notification log** — `notifications({ ids?, group?, receiver?, before?, limit })`, newest `createdAt` first and ties by `id` descending, `before` excluding everything at or after that position; `putNotifications`.

**The delivery queue**:

- `enqueueDeliveries(items)` adds each `{ id, orderingKey, enqueuedAt, visibleAt }`; an `id` already present is `duplicate` and changes nothing. Answers one outcome per item.
- `claimDeliveries({ owner, now, leaseMs, limit })` claims up to `limit` deliveries visible at `now` — pending with `visibleAt <= now`, or claimed under an expired lease — taking only the oldest unsettled delivery of each `orderingKey` (by `enqueuedAt`, then `id`), so one key's deliveries are handed out one at a time, in order. Each claim counts an attempt (`attempt`, the first is 1), carries an opaque `claim` token and holds the delivery until `now + leaseMs`.
- `completeDelivery(claim)` removes the delivery; `releaseDelivery(claim, visibleAt)` hands it back, visible again at `visibleAt`; `killDelivery(claim)` removes it for good. Each answers `lost` when the claim is no longer the delivery's (its lease expired and another claimed it), and changes nothing then.

**Scheduling** — `nextDueAt()` answers the earliest instant anything becomes due: a group's `dueAt` (its lease's expiry while leased), a delivery's `visibleAt` (its claim's expiry while claimed), a firing alert's `endsAt`, an unannounced silence's `endsAt`; undefined when nothing is.

**Retention** — `purge({ resolvedAlerts, silences, notifications })` deletes resolved alerts in no group resolved before the first cutoff, silences that ended before the second and log entries created before the third, and answers how many of each.

## The records

Field names and meanings are fixed; how a backend lays them out is its own.

- **`StoredAlert`** — `id` (`alt_…`), `fingerprint`, `labels`, `annotations`, `generatorURL`, `startsAt`, `endsAt` (every firing alert has one), `updatedAt`, `resolvedAt` (null while firing), `acknowledgement` (`{ actor: { kind, id }, comment, at }` or null), `groups` (the groups that have not yet told of its resolution).
- **`StoredGroup`** — `id` (`agr_…`), `route` (the route's index path, `0`, `0.1`), `labels`, `receiver`, `createdAt`, `dueAt`, `lastFlushAt`, `flushes`, `lease`, and `state` — the manager's pacing state, **opaque to the store**, kept as plain JSON and returned as written.
- **`StoredSilence`** — `id` (`sil_…`), `matchers`, `startsAt`, `endsAt`, `createdBy`, `comment`, `createdAt`, `updatedAt`, `endAnnounced`.
- **`StoredNotification`** — `id` (`ntf_…`), `group`, `receiver`, `integration` (the integration's name), `status`, `payload` (plain JSON, instants in milliseconds), `state` (`pending` | `sent` | `failed`), `attempts`, `lastError`, `createdAt`, `updatedAt`, `sentAt`.

A notification's `id` is derived from its group, flush, receiver and integration, and its delivery's `id` is the same: so a flush replayed after a rollback enqueues nothing twice, and the store's `duplicate` answer is what makes that hold. The delivery's `id` is also what a receiver is handed as `notification.id`, so a claim's `attempt` counts every claim of it, lapsed ones included; the manager hands a notification over at most 8 times and a ninth claim fails it with `ERR_DELIVERY_LEASE_EXPIRED` without a call.

## The manager seam

A remote manager implements `AlertingManager` — `postAlerts`, `listAlerts`, `listAlertGroups`, `createSilence`, `expireSilence`, `listSilences`, `acknowledge`, `unacknowledge`, and optionally `listReceivers` (the receiver names the manager routes to; a manager without it is asked nothing) — each taking a `ManagerSession` `{ now, ctx?, zone?, announce? }` and answering data or an outcome (`notFound`, `invalid` with a reason, `unsupported`); the operations turn each outcome into its declared error code. A manager that changes state of this application runs the change inside `zone` with `ctx` and calls `announce` once per change from inside that transaction; a remote manager announces nothing, since its changes happen elsewhere. A manager without acknowledgement answers `unsupported`, which the operations raise as `ACKNOWLEDGEMENT_UNSUPPORTED`. `ListNotifications` and `Dispatcher` take an `Alerting.StoredManager` only.
