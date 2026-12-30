# Delivery semantics

`Queue.Worker` claims messages from a queue and runs its handler for each. Every
decision below is made by the worker, the same way on every backend; the queue's
storage only stores.

## What delivery guarantees

- **At-least-once.** A message reaches a handler at least once and may reach it
  more than once — a process can die after the handler's effects and before the
  message is settled. Make the effects harmless to repeat: a handler whose
  effects live in a database records `delivery.messageId` in the same
  transaction as the effects (`IdempotencySql.Once`), so they are committed once
  per message id. Effects outside that database (an email, a call to another
  service) are made harmless by the receiving side, given `delivery.messageId`
  as its idempotency key.
- **One consumer at a time.** A claimed message is held by one worker under a
  lease. No other consumer gets it until it is settled, handed back, or the
  lease lapses — and a worker that cannot confirm a renewal cancels its handler
  with a third of the lease still left, so it has stopped before the lease
  lapses. The margin is measured on the worker's clock, so it holds while the
  storage's and the worker's clocks advance at the same rate.
- **Never early.** A message is not delivered before its visibility time,
  measured on the queue storage's own clock — never a worker's.
- **Attempts are counted by the storage.** Every claim is an attempt, including
  one whose lease lapsed; an attempt handed back at shutdown is not counted.

## Repeat safety

`telo check` and `telo run` hold a send that is not safe to repeat to the fixes
below wherever a delivery can run it again: a mail or text message, an
`Http.Request` that is neither a read nor keyed, a `Queue.Enqueue` or
`Queue.EnqueueMany` without ids. Three things repeat a handler:

- **The consumer's `retry`** re-attempts it after a failure. It never repeats an
  attempt after which something may have been sent, so it accepts a send whose
  kind says which failures prove that nothing was (`ERR_MAIL_NOT_SENT`,
  `ERR_SMS_NOT_SENT`, `ERR_NETWORK_UNREACHABLE`). The send may be the handler
  itself, or sit anywhere in it inside a guard with a stable key: once the guard
  has completed, a re-attempt replays its result and goes on to the steps after
  it. An unguarded send inside a sequence is refused, since the retry would end
  at the send and leave every step after it uncovered. An enqueue names no such
  failure, so under a `retry` it needs an `id`, guarded or not.
- **A redelivery**: a lease that lapses mid-handler, a shutdown or a lost lease
  hands the message to another consumer after the handler's effects may have
  happened. `invoke` and `onDead.invoke` declare that they may run again. A send
  is accepted there when it carries the provider's key (`Http.Request`'s
  `idempotencyKey` from `delivery.messageId`), an `id` on an enqueue, or sits in
  a guard whose key is stable (`Idempotency.Once`, `IdempotencySql.Once`).
- **`defer` and a handback** return the message without counting an attempt and
  run the handler again; a guard replays after a completed send, and a failed
  body frees the key and runs again.

A worker that sends one email per message, waiting out an outage of the mail
server in the queue:

```yaml
kind: Queue.Worker
metadata: { name: receiptWorker }
queue: !ref receipts
timeout: 2m
retry: { attempts: 8, initialDelay: 30s, maxDelay: 1h }
defer: !cel "result.state == 'in-flight' ? duration('1m') : null"
inputs:
  key: !cel "delivery.messageId"
  inputs:
    to: { name: Customer, address: !cel "message.email" }
    subject: Your receipt
    text: !interpolate "Thanks for order ${{ message.orderId }}."
invoke: { kind: Idempotency.Once, store: !ref store, claimTtl: 1m, ttl: 7d, invoke: !ref mail }
```

**An attempt that may have taken effect is dead-lettered at once**, whatever
budget is left, under its own failure: `ERR_MAIL_UNAVAILABLE` when a reply was
lost, `ERR_QUEUE_TIMEOUT` when a send was cut off or finished after the attempt's
`timeout`. The worker logs `telo.retry.withheld` first, naming the call. Such a
message is for a person to judge; `Queue.Requeue` sends it again. A send no longer
counts once the guard around it completed, nor does one whose call carries the
provider's key: those attempts are repeated after any failure.

