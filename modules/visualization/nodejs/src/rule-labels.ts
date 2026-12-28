/**
 * Where the labels of rules stand outside a plot, so that they cover no data: those of rules along
 * the vertical axis beside it, each at the end of its line, and those of rules down from the
 * horizontal one in lanes at its edge. One that finds no place is left out.
 */

/** The label of one rule in one panel. */
export interface RuleLabel {
  /** Which rule of which layer. */
  readonly key: string;
  /** The axis the rule stands at a value of. */
  readonly axis: "x" | "y";
  readonly coordinate: number;
  readonly text: string;
}

export const ruleKey = (layer: number, row: number): string => `${layer} ${row}`;

/** A label where it is drawn, and the line that leads to it. */
export interface PlacedLabel {
  readonly axis: "x" | "y";
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly anchor: "start" | "end";
  /** The path of its rule, drawn on to it. */
  readonly rule: string;
}

/** Between a label and the plot, and between two in one lane. */
export const LABEL_GAP = 4;
/** The most lanes there are, however high the chart. */
export const MOST_LANES = 3;

/** A label to be placed: where its rule stands, in pixels from the start of its axis, and its size along that axis. */
interface Standing {
  readonly position: number;
  readonly width: number;
}

export interface InLane {
  /** Counted from the plot outwards. */
  readonly lane: number;
  readonly start: number;
}

/**
 * The lane of each label in the order given, undefined where none is free. From right to left each
 * takes the lowest one where it is clear of the texts there, its rule crosses no text on the way,
 * and it covers no rule leading further out. A text ends at `limit` at the latest and is no wider.
 */
export function lanesOf(labels: readonly Standing[], limit: number, most: number): readonly (InLane | undefined)[] {
  const placed: { readonly at: number; readonly lane: number; readonly start: number; readonly end: number }[] = [];
  const lanes = new Array<InLane | undefined>(labels.length).fill(undefined);
  const order = labels.map((_, index) => index).sort((a, b) => labels[b]!.position - labels[a]!.position || b - a);
  for (const index of order) {
    const { position: at, width } = labels[index]!;
    const start = Math.min(at, limit - width);
    const end = start + width;
    for (let lane = 0; lane < most; lane++) {
      const free = placed.every((other) =>
        other.lane === lane
          ? start >= other.end + LABEL_GAP || end + LABEL_GAP <= other.start
          : other.lane < lane
            ? at <= other.start || at >= other.end
            : other.at <= start || other.at >= end,
      );
      if (!free) continue;
      placed.push({ at, lane, start, end });
      lanes[index] = { lane, start };
      break;
    }
  }
  return lanes;
}

/**
 * The middle of each label in the order given, from the top of a panel `height` high: at its rule,
 * or as far down as the one above needs and back up as far as the panel ends. Where not all fit,
 * the first ones do.
 */
export function stackOf(positions: readonly number[], height: number, line: number): readonly (number | undefined)[] {
  const middles = new Array<number | undefined>(positions.length).fill(undefined);
  const order = positions
    .map((_, index) => index)
    .slice(0, Math.max(0, Math.floor(height / line)))
    .sort((a, b) => positions[a]! - positions[b]! || a - b);
  let least = line / 2;
  for (const index of order) {
    middles[index] = Math.max(least, positions[index]!);
    least = middles[index]! + line;
  }
  let most = height - line / 2;
  for (const index of order.reverse()) {
    middles[index] = Math.min(most, middles[index]!);
    most = middles[index]! - line;
  }
  return middles;
}
