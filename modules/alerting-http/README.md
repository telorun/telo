# alerting-http

Serve an application's alerting over the Alertmanager v2 HTTP API, and drive
any server that speaks it.

- `AlertingHttp.Api` — a mount serving the v2 API (alerts, alert groups,
  silences, receivers, status) plus an acknowledgements extension: see
  [docs/api.md](docs/api.md).
- `AlertingHttp.Manager` — an `Alerting.Manager` reached over that API, whether
  the server is Telo or a real Alertmanager: see [docs/manager.md](docs/manager.md).

Its import of [`alerting`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting/)
is marked `reexport: true`, so one import also gives the operations a manager
takes (`PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`,
`ExpireSilence`, `ListSilences`, `Acknowledge`, `Unacknowledge`), the
`PostableAlert` and `Matcher` shapes and the events those operations announce
(`AlertFired`, `AlertResolved`, `AlertAcknowledged`, `SilenceCreated`,
`SilenceExpired`): an alert front end needs one import. `Dispatcher` and
`ListNotifications` take a stored manager, which a remote one is not, so they
are not among them.

```yaml
imports:
  AlertingHttp: oci://ghcr.io/telorun/alerting-http@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
```
