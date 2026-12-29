# Changelog

## 0.6.0 - 2026-12-29
### Added
* A notification whose receiver fails with a code marked `retryable: false` is `failed` at once instead of after 8 attempts.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-26
### Added
* Breaking for a receiver invoked directly: `Alerting.Notification` has a required `id`, the same on every attempt and equal to `ListNotifications`' id; pass `idempotencyKey: !cel "notification.id"` where a target takes a key.
### Fixed
* A notification is handed over at most 8 times, lapsed claims included, then fails with `ERR_DELIVERY_LEASE_EXPIRED` when the last claim lapsed.
* An edited receiver target is reached by the running alerts under `telo run --watch`.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.2.0 - 2026-12-07
### Added
* New alerting module: an alert manager inside the application. Alerting.PostAlerts deduplicates alerts by labels; Alerting.StoredManager routes them through a tree of matchers, groups and paces notifications (groupWait, groupInterval, repeatInterval), mutes them with silences, inhibit rules and time windows read in a time zone, and keeps acknowledgements; Alerting.Receiver delivers each notification through named integrations whose inputs are typed CEL over the notification; Alerting.EscalationPolicy tells more receivers while a group goes unacknowledged; Alerting.Dispatcher delivers at least once, in order, with retries, from any number of replicas over one Alerting.Store. Every change is announced as a domain event inside its transaction.
* The store contract documents how a store whose writes ride a connection makes a handler's statements and outbox enqueues on that connection join an alert's change: its kind enlists the connection into the zone keyed on the store.
### Fixed
* An application whose only target is `Alerting.Dispatcher` stays up while the dispatcher runs, rather than exiting at once with the process out of work.
