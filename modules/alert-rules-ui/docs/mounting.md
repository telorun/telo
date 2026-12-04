# Mounting

```yaml
kind: AlertRulesUi.Api
metadata: { name: rulesApi }
ruler: !ref ruler              # an AlertRules.Ruler
---
kind: Http.Server
# … mounts: [{ path: /api/rules, mount: !ref rulesApi }]
```

Declare the mount at the top level and mount it by `!ref`. The mount path is the
page's `basePath`.

A mount that authenticates its callers (`authentication:` on the mount entry)
needs no more: the routes read `request.principal`. Without an
`authentication:` the server's default applies, which refuses anonymous
callers; write `authentication: { anonymous: allow }` for a page nobody signs in
to.
