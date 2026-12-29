import { sdk } from "./application-side.js";

/** The named sizes of `PdfMake.Document`, in points, portrait. */
const SIZES = {
  A0: [2383.94, 3370.39],
  A1: [1683.78, 2383.94],
  A2: [1190.55, 1683.78],
  A3: [841.89, 1190.55],
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  A6: [297.64, 419.53],
  LETTER: [612, 792],
  LEGAL: [612, 1008],
  TABLOID: [792, 1224],
  EXECUTIVE: [521.86, 756],
} as const;

export interface PageFields {
  readonly pageSize?: keyof typeof SIZES | { readonly width: number; readonly height: number };
  readonly pageOrientation?: "portrait" | "landscape";
  readonly pageMargins?: readonly number[];
}

/** One sheet and the room on it, in points. */
export interface Paper {
  readonly width: number;
  readonly height: number;
  readonly margins: readonly [left: number, top: number, right: number, bottom: number];
  /** What the margins leave. */
  readonly body: { readonly width: number; readonly height: number };
}

export function paperOf({ pageSize = "A4", pageOrientation = "portrait", pageMargins = [40] }: PageFields, owner: string): Paper {
  const [short, long] = typeof pageSize === "string" ? SIZES[pageSize] : [pageSize.width, pageSize.height];
  const turned = pageOrientation === "landscape" ? short < long : short > long && typeof pageSize === "string";
  const [width, height] = turned ? [long, short] : [short, long];
  const [a = 40, b = a, c = a, d = b] = pageMargins;
  const margins = [a, b, c, d] as const;
  const body = { width: width - a - c, height: height - b - d };
  if (body.width <= 0 || body.height <= 0) throw new sdk.InvokeError("ERR_RENDER_FAILED", `${owner}: 'pageMargins' leave no room on the page.`);
  return { width, height, margins, body };
}
