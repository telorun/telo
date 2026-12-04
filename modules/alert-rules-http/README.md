# alert-rules-http

Serve an application's alert rules over the Prometheus rules API, and manage
rule groups saved at run time over HTTP.

- `AlertRulesHttp.Api` — a mount serving `/api/v1/rules`, `/api/v1/alerts` and
  the group management under `/api/v1/rule-groups`: see [docs/api.md](docs/api.md).

```yaml
imports:
  AlertRulesHttp: oci://ghcr.io/telorun/alert-rules-http@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
```
