import type { AnyValue, NumberDataPoint } from "@telorun/sdk";
import type { IngestRequest, SeriesDescriptor, StoredPoint } from "./store-contract.js";
import { seriesDigest, type SeriesTarget } from "./store-identity.js";
import { attributeText } from "./stored-series.js";

/** One series of an ingest request, as a store keeps it. */
export interface SeriesToStore {
  digest: string;
  descriptor: SeriesDescriptor;
  /** The request's points of this series, in the order they arrived. */
  points: StoredPoint[];
}

/** The resource attributes that name a target, and so are never `target_info`'s. */
const TARGET_ATTRIBUTES = ["service.name", "service.namespace", "service.instance.id"];

/**
 * The target a resource names — the OpenTelemetry → Prometheus mapping: `job` is
 * `service.namespace/service.name` (or `service.name` alone), `instance` is
 * `service.instance.id`, each `""` when absent.
 */
export function targetOf(resourceAttributes: Record<string, AnyValue>): SeriesTarget {
  const name = attributeText(resourceAttributes["service.name"] as AnyValue);
  const namespace = attributeText(resourceAttributes["service.namespace"] as AnyValue);
  const job = name === "" ? "" : namespace === "" ? name : `${namespace}/${name}`;
  return { job, instance: attributeText(resourceAttributes["service.instance.id"] as AnyValue) };
}

/**
 * The series a store keeps for `request`, the one derivation every store MUST store from:
 * each metric's points grouped by series (name, scope, target, attributes) in order of first
 * appearance, then — when the resource names a target and has other attributes — its
 * `target_info` series, one gauge point of value 1 at the latest instant the request holds.
 */
export function seriesToStore(request: IngestRequest): SeriesToStore[] {
  const target = targetOf(request.resource.attributes);
  const byDigest = new Map<string, SeriesToStore>();
  let latest: bigint | undefined;
  for (const { scope, metrics } of request.scopes) {
    for (const metric of metrics) {
      for (const point of metric.points as StoredPoint[]) {
        if (latest === undefined || point.timeUnixNano > latest) latest = point.timeUnixNano;
        const digest = seriesDigest(metric.name, scope, target, point.attributes);
        let held = byDigest.get(digest);
        if (!held) {
          const described = metric as { temporality?: "cumulative" | "delta"; isMonotonic?: boolean };
          const descriptor: SeriesDescriptor = {
            name: metric.name,
            scope,
            job: target.job,
            instance: target.instance,
            attributes: point.attributes,
            unit: metric.unit,
            description: metric.description,
            type: metric.type,
          };
          if (described.temporality !== undefined) descriptor.temporality = described.temporality;
          if (described.isMonotonic !== undefined) descriptor.isMonotonic = described.isMonotonic;
          held = { digest, descriptor, points: [] };
          byDigest.set(digest, held);
        }
        held.points.push(point);
      }
    }
  }
  const info = targetInfo(request, target, latest);
  if (info) byDigest.set(info.digest, info);
  return [...byDigest.values()];
}

function targetInfo(request: IngestRequest, target: SeriesTarget, at: bigint | undefined): SeriesToStore | undefined {
  if (at === undefined || (target.job === "" && target.instance === "")) return undefined;
  const attributes: Record<string, AnyValue> = {};
  for (const [key, value] of Object.entries(request.resource.attributes)) {
    if (!TARGET_ATTRIBUTES.includes(key)) attributes[key] = value;
  }
  if (Object.keys(attributes).length === 0) return undefined;
  const scope = { name: "" };
  const point: NumberDataPoint = { attributes: {}, startTimeUnixNano: at, timeUnixNano: at, exemplars: [], value: 1 };
  return {
    digest: seriesDigest("target_info", scope, target, attributes),
    descriptor: {
      name: "target_info",
      scope,
      job: target.job,
      instance: target.instance,
      attributes,
      unit: "",
      description: "",
      type: "gauge",
    },
    points: [{ ...point }],
  };
}
