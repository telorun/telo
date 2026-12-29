/**
 * What a chart may hold and cost, the same at every size and for every renderer: what multiplies
 * is counted from the rows before anything of that size is made, and past a bound nothing is
 * drawn, since part of a stack or of a network is a false picture.
 */

import { CelCostBudget } from "@telorun/cel";
import { ChartFailure } from "./chart-failure.js";
import type { ChartInput } from "./chart-input.js";

export const LIMIT_EXCEEDED = "ERR_VISUALIZATION_LIMIT_EXCEEDED";

const BOUNDS = {
  panels: { maximum: 400, instead: "Repeat it by a channel with fewer values." },
  things: { maximum: 1_000, instead: "Keep fewer names, for instance with a `limit` on the query." },
  places: { maximum: 100_000, instead: "Draw fewer series, a coarser grain, or fewer rows through a filter." },
} as const;

/** `owner` is the chart as the message names it. */
export function holdTo(limit: keyof typeof BOUNDS, actual: number, owner: string): void {
  const { maximum, instead } = BOUNDS[limit];
  if (actual <= maximum) return;
  throw new ChartFailure(`The ${owner} has ${actual} ${limit}, and a chart is drawn with at most ${maximum}. ${instead}`, LIMIT_EXCEEDED, { limit, maximum, actual });
}

/** What all the expressions of a chart may cost together, in units of CEL's meter: a million, and a thousand more per row. */
export const evaluationBudget = ({ rows, overlays }: Pick<ChartInput, "rows" | "overlays">): CelCostBudget =>
  new CelCostBudget(1_000_000 + 1_000 * overlays.reduce((sum, overlay) => sum + overlay.rows.length, rows.length));

export const evaluationExceeded = (maximum: number, cause: unknown): ChartFailure =>
  new ChartFailure(
    `The expressions of the chart cost more than the ${maximum} units it is drawn with at most. Compute less in them, or in the query the rows come from.`,
    LIMIT_EXCEEDED,
    { limit: "evaluation", maximum },
    { cause },
  );
