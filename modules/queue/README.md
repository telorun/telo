# Queue

`queue` — durable typed work queues for background jobs. An application
enqueues a message, and a worker runs a handler for it: under a renewed lease,
with a timeout per attempt, re-attempting failures with backoff and
dead-lettering what cannot be processed. Which storage holds the messages is a
separate resource the kinds name by reference, provided by a backend module.

The module is named `Queues` and is conventionally imported as `Queue`, so its
kinds read `Queue.Queue`, `Queue.Worker` and so on. Every example here uses that
alias. (A library cannot declare a kind named like itself — `KvStore` and its
`KvStore.Store` follow the same pattern.)

```yaml
imports:
  Queue: oci://ghcr.io/telorun/queue@0.1.0
```

## Why use this

- **Survives crashes.** An enqueue that returned has stored the message; it
  outlives any process and is kept until it is settled.
- **At-least-once delivery, with the duplicate's effects made harmless.** A
  message may reach its handler more than once; a handler whose effects live in
  a database records `delivery.messageId` in the same transaction as the effects
  (`IdempotencySql.Once`), so they are committed once per message id.
- **Unsafe repeats refused before they run.** A send that a redelivery or the
  consumer's `retry` would repeat (a mail, a text, an unkeyed POST, an enqueue
  without an `id`) is a `telo check` error unless it carries the provider's key,
  an id, or a guard with a stable key. A `retry` repeats a send
  only while nothing went out, and goes on past a guarded one that completed; see [Delivery semantics](docs/delivery.md#repeat-safety).
- **Retries decided once, everywhere.** Exponential backoff, a wait the failure
  names (`retryAfter`), codes that are never re-attempted (`nonRetryable`), a
  timeout per attempt and a dead-letter handler — the same on every backend.
- **Typed.** A message is checked against the queue's `messageType` where it is
  enqueued — statically for a literal, by the contract for a computed one — and
  inside the handler `message` is typed from it.
- **Addressable when you need it.** On an addressable queue an id names at most
  one message: a repeated enqueue stores nothing, and a message can be looked
  up, listed, cancelled and requeued by id.
- **One record per delivery.** A handled, retried or dead-lettered message
  writes one `queue.delivery` record with its failure and what became of it
  ([delivery](docs/delivery.md#one-record-per-delivery)).
- **Traced end to end.** A delivery span continues the trace the message was
  enqueued in.

## Kinds

| Name | What it is |
| --- | --- |
| `Queue.Queue` | Abstract: one durable typed queue. A backend provides a kind extending it. Fields: `messageType` (required), `maxMessageBytes`. |
| `Queue.AddressableQueue` | Abstract, extends `Queue.Queue`: ids name messages. Adds `retention` (required). |
| [`Queue.Enqueue`](docs/operations.md#queueenqueue) | Add one message. `{ message, id?, after? }` → `{ id, enqueued }`. |
| [`Queue.EnqueueMany`](docs/operations.md#queueenqueuemany) | Add up to 1000 messages in one round trip. `{ messages }` → `{ messages: [{ id, enqueued }] }`. |
| [`Queue.Worker`](docs/delivery.md) | A Service: claims messages and runs a handler for each. |
| [`Queue.Drain`](docs/delivery.md#draining-a-queue) | An operation: processes a queue with the worker's delivery rules until nothing is pending, scheduled or running, then returns. `{ idPrefix? }` scopes it to ids with a prefix; it answers `{ completed, deferred, retried, dead }`. |
| [`Queue.Stats`](docs/operations.md#queuestats) | Counts per state and the oldest pending message's age. `{ idPrefix?, limit? }`. |
| [`Queue.Status`](docs/operations.md#queuestatus) | One message by id (addressable). |
| [`Queue.List`](docs/operations.md#queuelist) | A page of messages in one state, optionally under an id prefix (addressable). |
| [`Queue.Cancel`](docs/operations.md#queuecancel) | Cancel a message by id (addressable). |
| [`Queue.Requeue`](docs/operations.md#queuerequeue) | Bring a dead message back (addressable). |
| `Queue.Consumer` | Named shape: the delivery rules `Queue.Worker` and `Queue.Drain` share. |
| `Queue.GroupBy` | The shape of a backend's `groupBy` field: messages of one group delivered in order. |
| `Queue.EnqueueItem` | The shape of one message to enqueue. |

## Example

An order queue on a backend's addressable kind (`Backend.Queue` stands for the
queue kind of whichever storage module you use), a route enqueueing an order,
and a worker fulfilling it.

```yaml
kind: Telo.JsonSchema
metadata: { name: Order }
schema:
  type: object
  required: [orderId, customerId]
  properties:
    orderId: { type: string }
    customerId: { type: string }
---
kind: Backend.Queue
metadata: { name: orders }
messageType: !ref Order
retention: 168h
# ...the backend's own fields
---
kind: Queue.Enqueue
metadata: { name: enqueueOrder }
queue: !ref orders
---
kind: Queue.Worker
metadata: { name: fulfilment }
queue: !ref orders
concurrency: 4
timeout: 2m
invoke: !ref fulfilOrder
inputs:
  orderId: !cel "message.orderId"
  messageId: !cel "delivery.messageId"
retry:
  attempts: 5
  initialDelay: 1s
  nonRetryable: [ERR_ORDER_INVALID]
onDead:
  invoke: !ref parkOrder
  inputs:
    orderId: !cel "message != null ? message.orderId : null"
    reason: !cel "error.code"
```

A step enqueues with `invoke: !ref enqueueOrder` and
`inputs: { id: !cel "request.body.orderId", message: !cel "request.body" }`.

## Docs

- [Delivery semantics](docs/delivery.md) — the outcomes, retries, dead messages,
  shutdown and ordering.
- [Operations](docs/operations.md) — every operation's inputs, outputs and codes.
- [Transactional outbox](docs/transactional-outbox.md) — sending to another
  system only when your transaction commits.
- [Receiving webhooks](docs/receiving-webhooks.md) — acknowledging a provider's
  event once it is stored, deduplicated by its id.
- [Store contract](docs/store-contract.md) — what a backend implements. Every
  store answers the contract generation it implements (`abi()`, today
  `queue_store-1`); a backend of another generation is refused at its first use
  with `ERR_QUEUE_STORE_ABI_UNSUPPORTED`.
