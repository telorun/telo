import { durationNanos, integerInput, isCelDuration } from "@telorun/sdk";
import type { SourceLimits, StoreSettings } from "./store-contract.js";

const DEFAULT_MAX_SERIES = 10_000;
const DEFAULT_MAX_SAMPLES = 50_000_000;

/** A duration slot's value in milliseconds: a duration value, or the integer milliseconds the slot also takes. */
function durationMs(value: unknown, describe: string): number {
  if (isCelDuration(value)) return Number(durationNanos(value) / 1_000_000n);
  const ms = integerInput(value);
  if (ms === undefined) throw new Error(`${describe} is not a duration`);
  return ms;
}

interface SourceDeclaration {
  maxSeries?: unknown;
  maxSamples?: unknown;
}

interface StoreDeclaration extends SourceDeclaration {
  retention?: unknown;
  downsampling?: readonly { resolution: unknown; after: unknown; retention: unknown }[];
  maxSeriesPerMetric?: unknown;
}

/** A `Metrics.Source`'s limits as its declaration states them. */
export function sourceLimitsOf(resource: SourceDeclaration): SourceLimits {
  return {
    maxSeries: integerInput(resource.maxSeries) ?? DEFAULT_MAX_SERIES,
    maxSamples: integerInput(resource.maxSamples) ?? DEFAULT_MAX_SAMPLES,
  };
}

/** A `Metrics.Store`'s retention, tiers and series limit as its declaration states them. */
export function storeSettingsOf(resource: StoreDeclaration): StoreSettings {
  return {
    retentionMs: durationMs(resource.retention, "Store 'retention'"),
    downsampling: (resource.downsampling ?? []).map((tier, index) => ({
      resolutionMs: durationMs(tier.resolution, `Store 'downsampling[${index}].resolution'`),
      afterMs: durationMs(tier.after, `Store 'downsampling[${index}].after'`),
      retentionMs: durationMs(tier.retention, `Store 'downsampling[${index}].retention'`),
    })),
    maxSeriesPerMetric: integerInput(resource.maxSeriesPerMetric) ?? 0,
  };
}
