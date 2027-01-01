# AlertingUi.Admin

A composite drawn on a page, reading and writing the routes of an [`AlertingUi.Api`](mounting.md) mounted at `basePath`.

```yaml
kind: AlertingUi.Admin
metadata: { name: alerts }
basePath: /api/alerting
---
kind: Ui.Page
metadata: { name: alertsPage }
path: /alerts
title: Alerts
children:
  - { kind: Ui.Text, text: Alerts, style: title }
  - !ref alerts
```

What it draws, top to bottom:

| Part | Shows |
| --- | --- |
| Filter bar | a label, a comparison (`=`, `!=`, `=~`, `!~`), a value and a state (`all`, `active`, `silenced`, `inhibited`, `acknowledged`), kept in the address under `alertingFilter` |
| Alert groups | the groups the routing tree makes of the filtered alerts: labels, receiver, the alerts and their count |
| Alerts | each alert's id, name, state, summary, labels, receivers, who acknowledged it and when it started, with **Acknowledge** and **Unacknowledge** on every row |
| Timeline | the events of the alert whose id is entered, kept under `alertingTimeline`: fired, each notification, acknowledged, resolved |
| Silence form | a label, comparison, value, how long it lasts and a comment; **Create silence** sends it |
| Preview | the alerts the silence being entered would mute, read again as the form changes |
| Silences | each silence's matchers, state, comment, author and end, with **Expire** |
| Receivers | the receivers alerts are routed to |
| Notifications | the newest fifty notifications: receiver, integration, status, delivery state, attempts and last error |

An alert's state is one of `active`, `silenced`, `inhibited`, `acknowledged` or `resolved`; an acknowledged alert reads `acknowledged` whatever else mutes it. The state filter selects by what is true of the alert, so `silenced` lists every silenced alert and `acknowledged` every acknowledged one.

The silence form takes one matcher. A silence with several matchers is created through the API's `POST /silences`, or through `AlertingHttp.Api`.

The timeline is chosen by typing an alert's id, the first column of the alerts list; a composite adds no route of its own, so no row can link to one.
