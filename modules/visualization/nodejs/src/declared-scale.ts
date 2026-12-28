/** What a written scale says, whatever kind it is. */

import type { NumberFormat } from "@telorun/i18n";
import type { ScaleName } from "./chart-failure.js";
import type { ChannelValue, Declared } from "./chart-input.js";

export interface DeclaredScale {
  readonly name: ScaleName;
  readonly title: string | undefined;
  readonly format: NumberFormat | undefined;
  readonly opposite: boolean;
  readonly ticks: number | undefined;
  /** The ends of the stretch of values it covers, each undefined where it is the data's own; undefined itself where none is written, or it lists categories. */
  readonly domain: DomainEnds | undefined;
  readonly declared: Declared;
}

export interface DomainEnds {
  readonly min?: unknown;
  readonly midpoint?: unknown;
  readonly max?: unknown;
}

/** The two ends as read; written the wrong way round they mean what is between them. */
export function endsInOrder(min: number | undefined, max: number | undefined): { readonly min: number | undefined; readonly max: number | undefined } {
  return min !== undefined && max !== undefined && max < min ? { min: max, max: min } : { min, max };
}

const NAMES: Readonly<Record<string, ScaleName>> = {
  "Visualization.LinearScale": "linear",
  "Visualization.LogarithmicScale": "logarithmic",
  "Visualization.TimeScale": "time",
  "Visualization.BandScale": "band",
  "Visualization.PointScale": "point",
  "Visualization.OrdinalScale": "ordinal",
  "Visualization.SequentialScale": "sequential",
  "Visualization.DivergingScale": "diverging",
  "Visualization.ThresholdScale": "threshold",
};

/** `evaluate` answers a value the chart has one of, undefined for none. */
export function readScale(declared: Declared | undefined, evaluate: (value: ChannelValue, name: string) => unknown): DeclaredScale | undefined {
  if (declared === undefined) return undefined;
  const name = Object.hasOwn(NAMES, declared.kind) ? NAMES[declared.kind] : undefined;
  if (name === undefined) throw new RangeError(`the chart engine has no scale ${declared.kind}`);
  const { title, format, opposite, ticks, domain } = declared;
  return {
    name,
    title: typeof title === "string" && title !== "" ? title : undefined,
    format: format as NumberFormat | undefined,
    opposite: opposite === true,
    ticks: ticks === undefined ? undefined : Number(ticks),
    domain:
      domain === undefined || Array.isArray(domain)
        ? undefined
        : Object.fromEntries(Object.entries(domain as Record<string, ChannelValue>).map(([end, value]) => [end, evaluate(value, `domain.${end}`)])),
    declared,
  };
}
