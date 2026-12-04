# Routes

Every route is below the mount path and answers JSON, typed. A refusal is `application/problem+json` with the operation's `code`.

| Request | Answers |
| --- | --- |
| `GET /groups` | `{ groups: [{ id, labels, receiver, count, alerts }] }`; query `label`, `op` (default `=`), `value`, `state` (`all` default, `active`, `silenced`, `inhibited`, `acknowledged`). A group with no alert left by the filter is left out |
| `GET /alerts` | `{ alerts: [{ id, name, summary, labels, startsAt, state, receivers, silencedBy, inhibitedBy, acknowledgedBy }] }`; the same query, and `state=resolved` for resolved alerts still kept |
| `GET /timeline?alert=<id>` | `{ entries: [{ event, at, detail }] }`: `fired`, one `notified` per notification that carried the alert (oldest first), `acknowledged`, `resolved`. Reads the newest 1000 notifications. `404` for an unknown alert |
| `PUT /acknowledgement` | body `{ alert, comment? }` → `{ acknowledged: [id] }`; `404` unknown alert, `501` when the manager cannot acknowledge |
| `DELETE /acknowledgement?alert=<id>` | `{ unacknowledged: [id] }` |
| `GET /silences` | `{ silences: [{ id, matchers, startsAt, endsAt, createdBy, comment, state }] }` |
| `POST /silences` | body `{ matchers: [{ label, op, value }], duration, comment? }`, `duration` like `1h` (`ms`, `s`, `m`, `h`) from now → `201 { id }`; `422` `SILENCE_INVALID` |
| `POST /silences/preview` | body `{ matchers }` → `{ alerts }` as `GET /alerts`: the firing alerts the matchers select, which is what a silence with them mutes |
| `DELETE /silences?id=<id>` | `{ id }`; `404` for a silence that does not exist or has ended |
| `GET /receivers` | `{ receivers: [name] }`: the receivers of the alerts the manager holds and of its notification log |
| `GET /notifications` | `{ notifications, next }`; query `receiver`, `group`, `limit` (default 50), `cursor` |

These routes call the alerting operations, so every change is announced as for any producer. They are not the Alertmanager wire: mount `AlertingHttp.Api` for that.
