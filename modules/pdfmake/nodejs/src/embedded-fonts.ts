/// <reference path="./pdfmake.d.ts" />
/// <reference path="./fontkit-glyphs.d.ts" />
import { create as parseFont, type Font } from "fontkit";
import robotoVfs from "pdfmake/build/vfs_fonts.js";
import type { Face, FamilyHandle } from "@telorun/font";
import { font, refusal, sdk } from "./application-side.js";

/** pdfmake's names of the faces, each with the one a `Font.Family` declares it under. */
const FACES = [
  ["normal", "normal"],
  ["bold", "bold"],
  ["italics", "italic"],
  ["bolditalics", "boldItalic"],
] as const satisfies readonly (readonly [string, Face])[];

/** pdfmake carries Roboto, so a document renders with no font configuration. */
export const ROBOTO_FILES = robotoVfs as Readonly<Record<string, string>>;

const ROBOTO = {
  normal: "Roboto-Regular.ttf",
  bold: "Roboto-Medium.ttf",
  italics: "Roboto-Italic.ttf",
  bolditalics: "Roboto-MediumItalic.ttf",
};

/** Numbers and times are written with it, and few faces hold it. */
const NARROW_SPACE = "\u202f";

/** The fonts of one document: what pdfmake embeds, under the names its nodes write in `font`. */
export class EmbeddedFonts {
  private readonly parsed = new Map<string, Font>();

  constructor(
    readonly vfs: Readonly<Record<string, string>>,
    readonly fonts: Readonly<Record<string, Readonly<Record<string, string>>>>,
    private readonly owner: string,
  ) {}

  /** The bytes of one face. */
  face(name: string, bold = false, italics = false): Uint8Array {
    const file = this.fonts[name]?.[bold && italics ? "bolditalics" : bold ? "bold" : italics ? "italics" : "normal"];
    if (file === undefined) throw refusal("ERR_RENDER_FAILED", `${this.owner}: no font is named '${name}'.`);
    return Buffer.from(this.vfs[file]!, "base64");
  }

  /** The text as the font `name` can set it: the narrow no-break space as an ordinary one where it has no glyph. */
  written(text: string, name = "Roboto"): string {
    if (!text.includes(NARROW_SPACE) || !this.fonts[name]) return text;
    let font = this.parsed.get(name);
    if (!font) this.parsed.set(name, (font = parsedFace(this.face(name), name, this.owner)));
    return font.hasGlyphForCodePoint(NARROW_SPACE.codePointAt(0)!) ? text : text.replaceAll(NARROW_SPACE, "\u00a0");
  }
}

/** A face read for what it holds and how wide it sets. */
export function parsedFace(bytes: Uint8Array, family: string, owner: string): Font {
  let parsed: unknown;
  try {
    parsed = parseFont(bytes);
  } catch (error) {
    throw refusal("ERR_RENDER_FAILED", `${owner}: a face of the family '${family}' is no font file.`, error);
  }
  if (typeof (parsed as Font).layout !== "function") {
    throw refusal("ERR_RENDER_FAILED", `${owner}: a face of the family '${family}' is a font collection; embed a single face.`);
  }
  return parsed as Font;
}

/**
 * Roboto plus each family under the name nodes use. A family without a `normal` face is refused; a
 * face it leaves out falls back to that one. `key` keeps the files of two documents apart in pdfmake's
 * one file system.
 */
export function embeddedFonts(families: ReadonlyMap<string, FamilyHandle>, key: string, owner: string): EmbeddedFonts {
  const vfs: Record<string, string> = { ...ROBOTO_FILES };
  const fonts: Record<string, Record<string, string>> = { Roboto: ROBOTO };
  for (const [name, family] of families) {
    if (!font.selectFace(family.faces, "normal")) {
      throw new sdk.RuntimeError(
        "ERR_FONT_FACE_MISSING",
        `${owner}: font '${name}' references the family '${family.family}', which declares no face bytes. ` +
          `A PDF embeds the typeface it renders, so give that Font.Family at least a 'normal' face with !include-bytes.`,
      );
    }
    const faces: Record<string, string> = {};
    for (const [face, declared] of FACES) {
      const file = `${key}-${name}-${face}.ttf`;
      vfs[file] = Buffer.from(font.selectFace(family.faces, declared)!).toString("base64");
      faces[face] = file;
    }
    fonts[name] = faces;
  }
  return new EmbeddedFonts(vfs, fonts, owner);
}
