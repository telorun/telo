/** How amounts at one position share it: on top of each other, or as shares of their whole. */

import { added } from "./chart-failure.js";
import type { Layer, PlotPlan } from "./plot-layer.js";

export type StackMode = "zero" | "normalize" | "none";

/** What is written, else `zero` where a colour tells parts apart. */
export function stackMode(layer: Layer): StackMode {
  return (layer.mark.stack as StackMode | undefined) ?? (layer.channels.has("color") ? "zero" : "none");
}

export interface Stacked {
  readonly from: number;
  readonly to: number;
  /** The part of its whole, where the stack is one of shares. */
  readonly share: number | undefined;
}

/** Where a stack of shares ends, without what adding fractions leaves behind: 1.0000000000000002 is the whole. */
export function shareEnd(end: number): number {
  return Number(end.toPrecision(12));
}

/**
 * Each row's stretch of the measuring axis. What is above zero is stacked upwards and what is
 * below it downwards, in the order of the series.
 */
export function stackRows(
  layer: Layer,
  plot: PlotPlan,
  measured: "x" | "y",
  coordinates: ReadonlyMap<number, number>,
  amounts: ReadonlyMap<number, number>,
  mode: "zero" | "normalize",
): ReadonlyMap<number, Stacked> {
  const color = layer.channels.get("color");
  const order = new Map([...amounts.keys()].map((row) => [row, color === undefined ? 0 : plot.colors.order(color.at(row))]));
  const place = (row: number): string => `${layer.panelOf(row) ?? ""} ${coordinates.get(row)}`;
  const wholes = new Map<string, number>();
  if (mode === "normalize") {
    for (const [row, amount] of amounts) wholes.set(place(row), added(wholes.get(place(row)) ?? 0, Math.abs(amount), measured, "linear"));
  }
  const reached = new Map<string, { up: number; down: number }>();
  const stacked = new Map<number, Stacked>();
  for (const row of [...amounts.keys()].sort((a, b) => order.get(a)! - order.get(b)! || a - b)) {
    const at = place(row);
    const whole = wholes.get(at) ?? 0;
    const share = mode === "normalize" ? (whole === 0 ? 0 : amounts.get(row)! / whole) : undefined;
    const amount = share ?? amounts.get(row)!;
    let ends = reached.get(at);
    if (!ends) reached.set(at, (ends = { up: 0, down: 0 }));
    const side = amount < 0 ? "down" : "up";
    const from = ends[side];
    ends[side] = share === undefined ? from + amount : shareEnd(from + amount);
    stacked.set(row, { from, to: ends[side], share });
  }
  return stacked;
}
