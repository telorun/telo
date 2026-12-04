import type { AggregationTemporality, AnyValue, HistogramDataPoint, MetricExemplar, NumberDataPoint } from "@telorun/sdk";
import type { IngestMetric, IngestRequest, IngestScope, SummaryDataPoint } from "@telorun/metrics";
import { OtlpDecodeError } from "./otlp-decode-error.js";
import { checkHistogram, countOf, present, temporalityOf } from "./otlp-metric-checks.js";

/**
 * An OTLP/JSON `ExportMetricsServiceRequest` as one ingest request per
 * `ResourceMetrics`. Names are the proto3 JSON mapping's (lowerCamelCase, the
 * original snake_case also accepted); a 64-bit integer is a decimal string or a
 * number, an enum an integer or its name, a double a number or `NaN` /
 * `Infinity` / `-Infinity`, an id hex text.
 */

type Json = Record<string, unknown>;

const MAX_VALUE_DEPTH = 32;

export function decodeMetricsJson(body: unknown): IngestRequest[] {
  const root = object(body, "the request");
  return list(root, "resourceMetrics", "the request").map((rm, i) => decodeResourceMetrics(object(rm, `resourceMetrics[${i}]`), `resourceMetrics[${i}]`));
}

function decodeResourceMetrics(rm: Json, where: string): IngestRequest {
  const resource = optionalObject(rm, "resource", where);
  const scopes: IngestScope[] = list(rm, "scopeMetrics", where).map((sm, i) => {
    const at = `${where}.scopeMetrics[${i}]`;
    const scopeMetrics = object(sm, at);
    const scope = optionalObject(scopeMetrics, "scope", at);
    const name = scope ? field(scope, "name") : undefined;
    const version = scope ? field(scope, "version") : undefined;
    return {
      scope: {
        name: typeof name === "string" ? name : "",
        ...(typeof version === "string" && version !== "" ? { version } : {}),
      },
      metrics: list(scopeMetrics, "metrics", at).flatMap((m, j) => decodeMetric(object(m, `${at}.metrics[${j}]`), `${at}.metrics[${j}]`)),
    };
  });
  return { resource: { attributes: resource ? keyValues(field(resource, "attributes"), `${where}.resource.attributes`) : {} }, scopes };
}

function decodeMetric(metric: Json, where: string): IngestMetric[] {
  const name = field(metric, "name");
  if (typeof name !== "string" || name === "") throw new OtlpDecodeError(`${where} has no name`);
  const description = field(metric, "description");
  const unit = field(metric, "unit");
  const head = { name, description: typeof description === "string" ? description : "", unit: typeof unit === "string" ? unit : "" };
  const data = (key: string) => optionalObject(metric, key, where);
  const points = (message: Json) => list(message, "dataPoints", where).map((p, i) => object(p, `${where}.dataPoints[${i}]`));
  const temporality = (message: Json): AggregationTemporality => temporalityOf(enumCode(field(message, "aggregationTemporality"), TEMPORALITY_NAMES, where), name);

  const gauge = data("gauge");
  if (gauge) return [{ ...head, type: "gauge", points: present(points(gauge).map((p) => numberPoint(p, name))) }];
  const sum = data("sum");
  if (sum) {
    return [{
      ...head,
      type: "sum",
      isMonotonic: field(sum, "isMonotonic") === true,
      temporality: temporality(sum),
      points: present(points(sum).map((p) => numberPoint(p, name))),
    }];
  }
  const histogram = data("histogram");
  if (histogram) return [{ ...head, type: "histogram", temporality: temporality(histogram), points: points(histogram).map((p) => histogramPoint(p, name)) }];
  const exponential = data("exponentialHistogram");
  if (exponential) {
    return [{ ...head, type: "exponentialHistogram", temporality: temporality(exponential), points: points(exponential).map((p) => exponentialPoint(p, name)) }];
  }
  const summary = data("summary");
  if (summary) return [{ ...head, type: "summary", points: points(summary).map((p) => summaryPoint(p, name)) }];
  return [];
}

