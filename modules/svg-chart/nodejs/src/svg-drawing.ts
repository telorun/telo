import { estimateWidth } from "@telorun/font";
import { keepsSpaces, type PreparedChart, type SceneNode, type ScenePaint, type TextWeight } from "@telorun/visualization";
import { element, picture, rounded, type Attributes } from "./svg-markup.js";

/** What `Font.Measure` answers of a list of texts, as far as a drawing needs it. */
export interface MeasuredTexts {
  readonly family: string;
  readonly widths: readonly number[];
}

/** Measures texts in one face, as `Font.Measure` does. */
export type TextMeasure = (request: { readonly strings: readonly string[]; readonly size: number; readonly style: "normal" | "bold" }) => Promise<MeasuredTexts>;

export interface SvgDrawing {
  /** The size of the theme the chart was prepared with. */
  readonly fontSize: number;
  /** How high it is drawn, at most what the chart was offered. Omitted, as high as the chart itself wants to be. */
  readonly height?: number;
  /** Measures in the font the SVG names. Omitted, it names `sans-serif` and is laid out by average widths. */
  readonly measure?: TextMeasure;
  /** What a screen reader calls the picture, and what it shows. */
  readonly title?: string;
  readonly description?: string;
}

export interface Svg {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

const STYLES = { 400: "normal", 600: "bold" } as const;

const estimated: TextMeasure = async ({ strings, size }) => ({ family: "sans-serif", widths: strings.map((text) => estimateWidth(text, size)) });

/**
 * A prepared chart as one SVG document: its texts measured, laid out by their widths, and every node
 * of the scene written. The document loads nothing and runs nothing, and its size is that of the chart.
 */
export async function drawSvg(chart: PreparedChart, { fontSize, height: exact, measure = estimated, title, description }: SvgDrawing): Promise<Svg> {
  const widths: number[] = new Array(chart.texts.length).fill(0);
  let family: string | undefined;
  for (const weight of [400, 600] as const) {
    const places = chart.texts.flatMap((request, place) => (request.weight === weight ? [place] : []));
    // The family is asked for even where the chart writes nothing in the regular face.
    if (places.length === 0 && (weight === 600 || chart.texts.length > 0)) continue;
    const measured = await measure({ strings: places.map((place) => chart.texts[place]!.text), size: fontSize, style: STYLES[weight] });
    places.forEach((place, index) => (widths[place] = measured.widths[index]!));
    family ??= measured.family;
  }
  const { width, height, children } = chart.layout(widths, exact ?? chart.naturalHeight(widths));
  const clips = new Map<string, string>();
  const body = children.map((node) => written(node, fontSize, clips)).join("");
  const svg = picture({ width, height, family: family!, fontSize, title, description }, (clips.size === 0 ? "" : element("defs", {}, [...clips.values()].join(""))) + body);
  return { svg, width, height };
}

const paintOf = ({ fill, stroke, strokeWidth, strokeDash, opacity }: ScenePaint): Attributes => ({
  fill: fill ?? "none",
  stroke,
  "stroke-width": strokeWidth,
  "stroke-dasharray": strokeDash?.map(rounded).join(" "),
  opacity,
});

function written(node: SceneNode, fontSize: number, clips: Map<string, string>): string {
  switch (node.type) {
    case "group": {
      const inside = node.children.map((child) => written(child, fontSize, clips)).join("");
      const { x = 0, y = 0, clip } = node;
      let clipped: string | undefined;
      if (clip !== undefined) {
        const place = [clip.x, clip.y, clip.width, clip.height];
        // Named by what it is, so pictures standing in one page never cut each other by another's rectangle.
        const id = `clip-${place.map((at) => Math.round(at * 1000)).join("-")}`;
        clipped = `url(#${id})`;
        clips.set(id, element("clipPath", { id }, element("rect", { x: clip.x, y: clip.y, width: clip.width, height: clip.height })));
      }
      return element("g", { transform: x === 0 && y === 0 ? undefined : `translate(${rounded(x)} ${rounded(y)})`, "clip-path": clipped }, inside);
    }
    case "path":
      return element("path", { d: node.d, ...paintOf(node) });
    case "rectangle":
      return element("rect", { x: node.x, y: node.y, width: node.width, height: node.height, ...paintOf(node) });
    case "text": {
      const { text, x, y, anchor, fill, size, weight, rotate, opacity } = node;
      return element(
        "text",
        {
          x,
          y,
          fill,
          "text-anchor": anchor === "start" ? undefined : anchor,
          "font-size": size === fontSize ? undefined : size,
          // The word, since a renderer of the PDF kind reads no number there.
          "font-weight": (weight as TextWeight | undefined) === 600 ? "bold" : undefined,
          transform: rotate === undefined ? undefined : `rotate(${rounded(rotate)} ${rounded(x)} ${rounded(y)})`,
          opacity,
          "xml:space": keepsSpaces(text) ? "preserve" : undefined,
        },
        { text },
      );
    }
  }
}
