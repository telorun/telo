# Receivers and escalation

## Receivers

An `Alerting.Receiver` is an operation that delivers one notification through one named integration:

```yaml
kind: Alerting.Receiver
metadata: { name: oncall }
integrations:
  chat:
    invoke: !ref postToChat
    sendResolved: true
    inputs:
      text: !interpolate "${{ notification.status }}: ${{ notification.groupLabels.alertname }}"
      link: !cel "notification.externalUrl"
  pager:
    invoke: !ref page
    inputs: { summary: !cel "notification.commonAnnotations.summary" }
```

- `integrations` is a map from a name (a camelCase value name) to an integration; it needs at least one.
- `invoke` is any operation or task — an HTTP request, a mail sender, a `Telo.Sequence`. Its declared `inputType` is checked against `inputs` by `telo check`.
- `inputs` is evaluated over `notification` for each delivery. It is typed by `Alerting.Notification`, so `notification.bogus` is refused before the app runs.
- `sendResolved` / `sendAcknowledged` (default `false`) say whether the integration is also told when alerts it was told of resolve, or are all acknowledged. They plan what the manager sends; the receiver itself never reads them.

The manager calls a receiver with `{ notification, integration }`, once per integration and notification. The call evaluates that integration's `inputs`, invokes its target and returns null; the target's error passes through unchanged, and an integration name the receiver does not declare is `INTEGRATION_NOT_FOUND` (`data: { integration }`). A receiver can be invoked directly too, with a notification of your own, which carries an `id`.

The manager reads each integration's name and flags from the receiver's declaration and addresses every delivery by the integration's **name**, so reordering a receiver's integrations between runs leaves a queued delivery going to the same integration, and removing one makes its queued deliveries fail at once with `INTEGRATION_NOT_FOUND`.

## The notification

`Alerting.Notification` is what `inputs` reads:

| Member | What it is |
|---|---|
| `id` | The notification's own id (`ntf_…`), the same on every attempt and the `id` `ListNotifications` answers. Required, so a receiver invoked directly is handed one. |
| `status` | `firing` while an unacknowledged alert fires, `acknowledged` when every firing alert is acknowledged, else `resolved`. |
| `receiver` | The receiver's name. |
| `groupLabels` | The labels the group is keyed by. |
| `commonLabels`, `commonAnnotations` | What every alert of the notification shares. |
| `externalUrl` | The manager's `externalUrl`, or null. |
| `alerts` | Each alert: `id`, `fingerprint`, `status` (`firing` / `resolved`), `acknowledged`, `labels`, `annotations`, `startsAt`, `endsAt` (null while firing), `generatorURL`. |

A notification holds the group's firing alerts that are neither silenced nor inhibited, plus the resolved alerts being told of.

## Escalation

An `Alerting.EscalationPolicy` names who else is told, in turn, while a route's groups go unacknowledged. A route names it under `escalation`; it applies to that route only and is not inherited.

```yaml
kind: Alerting.EscalationPolicy
metadata: { name: ladder }
steps:
  - { after: 15m, receivers: [!ref lead] }
  - { after: 45m, receivers: [!ref director] }
repeat: 1
```

- The escalation starts with the group's first notification of a firing, unacknowledged alert (the route's own receiver is told as always).
- Each step's receivers are told, through every integration, once its `after` has passed since then.
- After the last step the steps run `repeat` more times (default 0), each round starting the route's `repeatInterval` after the previous one.
- It stops at the first flush with no firing, unacknowledged alert — every alert acknowledged or resolved. A later notification of a firing, unacknowledged alert starts it again from the first step.
- A receiver an escalation reached is afterwards told only of resolutions and acknowledgements its integrations ask for; it gets no repeat notifications of its own.
