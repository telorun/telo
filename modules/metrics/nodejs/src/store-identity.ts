import { createHash } from "node:crypto";
import type { AnyValue } from "@telorun/sdk";

/** The text a value is identified by: object keys sorted, a bigint spelled as its digits. */
function canonical(value: AnyValue | undefined): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "bigint") return `${value}`;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (value instanceof Uint8Array) return JSON.stringify(Buffer.from(value).toString("base64"));
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const members = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, AnyValue>)[key])}`);
  return `{${members.join(",")}}`;
}

/** The target a series was measured on: Prometheus' `job` and `instance`, `""` when absent. */
export interface SeriesTarget {
  job: string;
  instance: string;
}

/**
 * The identity of a series: a digest of its instrument's name (compared
 * case-insensitively, as the runtime compares it), its scope, its target and its
 * attributes. Two requests naming one series agree on it however their attributes were
 * ordered; two replicas of one service differ in `instance`.
 */
export function seriesDigest(
  name: string,
  scope: { name: string; version?: string },
  target: SeriesTarget,
  attributes: Record<string, AnyValue>,
): string {
  const text = canonical({
    name: name.toLowerCase(),
    scope: { name: scope.name, version: scope.version ?? null },
    job: target.job,
    instance: target.instance,
    attributes,
  });
  return createHash("sha256").update(text).digest("hex");
}

/** The identity of one point: its series and its instant. Ingest is idempotent on it. */
export function pointKey(seriesDigestHex: string, timeUnixNano: bigint): string {
  return `${seriesDigestHex}@${timeUnixNano}`;
}
