import { InvokeError } from "@telorun/sdk";
import { isMetricsStore } from "@telorun/metrics";

/** An RFC 3339 instant, to nanoseconds; `extra` adds sub-millisecond nanoseconds. */
function nanos(text: string, extra = 0): bigint {
  return BigInt(Date.parse(text)) * 1_000_000n + BigInt(extra);
}

function pointOf(type: string, raw: any) {
  const time = nanos(raw.time, raw.nanos);
  const common = {
    attributes: raw.attributes ?? {},
    startTimeUnixNano: nanos(raw.start ?? raw.time),
    timeUnixNano: time,
    exemplars: (raw.exemplars ?? []).map((e: any) => ({
      value: e.value,
      timeUnixNano: nanos(e.time),
      traceId: e.traceId,
      spanId: e.spanId,
    })),
  };
  switch (type) {
    case "sum":
    case "gauge":
      return { ...common, value: raw.value };
    case "histogram":
      return {
        ...common,
        count: raw.count,
        sum: raw.sum,
        ...(raw.min === undefined ? {} : { min: raw.min }),
        ...(raw.max === undefined ? {} : { max: raw.max }),
        bucketCounts: raw.bucketCounts,
        explicitBounds: raw.explicitBounds,
      };
    case "exponentialHistogram":
      return {
        ...common,
        count: raw.count,
        sum: raw.sum,
        scale: raw.scale,
        zeroCount: raw.zeroCount,
        positive: raw.positive,
        negative: raw.negative,
      };
    case "summary":
      return { ...common, count: raw.count, sum: raw.sum, quantiles: raw.quantiles };
    default:
      throw new Error(`unknown metric type '${type}'`);
  }
}

/** An instant as `<RFC 3339 to the millisecond> +<nanoseconds>ns`, text that no reader mistakes for a number. */
const instantText = (v: bigint) => `${new Date(Number(v / 1_000_000n)).toISOString()} +${v % 1_000_000n}ns`;
/** Plain JSON of a stored value: every instant as text, every other integer as a decimal string. */
function plain(value: unknown, key = ""): any {
  if (typeof value === "bigint") return key.endsWith("UnixNano") ? instantText(value) : value.toString();
  if (Array.isArray(value)) return value.map((item) => plain(item, key));
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, plain(v, k)]));
  }
  return value;
}

export const Ingest = {
  create: async (resource: any, ctx: any) => ({
    invoke: async (inputs: any) => {
      const store = ctx.resolveRef(resource.store, isMetricsStore, () => "Ingest: 'store'", "Metrics.Store");
      const outcome = await store.ingest({
        resource: { attributes: {} },
        scopes: [
          {
            scope: inputs.scope,
            metrics: inputs.metrics.map((metric: any) => ({
              name: metric.name,
              description: metric.description ?? "",
              unit: metric.unit ?? "",
              type: metric.type,
              ...(metric.temporality ? { temporality: metric.temporality } : {}),
              ...(metric.isMonotonic === undefined ? {} : { isMonotonic: metric.isMonotonic }),
              points: metric.points.map((point: any) => pointOf(metric.type, point)),
            })),
          },
        ],
      });
      return { accepted: outcome.accepted, duplicates: outcome.duplicates, rejected: outcome.rejected.map((r: any) => ({ name: r.name, points: r.points, reason: r.reason })) };
    },
    snapshot: () => ({}),
  }),
};

export const Read = {
  create: async (resource: any, ctx: any) => ({
    invoke: async (inputs: any) => {
      const store = ctx.resolveRef(resource.store, isMetricsStore, () => "Read: 'store'", "Metrics.Store");
      const result = await store.readPoints({
        names: inputs.names,
        matchers: [],
        startUnixNano: nanos(inputs.start),
        endUnixNano: nanos(inputs.end),
        maxSeries: 1000,
        maxPoints: 100000,
      });
      if (result.exceeded) throw new InvokeError("ERR_FIXTURE_EXCEEDED", `read exceeded ${result.exceeded}`);
      const series = plain(result.series).sort((a: any, b: any) =>
        JSON.stringify([a.name, a.attributes]).localeCompare(JSON.stringify([b.name, b.attributes])),
      );
      return { series };
    },
    snapshot: () => ({}),
  }),
};
