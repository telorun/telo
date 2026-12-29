import type { ChartTheme } from "./scene-contract.js";

/**
 * What a chart is painted with where nobody themes it. The palette is Okabe and Ito's: eight
 * hues told apart under the common forms of colour blindness.
 */
export const DEFAULT_CHART_THEME: ChartTheme = {
  fontSize: 12,
  palette: ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#000000"],
  sequential: ["#dcebf5", "#08519c"],
  diverging: ["#b35806", "#f7f7f7", "#542788"],
  rise: "#009e73",
  fall: "#d55e00",
  text: "#111827",
  mutedText: "#6b7280",
  axis: "#6b7280",
  grid: "#e5e7eb",
};

const PAGE = "#ffffff";

function mixed(from: string, to: string, share: number): string {
  const part = (color: string, at: number) => Number.parseInt(color.slice(at, at + 2), 16);
  return `#${[1, 3, 5].map((at) => Math.round(part(from, at) + (part(to, at) - part(from, at)) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** The default theme on a white page with colours of one's own, each `#rrggbb`: the scales of amounts are then shades of the first two. */
export function chartTheme({ palette, fontSize = DEFAULT_CHART_THEME.fontSize }: { readonly palette?: readonly string[]; readonly fontSize?: number }): ChartTheme {
  if (palette === undefined) return { ...DEFAULT_CHART_THEME, fontSize };
  const [first, second = DEFAULT_CHART_THEME.diverging[0]] = palette;
  if (first === undefined) throw new RangeError("a palette holds at least one colour");
  return { ...DEFAULT_CHART_THEME, fontSize, palette, sequential: [mixed(PAGE, first, 0.16), first], diverging: [second, DEFAULT_CHART_THEME.diverging[1], first] };
}
