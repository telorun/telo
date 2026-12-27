# Delivery

An `Alerting.Dispatcher` does the manager's background work, in passes:

1. resolve every firing alert whose end has passed;
2. announce the end of every silence whose end has passed;
3. flush every due group — plan what each receiver integration is told, write each notification to the log and enqueue its delivery, in one transaction;
4. deliver the enqueued notifications;
5. purge what retention has passed (at least once a minute, and as often as the shortest retention).

Between passes it sleeps until the next thing is due — a group, a retry, an alert's end, a silence's end, the next purge — and wakes at once when an operation changes the manager in this process. While it runs it holds the application open, so an application whose only target is a dispatcher keeps dispatching; stopping it cancels the pass and the deliveries in flight (an abandoned delivery's lease lapses and it is tried again) and waits for them to settle. A pass's failure is logged and the next pass runs; nothing is lost, since every step's state is in the store.

## At least once, in order

Each notification has a delivery in the store's queue. Deliveries are ordered per **group, receiver and integration**: the next notification for one integration of one group is handed out only after the previous one is settled, so a receiver never hears `resolved` before the `firing` it resolves. Different integrations, receivers and groups are delivered independently, up to `concurrency` (default 4) at once per dispatcher.

A delivery is the call `receiver { notification, integration }`. It is settled as:

- **sent** — the call returned; `NotificationSent` is announced.
- **retried** — the call failed; `NotificationFailed` with `retrying: true`. An attempt whose outcome is unknown, such as a mail server that dropped the connection before replying, is repeated too: a duplicate alert is better than a missed one. The waits start at 0.5 s and double, to at most 5 minutes.
- **failed** — the 8th attempt failed, or its claim lapsed (`ERR_DELIVERY_LEASE_EXPIRED`), or no later attempt can succeed (the integration is not declared — `INTEGRATION_NOT_FOUND` — or the receiver is no longer named by the routes, or the call failed with a code its kind marks `retryable: false`, such as `ERR_HTTP_EGRESS_DENIED`); `NotificationFailed` with `retrying: false`. `failed` does not prove that nothing arrived: read `lastError`.

A receiver can therefore hear one notification up to 8 times. `notification.id` is the same each time: pass it wherever the target takes an idempotency key (`idempotencyKey: !cel "notification.id"`). A service whose key names an incident rather than a message takes the alert's own `id` instead. Give each effect an integration of its own, since a failing integration repeats everything it does. Do not wrap an integration in `Idempotency.Once`: the delivery is already claimed and recorded, and a guard still held after a crash answers `in-flight`, which counts as delivered. For an effect that must never be repeated and takes no key, catch its unknown failure in the integration's own `Telo.Sequence` and return.

The log keeps each notification with its state, attempts and last error; `ListNotifications` pages it, newest first, filtered by `group` or `receiver`.

## Replicas

Any number of dispatchers, in one process or many, may share a manager's store. A dispatcher **leases** each group it flushes and each delivery it attempts, with a fencing token, so two dispatchers never flush one group at once, and a flush whose lease was lost changes nothing. A notification's id is derived from its group, flush, receiver and integration, so a flush replayed after a rollback enqueues nothing twice. A delivery whose dispatcher stopped mid-call is handed out again once its 2-minute claim lapses, and that counts as an attempt.

Every instant is read from the kernel's clock once per operation, so a clock shifted with `TELO_HOST_CLOCK_START` moves every decision together.
