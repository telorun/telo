/** The report laid out: what runs in a thread of `PdfMake`'s, over plain values alone. */
import { pdfmakeContent, type Drawing, type RenderedPdf } from "@telorun/pdfmake";
import { DoesNotFit, paginate } from "./pagination.js";
import type { Paper } from "./paper.js";
import { PdfDocument } from "./pdf-document.js";
import type { ReportTable } from "./report-cut.js";
import { reportBlock, type ReportPanel } from "./report-layout.js";
import { Typeface } from "./typeface.js";

export interface ReportInput {
  readonly paper: Paper;
  readonly size: number;
  /** The family every text is set in. */
  readonly typeface: string;
  readonly title: string;
  readonly language: string;
  readonly panels: readonly ReportPanel[];
  readonly tables: readonly (readonly [number, ReportTable])[];
  readonly notDrawn: string;
  /** What is written under a panel that left something out, by its place in `panels`. */
  readonly notes: readonly (readonly [number, string])[];
}

export async function layOutReport(input: ReportInput, { fonts, owner, header, footer }: Drawing): Promise<RenderedPdf> {
  const { paper, size, title, language } = input;
  const typeface = new Typeface(input.typeface, fonts, owner);
  const document = new PdfDocument(paper, typeface, size, owner);
  const block = reportBlock(input, paper.body.width, {
    size,
    tables: new Map(input.tables),
    notDrawn: input.notDrawn,
    notes: new Map(input.notes),
    width: (text, bold) => typeface.width(text, size, bold),
  });
  let placed;
  try {
    placed = await paginate(block, paper.body.height, (pieces) => document.measure(pieces));
  } catch (error) {
    if (!(error instanceof DoesNotFit)) throw error;
    const message = `${owner}: a part of the dashboard is taller than the page and cannot be split. Use a larger page or smaller margins.`;
    throw Object.assign(new Error(message), { code: "ERR_RENDER_FAILED" });
  }
  const setting = { fonts, styles: {}, owner, font: typeface.name };
  const set = (draw: NonNullable<Drawing["header"]>) => (page: number, pageCount: number) => pdfmakeContent(draw(page, pageCount), setting);
  return document.render(placed, { ...(header && { header: set(header) }), ...(footer && { footer: set(footer) }) }, title, language);
}
