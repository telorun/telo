/** Beside what `@telorun/font` declares of fontkit: whether a face holds a character. */
declare module "fontkit" {
  interface Font {
    hasGlyphForCodePoint(codePoint: number): boolean;
  }
}
