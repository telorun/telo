# alerting-http

Serve an application's alerting over the Alertmanager v2 HTTP API, and drive
any server that speaks it.

- `AlertingHttp.Api` — a mount serving the v2 API (alerts, alert groups,
  silences, receivers, status) plus an acknowledgements extension: see
  [docs/api.md](docs/api.md).
- `AlertingHttp.Manager` — an `Alerting.Manager` reached over that API, whether
  the server is Telo or a real Alertmanager: see [docs/manager.md](docs/manager.md).

One import also gives the operations of [`alerting`](https://hub.telo.run/module/oci/ghcr.io/telorun/alerting/)
(`PostAlerts`, `ListAlerts`, `ListAlertGroups`, `Silence`, `ExpireSilence`,
`ListSilences`, `Acknowledge`, `Unacknowledge`) and its `PostableAlert` and
`Matcher` instances, so an alert front end needs one import.

```yaml
imports:
  AlertingHttp: oci://ghcr.io/telorun/alerting-http@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
```
