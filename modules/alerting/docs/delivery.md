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
- **retried** — the call failed; `NotificationFailed` with `retrying: true`, and the delivery is tried again after 0.5 s, doubling to at most 5 minutes.
- **failed** — the call failed its 8th attempt, or failed in a way no later attempt can fix (the integration is not declared — `INTEGRATION_NOT_FOUND` — or the receiver is no longer named by the routes); `NotificationFailed` with `retrying: false`.

The log keeps each notification with its state, attempts and last error; `ListNotifications` pages it, newest first, filtered by `group` or `receiver`.

## Replicas

Any number of dispatchers, in one process or many, may share a manager's store. A dispatcher **leases** each group it flushes and each delivery it attempts, with a fencing token, so two dispatchers never flush one group at once, and a flush whose lease was lost changes nothing. A notification's id is derived from its group, flush, receiver and integration, so a flush replayed after a rollback enqueues nothing twice. A delivery is attempted again only after its claim expires unsettled (a crash mid-call) — at least once means a receiver may, rarely, hear one notification twice, never two dispatchers delivering it as a matter of course.

Every instant is read from the kernel's clock once per operation, so a clock shifted with `TELO_HOST_CLOCK_START` moves every decision together.
