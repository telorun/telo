/**
 * The rule of `telo check` holds its list of languages as a literal, and a manifest cannot read the
 * table or the font to compare it with: so the two are compared here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { embeddedFonts, parsedFace } from "@telorun/pdfmake";
import { LANGUAGES, SCRIPTS } from "../src/language-coverage.js";

const manifest = readFileSync(fileURLToPath(new URL("../../telo.yaml", import.meta.url)), "utf8");
const roboto = parsedFace(embeddedFonts(new Map(), "test", "the test").face("Roboto"), "Roboto", "the test");
const lacking = (table: Readonly<Record<string, string>>) =>
  Object.keys(table)
    .filter((tag) => !roboto.hasGlyphForCodePoint(table[tag]!.codePointAt(0)!))
    .sort();
const listed = (before: string) => manifest.split(before)[1]!.split(")")[0]!.split("|").sort();

describe("the languages Roboto cannot write", () => {
  it("are the ones the static rule names, by language and by script", () => {
    expect(listed("matches('(?i)^(")).toEqual(lacking(LANGUAGES));
    expect(listed("matches('(?i)^[a-z]{2,3}-(")).toEqual(lacking(SCRIPTS));
  });
});
