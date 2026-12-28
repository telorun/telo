import type { Font } from "fontkit";
import type { FamilyHandle } from "@telorun/font";
import { embeddedFonts, parsedFace, type EmbeddedFonts } from "@telorun/pdfmake";

/** The one family a report is set in: what is embedded, and the widths it will set. */
export class Typeface {
  private readonly parsed = new Map<boolean, Font>();

  constructor(
    readonly name: string,
    readonly fonts: EmbeddedFonts,
    private readonly owner: string,
  ) {}

  /** Roboto without a family. `key` keeps the files of two resources apart. */
  static of(family: FamilyHandle | undefined, key: string, owner: string): Typeface {
    const families = new Map(family ? [[family.family, family]] : []);
    return new Typeface(family?.family ?? "Roboto", embeddedFonts(families, key, owner), owner);
  }

  holds(character: string): boolean {
    return this.face(false).hasGlyphForCodePoint(character.codePointAt(0)!);
  }

  written(text: string): string {
    return this.fonts.written(text, this.name);
  }

  width(text: string, size: number, bold = false): number {
    if (text === "") return 0;
    const font = this.face(bold);
    return (font.layout(this.written(text)).advanceWidth * size) / font.unitsPerEm;
  }

  private face(bold: boolean): Font {
    let font = this.parsed.get(bold);
    if (!font) this.parsed.set(bold, (font = parsedFace(this.fonts.face(this.name, bold), this.name, this.owner)));
    return font;
  }
}