const TEMPORALITY_NAMES: Record<string, number> = {
  AGGREGATION_TEMPORALITY_UNSPECIFIED: 0,
  AGGREGATION_TEMPORALITY_DELTA: 1,
  AGGREGATION_TEMPORALITY_CUMULATIVE: 2,
};

function common(point: Json, name: string) {
  const time = uint64(field(point, "timeUnixNano"), name);
  if (time === 0n) throw new OtlpDecodeError(`a data point of "${name}" has no timestamp`);
  return {
    attributes: keyValues(field(point, "attributes"), `a data point of "${name}"`),
    startTimeUnixNano: uint64(field(point, "startTimeUnixNano"), name),
    timeUnixNano: time,
    exemplars: list(point, "exemplars", name).map((e) => exemplar(object(e, `an exemplar of "${name}"`), name)),
  };
}

function numberPoint(point: Json, name: string): NumberDataPoint | undefined {
  if ((Number(field(point, "flags") ?? 0) & 1) === 1) return undefined;
  const asDouble = field(point, "asDouble");
  const asInt = field(point, "asInt");
  const value = asDouble !== undefined ? double(asDouble, name) : asInt !== undefined ? Number(int64(asInt, name)) : undefined;
  if (value === undefined) throw new OtlpDecodeError(`a data point of "${name}" has no value`);
  return { ...common(point, name), value };
}

function histogramPoint(point: Json, name: string): HistogramDataPoint {
  const min = field(point, "min");
  const max = field(point, "max");
  const sum = field(point, "sum");
  return checkHistogram(name, {
    ...common(point, name),
    count: countOf(uint64(field(point, "count"), name)),
    sum: sum === undefined ? 0 : double(sum, name),
    ...(min === undefined ? {} : { min: double(min, name) }),
    ...(max === undefined ? {} : { max: double(max, name) }),
    bucketCounts: arrayOf(field(point, "bucketCounts"), name).map((c) => countOf(uint64(c, name))),
    explicitBounds: arrayOf(field(point, "explicitBounds"), name).map((b) => double(b, name)),
  });
}

function exponentialPoint(point: Json, name: string) {
  const min = field(point, "min");
  const max = field(point, "max");
  const sum = field(point, "sum");
  const buckets = (key: string) => {
    const b = optionalObject(point, key, name);
    return {
      offset: b && field(b, "offset") !== undefined ? Number(field(b, "offset")) : 0,
      bucketCounts: b ? arrayOf(field(b, "bucketCounts"), name).map((c) => countOf(uint64(c, name))) : [],
    };
  };
  return {
    ...common(point, name),
    count: countOf(uint64(field(point, "count"), name)),
    sum: sum === undefined ? 0 : double(sum, name),
    ...(min === undefined ? {} : { min: double(min, name) }),
    ...(max === undefined ? {} : { max: double(max, name) }),
    scale: Number(field(point, "scale") ?? 0),
    zeroCount: countOf(uint64(field(point, "zeroCount"), name)),
    positive: buckets("positive"),
    negative: buckets("negative"),
  };
}

function summaryPoint(point: Json, name: string): SummaryDataPoint {
  const sum = field(point, "sum");
  return {
    ...common(point, name),
    count: countOf(uint64(field(point, "count"), name)),
    sum: sum === undefined ? 0 : double(sum, name),
    quantiles: list(point, "quantileValues", name).map((q) => {
      const v = object(q, `a quantile of "${name}"`);
      return { quantile: double(field(v, "quantile") ?? 0, name), value: double(field(v, "value") ?? 0, name) };
    }),
  };
}