What an attempt sent is remembered only while it runs. A worker that dies
mid-handler leaves a redelivery, which only a guard or a key covers: a guard
clears only a repeat after the guarded body completed, so a crash after the mail
server took a message and before the guard recorded it can send twice, once the
claim lapses. To dead-letter a crashed worker's message instead, list
`ERR_QUEUE_LEASE_EXPIRED` in `nonRetryable`.

`Idempotency.Once` answers `state: in-flight` when another holder's claim is
live and the body did not run; ask again after the claim's time with `defer:`.
A guard replays only until its `ttl` (a ledger's `retention`) ends, so make that
longer than the longest wait between two attempts, `maxDelay` and `defer`
included.

A consumer's `retry` budget also counts the attempt of a claim whose lease had
lapsed (a crashed worker), so a worker with `retry: { attempts: 0 }` dead-letters
that message instead of redelivering it to the guarded handler; an operator
requeues it with `Queue.Requeue`. `defer` and a shutdown or lost-lease handback
are not counted and run the handler again.

`onDead.invoke` runs again for as long as it fails. A guarded alert that was sent
is replayed, not repeated, so a later step's failure runs the sequence again. When
the alert's own outcome is unknown, `onDead` is not run again: the worker logs
`telo.retry.withheld` and marks the message dead under the failure that killed it.
Put the alert last, so that nothing is left to run after it. A failure of a code
marked `retryable: false`, which running `onDead` again only repeats, is logged at
`warn` and marks the message dead the same way.

A key built from `delivery.attempt` is not a stable key. Only an addressable
queue drops a repeated `id`, and a repeated id is dropped only while the earlier
message is still held, so `retention` must cover the whole window in which
anything that enqueues with an id can be redelivered.

## Fields

| Field | Default | Meaning |
| --- | --- | --- |
| `queue` | required | The queue messages are claimed from. |
| `invoke` | required | The handler. Its inputs are `inputs`, evaluated per delivery. |
| `inputs` | `{}` | The handler's inputs, over `message` and `delivery`. |
| `concurrency` | `1` | Messages this process handles at once. |
| `lease` | `30s` | How long a claim holds a message; renewed every third of it while the handler runs. The handler is cancelled when no renewal has been confirmed with a third of the lease left. |
| `timeout` | required | How long one attempt may run before it is cancelled. |
| `shutdownGrace` | `5s` | How long an in-flight delivery may finish when the application shuts down. |
| `retry` | required | The shared retry policy; `attempts` is required. Its fields other than `retryAfter` accept `!cel`, evaluated once at start. An attempt that may have sent something is not repeated; see [Repeat safety](#repeat-safety). `attempts: 0` turns it off. |
| `onDead` | none | `{ invoke, inputs }`: runs before a message is marked dead. |
| `defer` | none | A value over `result`, `message` and `delivery`, evaluated after the handler returned: a duration or an instant makes the message visible again then, without counting an attempt; null completes it. See [Deferring](#deferring). |

In `inputs`, `message` is the message, typed from the queue's `messageType`, and
`delivery` is `{ messageId, attempt, enqueuedAt }` (`attempt` is 1 on the first
delivery). In `onDead.inputs`, `message` is nullable — null when the stored body
no longer has the message type — and `error` is `{ code, message, data? }`.

Both handlers run inside a zone that forbids suspending: the lease is renewed
only while this process runs the handler, so a handler that parked would resume
after the message was redelivered elsewhere. `telo check` refuses a durable wait
inside them.

## Scoping by id

A `Queue.Worker` with `idPrefix` claims only the messages whose id starts with
it, compared code point by code point, so workers can share one queue by giving
ids a prefix each (a minted id starts with `msg_`). A scoped worker takes the
messages that are due in id order, not in the order they became due. On a
grouped queue a message still waits for the older messages of its group, whoever
consumes them.

## Outcomes

| What happened | What the worker does |
| --- | --- |
| The handler returned | The message is completed — removed from a plain queue, kept for `retention` on an addressable one. |
| The handler returned and `defer` yielded a duration or an instant | The message is handed back, visible again at that time, its attempt not counted and no error recorded. |
| The handler failed, retryably, with attempts left | The message is handed back, visible again after the backoff — or after the duration `retry.retryAfter` yields for this failure. The failure is recorded as its last error. |
| The handler failed after something it sent may have gone out and no guard completed around it | `telo.retry.withheld` is logged when budget was left, `onDead` runs, then the message is marked dead under that failure. |
| A code in `retry.nonRetryable`, one its kind marks `retryable: false` (`ERR_HTTP_EGRESS_DENIED`), a contract violation (`ERR_INPUT_INVALID`, …), a target that does not resolve, or the last allowed attempt failed | `onDead` runs, then the message is marked dead. |
| The attempt ran past `timeout` | The handler is cancelled and the attempt fails with `ERR_QUEUE_TIMEOUT`, retried like any failure. |
| A claim finds the previous claim's lease lapsed | The lapse is recorded as `ERR_QUEUE_LEASE_EXPIRED` for that attempt. If that used up the budget the handler is not run: `onDead` runs, then dead. |
| The lease was lost while the handler ran | The handler is cancelled and nothing is settled; another consumer may deliver the message. |
| Renewals failed or did not answer | The worker gives the message up itself: once a third of the lease is all that remains since the start of the last renewal the storage confirmed (measured on the worker's own monotonic clock), the handler is cancelled and nothing is settled — before the lease can lapse and another consumer claim the message. Each renewal is bounded by that same moment. |
| `Queue.Cancel` was seen at a lease renewal | The handler is cancelled; the message is already settled `cancelled`. |
| The application shuts down | Claiming stops. In-flight deliveries may finish for `shutdownGrace`; what is left is cancelled and handed back at once, its attempt not counted, and the worker then waits up to 1s more for those handlers to return before it stops — a handler that ignores its cancellation is left behind with a `warn` record. |
| `onDead` failed | The message is handed back with a backoff, marked as dying: its next claim goes straight to `onDead` again. When its failure is one marked `retryable: false`, or something it sent may have gone out and no guard completed around it, the message is marked dead instead. |
| The stored body does not have the `messageType` | The message is dead at once with `ERR_QUEUE_MESSAGE_INVALID`; the handler is never run, and `onDead` runs with `message: null`. |
| The queue's storage fails | The worker keeps running, backs its claims off (250ms doubling to 30s), and recovers on its own. |

## One record per delivery

Each delivery, `onDead` included, is one unit of work and writes one
`queue.delivery` record when it ends. It carries `telo.queue.message.id`,
`telo.queue.delivery.attempt`, what the handler added with
`Log.setUnitAttributes`, `telo.unit.id`, `telo.unit.outcome`,
`telo.unit.duration`, `error.type` on a `rejected` or `failed` delivery, the
failure itself as the record's `err`, and `telo.queue.delivery.disposition`.
Every line logged during the delivery carries the same `telo.unit.id`.

| How the delivery ended | Outcome | Severity | `disposition` |
| --- | --- | --- | --- |
| The handler returned | `ok` | `debug` | `completed`, or `deferred` when handed back by `defer` |
| Lease lost or not renewable, message cancelled, shutdown | `cancelled` | `debug` | none |
| The attempt failed and will be retried | by the failure: `rejected` for a coded one (`ERR_QUEUE_TIMEOUT` among them), `failed` for an uncoded one | `warn` | `retried` |
| Dead-lettered | by the failure that ended the message | `warn` | `dead` |
| `onDead` failed or timed out | by the `onDead` failure | `warn` | `dying` |
| Delivering failed unexpectedly | by the failure | `error` | none |

`disposition` states only what the storage confirmed: when the storage call
fails it is absent, a separate record reports the failure, and a message that
could not be marked dead reads "Attempt failed; it will be retried". A message
claimed while the worker was stopping is handed back without running anything,
so it is no unit and writes no `queue.delivery` record. A `Queue.Drain`'s four
counts equal its records grouped by disposition; lines the drain call logs
itself belong to its caller's unit.

## Deferring

`defer` is how a handler's answer reschedules its own message: "not ready, ask
again in ten seconds", or a slot reserved for it on a shared resource. Over
`result` (what the handler returned, typed from its output contract), `message`
and `delivery`, it yields a `Telo.Duration` (from the store's now), a
`Telo.Timestamp`, or null. A value hands the message back visible at that time
with its attempt given back, so deferring never uses up `retry.attempts`, and
each replica asking for the same slot respects it without sleeping. A past
instant or zero duration makes the message visible at once. A failed attempt is
never deferred, and a `defer` that yields anything else fails the attempt with
`ERR_QUEUE_DEFER_INVALID`, retried like any failure.

## Draining a queue

`Queue.Drain` is a `Telo.Operation` with every key of `Queue.Worker`, a `Telo.Service`,
but `idPrefix` (both take the delivery rules from the named shape `Queue.Consumer`,
which holds them once). It starts claiming and
returns when this process has nothing in flight and the store answers that the
queue holds no message pending, scheduled for later (a retry's backoff or a
`defer` included) or running — on any replica. A message the handler enqueues
while it runs is processed before the drain returns; a drain that finds the
queue empty returns at once. It holds the kernel while it runs, and a
cancellation hands unfinished work back as a worker's shutdown does.

Its one call input, `idPrefix`, scopes the call: only messages whose id starts
with it are claimed, and the drain returns once none of those is pending,
scheduled or running, whatever else the queue holds.

```yaml
- name: finishTenant
  invoke: !ref backfill
  inputs: { idPrefix: acme/ }
```

Name it as a target, or invoke it from a step, to run a finite job. When it
returns, its output reports `completed`, `deferred`, `retried` and `dead` — the
outcomes of that call's own run, so concurrent calls on one drain each count
only their own. A dead message is not work, so it does not hold a drain open. A message parked
behind a dead one in a grouped queue is still pending to the store, so a drain
of a grouped queue holding a dead message waits until it is requeued or
cancelled. A drain that keeps finding work left with nothing it can claim (fifteen idle polls in a row, some twelve seconds) logs one warning, event `queue.drain.blocked`, saying so and naming that cause; it keeps waiting.

## Retries

`retry` is the shared retry policy: `attempts` re-attempts after the first try,
the n-th waiting `initialDelay × factor^(n-1)` capped by `maxDelay` (250ms and
32s when omitted), spread by `jitter: full` unless it is `none`. The wait is not
slept by the worker: it is stored as the message's visibility time, so a
re-attempt may run on any worker, and nothing is lost if this one stops.

`retryAfter` is CEL over the failure (`error`): a duration replaces the backoff
for the next attempt, capped by `maxDelay` and never jittered; `null` keeps it.
`telo check` types `error.data` against the handler's declared throws plus
`ERR_QUEUE_TIMEOUT` and `ERR_QUEUE_LEASE_EXPIRED`, and warns about a
`nonRetryable` code none of them can raise. Listing `ERR_QUEUE_LEASE_EXPIRED`
dead-letters a message the first time an attempt's lease lapses.

## Dead messages

A dead message is never delivered again and is kept — whatever the queue's
`retention`. On an addressable queue it can be found with `Queue.List`
(`state: dead`), brought back with `Queue.Requeue` once whatever made it fail is
fixed (its attempts reset), or dropped with `Queue.Cancel`.

`onDead` runs at least once before a message is marked dead: if this process
dies after `onDead` returned and before the message is marked, the next claim
runs `onDead` again.

## Ordering

A queue promises no order. A backend whose queue kind declares `groupBy` (the
`Queue.GroupBy` shape — a path over `message`, such as
`!path "message.customerId"`) delivers the messages of one group one at a time,
in enqueue order; different groups are delivered in parallel. A dead message
holds its group until it is requeued or cancelled, so later messages of the
group wait rather than overtake it.

## Tracing

Each delivery is its own span, named `<worker> deliver`, opened in a fresh root
context. Its `span_id` is the record's `telo.unit.id`, its attributes are the
record's (the `telo.unit.*` ones aside) and its outcome the record's. When the
message was enqueued while tracing was on, the span continues that trace: the
delivery is a child of the span that enqueued it.
