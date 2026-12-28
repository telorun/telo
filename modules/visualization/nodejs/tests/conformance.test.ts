import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ChartFailure, prepareChart, readOutlines, type ChartDrawing, type ChartInput, type ChartScene, type MarkDrawing, type SceneNode } from "../src/index.js";

/** In place of `rows`: so many, each property of one its place, starting over at the number given. */
interface Counted {
  counted?: { rows: number; modulo: Record<string, number> };
}

const withRows = <T extends object>({ counted, ...rest }: T & Counted) =>
  counted === undefined ? rest : { ...rest, rows: Array.from({ length: counted.rows }, (_, row) => Object.fromEntries(Object.entries(counted.modulo).map(([name, size]) => [name, row % size]))) };

interface Vector {
  id: string;
  about: string;
  input: Partial<ChartInput> & { shapes?: { data: object; key: string } } & Counted;
  /** What the function of a custom mark or chart answers. */
  drawing?: SceneNode[];
  texts?: [text: string, weight: number, width: number][];
  expected: Record<string, unknown>;
}

const folder = new URL("../../conformance/", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, folder), "utf8"));
const defaults: ChartInput = read("defaults.json");

const rounded = (value: unknown): unknown => {
  if (typeof value === "number") return Math.round(value * 100) / 100 || 0;
  if (Array.isArray(value)) return value.map(rounded);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, rounded(member)]));
};

/** The members of a drawn chart a vector states, each in the form the README gives. */
const MEMBERS: Record<string, (scene: ChartScene, expected: never, given: unknown) => unknown> = {
  children: (scene) => scene.children,
  legend: (scene) => scene.legend,
  reading: (scene) => scene.reading,
  selections: (scene) => scene.selections,
  data: (scene) =>
    scene.data.map(({ name, x, y, rows, overlay, series, selection }) => ({
      name,
      x: rounded(x),
      y: rounded(y),
      rows,
      ...(overlay === null ? {} : { overlay }),
      ...(series === "" ? {} : { series }),
      ...(Object.keys(selection).length === 0 ? {} : { selection }),
    })),
  fields: (scene) => scene.data.map(({ fields }) => fields.map(({ title, text }) => [title, text])),
  tables: (scene) =>
    scene.tables().map(({ overlay, columns, rows }) => ({
      overlay,
      columns: columns.map(({ title, align }) => [title, align]),
      rows: rows.map((row) => row.map(({ text }) => text)),
    })),
  cells: (scene) => {
    const { head, headings, aligns, lines } = scene.cells()!;
    return {
      head: head.map((line) => line.map(({ text, span, align }) => [text, span, align])),
      headings,
      aligns,
      lines: lines.map((line) => line.map(({ text }) => text)),
    };
  },
  pointer: (scene, expected: { at: [number, number] }[]) => expected.map(({ at }) => ({ at, means: scene.pointer(...at) })),
  across: (scene, { channel, value }: { channel: "x" | "y"; value: unknown }) => ({ channel, value, lines: rounded(scene.across(channel, value)) }),
  given: (_scene, _expected, given) => rounded(given),
};

/** What a drawing function was called with, as a vector states it. */
function calledWith(call: MarkDrawing | ChartDrawing): unknown {
  const { rows, width, height, write } = call;
  const written = rows.map((row) => write("y", row.y));
  if (!("scales" in call)) return { rows, width, height, color: rows.map((row) => call.color(row.x)), written };
  const { scales, color } = call;
  return { rows, width, height, color, x: rows.map((row) => scales.x(row.x)), y: rows.map((row) => scales.y(row.y)), written, bandwidth: scales.x.bandwidth };
}

const files = readdirSync(folder).filter((name) => name.endsWith(".json") && name !== "defaults.json");

describe.each(files)("%s", (file) => {
  it.each(read(file) as Vector[])("$id: $about", ({ input: { shapes, ...input }, drawing, texts, expected }) => {
    let given: unknown;
    const drawingOf = () => (call: MarkDrawing | ChartDrawing) => {
      if (expected.given !== undefined) given = calledWith(call);
      return drawing!;
    };
    const { overlays } = input;
    const full: ChartInput = { ...defaults, ...withRows(input), ...(overlays && { overlays: overlays.map((overlay) => withRows(overlay)) as ChartInput["overlays"] }), ...(drawing === undefined ? {} : { drawingOf }) };
    if (shapes !== undefined) Object.assign(full, { shapesOf: () => readOutlines(JSON.stringify(shapes.data), shapes.key) });

    if (expected.failure !== undefined) {
      let failure: unknown;
      try {
        const prepared = prepareChart(full);
        prepared.layout(prepared.texts.map(() => 10));
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(ChartFailure);
      const { code, message, data } = failure as ChartFailure;
      expect({ code, message, data }).toMatchObject(expected.failure as object);
      return;
    }

    const prepared = prepareChart(full);
    if (texts !== undefined) expect(prepared.texts.map(({ text, weight }) => [text, weight])).toEqual(texts.map(([text, weight]) => [text, weight]));
    const widths = texts?.map(([, , width]) => width) ?? prepared.texts.map(() => 10);
    const { naturalHeight, ...members } = expected as { naturalHeight?: number };
    const natural = naturalHeight === undefined ? undefined : prepared.naturalHeight(widths);
    const scene = prepared.layout(widths, natural);
    const drawn = Object.fromEntries(Object.entries(members).map(([member, stated]) => [member, MEMBERS[member]!(scene, stated as never, given)]));
    expect({ ...drawn, ...(natural === undefined ? {} : { naturalHeight: natural }) }).toEqual(expected);
  });
});

it("every vector is there", () => {
  // One that goes missing is seen by the count alone.
  expect(Object.fromEntries(files.map((file) => [file, read(file).length]))).toEqual({
    "bars.json": 10,
    "cells.json": 15,
    "custom.json": 3,
    "domains.json": 10,
    "facets.json": 3,
    "figures.json": 14,
    "flows.json": 4,
    "formats.json": 8,
    "heights.json": 13,
    "hierarchies.json": 3,
    "legends.json": 3,
    "limits.json": 13,
    "lines.json": 10,
    "maps.json": 7,
    "mismatches.json": 34,
    "pointing.json": 2,
    "points.json": 12,
    "round.json": 4,
    "rules.json": 10,
    "spreads.json": 2,
    "tables.json": 5,
    "time.json": 15,
  });
});