function exemplar(e: Json, name: string): MetricExemplar {
  const asDouble = field(e, "asDouble");
  const asInt = field(e, "asInt");
  const filtered = keyValues(field(e, "filteredAttributes"), `an exemplar of "${name}"`);
  const span = field(e, "spanId");
  const trace = field(e, "traceId");
  return {
    value: asDouble !== undefined ? double(asDouble, name) : asInt !== undefined ? Number(int64(asInt, name)) : 0,
    timeUnixNano: uint64(field(e, "timeUnixNano"), name),
    traceId: typeof trace === "string" ? trace.toLowerCase() : "",
    spanId: typeof span === "string" ? span.toLowerCase() : "",
    ...(Object.keys(filtered).length > 0 ? { filteredAttributes: filtered } : {}),
  };
}

function keyValues(value: unknown, where: string): Record<string, AnyValue> {
  const out: Record<string, AnyValue> = {};
  if (value === undefined || value === null) return out;
  if (!Array.isArray(value)) throw new OtlpDecodeError(`${where} is not a list of key-value pairs`);
  for (const entry of value) {
    const kv = object(entry, where);
    const key = field(kv, "key");
    if (typeof key !== "string") throw new OtlpDecodeError(`${where} holds an attribute with no key`);
    out[key] = anyValue(field(kv, "value"), where, 0);
  }
  return out;
}

function anyValue(value: unknown, where: string, depth: number): AnyValue {
  if (depth > MAX_VALUE_DEPTH) throw new OtlpDecodeError(`${where} holds an attribute value nested too deeply`);
  if (value === undefined || value === null) return null;
  const v = object(value, where);
  const string = field(v, "stringValue");
  if (string !== undefined) return String(string);
  const bool = field(v, "boolValue");
  if (bool !== undefined) return bool === true;
  const int = field(v, "intValue");
  if (int !== undefined) {
    const n = int64(int, where);
    return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
  }
  const dbl = field(v, "doubleValue");
  if (dbl !== undefined) return double(dbl, where);
  const array = field(v, "arrayValue");
  if (array !== undefined) return list(object(array, where), "values", where).map((item) => anyValue(item, where, depth + 1));
  const kvlist = field(v, "kvlistValue");
  if (kvlist !== undefined) return keyValues(field(object(kvlist, where), "values"), where);
  const bytes = field(v, "bytesValue");
  if (typeof bytes === "string") return new Uint8Array(Buffer.from(bytes, "base64"));
  return null;
}

// ---------------------------------------------------------------- scalars

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function field(from: Json, name: string): unknown {
  return from[name] ?? from[snake(name)];
}

function object(value: unknown, where: string): Json {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new OtlpDecodeError(`${where} is not an object`);
  return value as Json;
}

function optionalObject(from: Json, name: string, where: string): Json | undefined {
  const value = field(from, name);
  return value === undefined || value === null ? undefined : object(value, `${where}.${name}`);
}

function list(from: Json, name: string, where: string): unknown[] {
  const value = field(from, name);
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new OtlpDecodeError(`${where}.${name} is not a list`);
  return value;
}

function arrayOf(value: unknown, where: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new OtlpDecodeError(`a list in "${where}" is not a list`);
  return value;
}

function int64(value: unknown, where: string): bigint {
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  throw new OtlpDecodeError(`"${where}" holds ${JSON.stringify(value)} where a 64-bit integer is expected`);
}

function uint64(value: unknown, where: string): bigint {
  if (value === undefined || value === null) return 0n;
  const n = int64(value, where);
  if (n < 0n) throw new OtlpDecodeError(`"${where}" holds a negative number where an unsigned integer is expected`);
  return n;
}

function double(value: unknown, where: string): number {
  if (typeof value === "number") return value;
  if (value === "NaN") return NaN;
  if (value === "Infinity") return Infinity;
  if (value === "-Infinity") return -Infinity;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  throw new OtlpDecodeError(`"${where}" holds ${JSON.stringify(value)} where a number is expected`);
}

function enumCode(value: unknown, names: Record<string, number>, where: string): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "string" && names[value] !== undefined) return names[value]!;
  throw new OtlpDecodeError(`${where} holds ${JSON.stringify(value)} where an enum is expected`);
}
