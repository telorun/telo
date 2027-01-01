# Changelog

## 0.11.0 - 2026-12-31
### Added
* Each delivery writes one `queue.delivery` record with `telo.queue.delivery.disposition`, and its log lines carry `telo.unit.id`.

## 0.10.0 - 2026-12-29
### Added
* A consumer dead-letters a message on the first failure of a code marked `retryable: false`, instead of spending its retries.

  - An `onDead` handler failing with such a code is not run again: the message is marked dead.
  - `ERR_QUEUE_GROUP_INVALID`, `ERR_QUEUE_STORE_INCONSISTENT` and `ERR_QUEUE_STORE_ABI_UNSUPPORTED` are so marked: a step's `retry:` raises them at once.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.9.0 - 2026-12-26
### Added
* Breaking: a failure after a send that may have gone out dead-letters the message at once under its own code, and an `Enqueue` with no stable `id` under a repeat is refused; write an `id` per message.

  - `Queue.Consumer` `retry` and `onDead` repeat only while nothing the handler sent may have gone out, and log `telo.retry.withheld` when they stop

  - `telo check` refuses an unguarded send inside a sequence handler; a send in a guard with a stable key is accepted

  - `Queue.Enqueue` and `Queue.EnqueueMany` with no stable `id` under a retry, a consumer handler or a durable run are refused

  - Consumer handlers count as repeatable

## 0.8.0 - 2026-12-21
### Added
* `Queue.Consumer` is a named shape instead of an abstract kind.

  - Breaking: `Queue.Consumer` can no longer be named by `extends:` or a slot; name `Queue.Worker`, `Queue.Drain`, `Telo.Service` or `Telo.Task`.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
* Queue workers and drains are scoped and bounded, and the store contract is versioned.
  - Queue.Worker takes idPrefix to claim only messages whose id starts with it, and Queue.Consumer takes idPrefix and limit.
  - Break: Queue.Drain is an operation answering { completed, deferred, retried, dead } and sets no status.
  - Queue.Stats takes limit and idPrefix, bounding the scan and flagging an inexact count and age.
  - A store states queue_store-1 through abi(); a third-party store must implement it or fails with ERR_QUEUE_STORE_ABI_UNSUPPORTED.

## 0.7.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Retries and waits run on the application clock, and !cel retry integers no longer crash the backoff.
  - Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.
  - A retry policy's `attempts` and `factor` written as `!cel` integers no longer crash the request's backoff.

## 0.6.1 - 2026-12-13
### Fixed
* Docs name the transactional enqueue by its new kind, `QueueSql.TransactionalEnqueue`, instead of the removed `QueueSql.Enqueue`.

## 0.6.0 - 2026-12-07
### Added
* A queue store's `settings()` may answer `name`, the queue's durable identity, for a backend that has one, so a consumer keeps state about a queue under the name that survives renaming its resource.
* Queue.Drain consumes a queue with Queue.Worker's delivery rules until nothing is pending, scheduled or running, then returns; defer on Queue.Worker and Queue.Drain makes a message visible again later without counting an attempt; the store contract gains hasWork.
* Queue.Drain logs one warning, event queue.drain.blocked, when it keeps finding work left with nothing it can claim (a dead message parking its group, for one), and keeps waiting. The store contract's hasWork is optional in the QueueStore type, as the shape guard already treated it.
* The transactional-outbox guide describes enqueueing on the connection a store's kind enlists: it joins the store's transaction, and an enqueue on another connection is refused at run.

## 0.5.0 - 2026-11-29
### Added
* Queue.GroupBy is written !path: groupBy: !path "message.customerId" replaces the !cel a plain-chain accessor took, and a later telo refuses !cel at an accessor field.

## 0.4.0 - 2026-11-24
### Added
* The receiving-webhooks guide now shows how to verify a provider's signature with Http.FromBodySignature and AuthSignature.Verifier, and pairs it with Idempotency.Once keyed on the delivery id.

## 0.3.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.3.0 - 2026-11-06
### Added
* `Queue.Worker`'s `inputs` and `onDead.inputs` declare `default: {}`, so `telo check` judges a handler or dead-letter hook wired without `inputs:` as receiving `{}`, and refuses one whose contract requires an argument.

## 0.2.0 - 2026-11-04
### Added
* New module: durable typed work queues for background jobs, named Queues and imported as Queue. Queue.Queue (messageType, maxMessageBytes) and Queue.AddressableQueue (retention, ids deduplicate) are abstracts a storage module implements through the store contract in @telorun/queue. Enqueue and EnqueueMany add messages with an optional id and a delay or instant; Worker claims under a renewed lease and cancels its handler itself when renewals cannot be confirmed with a third of the lease left, runs a handler with a per-attempt timeout, re-attempts under the shared retry policy with the backoff stored as a visibility time, honours nonRetryable and retryAfter, dead-letters after an optional onDead handler, hands unfinished work back on shutdown after shutdownGrace, and continues the enqueuing trace; Stats, Status, List, Cancel and Requeue inspect and manage messages. A storage failure is the retryable ERR_QUEUE_UNAVAILABLE; ERR_QUEUE_STORE_INCONSISTENT and ERR_QUEUE_GROUP_INVALID are terminal. Delivery is at-least-once. Requires telo 0.122.0.
