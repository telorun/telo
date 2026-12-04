# Mounting

```yaml
kind: MetricsUi.Api
metadata: { name: metricsApi }
source: !ref metricsStore   # any Metrics.Source
---
kind: Http.Server
# … mounts: [{ path: /api/metrics, mount: !ref metricsApi }]
```

Routes below the mount path, all JSON and typed: `GET /range` (`expr`, `from`, `to`, `step`), `/labels`, `/label-values` (`label`), `/metadata`, `/exemplars` (`expr`, `from`, `to`, `traceUrl`), `PUT /expression` (`{ expression }`, answering the canonical text), and the expression field's `POST /expression/parse` (`{ text }` → `{ value }`, the tree) and `POST /expression/format` (`{ value }` → `{ text }`). The mount path is the explorer's `basePath`.
