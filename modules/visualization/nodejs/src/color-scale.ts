/** What colour a value stands for, and what a legend says of it. */

import type { ChannelOrigins } from "./channel-origins.js";
import { scaleMismatch } from "./chart-failure.js";
import { endsInOrder, type DeclaredScale } from "./declared-scale.js";
import type { ChartTheme } from "./scene-contract.js";
import { shareOf } from "./value-share.js";

export interface LegendBand {
  readonly key: string;
  readonly color: string;
  /** Written by the scale itself, as a threshold's is; otherwise the value, written as its channel is. */
  readonly label: string | undefined;
  readonly value: unknown;
}

/** Colours running into each other: from the first stop's value to the last's. */
export interface LegendRamp {
  readonly stops: readonly { readonly value: number; readonly color: string }[];
  readonly at: (value: number) => string;
}

export interface ColorScale {
  /** Told apart by name, so each is a series a viewer can hide. */
  readonly categorical: boolean;
  readonly declared: DeclaredScale | undefined;
  /** A value of the chart's own rows; refuses one the scale has no colour for. */
  include(value: unknown): void;
  color(value: unknown): string;
  /** The name of the band a value is in, where the scale names bands. */
  bandOf(value: unknown): string | undefined;
  /** The place of a category among them; 0 on a scale of amounts. */
  order(value: unknown): number;
  readonly bands: readonly LegendBand[];
  readonly ramp: LegendRamp | undefined;
}

const HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

function mix(from: string, to: string): (share: number) => string {
  const ends = [from, to].map((color) => {
    const parts = HEX.exec(color);
    if (!parts) throw new RangeError(`the ends of a colour scale are #rrggbb, not ${JSON.stringify(color)}`);
    return parts.slice(1).map((part) => Number.parseInt(part, 16));
  }) as [number[], number[]];
  return (share) =>
    `#${ends[0].map((start, at) => Math.round(start + (ends[1][at]! - start) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** Black or white, whichever is read on a colour; undefined on one written as anything but `#rrggbb`. */
export function inkOn(color: string): string | undefined {
  const parts = HEX.exec(color);
  if (!parts) return undefined;
  const [red, green, blue] = parts.slice(1).map((part) => (Number.parseInt(part, 16) / 255) ** 2) as [number, number, number];
  // Where the contrast with either is alike.
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.18 ? "#000000" : "#ffffff";
}

const clamp = (share: number): number => (share > 0 ? Math.min(1, share) : 0);

/** The colours of categories, in the order they come or are written in. */
class OrdinalColors implements ColorScale {
  readonly categorical = true;
  readonly ramp = undefined;
  private readonly held = new Map<string, LegendBand & { order: number }>();
  private readonly pinned: Readonly<Record<string, string>>;

  constructor(
    readonly declared: DeclaredScale | undefined,
    private readonly palette: readonly string[],
  ) {
    const { domain, colors } = (declared?.declared ?? {}) as { readonly domain?: unknown; readonly colors?: unknown };
    this.pinned = (colors ?? {}) as Record<string, string>;
    if (Array.isArray(domain)) for (const value of domain) this.include(value);
  }

  include(value: unknown): void {
    if (value === null || value === undefined) return;
    if (typeof value === "object") throw scaleMismatch("color", value, "ordinal");
    const key = String(value);
    if (this.held.has(key)) return;
    const order = this.held.size;
    const color = Object.hasOwn(this.pinned, key) ? this.pinned[key]! : this.palette[order % this.palette.length]!;
    this.held.set(key, { key, color, label: undefined, value, order });
  }

  color(value: unknown): string {
    this.include(value);
    return this.held.get(String(value))!.color;
  }

  bandOf(): undefined {}

  order(value: unknown): number {
    this.include(value);
    return this.held.get(String(value))?.order ?? this.held.size;
  }

  get bands(): readonly LegendBand[] {
    return [...this.held.values()];
  }
}

function amount(value: unknown, scale: "sequential" | "diverging" | "threshold"): number {
  const number = typeof value === "bigint" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) throw scaleMismatch("color", value, scale);
  return number;
}

/** A colour for an amount: one pale to strong, or two meeting at a midpoint. */
class AmountColors implements ColorScale {
  readonly categorical = false;
  readonly bands = [];
  private readonly domain: { readonly min: number | undefined; readonly midpoint: number | undefined; readonly max: number | undefined };
  private low = Number.POSITIVE_INFINITY;
  private high = Number.NEGATIVE_INFINITY;
  private readonly below: (share: number) => string;
  private readonly above: (share: number) => string;

  constructor(
    private readonly name: "sequential" | "diverging",
    readonly declared: DeclaredScale | undefined,
    theme: ChartTheme,
  ) {
    const { min, midpoint, max } = declared?.domain ?? {};
    const end = (value: unknown): number | undefined => (value === undefined ? undefined : amount(value, name));
    this.domain = { ...endsInOrder(end(min), end(max)), midpoint: end(midpoint) };
    const [low, middle, high] = theme.diverging;
    this.below = mix(low, middle);
    this.above = name === "diverging" ? mix(middle, high) : mix(...theme.sequential);
  }

