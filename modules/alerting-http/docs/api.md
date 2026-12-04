# AlertingHttp.Api

A mount serving the Alertmanager v2 API below the path it is mounted at, over
an `Alerting.Manager`. `amtool`, Grafana and Prometheus servers post to and read
from it unchanged, in Alertmanager's wire shapes.

```yaml
kind: AlertingHttp.Api
metadata: { name: alertsApi }
manager: !ref manager
---
kind: Http.Server
metadata: { name: server }
listen: { port: 9093 }
mounts:
  - { path: /, mount: !ref alertsApi, authentication: { anonymous: allow } }
```

Keep the mount named, so it can be tested on its own.

## Endpoints

Every path is below `/api/v2`.

| Request | Does |
|---|---|
| `POST /alerts` | Posts a JSON list of postable alerts (`PostAlerts`); `200` with an empty body. |
| `GET /alerts` | Lists alerts; filters `active`, `silenced`, `inhibited`, `unprocessed`, `receiver` (a regular expression) and `filter` (repeated matcher syntax, `alertname="Down"`, `team=~"a|b"`). |
| `GET /alerts/groups` | Lists the alerts grouped by route, same filters. |
| `GET /silences`, `POST /silences` | Lists silences (`filter`); creates one, or — with an `id` — replaces it. |
| `GET /silence/{id}`, `DELETE /silence/{id}` | Reads or expires a silence. |
| `GET /receivers` | The receiver names. |
| `GET /status` | Cluster status, version and uptime. |
| `POST /acknowledgements`, `DELETE /acknowledgements` | Extension: acknowledge or unacknowledge alerts, by `alert` (fingerprint) or by `matchers`, with an optional `comment`. |
| `DELETE /acknowledgements/{alert}` | Extension: unacknowledge one alert. |

An error is a JSON string, as Alertmanager writes it; an unknown silence or
alert is `404` with an empty body. The acknowledgement endpoints answer errors
as problems (`application/problem+json`, with the operation's `code`):
`ACKNOWLEDGEMENT_UNSUPPORTED` is `501`.

## Compatibility and deviations

- Replacing a silence (`POST /silences` with an `id`) creates a new silence with a new id and expires the old one, as Alertmanager does.
- Receivers come from the manager when it can list them, else from the receivers of the alerts it holds.
- Alert fingerprints are computed from the labels; they have not been compared with a real Alertmanager's, and `amtool` itself was not run against this API — its request shapes (a JSON-list `POST /alerts` with an empty `generatorURL`, the silence body) are covered by the tests.

## Who acts

An acknowledgement made through a mount that authenticates its callers is made
by the request's principal (`user` or `service`, its subject as the id); where
the mount takes anonymous callers it is made by `{ kind: system, id: http }`.
