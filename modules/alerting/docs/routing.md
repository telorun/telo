# Routing

A manager's `route` is the root of a tree of `Alerting.Route` nodes. Each node may set:

| Key | What it is |
|---|---|
| `matchers` | Every matcher must hold for an alert to take the route. |
| `continue` | After this route matches, try its later siblings too. |
| `receiver` | Who the route's notifications go to; required on the root. |
| `escalation` | An `Alerting.EscalationPolicy` for this route's groups. |
| `groupBy` | Labels whose values make a group; `["..."]` groups by every label, `[]` puts every alert of the route in one group. |
| `groupWait` | How long a new group waits before its first notification (default `30s`). |
| `groupInterval` | How long a group waits after a notification before telling of changes (default `5m`). |
| `repeatInterval` | How long before an unchanged, unacknowledged group is told again, and the pause between escalation rounds (default `4h`). |
| `muteTimeIntervals` | Windows during which the route tells nobody. |
| `activeTimeIntervals` | Windows outside which the route tells nobody. |
| `routes` | Child routes. |

## Matching

An alert the root's matchers do not admit is routed nowhere. Otherwise its children are tried in order; the first that matches takes the alert and the search stops, unless that child sets `continue`, in which case later siblings are tried as well. A route none of whose children match is itself the match. So one alert may be routed to several routes, each grouping and notifying it on its own.

## Inheritance

A child takes its parent's `receiver`, `groupBy` and the three intervals unless it sets its own. Its matchers, `continue` and time windows are its own, and so is `escalation`: a child route with no `escalation` has none, whatever its parent's.

## Groups

Each route groups the alerts it takes by the values of its `groupBy` labels; an alert missing a label groups as if it had none. A group is identified by its route and those values, so the same labels under two routes are two groups. A group notifies about all its alerts at once — `notification.groupLabels` are its labels, `commonLabels` / `commonAnnotations` what every alert of the notification shares.

## Pacing

- A new group waits `groupWait` before its first notification, so alerts that start together arrive together.
- After a notification, the group waits `groupInterval` before telling of anything new: an alert that started firing, one that resolved (to integrations with `sendResolved`), one that was acknowledged (to integrations with `sendAcknowledged`).
- An unchanged group with an unacknowledged firing alert is told again every `repeatInterval`.
- A group whose alerts have all resolved and been told of is removed.

## Time windows

An `Alerting.TimeInterval` holds `times` (`start` inclusive, `end` exclusive, `24:00` the end of the day, an end before the start spanning midnight), `weekdays`, `daysOfMonth` (negative counts from the month's end), `months` and `years`, each a list of values or `from:to` ranges; an absent list admits everything. All are read in `location`, an IANA time zone (default `UTC`), so `09:00–17:00` in `Europe/Warsaw` follows that zone's daylight saving.

While a route is inside one of its `muteTimeIntervals`, or outside every one of its `activeTimeIntervals`, its groups tell nobody and keep every alert, resolved ones included, for the first flush after the window.
