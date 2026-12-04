import type { AnyValue, MetricExemplar, NumberDataPoint } from "@telorun/sdk";
import type { IngestMetric, IngestRequest, IngestScope, SummaryDataPoint } from "@telorun/metrics";
import { OtlpDecodeError } from "./otlp-decode-error.js";
import {
  asBool, asBytes, asDouble, asInt32, asInt64, asMessage, asSint32, asString, asUint64, doubleOf,
  packedFixed64, packedVarint, readFields, uint64Of, type Field,
} from "./protobuf-reader.js";
import { checkHistogram, countOf, present, temporalityOf } from "./otlp-metric-checks.js";

/**
 * An OTLP/protobuf `ExportMetricsServiceRequest` as one ingest request per
 * `ResourceMetrics`. Field numbers are those of `opentelemetry/proto/metrics/v1`
 * and `common/v1`.
 */
export function decodeMetricsProtobuf(body: Uint8Array): IngestRequest[] {
  return readFields(body)
    .filter((field) => field.number === 1)
    .map((field) => decodeResourceMetrics(asMessage(field)));
}

const MAX_VALUE_DEPTH = 32;

function decodeResourceMetrics(fields: Field[]): IngestRequest {
  const resource = fields.find((f) => f.number === 1);
  const attributes = resource ? keyValues(asMessage(resource), 1) : {};
  const scopes: IngestScope[] = [];
  for (const field of fields.filter((f) => f.number === 2)) {
    const scopeFields = asMessage(field);
    const scope = scopeFields.find((f) => f.number === 1);
    const scopeMessage = scope ? asMessage(scope) : [];
    const name = scopeMessage.find((f) => f.number === 1);
    const version = scopeMessage.find((f) => f.number === 2);
    const metrics = scopeFields.filter((f) => f.number === 2).flatMap((f) => decodeMetric(asMessage(f)));
    scopes.push({
      scope: { name: name ? asString(name) : "", ...(version && asString(version) !== "" ? { version: asString(version) } : {}) },
      metrics,
    });
  }
  return { resource: { attributes }, scopes };
}

function decodeMetric(fields: Field[]): IngestMetric[] {
  const text = (n: number) => {
    const f = fields.find((x) => x.number === n);
    return f ? asString(f) : "";
  };
  const head = { name: text(1), description: text(2), unit: text(3) };
  if (head.name === "") throw new OtlpDecodeError("a metric has no name");
  const data = fields.find((f) => [5, 7, 9, 10, 11].includes(f.number));
  if (!data) return [];
  const message = asMessage(data);
  const points = (n: number) => message.filter((f) => f.number === n).map(asMessage);
  const temporality = () => {
    const t = message.find((f) => f.number === 2);
    return temporalityOf(t ? asInt32(t) : 0, head.name);
  };
  switch (data.number) {
    case 5:
      return [{ ...head, type: "gauge", points: present(points(1).map((p) => numberPoint(p, head.name))) }];
    case 7: {
      const monotonic = message.find((f) => f.number === 3);
      return [{
        ...head,
        type: "sum",
        isMonotonic: monotonic ? asBool(monotonic) : false,
        temporality: temporality(),
        points: present(points(1).map((p) => numberPoint(p, head.name))),
      }];
    }
    case 9:
      return [{
        ...head,
        type: "histogram",
        temporality: temporality(),
        points: points(1).map((p) => histogramPoint(p, head.name)),
      }];
    case 10:
      return [{
        ...head,
        type: "exponentialHistogram",
        temporality: temporality(),
        points: points(1).map((p) => exponentialPoint(p, head.name)),
      }];
    default:
      return [{ ...head, type: "summary", points: points(1).map((p) => summaryPoint(p, head.name)) }];
  }
}

function common(fields: Field[], attributesField: number, exemplarsField: number | undefined, name: string) {
  const time = fields.find((f) => f.number === 3);
  const start = fields.find((f) => f.number === 2);
  const timeUnixNano = time ? asUint64(time) : 0n;
  if (timeUnixNano === 0n) throw new OtlpDecodeError(`a data point of "${name}" has no timestamp`);
  return {
    attributes: keyValues(fields, attributesField),
    startTimeUnixNano: start ? asUint64(start) : 0n,
    timeUnixNano,
    exemplars: exemplarsField === undefined ? [] : fields.filter((f) => f.number === exemplarsField).map((f) => exemplar(asMessage(f))),
  };
}

/** A number point, or `undefined` for one flagged as holding no recorded value. */
function numberPoint(fields: Field[], name: string): NumberDataPoint | undefined {
  const flags = fields.find((f) => f.number === 8);
  if (flags !== undefined && (asInt32(flags) & 1) === 1) return undefined;
  const asDoubleField = fields.find((f) => f.number === 4);
  const asIntField = fields.find((f) => f.number === 6);
  const value = asDoubleField ? asDouble(asDoubleField) : asIntField ? Number(asInt64(asIntField)) : undefined;
  if (value === undefined) throw new OtlpDecodeError(`a data point of "${name}" has no value`);
  return { ...common(fields, 7, 5, name), value };
}

