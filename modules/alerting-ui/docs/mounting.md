# Mounting

```yaml
kind: AlertingUi.Api
metadata: { name: alertsApi }
manager: !ref manager      # an Alerting.StoredManager
---
kind: Http.Server
# … mounts: [{ path: /api/alerting, mount: !ref alertsApi }]
```

Keep the mount named. The manager is an `Alerting.StoredManager`, because the timeline and the notification log read its store. The mount path is the console's `basePath`.

A mount that authenticates its callers (`authentication:` on the mount entry) needs no more: the routes read `request.principal`. Without an `authentication:` the server's default applies, which refuses anonymous callers; write `authentication: { anonymous: allow }` for a console nobody signs in to.
