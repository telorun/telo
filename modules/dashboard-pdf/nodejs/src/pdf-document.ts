import { renderPdf, type RenderedPdf } from "@telorun/pdfmake";
import type { Paper } from "./paper.js";
import type { Piece, Placed } from "./pagination.js";
import type { Typeface } from "./typeface.js";

/** A piece in a column of its width, so its text wraps there and not at the margin. */
const sized = ({ node, width }: Piece, typeface: Typeface) => ({ columns: [{ width, stack: [fresh(node, typeface)] }] });

/** A node of its own for each rendering, its texts as the face sets them: pdfmake writes where it laid a node into the node itself. */
function fresh(node: unknown, typeface: Typeface): unknown {
  if (typeof node === "string") return typeface.written(node);
  if (Array.isArray(node)) return node.map((item) => fresh(item, typeface));
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, fresh(value, typeface)]));
}

/** What draws the header and the footer of a page. */
export interface Furniture {
  readonly header?: (page: number, pageCount: number) => unknown;
  readonly footer?: (page: number, pageCount: number) => unknown;
}

/** The pdfmake documents of one report: the one its pieces are measured in, and the one they are placed in. */
export class PdfDocument {
  constructor(
    private readonly paper: Paper,
    private readonly typeface: Typeface,
    private readonly size: number,
    private readonly owner: string,
  ) {}

  /** Sets the height of each piece, as pdfmake itself lays it out. */
  async measure(pieces: readonly Piece[]): Promise<void> {
    if (pieces.length === 0) return;
    const content = pieces.map((piece) => sized(piece, this.typeface)) as (object & { __height?: number })[];
    const { width, margins } = this.paper;
    // One page no piece reaches the end of.
    await this.rendered({ content, pageSize: { width, height: 1e7 }, pageMargins: [margins[0], 0, margins[2], 0] });
    content.forEach((node, index) => (pieces[index]!.height = node.__height!));
  }

  async render(placed: readonly Placed[], furniture: Furniture, title: string, language: string): Promise<RenderedPdf> {
    const { width, height, margins } = this.paper;
    const pages = placed.reduce((most, { page }) => Math.max(most, page + 1), 1);
    const content: object[] = [];
    for (let page = 0; page < pages; page++) {
      content.push({ text: "", ...(page > 0 && { pageBreak: "before" }) });
      for (const { piece, y } of placed.filter((each) => each.page === page)) {
        content.push({ ...sized(piece, this.typeface), absolutePosition: { x: margins[0] + piece.x, y: margins[1] + y } });
      }
    }
    return this.rendered({ content, pageSize: { width, height }, pageMargins: [...margins], ...furniture, info: { title }, language });
  }

  private rendered(definition: Record<string, unknown>): Promise<RenderedPdf> {
    return renderPdf({ ...definition, defaultStyle: { font: this.typeface.name, fontSize: this.size } }, this.typeface.fonts, this.owner);
  }
}
