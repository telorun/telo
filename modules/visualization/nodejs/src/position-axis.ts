/**
 * The scale of `x` or `y`. A value is first read into a coordinate, a number of its own kind (an
 * amount, an instant, the index of a category), which refuses what the scale has no place for.
 * Marks widen the domain by coordinates; once the drawn length is known a coordinate has a position.
 */

import { tickIncrement, ticks } from "d3-array";
import { scaleLinear, scaleLog } from "d3-scale";
import { scaleMismatch, type ScaleName } from "./chart-failure.js";
import type { ScaleDomain } from "./chart-input.js";
import { endsInOrder, type DeclaredScale } from "./declared-scale.js";
import { timeTicks } from "./time-ticks.js";
import { instantOf } from "./value-writer.js";
import { DAY, UNITS, type CalendarUnit, type ZoneCalendar } from "./zone-calendar.js";

export type AxisName = "x" | "y";

/** How far a category's strip or a value's bar reaches, before its length is known. */
const POINT_WIDTH = 0.6;
/** However many a scale asks for: past this no axis has a pixel for each. */
const MOST_TICKS = 200;
/** A bar over a continuous axis is never wider than this, in pixels. */
export const WIDEST_BAR = 64;

/** In lengths of the axis: a value further outside a written domain is drawn as if it were there, which no eye tells and a picture can hold. */
const FURTHEST = 1e6;

/** The nearest number to one no double holds: the largest there is, or on a logarithmic axis the smallest above zero. */
const holdable = (value: number): number => Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, value));
const aboveZero = (value: number): number => Math.max(Number.MIN_VALUE, value);

/** A stretch of positions, the smaller first. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

interface AxisOptions {
  readonly name: AxisName;
  readonly declared: DeclaredScale | undefined;
  /** What it covers where the scale writes no domain. */
  readonly domain?: ScaleDomain;
  /** On a map: how far from zero its degrees reach. */
  readonly degrees?: number | undefined;
  readonly calendar: ZoneCalendar;
}

export abstract class PositionAxis {
  readonly name: AxisName;
  readonly declared: DeclaredScale | undefined;
  abstract readonly kind: ScaleName;
  /** A strip or place per category, rather than a stretch of values. */
  abstract readonly categorical: boolean;
  protected start = 0;
  protected end = 0;

  constructor(options: AxisOptions) {
    this.name = options.name;
    this.declared = options.declared;
  }

  /** Where a value stands; undefined for no value, or a category the domain does not hold. `widen` lets a new category take a place. */
  abstract coordinate(channel: string, value: unknown, widen?: boolean): number | undefined;
  /** Widens the domain to a coordinate, unless it is written. */
  abstract include(coordinate: number): void;
  /** Fixes the domain, once every mark has widened it; `count` is about how many ticks fit, 0 where none is drawn and its ends need not be round. */
  abstract settle(count: number): void;
  abstract get empty(): boolean;
  abstract inside(coordinate: number): boolean;
  abstract position(coordinate: number): number;
  /** The nearest coordinate, for a pointer. */
  abstract invert(position: number): number | undefined;
  /** What the bar standing at a coordinate takes of the axis; `distance` is the smallest between two of its mark. */
  abstract span(coordinate: number, distance: number | undefined): Span;
  /** Coordinates that hold the whole of such a bar. */
  abstract reach(coordinate: number, distance: number | undefined): readonly number[];
  abstract get ticks(): readonly number[];
  abstract get bandwidth(): number;

  place(start: number, end: number): void {
    this.start = start;
    this.end = end;
  }

  get length(): number {
    return Math.abs(this.end - this.start);
  }
}

/** The bar's stretch from one position towards another, no longer than the widest. */
function towards(from: number, to: number, centred: boolean, widest: number): Span {
  const size = Math.min(Math.abs(to - from), widest);
  if (centred) {
    const middle = (from + to) / 2;
    return { from: middle - size / 2, to: middle + size / 2 };
  }
  return to >= from ? { from, to: from + size } : { from: from - size, to: from };
}

export class ContinuousAxis extends PositionAxis {
  readonly categorical = false;
  readonly kind: "linear" | "logarithmic" | "time";
  /** Set where an angle takes the place of a length, and pixels no longer bound a bar. */
  widestBar = WIDEST_BAR;
  /** What stands along the axis with a width of its own: a text at one of its places is written over its middle. */
  standing: { middle(coordinate: number): number | undefined } | undefined;
  private readonly calendar: ZoneCalendar;
  private readonly degrees: number | undefined;
  private readonly pinned: { readonly min: number | undefined; readonly max: number | undefined };
  private low = Number.POSITIVE_INFINITY;
  private high = Number.NEGATIVE_INFINITY;
  /** The coarsest unit every instant starts. */
  private finest: CalendarUnit = "year";
  private weekly = true;
  private readonly instants = new Set<number>();
  private stoodOn = false;
  private readonly read = new Map<unknown, number>();
  private marks: readonly number[] = [];
  private fraction: (coordinate: number) => number = () => 0.5;
  private inverse: ((fraction: number) => number) | undefined;

