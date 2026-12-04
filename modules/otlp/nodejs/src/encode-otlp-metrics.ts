import type {
  AnyValue,
  MetricBatch,
  MetricData,
  MetricExemplar,
  AggregationTemporality,
} from "@telorun/sdk";
import { withServiceName } from "./encode-otlp.js";
import { ProtobufWriter } from "./protobuf-writer.js";

/**
 * One export batch as an OTLP `ExportMetricsServiceRequest`, in either wire
 * encoding. The JSON form follows the same interop rules as the log and trace
 * encodings (`encode-otlp.ts`): 64-bit integers as decimal strings, ids as hex,
 * enums as integers, attributes as a `{ key, value }` list; a non-finite double
 * is the proto3 JSON text `NaN` / `Infinity` / `-Infinity`.
 */

/** `AggregationTemporality`. */
const TEMPORALITY: Record<AggregationTemporality, number> = { delta: 1, cumulative: 2 };

/** The batch's resource attributes with the sink's own laid over them, and a `service.name` where neither set one. */
export function resourceAttributesOf(
  batch: MetricBatch,
  configured: Record<string, AnyValue> | undefined,
): Record<string, AnyValue> {
  return withServiceName({ ...batch.resource.attributes, ...(configured ?? {}) });
}

// ---------------------------------------------------------------- JSON

export function toOtlpMetricsPayload(
  batch: MetricBatch,
  configured?: Record<string, AnyValue>,
): Record<string, unknown> {
  return {
    resourceMetrics: [
      {
        resource: { attributes: keyValues(resourceAttributesOf(batch, configured)) },
        scopeMetrics: batch.scopes.map(({ scope, metrics }) => ({
          scope: { name: scope.name, ...(scope.version === undefined ? {} : { version: scope.version }) },
          metrics: metrics.map(jsonMetric),
        })),
      },
    ],
  };
}

function jsonMetric(metric: MetricData): Record<string, unknown> {
  const head = { name: metric.name, description: metric.description, unit: metric.unit };
  switch (metric.type) {
    case "gauge":
      return { ...head, gauge: { dataPoints: metric.points.map(jsonNumberPoint) } };
    case "sum":
      return {
        ...head,
        sum: {
          dataPoints: metric.points.map(jsonNumberPoint),
          aggregationTemporality: TEMPORALITY[metric.temporality],
          isMonotonic: metric.isMonotonic,
        },
      };
    case "histogram":
      return {
        ...head,
        histogram: {
          dataPoints: metric.points.map((p) => ({
            attributes: keyValues(p.attributes),
            startTimeUnixNano: p.startTimeUnixNano.toString(),
            timeUnixNano: p.timeUnixNano.toString(),
            count: String(p.count),
            sum: jsonDouble(p.sum),
            bucketCounts: p.bucketCounts.map(String),
            explicitBounds: p.explicitBounds.map(jsonDouble),
            ...(p.min === undefined ? {} : { min: jsonDouble(p.min) }),
            ...(p.max === undefined ? {} : { max: jsonDouble(p.max) }),
            ...exemplarsJson(p.exemplars),
          })),
          aggregationTemporality: TEMPORALITY[metric.temporality],
        },
      };
    case "exponentialHistogram":
      return {
        ...head,
        exponentialHistogram: {
          dataPoints: metric.points.map((p) => ({
            attributes: keyValues(p.attributes),
            startTimeUnixNano: p.startTimeUnixNano.toString(),
            timeUnixNano: p.timeUnixNano.toString(),
            count: String(p.count),
            sum: jsonDouble(p.sum),
            scale: p.scale,
            zeroCount: String(p.zeroCount),
            positive: { offset: p.positive.offset, bucketCounts: p.positive.bucketCounts.map(String) },
            negative: { offset: p.negative.offset, bucketCounts: p.negative.bucketCounts.map(String) },
            ...(p.min === undefined ? {} : { min: jsonDouble(p.min) }),
            ...(p.max === undefined ? {} : { max: jsonDouble(p.max) }),
            ...exemplarsJson(p.exemplars),
          })),
          aggregationTemporality: TEMPORALITY[metric.temporality],
        },
      };
  }
}

function jsonNumberPoint(point: {
  attributes: Record<string, AnyValue>;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  value: number;
  exemplars: MetricExemplar[];
}): Record<string, unknown> {
  return {
    attributes: keyValues(point.attributes),
    startTimeUnixNano: point.startTimeUnixNano.toString(),
    timeUnixNano: point.timeUnixNano.toString(),
    asDouble: jsonDouble(point.value),
    ...exemplarsJson(point.exemplars),
  };
}

function exemplarsJson(exemplars: MetricExemplar[]): Record<string, unknown> {
  if (exemplars.length === 0) return {};
  return {
    exemplars: exemplars.map((e) => ({
      ...(Object.keys(e.filteredAttributes ?? {}).length === 0 ? {} : { filteredAttributes: keyValues(e.filteredAttributes!) }),
      timeUnixNano: e.timeUnixNano.toString(),
      asDouble: jsonDouble(e.value),
      spanId: e.spanId,
      traceId: e.traceId,
    })),
  };
}

function jsonDouble(value: number): number | string {
  if (Number.isFinite(value)) return value;
  return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity";
}

function keyValues(map: Record<string, AnyValue>): { key: string; value: unknown }[] {
  return Object.entries(map).map(([key, value]) => ({ key, value: jsonAnyValue(value) }));
}

