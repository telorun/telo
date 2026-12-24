# alerting

An alert manager in your application. Anything — a workflow, a metrics rule, an external system over HTTP — posts alerts to it; it deduplicates them by labels, routes them through a tree of matchers, groups and paces notifications, mutes them with silences, inhibition and time windows, lets people acknowledge them, escalates what nobody acknowledges, and delivers every notification at least once, in order, from any number of replicas. Its semantics follow Prometheus Alertmanager wherever they overlap.

Import it as `Alerting`. It is a shared library (one instance per application) and takes no inputs:

```yaml
imports:
  Alerting: oci://ghcr.io/telorun/alerting@<version>
```

A store backend keeps the state; this module declares the contract and ships no backend of its own.

## Kinds

- **`Alerting.StoredManager`** — the manager, over an `Alerting.Store`: `store`, `route` (the root of the routing tree), `inhibitRules`, `resolveTimeout` (default `5m`) and an optional `externalUrl`, an `http` / `https` URL handed to receivers as `notification.externalUrl` (null when unset). A root route without `receiver` is refused before the app runs. It implements the abstract `Alerting.Manager`, which the operations take.
- **`Alerting.Dispatcher`** — a service that flushes the manager's due groups, delivers its notifications at least once with retries (up to 8 attempts, repeating one whose outcome is unknown), resolves alerts nobody re-posts, ends silences and purges what retention has passed. `concurrency` (default 4) bounds one replica; run as many replicas as you like.
- **`Alerting.Receiver`** — an operation that delivers one notification through one named integration: `integrations: { <name>: { invoke, inputs, sendResolved, sendAcknowledged } }`. `invoke` is any operation or task, `inputs` is CEL over `notification` (typed by `Alerting.Notification`, so a misspelled member is refused by `telo check`).
- **`Alerting.EscalationPolicy`** — who else is told, in turn, while a route's groups go unacknowledged: `steps: [{ after, receivers }]` and `repeat`.
- **`Alerting.TimeInterval`** — a recurring window (times, weekdays, days of month, months, years) read in a time zone (`location`); a route names it under `muteTimeIntervals` or `activeTimeIntervals`.
- **Operations** — each takes `manager:` and is invoked with inputs:
  - `Alerting.PostAlerts` `{ alerts }` → each alert's `id`, `fingerprint` and `status`.
  - `Alerting.ListAlerts`, `Alerting.ListAlertGroups`, `Alerting.ListSilences`, `Alerting.ListNotifications` (the notification log, newest first, paged by `cursor`; a `StoredManager` only).
  - `Alerting.Silence` → `{ id }`, `SILENCE_INVALID` for one ending before it starts, in the past, or muting every alert; `Alerting.ExpireSilence` `{ id }`, `SILENCE_NOT_FOUND`.
  - `Alerting.Acknowledge` / `Alerting.Unacknowledge` `{ alert | matchers, actor, comment? }` → the alerts changed; `ALERT_NOT_FOUND` for an `alert` id that is not firing, `ACKNOWLEDGEMENT_UNSUPPORTED` from a manager that cannot acknowledge.
- **`Alerting.Store`** — the abstract a backend implements, with `retention` (`resolvedAlerts`, `silences`, `notifications`, each default `120h`).
- **Shapes** — `Alerting.Route`, `Alerting.Matcher` (`label`, `op` `=` `!=` `=~` `!~`, `value`; patterns are RE2, anchored), `Alerting.InhibitRule`, `Alerting.PostableAlert`, `Alerting.Notification`.
- **Events** — `Alerting.AlertFired`, `AlertResolved`, `AlertAcknowledged`, `SilenceCreated`, `SilenceExpired`, `NotificationSent`, `NotificationFailed`, `AlertsPurged`, each a `Domain.Event` an application handles with a `Domain.Handler`. Each is announced once per change, inside the change's transaction: a failing handler rolls the change back.

## Example

```yaml
kind: Telo.Application
metadata: { name: Ops, version: 1.0.0 }
imports:
  Alerting: oci://ghcr.io/telorun/alerting@<version>
  AlertStore: oci://registry.acme.dev/alerting-store@1.0.0  # any Alerting.Store backend
  Http: oci://ghcr.io/telorun/http-client@<version>
targets: [!ref dispatcher]
---
kind: AlertStore.Store
metadata: { name: store }
---
kind: Alerting.Receiver
metadata: { name: oncall }
integrations:
  chat:
    invoke: { kind: Http.Request, throwOnHttpError: true }
    sendResolved: true
    inputs:
      method: POST
      url: https://chat.acme.dev/hooks/ops
      body:
        text: !interpolate "[${{ notification.status }}] ${{ notification.groupLabels.alertname }}: ${{ size(notification.alerts) }} alert(s)"
---
kind: Alerting.Receiver
metadata: { name: lead }
integrations:
  sms:
    invoke: { kind: Http.Request, throwOnHttpError: true }
    inputs:
      method: POST
      url: https://sms.acme.dev/send
      body: { to: "+15550100", text: !cel "notification.groupLabels.alertname + ' is still firing'" }
---
kind: Alerting.EscalationPolicy
metadata: { name: ladder }
steps: [{ after: 15m, receivers: [!ref lead] }]
---
kind: Alerting.StoredManager
metadata: { name: alerts }
store: !ref store
externalUrl: https://ops.acme.dev/alerts
route:
  receiver: !ref oncall
  escalation: !ref ladder
  groupBy: [alertname, service]
  routes:
    - { matchers: [{ label: severity, op: "=", value: info }], repeatInterval: 24h }
---
kind: Alerting.Dispatcher
metadata: { name: dispatcher }
manager: !ref alerts
```

## Documentation

- [Lifecycle of an alert](docs/lifecycle.md) — identity, firing, resolving, silences, inhibition, acknowledgement, retention, events.
- [Routing](docs/routing.md) — the tree, `continue`, grouping, pacing, time windows.
- [Receivers and escalation](docs/receivers-and-escalation.md) — integrations, the notification, escalation policies.
- [Delivery](docs/delivery.md) — the queue, ordering, retries, replicas.
- [Store contract](docs/store-contract.md) — what a storage backend and a remote manager implement.