  constructor(kind: "linear" | "logarithmic" | "time", options: AxisOptions) {
    super(options);
    this.kind = kind;
    this.calendar = options.calendar;
    this.degrees = options.degrees;
    const domain = options.declared?.domain ?? options.domain;
    this.pinned = endsInOrder(this.coordinate(options.name, domain?.min), this.coordinate(options.name, domain?.max));
  }

  coordinate(channel: string, value: unknown, _widen?: boolean): number | undefined {
    if (value === null || value === undefined) return undefined;
    if (this.kind === "time") {
      // A mark asks for the instant of a row more than once, and reading a text is the slow part.
      let at = this.read.get(value);
      if (at !== undefined) return at;
      at = typeof value === "string" ? instantOf(value, this.calendar) : undefined;
      if (at === undefined) throw scaleMismatch(channel, value, this.kind);
      this.read.set(value, at);
      return at;
    }
    const number = typeof value === "bigint" ? Number(value) : value;
    if (typeof number !== "number" || !Number.isFinite(number) || (this.kind === "logarithmic" && number <= 0)) {
      throw scaleMismatch(channel, value, this.degrees === undefined ? this.kind : "geographic");
    }
    if (this.degrees !== undefined && Math.abs(number) > this.degrees) throw scaleMismatch(channel, value, "geographic");
    return number;
  }

  include(coordinate: number): void {
    // A sum has a place as little as an amount that large; on a map a strip reaches past its value, a sum of degrees further.
    if (!Number.isFinite(coordinate)) throw scaleMismatch(this.name, coordinate, this.kind);
    if (this.degrees !== undefined && Math.abs(coordinate) > 2 * this.degrees) throw scaleMismatch(this.name, coordinate, "geographic");
    if (coordinate < this.low) this.low = coordinate;
    if (coordinate > this.high) this.high = coordinate;
  }

  /** Widens the domain to an instant a value stands at, not one that only makes room: ticks are no finer than these. */
  includeValue(coordinate: number): void {
    this.include(coordinate);
    if (this.kind !== "time" || this.finest === "second" || this.instants.has(coordinate)) return;
    this.instants.add(coordinate);
    const starting = this.calendar.unitStarting(coordinate);
    const unit = starting === "week" ? "day" : starting;
    if (UNITS.indexOf(unit) < UNITS.indexOf(this.finest)) this.finest = unit;
    this.weekly &&= this.calendar.startsWeek(this.calendar.dayOf(coordinate));
  }

  /** Bars or areas grow from the axis: from zero, or on a logarithmic one, which has none, from a power below them all. */
  standOn(): void {
    this.stoodOn = true;
    if (this.kind === "linear") this.include(0);
  }

  get empty(): boolean {
    return !(this.low <= this.high) && (this.pinned.min === undefined || this.pinned.max === undefined);
  }

  settle(count: number): void {
    if (this.empty) {
      this.low = this.high = Number.NaN;
      return;
    }
    const alone = this.kind === "time" && this.low === this.high && this.pinned.min === undefined && this.pinned.max === undefined;
    let low = this.pinned.min ?? Math.min(this.low, this.pinned.max ?? this.low);
    let high = this.pinned.max ?? Math.max(this.high, this.pinned.min ?? this.high);
    const largest = high;
    const refused = (): Error => scaleMismatch(this.name, largest, this.kind);
    if (this.stoodOn && this.kind === "logarithmic" && this.pinned.min === undefined) low = this.powerBelow(low);
    let { min, max } = this.pinned;
    if (!(high > low)) {
      [low, high] = this.widened(low, high);
      // Of two equal ends the first one holds.
      if (min !== undefined) max = undefined;
    }
    if (!(high > low) || !Number.isFinite(high - low)) throw refused();
    const wanted = Math.min(this.declared?.ticks ?? count, MOST_TICKS);
    if (this.kind === "linear") {
      const round = scaleLinear([low, high], [0, 1]);
      if (count > 0) round.nice(Math.max(1, Math.min(wanted, 10)));
      const ends = [min ?? round.domain()[0]!, max ?? round.domain()[1]!] as const;
      // Next to the largest number there is, the rounded ends can be past it.
      if (Number.isFinite(ends[1] - ends[0])) [low, high] = ends;
      // So near to nothing that no double is a step from one tick to the next.
      if (wanted > 0 && !Number.isFinite(tickIncrement(low, high, wanted))) throw refused();
      this.marks = wanted > 0 ? ticks(low, high, wanted) : [];
    } else if (this.kind === "time") {
      // With no instant to read a grain from, a tick may stand anywhere.
      if (this.instants.size === 0) this.finest = "second";
      this.marks = wanted <= 0 ? [] : alone ? [this.instants.values().next().value ?? this.low] : timeTicks(this.calendar, this.calendar.held(low), this.calendar.held(high), wanted, this.finest === "day" && this.weekly ? "week" : this.finest);
    } else {
      const powers = wanted > 0 ? this.powers(low, high, wanted) : [];
      if (powers === undefined) throw refused();
      this.marks = powers;
    }

    this.low = low;
    this.high = high;
    if (this.kind === "logarithmic") {
      const scale = scaleLog([low, high], [0, 1]);
      this.fraction = scale;
      this.inverse = (fraction) => scale.invert(fraction);
    } else {
      this.fraction = (coordinate) => (coordinate - low) / (high - low);
      this.inverse = (fraction) => low + fraction * (high - low);
    }
  }

