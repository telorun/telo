/** Why a chart cannot be drawn. It is shown in place of the chart; nothing is drawn in part. */
export class ChartFailure extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly data: Readonly<Record<string, unknown>>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ChartFailure";
  }
}

export const SCALE_MISMATCH = "ERR_VISUALIZATION_SCALE_MISMATCH";
/** A mark in coordinates it cannot be drawn in. */
export const COORDINATES_MISMATCH = "ERR_VISUALIZATION_COORDINATES_MISMATCH";

/** What a value has no place on. */
export type ScaleName =
  | "linear"
  | "logarithmic"
  | "time"
  | "band"
  | "point"
  | "ordinal"
  | "sequential"
  | "diverging"
  | "threshold"
  | "angular"
  /** Longitudes and latitudes, in degrees. */
  | "geographic"
  /** Sizes that add up: areas, widths, lengths. */
  | "proportional";

/** A value as a sentence names it: a text in quotes, a number bare. */
function named(value: unknown): string {
  return typeof value === "number" || typeof value === "bigint" ? String(value) : (JSON.stringify(value) ?? String(value));
}

export function scaleMismatch(channel: string, value: unknown, scale: ScaleName): ChartFailure {
  const article = /^[ao]/.test(scale) ? "an" : "a";
  return new ChartFailure(`The value ${named(value)} of \`${channel}\` has no place on ${article} ${scale} scale.`, SCALE_MISMATCH, {
    channel,
    value: typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value)) ? String(value) : value,
    scale,
  });
}

/** Two amounts of a channel together, refused where no number is as large as that. */
export function added(sum: number, amount: number, channel: string, scale: ScaleName): number {
  const whole = sum + amount;
  if (!Number.isFinite(whole)) throw scaleMismatch(channel, whole, scale);
  return whole;
}
