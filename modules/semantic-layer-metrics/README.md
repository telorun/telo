# semantic-layer-metrics

Figures over an application's metrics, asked by name as figures over its database are: queue depth by minute, orders per hour, the 95th percentile latency by region. It is the metrics backend of [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/), so a dashboard draws them and an alerting rule watches them.

```yaml
imports:
  SemanticLayer: oci://ghcr.io/telorun/semantic-layer@<version>
  SemanticLayerMetrics: oci://ghcr.io/telorun/semantic-layer-metrics@<version>
```

## Why use this

- **One figure, one definition.** A dataset says once how a figure is computed; charts, filters and alerts ask for it by name.
- **Mistakes are refused before the application runs.** A dimension a metric does not declare, an expression that leaves several series, or a depth added up over time.
- **Totals add up.** A counter's growth is the same total at every bucket width.
- **It cannot run away.** A question past `limits.duration` or past the source's own limits is ended, and says so without speaking of samples.

## Kinds

| Kind | What it is |
| --- | --- |
| `SemanticLayerMetrics.Dataset` | A dataset over a metrics source |
| `SemanticLayerMetrics.ExpressionMeasure` | A figure computed from metric samples by an expression |

## Documentation

- [Datasets over metrics](docs/metrics-dataset.md)
- Ratios, running totals, comparisons, limits, caching and restrictions are the same for every dataset; see [`semantic-layer`](https://hub.telo.run/module/oci/ghcr.io/telorun/semantic-layer/).
