/// <reference path="./pdfmake.d.ts" />
import pdfMake from "pdfmake/build/pdfmake.js";
import type { Font } from "fontkit";
import { refusal } from "./application-side.js";
import type { EmbeddedFonts } from "./embedded-fonts.js";

export interface RenderedPdf {
  readonly bytes: Uint8Array;
  /** The distinct characters an embedded font has no glyph for, in the order the document writes them. */
  readonly missingCharacters: readonly string[];
}

/** What draws a header or a footer, asked once for each page. */
type Repeated = (page: number, pageCount: number) => unknown;

/** A font as pdfkit keeps it: every text set in it is a key of its cache. */
interface SetFont {
  readonly layoutCache?: Readonly<Record<string, unknown>>;
  readonly font?: Font;
}

/** Control and invisible format characters have no glyph to miss. */
const UNDRAWN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/**
 * Lays a pdfmake document out and writes it. The nodes of `definition.content` are laid out in place,
 * so a caller reads where pdfmake put them off its own objects. `header` and `footer` may be functions
 * of the page and the page count; what one throws is thrown as it is.
 */
export async function renderPdf(definition: Readonly<Record<string, unknown>>, fonts: EmbeddedFonts, owner: string): Promise<RenderedPdf> {
  // Gathered before the layout writes into the nodes, to order what turns out to be missing.
  const texts = { header: [] as string[], content: textsOf([definition.content, definition.background]), footer: [] as string[] };
  let thrown: { readonly error: unknown } | undefined;
  const repeated = (part: "header" | "footer") => {
    const draw = definition[part];
    if (typeof draw !== "function") {
      texts[part] = textsOf(draw);
      return draw;
    }
    return (page: number, pageCount: number) => {
      try {
        const nodes = (draw as Repeated)(page, pageCount);
        for (const text of textsOf(nodes)) texts[part].push(text);
        return nodes;
      } catch (error) {
        thrown ??= { error };
        throw error;
      }
    };
  };
  const header = repeated("header");
  const footer = repeated("footer");

  // pdfmake reads both off its module object, the fonts as `createPdf` is called.
  pdfMake.addVirtualFileSystem(fonts.vfs);
  pdfMake.fonts = fonts.fonts;
  try {
    const output = pdfMake.createPdf({ ...definition, ...(header !== undefined && { header }), ...(footer !== undefined && { footer }) });
    const document = (await output.getStream()) as { readonly _fontFamilies: Readonly<Record<string, SetFont>> };
    const bytes = new Uint8Array(await output.getBuffer());
    const written = [...texts.header, ...texts.content, ...texts.footer].join("\n");
    return { bytes, missingCharacters: missingFrom(Object.values(document._fontFamilies), written) };
  } catch (error) {
    if (thrown) throw thrown.error;
    throw refusal("ERR_RENDER_FAILED", `${owner}: ${error instanceof Error ? error.message : String(error)}`, error);
  }
}

function textsOf(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (node === null || typeof node !== "object" || node instanceof Uint8Array) return [];
  return Object.values(node).flatMap(textsOf);
}

/** The font is asked per character: the glyph drawn for a missing one does not say which it stood for. */
function missingFrom(fonts: readonly SetFont[], written: string): string[] {
  const missing = new Set<string>();
  for (const { layoutCache, font } of new Set(fonts)) {
    for (const text of Object.keys(layoutCache ?? {})) {
      for (const character of text) {
        if (!UNDRAWN.test(character) && !font!.hasGlyphForCodePoint(character.codePointAt(0)!)) missing.add(character);
      }
    }
  }
  const place = (character: string) => {
    const at = written.indexOf(character);
    return at < 0 ? written.length : at;
  };
  return [...missing].sort((a, b) => place(a) - place(b));
}

/** The one warning a document with missing characters is logged with: the first twenty, and how many there are. */
export function missingGlyphsWarning(document: string, typefaces: readonly string[], missing: readonly string[]): string {
  const shown = missing.slice(0, 20).join(" ");
  return `${document} is drawn with boxes: ${typefaces.join(", ")} holds no glyph for ${missing.length} of its characters: ${shown}${missing.length > 20 ? " …" : ""}`;
}
