import type { Piece } from "./pagination.js";

/** A stretch of text in one style, as pdfmake takes it. */
export interface Run {
  readonly text: string;
  readonly bold?: boolean;
  readonly italics?: boolean;
  readonly color?: string;
  readonly link?: string;
  readonly decoration?: "lineThrough" | "underline";
  readonly background?: string;
}

/** How texts are measured, in the report's own size. */
export interface TextMeasuring {
  readonly size: number;
  readonly width: (text: string, bold: boolean) => number;
}

export const MUTED = "#5f6368";
export const RULE = "#d0d4d9";

/** Whether a text may be cut before `at`: not within a character, nor before an accent or a part of one emoji. */
const parts = (text: string, at: number): boolean => !/^(?:[\udc00-\udfff]|[\p{M}\u200d])/u.test(text.slice(at, at + 2)) && text[at - 1] !== "\u200d";

/** Past this pdfmake is too slow with a text it may not break: it measures all the rest of it for each line. */
const LONGEST = 500;
/** Text without a place to break, which that of a script written without spaces has after every character. */
const UNBROKEN = /[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/**
 * The runs with what pdfmake cannot wrap broken into lines of `room` points: a text of very many
 * characters without a space, and one in several styles, between which it never breaks.
 */
export function lined(runs: readonly Run[], room: number, { size, width }: TextMeasuring, { fontSize = size, bold = false }: TextStyle = {}): readonly Run[] {
  const text = runs.map((run) => run.text).join("");
  const advances = new Map<string, number>();
  const advanceOf = (character: string, heavy: boolean): number => {
    const key = `${heavy} ${character}`;
    let advance = advances.get(key);
    if (advance === undefined) advances.set(key, (advance = (width(character, heavy) * fontSize) / size));
    return advance;
  };
  let passed = 0;
  const spans = runs.map((run) => ({ run, from: passed, to: (passed += run.text.length) }));
  const breaks: number[] = [];
  let span = 0;
  for (const { 0: word, index } of text.matchAll(UNBROKEN)) {
    while (spans[span]!.to <= index) span++;
    if (word.length <= LONGEST && index + word.length <= spans[span]!.to) continue;
    let along = 0;
    for (let at = index, own = span; at < index + word.length; ) {
      while (spans[own]!.to <= at) own++;
      const character = String.fromCodePoint(text.codePointAt(at)!);
      const advance = advanceOf(character, bold || spans[own]!.run.bold === true);
      if (along + advance > room && along > 0 && parts(text, at)) {
        breaks.push(at);
        along = 0;
      }
      along += advance;
      at += character.length;
    }
  }
  if (breaks.length === 0) return runs;
  let next = 0;
  return spans.map(({ run, from, to }) => {
    let written = "";
    let start = from;
    for (; next < breaks.length && breaks[next]! < to; next++) {
      written += `${text.slice(start, breaks[next])}\n`;
      start = breaks[next]!;
    }
    return { ...run, text: written + text.slice(start, to) };
  });
}

/** The place nearest the middle of a text that `cuts` answers true for, both sides of it holding something. */
function nearestMiddle(text: string, cuts: (at: number) => boolean): number | undefined {
  const middle = Math.floor(text.length / 2);
  for (let away = 0; away < text.length; away++) {
    for (const at of [middle - away, middle + away]) if (at > 0 && at < text.length && cuts(at)) return at;
  }
  return undefined;
}

/** The two halves of a text, cut between words where it has more than one, else between two characters; undefined for a single character. */
export function halved(runs: readonly Run[]): readonly [Run[], Run[]] | undefined {
  const text = runs.map((run) => run.text).join("");
  const space = (at: number) => /\s/.test(text[at]!);
  const middle =
    nearestMiddle(text, (at) => space(at - 1) && !space(at)) ??
    nearestMiddle(text, (at) => parts(text, at));
  if (middle === undefined) return undefined;
  const halves: [Run[], Run[]] = [[], []];
  let passed = 0;
  for (const run of runs) {
    // A run stays one, since nothing is wrapped between two of them that no space parts.
    const cut = Math.max(0, middle - passed);
    for (const [side, part] of [run.text.slice(0, cut), run.text.slice(cut)].entries()) if (part !== "") halves[side]!.push({ ...run, text: part });
    passed += run.text.length;
  }
  return halves;
}

/** A paragraph, placed by `node`, which is told whether it is the part the text begins in. */
export function textPiece(x: number, width: number, runs: readonly Run[], node: (runs: readonly Run[], first: boolean) => object, first = true): Piece {
  return {
    x,
    width,
    node: node(runs, first),
    split() {
      const halves = halved(runs);
      return halves && [textPiece(x, width, halves[0], node, first), textPiece(x, width, halves[1], node, false)];
    },
  };
}

export type TextStyle = { readonly fontSize?: number; readonly bold?: boolean; readonly color?: string; readonly alignment?: "left" | "right" | "center" };

export function paragraph(x: number, width: number, runs: readonly Run[], measuring: TextMeasuring, style: TextStyle = {}): Piece {
  return textPiece(x, width, lined(runs, width, measuring, style), (part) => ({ text: part, ...style }));
}

/** Text in a thin frame, for what stands in the place of a panel's content. */
export function framed(x: number, width: number, runs: readonly Run[], measuring: TextMeasuring, color: string): Piece {
  const line = () => 0.75;
  const pad = () => 8;
  const layout = { hLineWidth: line, vLineWidth: line, hLineColor: () => color, vLineColor: () => color, paddingLeft: pad, paddingRight: pad, paddingTop: pad, paddingBottom: pad };
  const room = width - 2 * pad() - 2 * line();
  return textPiece(x, width, lined(runs, room, measuring), (part) => ({ table: { widths: [room], body: [[{ text: part, color }]] }, layout }));
}