function histogramPoint(fields: Field[], name: string) {
  const sum = fields.find((f) => f.number === 5);
  const min = fields.find((f) => f.number === 11);
  const max = fields.find((f) => f.number === 12);
  const count = fields.find((f) => f.number === 4);
  return checkHistogram(name, {
    ...common(fields, 9, 8, name),
    count: count ? countOf(asUint64(count)) : 0,
    sum: sum ? asDouble(sum) : 0,
    ...(min ? { min: asDouble(min) } : {}),
    ...(max ? { max: asDouble(max) } : {}),
    bucketCounts: packedFixed64(fields, 6).map((b) => countOf(uint64Of(b))),
    explicitBounds: packedFixed64(fields, 7).map(doubleOf),
  });
}

function exponentialPoint(fields: Field[], name: string) {
  const sum = fields.find((f) => f.number === 5);
  const min = fields.find((f) => f.number === 12);
  const max = fields.find((f) => f.number === 13);
  const count = fields.find((f) => f.number === 4);
  const scale = fields.find((f) => f.number === 6);
  const zero = fields.find((f) => f.number === 7);
  const buckets = (n: number) => {
    const f = fields.find((x) => x.number === n);
    const inner = f ? asMessage(f) : [];
    const offset = inner.find((x) => x.number === 1);
    return {
      offset: offset ? asSint32(offset) : 0,
      bucketCounts: packedVarint(inner, 2).map((b) => countOf(b)),
    };
  };
  return {
    ...common(fields, 1, 11, name),
    count: count ? countOf(asUint64(count)) : 0,
    sum: sum ? asDouble(sum) : 0,
    ...(min ? { min: asDouble(min) } : {}),
    ...(max ? { max: asDouble(max) } : {}),
    scale: scale ? asSint32(scale) : 0,
    zeroCount: zero ? countOf(asUint64(zero)) : 0,
    positive: buckets(8),
    negative: buckets(9),
  };
}

function summaryPoint(fields: Field[], name: string): SummaryDataPoint {
  const base = common(fields, 7, undefined, name);
  const count = fields.find((f) => f.number === 4);
  const sum = fields.find((f) => f.number === 5);
  return {
    ...base,
    count: count ? countOf(asUint64(count)) : 0,
    sum: sum ? asDouble(sum) : 0,
    quantiles: fields
      .filter((f) => f.number === 6)
      .map((f) => {
        const q = asMessage(f);
        const quantile = q.find((x) => x.number === 1);
        const value = q.find((x) => x.number === 2);
        return { quantile: quantile ? asDouble(quantile) : 0, value: value ? asDouble(value) : 0 };
      }),
  };
}

function exemplar(fields: Field[]): MetricExemplar {
  const time = fields.find((f) => f.number === 2);
  const asDoubleField = fields.find((f) => f.number === 3);
  const asIntField = fields.find((f) => f.number === 6);
  const span = fields.find((f) => f.number === 4);
  const trace = fields.find((f) => f.number === 5);
  const filtered = keyValues(fields, 7);
  return {
    value: asDoubleField ? asDouble(asDoubleField) : asIntField ? Number(asInt64(asIntField)) : 0,
    timeUnixNano: time ? asUint64(time) : 0n,
    traceId: trace ? Buffer.from(asBytes(trace)).toString("hex") : "",
    spanId: span ? Buffer.from(asBytes(span)).toString("hex") : "",
    ...(Object.keys(filtered).length > 0 ? { filteredAttributes: filtered } : {}),
  };
}

/** The `KeyValue` fields of `number` in `fields`, as a record. */
function keyValues(fields: Field[], number: number): Record<string, AnyValue> {
  const out: Record<string, AnyValue> = {};
  for (const field of fields.filter((f) => f.number === number)) {
    const kv = asMessage(field);
    const key = kv.find((f) => f.number === 1);
    const value = kv.find((f) => f.number === 2);
    out[key ? asString(key) : ""] = value ? anyValue(asMessage(value), 0) : null;
  }
  return out;
}

function anyValue(fields: Field[], depth: number): AnyValue {
  if (depth > MAX_VALUE_DEPTH) throw new OtlpDecodeError("an attribute value is nested too deeply");
  const field = fields[fields.length - 1];
  if (!field) return null;
  switch (field.number) {
    case 1:
      return asString(field);
    case 2:
      return asBool(field);
    case 3: {
      const n = asInt64(field);
      return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
    }
    case 4:
      return asDouble(field);
    case 5:
      return asMessage(field).filter((f) => f.number === 1).map((f) => anyValue(asMessage(f), depth + 1));
    case 6: {
      const out: Record<string, AnyValue> = {};
      for (const [key, value] of Object.entries(keyValues(asMessage(field), 1))) out[key] = value;
      return out;
    }
    case 7:
      return asBytes(field);
    default:
      return null;
  }
}