function jsonAnyValue(value: AnyValue): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  switch (typeof value) {
    case "string":
      return { stringValue: value };
    case "boolean":
      return { boolValue: value };
    case "bigint":
      return { intValue: value.toString() };
    case "number":
      return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: jsonDouble(value) };
    default:
      break;
  }
  if (value instanceof Uint8Array) return { bytesValue: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(jsonAnyValue) } };
  return { kvlistValue: { values: keyValues(value as Record<string, AnyValue>) } };
}

// ---------------------------------------------------------------- protobuf

export function toOtlpMetricsProtobuf(batch: MetricBatch, configured?: Record<string, AnyValue>): Uint8Array {
  return new ProtobufWriter()
    .message(1, (resourceMetrics) => {
      resourceMetrics.message(1, (resource) => writeKeyValues(resource, 1, resourceAttributesOf(batch, configured)));
      for (const { scope, metrics } of batch.scopes) {
        resourceMetrics.message(2, (scopeMetrics) => {
          scopeMetrics.message(1, (s) => {
            s.string(1, scope.name);
            if (scope.version !== undefined) s.string(2, scope.version);
          });
          for (const metric of metrics) scopeMetrics.message(2, (m) => writeMetric(m, metric));
        });
      }
    })
    .finish();
}

function writeMetric(out: ProtobufWriter, metric: MetricData): void {
  out.string(1, metric.name);
  if (metric.description !== "") out.string(2, metric.description);
  if (metric.unit !== "") out.string(3, metric.unit);
  switch (metric.type) {
    case "gauge":
      out.message(5, (gauge) => {
        for (const p of metric.points) gauge.message(1, (dp) => writeNumberPoint(dp, p));
      });
      return;
    case "sum":
      out.message(7, (sum) => {
        for (const p of metric.points) sum.message(1, (dp) => writeNumberPoint(dp, p));
        sum.int(2, TEMPORALITY[metric.temporality]).bool(3, metric.isMonotonic);
      });
      return;
    case "histogram":
      out.message(9, (histogram) => {
        for (const p of metric.points) {
          histogram.message(1, (dp) => {
            writeKeyValues(dp, 9, p.attributes);
            dp.fixed64(2, p.startTimeUnixNano).fixed64(3, p.timeUnixNano).fixed64(4, p.count).double(5, p.sum);
            dp.packedFixed64(6, p.bucketCounts).packedDouble(7, p.explicitBounds);
            writeExemplars(dp, 8, p.exemplars);
            if (p.min !== undefined) dp.double(11, p.min);
            if (p.max !== undefined) dp.double(12, p.max);
          });
        }
        histogram.int(2, TEMPORALITY[metric.temporality]);
      });
      return;
    case "exponentialHistogram":
      out.message(10, (histogram) => {
        for (const p of metric.points) {
          histogram.message(1, (dp) => {
            writeKeyValues(dp, 1, p.attributes);
            dp.fixed64(2, p.startTimeUnixNano).fixed64(3, p.timeUnixNano).fixed64(4, p.count).double(5, p.sum);
            dp.sint32(6, p.scale).fixed64(7, p.zeroCount);
            dp.message(8, (b) => b.sint32(1, p.positive.offset).packedVarint(2, p.positive.bucketCounts));
            dp.message(9, (b) => b.sint32(1, p.negative.offset).packedVarint(2, p.negative.bucketCounts));
            writeExemplars(dp, 11, p.exemplars);
            if (p.min !== undefined) dp.double(12, p.min);
            if (p.max !== undefined) dp.double(13, p.max);
          });
        }
        histogram.int(2, TEMPORALITY[metric.temporality]);
      });
      return;
  }
}

function writeNumberPoint(
  out: ProtobufWriter,
  point: { attributes: Record<string, AnyValue>; startTimeUnixNano: bigint; timeUnixNano: bigint; value: number; exemplars: MetricExemplar[] },
): void {
  out.fixed64(2, point.startTimeUnixNano).fixed64(3, point.timeUnixNano).double(4, point.value);
  writeExemplars(out, 5, point.exemplars);
  writeKeyValues(out, 7, point.attributes);
}

function writeExemplars(out: ProtobufWriter, field: number, exemplars: MetricExemplar[]): void {
  for (const e of exemplars) {
    out.message(field, (m) => {
      if (e.filteredAttributes) writeKeyValues(m, 7, e.filteredAttributes);
      m.fixed64(2, e.timeUnixNano).double(3, e.value);
      m.bytes(4, Buffer.from(e.spanId, "hex")).bytes(5, Buffer.from(e.traceId, "hex"));
    });
  }
}

function writeKeyValues(out: ProtobufWriter, field: number, map: Record<string, AnyValue>): void {
  for (const [key, value] of Object.entries(map)) {
    out.message(field, (kv) => {
      kv.string(1, key);
      kv.message(2, (v) => writeAnyValue(v, value));
    });
  }
}

function writeAnyValue(out: ProtobufWriter, value: AnyValue): void {
  if (value === null || value === undefined) return;
  switch (typeof value) {
    case "string":
      out.string(1, value);
      return;
    case "boolean":
      out.bool(2, value);
      return;
    case "bigint":
      out.int(3, value);
      return;
    case "number":
      if (Number.isInteger(value)) out.int(3, value);
      else out.double(4, value);
      return;
    default:
      break;
  }
  if (value instanceof Uint8Array) {
    out.bytes(7, value);
    return;
  }
  if (Array.isArray(value)) {
    out.message(5, (array) => {
      for (const item of value) array.message(1, (v) => writeAnyValue(v, item));
    });
    return;
  }
  out.message(6, (list) => writeKeyValues(list, 1, value as Record<string, AnyValue>));
}