  /** Room around a single value, which no length can be shared out over. */
  private widened(low: number, high: number): [number, number] {
    const at = this.pinned.min ?? this.pinned.max ?? low;
    if (this.kind === "time") return [at - DAY / 2, at + DAY / 2];
    if (this.kind === "logarithmic") {
      return this.pinned.min !== undefined ? [at, holdable(at * 10)] : this.pinned.max !== undefined ? [aboveZero(at / 10), at] : [aboveZero(low / 2), holdable(high * 2)];
    }
    const room = Math.abs(at) || 1;
    if (this.pinned.min !== undefined) return [at, holdable(at + room)];
    if (this.pinned.max !== undefined) return [holdable(at - room), at];
    return at === 0 ? [0, 1] : [holdable(at - room / 10), holdable(at + room / 10)];
  }

  private get base(): number {
    return Number(this.declared?.declared.base ?? 10);
  }

  /** The nearest power of the base below a value, so that a bar at it still has a length. */
  private powerBelow(value: number): number {
    const exponent = Math.log(value) / Math.log(this.base);
    const whole = Math.round(exponent);
    return aboveZero(this.base ** ((Math.abs(exponent - whole) < 1e-9 ? whole : Math.ceil(exponent)) - 1));
  }

  /** Whole powers of the base where there are enough of them, else the numbers between them too; undefined where no double is a step between two. */
  private powers(low: number, high: number, count: number): readonly number[] | undefined {
    const { base } = this;
    let all: number[];
    try {
      all = scaleLog([low, high], [0, 1]).base(base).ticks(count);
    } catch (error) {
      if (error instanceof RangeError) return undefined;
      throw error;
    }
    const whole = all.filter((tick) => {
      const power = Math.log(tick) / Math.log(base);
      return Math.abs(power - Math.round(power)) < 1e-9;
    });
    return whole.length >= 3 || whole.length === all.length ? whole : all;
  }

  inside(coordinate: number): boolean {
    return coordinate >= this.low && coordinate <= this.high;
  }

  position(coordinate: number): number {
    const share = Math.max(-FURTHEST, Math.min(FURTHEST, this.fraction(coordinate)));
    return this.start + share * (this.end - this.start);
  }

  invert(position: number): number | undefined {
    if (this.empty || this.end === this.start) return undefined;
    const at = this.inverse!(Math.max(0, Math.min(1, (position - this.start) / (this.end - this.start))));
    return this.kind === "time" ? this.calendar.held(Math.round(at)) : at;
  }

  span(coordinate: number, distance: number | undefined): Span {
    if (distance === undefined) {
      const at = this.position(coordinate);
      const widest = Math.min(this.widestBar, this.length / 2);
      return this.kind === "time" ? towards(at, at + Math.sign(this.end - this.start) * widest, false, widest) : { from: at - widest / 2, to: at + widest / 2 };
    }
    const [from, to] = this.reach(coordinate, distance);
    return towards(this.position(from!), this.position(to!), this.kind !== "time", this.widestBar);
  }

  reach(coordinate: number, distance: number | undefined): readonly number[] {
    if (distance === undefined) return [coordinate, coordinate];
    if (this.kind === "time") return [coordinate, coordinate + distance];
    if (this.kind === "logarithmic") {
      const half = Math.sqrt(distance);
      return [aboveZero(coordinate / half), holdable(coordinate * half)];
    }
    return [coordinate - distance / 2, coordinate + distance / 2];
  }

