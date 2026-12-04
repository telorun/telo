import type { MetricAttributes, MetricAttributeValue } from "@telorun/sdk";

/** A CEL integer arrives as a bigint; the meter takes numbers. */
export function numberOf(value: unknown): number {
  return typeof value === "bigint" ? Number(value) : (value as number);
}

function attributeValueOf(value: unknown): MetricAttributeValue {
  if (Array.isArray(value)) return value.map((item) => (typeof item === "bigint" ? Number(item) : item)) as MetricAttributeValue;
  return (typeof value === "bigint" ? Number(value) : value) as MetricAttributeValue;
}

/** An attribute map in the shapes the meter takes: integers as numbers. */
export function attributesOf(attributes: Record<string, unknown> | undefined): MetricAttributes | undefined {
  if (!attributes) return undefined;
  const result: Record<string, MetricAttributeValue> = {};
  for (const [key, value] of Object.entries(attributes)) result[key] = attributeValueOf(value);
  return result;
}
