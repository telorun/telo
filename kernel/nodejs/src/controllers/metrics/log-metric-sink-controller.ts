import {
  parseLevelName,
  SEVERITY,
  TEARDOWN_LAST,
  type LevelName,
  type LogAttributes,
  type MetricBatch,
  type MetricSinkInstance,
  type ResourceInstance,
} from "@telorun/sdk";
import type { BuiltinControllerContext } from "../../internal-context.js";

/**
 * Controller for the `Telo.LogMetricSink` kernel built-in —
 * `kernel/specs/metrics.md` §5.2: every point of each batch becomes one
 * structured record through the logging pipeline, at the sink's `level`, its
 * message the metric's name and its attributes the point's beside the
 * `telo.metric.*` fields describing it.
 */

interface LogMetricSinkResource {
  metadata?: { name?: string };
  kind?: string;
  level?: string;
}

class LogMetricSink implements MetricSinkInstance {
  constructor(
    readonly sinkId: string,
    private readonly severity: number,
    private readonly ctx: BuiltinControllerContext,
  ) {}

  write(batch: MetricBatch): void {
    for (const { scope, metrics } of batch.scopes) {
      for (const metric of metrics) {
        const described: LogAttributes = {
          "telo.metric.name": metric.name,
          "telo.metric.type": metric.type,
          "telo.metric.unit": metric.unit,
          "telo.metric.scope": scope.name,
          ...("temporality" in metric ? { "telo.metric.temporality": metric.temporality } : {}),
        };
        for (const point of metric.points) {
          const values: LogAttributes =
            "value" in point
              ? { "telo.metric.value": point.value }
              : {
                  "telo.metric.count": point.count,
                  "telo.metric.sum": point.sum,
                  ...(point.min !== undefined ? { "telo.metric.min": point.min, "telo.metric.max": point.max! } : {}),
                  ...("bucketCounts" in point
                    ? { "telo.metric.bucket_counts": point.bucketCounts, "telo.metric.bounds": point.explicitBounds }
                    : {
                        "telo.metric.scale": point.scale,
                        "telo.metric.zero_count": point.zeroCount,
                        "telo.metric.positive": point.positive.bucketCounts,
                        "telo.metric.negative": point.negative.bucketCounts,
                      }),
                };
          this.ctx.log.log(
            this.severity,
            metric.name,
            {
              ...(point.attributes as LogAttributes),
              ...described,
              ...values,
              ...(point.exemplars.length > 0
                ? { "telo.metric.exemplar_trace_ids": point.exemplars.map((exemplar) => exemplar.traceId) }
                : {}),
            },
            { eventName: "telo.metric" },
          );
        }
      }
    }
  }

  async flush(): Promise<void> {}

  flushSync(): void {}

  async close(): Promise<void> {}
}

export async function create(
  resource: LogMetricSinkResource,
  ctx: BuiltinControllerContext,
): Promise<ResourceInstance> {
  const sinkId = resource.metadata?.name ?? resource.kind ?? "Telo.LogMetricSink";
  const severity = parseLevelName((resource.level ?? "info") as LevelName) ?? SEVERITY.info;
  const sink = new LogMetricSink(sinkId, severity, ctx);
  // The instance IS the sink: the kernel attaches it when `metrics.sinks` lists it.
  return Object.assign(sink, { teardownPriority: TEARDOWN_LAST }) as unknown as ResourceInstance;
}