  /** The smallest distance between two coordinates: a ratio on a logarithmic axis. */
  distanceOf(coordinates: Iterable<number>): number | undefined {
    const sorted = [...new Set(coordinates)].sort((a, b) => a - b);
    let smallest: number | undefined;
    for (let at = 1; at < sorted.length; at++) {
      const distance = this.kind === "logarithmic" ? sorted[at]! / sorted[at - 1]! : sorted[at]! - sorted[at - 1]!;
      if (smallest === undefined || distance < smallest) smallest = distance;
    }
    return smallest;
  }

  /** Where a bar starts: zero, or the end of the domain nearest to it. */
  get baseline(): number {
    return this.kind === "linear" ? Math.max(this.low, Math.min(this.high, 0)) : this.low;
  }

  get domain(): readonly [number, number] {
    return [this.low, this.high];
  }

  get ticks(): readonly number[] {
    return this.marks;
  }

  get bandwidth(): number {
    return 0;
  }
}

export class CategoryAxis extends PositionAxis {
  readonly categorical = true;
  readonly kind: "band" | "point";
  readonly keys: string[] = [];
  /** The first value of each category, which its label is written from. */
  readonly values: unknown[] = [];
  /** Around a circle the first category stands at the top and there are no edges to keep clear of. */
  circular = false;
  private readonly indices = new Map<string, number>();
  private readonly pinned: boolean;
  private readonly padding: number | undefined;
  private gap = 0;

  constructor(kind: "band" | "point", options: AxisOptions) {
    super(options);
    this.kind = kind;
    const { domain, padding } = (options.declared?.declared ?? {}) as { readonly domain?: unknown; readonly padding?: unknown };
    this.padding = padding === undefined ? undefined : Number(padding);
    this.pinned = Array.isArray(domain);
    if (Array.isArray(domain)) for (const value of domain) this.add(value);
  }

  private add(value: unknown): number {
    const key = String(value);
    let index = this.indices.get(key);
    if (index === undefined) {
      this.indices.set(key, (index = this.keys.length));
      this.keys.push(key);
      this.values.push(value);
    }
    return index;
  }

  coordinate(channel: string, value: unknown, widen = false): number | undefined {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "object" || (typeof value === "number" && !Number.isFinite(value))) throw scaleMismatch(channel, value, this.kind);
    return this.pinned || !widen ? this.indices.get(String(value)) : this.add(value);
  }

  include(): void {}

  /** The share of a step left empty where no scale says; a heatmap's cells touch, bars do not. */
  defaultPadding = 0.2;

  settle(): void {
    this.gap = this.kind === "band" ? (this.padding ?? this.defaultPadding) : 0;
  }

  get empty(): boolean {
    return this.keys.length === 0;
  }

  inside(coordinate: number): boolean {
    return coordinate >= 0 && coordinate < this.keys.length;
  }

  /** From one category to the next. The outer gaps are as wide as the inner ones; points keep half a step, or `padding` of one. */
  get step(): number {
    const count = this.keys.length;
    return count === 0 ? 0 : this.length / (this.circular ? count : count - this.gap + 2 * this.outer);
  }

  private get outer(): number {
    if (this.kind === "band") return this.gap;
    const outer = (this.padding ?? 0.5) - 0.5;
    // One place alone has no steps to be measured in, only a middle to stand in.
    return this.keys.length === 1 ? Math.max(0, outer) : outer;
  }

  position(coordinate: number): number {
    const middle = this.circular ? coordinate : this.outer + coordinate + (1 - this.gap) / 2;
    return this.start + Math.sign(this.end - this.start) * middle * this.step;
  }

  invert(position: number): number | undefined {
    if (this.empty || this.step === 0) return undefined;
    const steps = Math.abs(position - this.start) / this.step;
    const index = this.circular ? Math.round(steps) % this.keys.length : Math.floor(steps - this.outer + this.gap / 2);
    return Math.max(0, Math.min(this.keys.length - 1, index));
  }

  span(coordinate: number): Span {
    const middle = this.position(coordinate);
    const half = (this.kind === "band" ? this.bandwidth : this.step * POINT_WIDTH) / 2;
    return { from: middle - half, to: middle + half };
  }

  reach(coordinate: number): readonly number[] {
    return [coordinate];
  }

  get ticks(): readonly number[] {
    return this.keys.map((_, index) => index);
  }

  get bandwidth(): number {
    return this.kind === "band" ? this.step * (1 - this.gap) : 0;
  }
}
