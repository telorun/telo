/** Where a bar, a box or a candle stands along its axis: its strip, shared out among those at one position. */

import type { Layer, PlotPlan } from "./plot-layer.js";
import type { ContinuousAxis, Span } from "./position-axis.js";
import type { Axis } from "./plot-space.js";

const continuous = (axis: Axis): axis is ContinuousAxis => !axis.categorical;

export class BarSlots {
  private readonly distance: number | undefined;
  private readonly held: ReadonlySet<number>;

  constructor(
    private readonly axis: Axis,
    /** The coordinate of each row that has one. */
    readonly coordinates: ReadonlyMap<number, number>,
    /** Whether they widen the domain, as those of an overlay do not. */
    widen: boolean,
  ) {
    this.held = new Set(coordinates.values());
    if (!continuous(axis)) return;
    this.distance = axis.distanceOf(coordinates.values());
    if (!widen) return;
    axis.standing ??= this;
    for (const coordinate of this.held) {
      axis.includeValue(coordinate);
      for (const edge of axis.reach(coordinate, this.distance)) axis.include(edge);
    }
  }

  /** The middle of what stands at a coordinate, where something does. */
  middle(coordinate: number): number | undefined {
    if (!this.held.has(coordinate)) return undefined;
    const span = this.span(coordinate);
    return span && (span.from + span.to) / 2;
  }

  /** The strip of a coordinate, or the part of it a lane takes, cut to the axis; undefined where nothing is left. */
  span(coordinate: number, lane = 0, lanes = 1): Span | undefined {
    const whole = this.axis.span(coordinate, this.distance);
    const share = (whole.to - whole.from) / lanes;
    const from = whole.from + share * lane;
    if (this.axis.categorical) return { from, to: from + share };
    const [low, high] = [this.axis.position(this.axis.domain[0]), this.axis.position(this.axis.domain[1])].sort((a, b) => a - b) as [number, number];
    const cut = { from: Math.max(low, from), to: Math.min(high, from + share) };
    return cut.to > cut.from ? cut : undefined;
  }
}

/** Which lane of its position each row takes, side by side: one per series and, with `repeats`, one more for each repeat of one. */
export function lanesOf(layer: Layer, plot: PlotPlan, coordinates: ReadonlyMap<number, number>, repeats = true): { readonly of: ReadonlyMap<number, number>; readonly count: number } {
  const color = layer.channels.get("color");
  const seen = new Map<string, number>();
  const ids = new Map<string, { order: number; repeat: number }>();
  const idOf = new Map<number, string>();
  for (const [row, coordinate] of coordinates) {
    const order = color === undefined ? 0 : plot.colors.order(color.at(row));
    const place = `${layer.panelOf(row) ?? ""} ${coordinate} ${order}`;
    const repeat = repeats ? (seen.get(place) ?? 0) : 0;
    seen.set(place, repeat + 1);
    const id = `${order}#${repeat}`;
    ids.set(id, { order, repeat });
    idOf.set(row, id);
  }
  const places = new Map<string, Set<string>>();
  for (const [row, id] of idOf) {
    const place = `${layer.panelOf(row) ?? ""} ${coordinates.get(row)}`;
    places.set(place, (places.get(place) ?? new Set()).add(id));
  }
  // Nothing stands beside anything, so everything has its strip to itself.
  if ([...places.values()].every(({ size }) => size === 1)) return { of: new Map([...idOf.keys()].map((row) => [row, 0])), count: 1 };
  const lanes = [...ids].sort(([, a], [, b]) => a.order - b.order || a.repeat - b.repeat).map(([id]) => id);
  const laneOf = new Map(lanes.map((id, index) => [id, index]));
  return { of: new Map([...idOf].map(([row, id]) => [row, laneOf.get(id)!])), count: Math.max(1, lanes.length) };
}
