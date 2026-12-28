/** `PdfMake.Node` values as pdfmake takes them. */
import { refusal } from "./application-side.js";
import type { EmbeddedFonts } from "./embedded-fonts.js";

type Node = Record<string, unknown>;

export interface ContentSetting {
  readonly fonts: EmbeddedFonts;
  /** The named styles a node's `style` may write. */
  readonly styles: Readonly<Record<string, unknown>>;
  /** What a refusal names. */
  readonly owner: string;
  /** The font a text is set in where neither its node nor a style names one; Roboto without it. */
  readonly font?: string;
}

const CONSTANTS = ["hLineWidth", "vLineWidth", "hLineColor", "vLineColor", "paddingLeft", "paddingRight", "paddingTop", "paddingBottom"] as const;

/**
 * A copy of the nodes with every declared table `layout` as the functions pdfmake calls, every
 * computed integer as a number, and every text as its font can set it. A `style` no style has is
 * refused, since pdfmake ignores one.
 */
export function pdfmakeContent(nodes: unknown, setting: ContentSetting): unknown {
  const { fonts, styles, owner } = setting;
  if (typeof nodes === "string") return fonts.written(nodes, setting.font);
  if (Array.isArray(nodes)) return nodes.map((item) => pdfmakeContent(item, setting));
  if (nodes === null || typeof nodes !== "object" || nodes instanceof Uint8Array) return nodes;

  const node = nodes as Node;
  let { font } = setting;
  for (const name of [node.style ?? []].flat()) {
    if (typeof name !== "string") continue;
    if (!Object.hasOwn(styles, name)) {
      throw refusal("ERR_RENDER_FAILED", `${owner}: a node has the style '${name}', and no style of that name is declared.`);
    }
    font = (styles[name] as { font?: string }).font ?? font;
  }
  if (typeof node.font === "string") font = node.font;
  const inside = { ...setting, font };

  const out: Node = {};
  for (const [key, child] of Object.entries(node)) out[key] = key === "style" || key === "font" ? child : pdfmakeContent(child, inside);
  integers(out, ["colSpan", "rowSpan"], owner);
  if (Array.isArray(out.ol)) integers(out, ["start"], owner);
  const table = out.table && typeof out.table === "object" && !Array.isArray(out.table) ? (out.table as Node) : undefined;
  if (table) integers(table, ["headerRows", "keepWithHeaderRows"], owner);
  if (out.layout && typeof out.layout === "object" && !Array.isArray(out.layout)) {
    out.layout = layoutOf(out.layout as Node, (table?.headerRows as number) ?? 0);
  }
  return out;
}

/** A computed integer arrives as a 64-bit one, and pdfmake counts with numbers. */
function integers(node: Node, keys: readonly string[], owner: string): void {
  for (const key of keys) {
    if (node[key] === undefined) continue;
    const number = Number(node[key]);
    if ((typeof node[key] !== "number" && typeof node[key] !== "bigint") || !Number.isSafeInteger(number)) {
      throw refusal("ERR_RENDER_FAILED", `${owner}: '${key}' must be an integer a number can hold; got ${String(node[key])}.`);
    }
    node[key] = number;
  }
}

/** pdfmake asks a function for each line, padding and fill; a manifest declares the values, and a key left out keeps pdfmake's own. */
function layoutOf(declared: Node, headerRows: number): Node {
  const layout: Node = {};
  for (const key of CONSTANTS) if (declared[key] !== undefined) layout[key] = () => declared[key];
  const { fillColor, headerFillColor, oddRowFillColor } = declared;
  if (fillColor !== undefined || headerFillColor !== undefined || oddRowFillColor !== undefined) {
    layout.fillColor = (row: number) => {
      if (row < headerRows) return headerFillColor ?? fillColor ?? null;
      if (oddRowFillColor !== undefined && (row - headerRows) % 2 === 1) return oddRowFillColor;
      return fillColor ?? null;
    };
  }
  return layout;
}