  include(value: unknown): void {
    if (value === null || value === undefined) return;
    const at = amount(value, this.name);
    this.low = Math.min(this.low, at);
    this.high = Math.max(this.high, at);
  }

  private get ends(): { low: number; middle: number; high: number } {
    const middle = this.name === "diverging" ? (this.domain.midpoint ?? 0) : undefined;
    const none = this.low > this.high;
    let low = this.domain.min ?? (none ? (middle ?? 0) : Math.min(this.low, middle ?? this.low));
    let high = this.domain.max ?? (none ? (middle ?? 1) : Math.max(this.high, middle ?? this.high));
    // An end written past every value is where the scale starts or stops.
    if (this.domain.min === undefined) low = Math.min(low, high);
    else high = Math.max(low, high);
    if (middle === undefined) return { low, middle: low, high };
    // Where the colours meet is part of the scale, written ends beyond it or not: both a value's side and the legend are read from it.
    return { low: Math.min(low, middle), middle, high: Math.max(high, middle) };
  }

  color(value: unknown): string {
    const at = amount(value, this.name);
    const { low, middle, high } = this.ends;
    // Below the first amount is as pale as the first, which on a diverging scale can be the midpoint.
    if (at < middle) return low === middle ? this.above(0) : this.below(clamp(shareOf(at, low, middle)));
    // One amount alone is as strong as any.
    return this.above(high === middle ? (this.name === "diverging" ? 0 : 1) : clamp(shareOf(at, middle, high)));
  }

  bandOf(): undefined {}

  order(): number {
    return 0;
  }

  get ramp(): LegendRamp | undefined {
    if (this.low > this.high && (this.domain.min === undefined || this.domain.max === undefined)) return undefined;
    const { low, middle, high } = this.ends;
    const values = this.name === "diverging" ? [low, middle, high] : [low, high];
    return { stops: [...new Set(values)].map((value) => ({ value, color: this.color(value) })), at: (value) => this.color(value) };
  }
}

/** A band of values from a bound up to the next one. */
export interface ColorBand {
  readonly from: number;
  readonly color: string;
  readonly label: string;
}

class ThresholdColors implements ColorScale {
  readonly categorical = false;
  readonly ramp = undefined;
  private readonly thresholds: readonly ColorBand[];

  constructor(readonly declared: DeclaredScale) {
    this.thresholds = [...((declared.declared.thresholds ?? []) as ColorBand[])].sort((a, b) => a.from - b.from);
  }

  private at(value: unknown): ColorBand {
    const number = amount(value, "threshold");
    const band = this.thresholds.filter(({ from }) => number >= from).at(-1);
    if (band === undefined) throw scaleMismatch("color", value, "threshold");
    return band;
  }

  include(value: unknown): void {
    if (value !== null && value !== undefined) this.at(value);
  }

  color(value: unknown): string {
    return this.at(value).color;
  }

  bandOf(value: unknown): string | undefined {
    return value === null || value === undefined ? undefined : this.at(value).label;
  }

  order(): number {
    return 0;
  }

  get bands(): readonly LegendBand[] {
    return this.thresholds.map(({ from, color, label }) => ({ key: String(from), color, label, value: from }));
  }
}

/** A scale written on `color` that places values and gives none a colour. */
class NoColors implements ColorScale {
  readonly categorical = false;
  readonly ramp = undefined;
  readonly bands = [];
  constructor(readonly declared: DeclaredScale) {}
  include(value: unknown): void {
    if (value !== null && value !== undefined) throw scaleMismatch("color", value, this.declared.name);
  }
  color(value: unknown): string {
    throw scaleMismatch("color", value, this.declared.name);
  }
  bandOf(): undefined {}
  order(): number {
    return 0;
  }
}

/** The scale written, or the one the type of the first channel that has one calls for. */
export function colorScale(
  declared: DeclaredScale | undefined,
  channels: readonly (ChannelOrigins & { readonly firstValue: unknown })[],
  theme: ChartTheme,
): ColorScale {
  if (declared !== undefined) {
    if (declared.name === "ordinal") return new OrdinalColors(declared, theme.palette);
    if (declared.name === "sequential" || declared.name === "diverging") return new AmountColors(declared.name, declared, theme);
    return declared.name === "threshold" ? new ThresholdColors(declared) : new NoColors(declared);
  }
  const deciding = channels.find(({ claims }) => claims) ?? channels[0];
  const type = deciding?.type ?? (typeof deciding?.firstValue === "number" ? "number" : "category");
  return type === "number" ? new AmountColors("sequential", undefined, theme) : new OrdinalColors(undefined, theme.palette);
}

