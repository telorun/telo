# Lifecycle of an alert

## Identity

An alert is its **label set**. Two posts with equal labels are one alert, whatever their annotations; the order of labels does not matter. Each alert has two identifiers derived from its labels alone, so they are the same on every replica and for every episode of the alert:

- `id` — `alt_` and 22 base62 characters, what the operations take (`Acknowledge { alert }`);
- `fingerprint` — 16 hex characters, as alert managers show it.

Groups (`agr_…`), silences (`sil_…`) and notifications (`ntf_…`) have ids of the same width.

## Firing and resolving

`PostAlerts` takes a list of alerts. For each one:

- a label set that is not firing **starts firing** (`AlertFired`), its `startsAt` the posted one or now;
- a firing one **stays firing**: its annotations and `generatorURL` are replaced and its `endsAt` moves;
- a post whose `endsAt` has passed **resolves it now** (`AlertResolved`, `reason: posted`).

Every firing alert has an end. Posted without `endsAt`, it is now plus the manager's `resolveTimeout` (default `5m`), so a producer that keeps posting keeps it firing, and one that stops lets it resolve. The dispatcher resolves every alert whose end has passed (`AlertResolved`, `reason: ended`). A resolved alert that is posted again fires again, under the same id.

## Silences

`Silence { matchers, startsAt?, endsAt, createdBy, comment }` mutes every alert all its matchers match while `startsAt <= now < endsAt`. It is refused (`SILENCE_INVALID`, with a `reason`) when it ends before it starts, ends in the past, or its matchers would match every alert (every matcher admits the empty string). `ExpireSilence { id }` ends it now (`SilenceExpired`, `reason: requested`); one whose end passes is announced by the dispatcher (`reason: ended`). Each silence's end is announced exactly once. `SILENCE_NOT_FOUND` names an id that is unknown or already ended.

## Inhibition

An inhibit rule mutes alerts matching its `targetMatchers` while an alert matching its `sourceMatchers` fires, when the two have equal values for every label in `equal` (absent on both counts as equal). An alert never inhibits itself, and a silenced alert still inhibits.

A silenced or inhibited alert keeps firing — `ListAlerts` shows it as `suppressed` with `silencedBy` / `inhibitedBy` — and is left out of every notification, as if it did not fire.

## Acknowledgement

`Acknowledge` takes one firing alert by `alert` id, or every firing alert its `matchers` match, with an `actor` (`{ kind: user | system, id }`) and an optional `comment`. An acknowledged alert still fires and is still shown to receivers (with `acknowledged: true`), but it stops its group's repeat notifications and escalation; a group whose every firing alert is acknowledged notifies with status `acknowledged` (only integrations with `sendAcknowledged` are told). `Unacknowledge` undoes it. Resolving clears the acknowledgement. `ALERT_NOT_FOUND` names an `alert` id that is not firing; a manager that cannot acknowledge raises `ACKNOWLEDGEMENT_UNSUPPORTED`.

## Retention

What has ended is purged by the dispatcher once the store's `retention` has passed: a resolved alert once its groups have told their receivers it resolved, a silence after its end, a notification log entry after it was created (each default `120h`). A purge that removed anything is announced as `AlertsPurged` with the counts.

## Events

Every change is announced once, as the `Domain.Event` an application handles:

| Event | Announced by |
|---|---|
| `AlertFired` | `PostAlerts` |
| `AlertResolved` | `PostAlerts` (`posted`), the dispatcher (`ended`) |
| `AlertAcknowledged` | `Acknowledge` |
| `SilenceCreated` | `Silence` |
| `SilenceExpired` | `ExpireSilence` (`requested`), the dispatcher (`ended`) |
| `NotificationSent`, `NotificationFailed` | the dispatcher |
| `AlertsPurged` | the dispatcher |

An event is announced inside the transaction that made the change, so a handler writing to the same database commits or rolls back with it, and a failing handler rolls the change back. Across replicas the rows a change reads are locked, so two dispatchers never announce one change twice.
