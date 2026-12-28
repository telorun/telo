import { readdirSync, readFileSync } from "node:fs";
import { DOMParser, onErrorStopParsing, type Element } from "@xmldom/xmldom";
import { prepareChart, readOutlines, type ChartInput, type SceneNode } from "@telorun/visualization";
import { describe, expect, it } from "vitest";
import { drawSvg, type TextMeasure } from "../src/svg-drawing.js";

interface Vector {
  id: string;
  input: Partial<ChartInput> & { shapes?: { data: object; key: string } };
  drawing?: SceneNode[];
  texts?: [text: string, weight: number, width: number][];
  expected: { children?: SceneNode[]; naturalHeight?: number; failure?: object };
}

const folder = new URL("../../../visualization/conformance/", import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, folder), "utf8"));
const defaults: ChartInput = read("defaults.json");
const vectors: [string, Vector][] = readdirSync(folder)
  .filter((name) => name.endsWith(".json") && name !== "defaults.json")
  .flatMap((name) => (read(name) as Vector[]).filter(({ expected }) => expected.children !== undefined).map((vector): [string, Vector] => [`${name} ${vector.id}`, vector]));

const prepared = ({ input: { shapes, ...input }, drawing }: Vector) =>
  prepareChart({
    ...defaults,
    ...input,
    ...(shapes === undefined ? {} : { shapesOf: () => readOutlines(JSON.stringify(shapes.data), shapes.key) }),
    ...(drawing === undefined ? {} : { drawingOf: () => () => drawing }),
  });

const parsed = (svg: string): Element => new DOMParser({ onError: onErrorStopParsing }).parseFromString(svg, "image/svg+xml").documentElement!;
const elements = (node: Element): Element[] => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);

/** What is drawn, in order: each shape or text with its place, its paint and what moves or cuts it. */
type Drawn = readonly unknown[];

function ofScene(nodes: readonly SceneNode[], around: Drawn = []): Drawn[] {
  return nodes.flatMap((node): Drawn[] => {
    if (node.type === "group") return ofScene(node.children, [...around, [node.x ?? 0, node.y ?? 0, node.clip && [node.clip.x, node.clip.y, node.clip.width, node.clip.height]]]);
    if (node.type === "text") return [[node.text, node.x, node.y, node.fill, node.anchor ?? "start", node.size ?? 10, node.weight ?? 400, node.rotate ?? 0, around]];
    const paint = [node.fill ?? "none", node.stroke, node.strokeWidth, node.strokeDash?.join(" "), node.opacity, around];
    return [node.type === "path" ? [node.d, ...paint] : [node.x, node.y, node.width, node.height, ...paint]];
  });
}

function ofSvg(at: Element, root: Element, around: Drawn = []): Drawn[] {
  const text = (name: string) => at.getAttribute(name) ?? undefined;
  const number = (name: string) => (at.hasAttribute(name) ? Number(at.getAttribute(name)) : undefined);
  const box = (node: Element) => ["x", "y", "width", "height"].map((name) => Number(node.getAttribute(name)));
  const paint = () => [text("fill"), text("stroke"), number("stroke-width"), text("stroke-dasharray"), number("opacity"), around];
  const turn = /^(?:translate|rotate)\((.*)\)$/.exec(text("transform") ?? "")?.[1]!.split(" ").map(Number);
  switch (at.tagName) {
    case "svg":
      return elements(at).flatMap((child) => (child.tagName === "defs" ? [] : ofSvg(child, root)));
    case "g": {
      const id = /^url\(#(.*)\)$/.exec(text("clip-path") ?? "")?.[1];
      const clip = id === undefined ? undefined : elements(elements(root).find(({ tagName }) => tagName === "defs")!).find((each) => each.getAttribute("id") === id)!;
      return elements(at).flatMap((child) => ofSvg(child, root, [...around, [turn?.[0] ?? 0, turn?.[1] ?? 0, clip && box(elements(clip)[0]!)]]));
    }
    case "text": {
      // As SVG draws it: spaces are kept only where the element says so.
      const words = text("xml:space") === "preserve" ? at.textContent! : at.textContent!.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
      return [[words, number("x"), number("y"), text("fill"), text("text-anchor") ?? "start", number("font-size") ?? 10, text("font-weight") === "bold" ? 600 : 400, turn?.[0] ?? 0, around]];
    }
    case "path":
      return [[text("d"), ...paint()]];
    case "rect":
      return [[...box(at), ...paint()]];
    default:
      throw new Error(`a chart draws no <${at.tagName}>`);
  }
}

describe("a chart as SVG", () => {
  it.each(vectors)("%s: the document holds every node of the scene", async (_name, vector) => {
    const widths = new Map(vector.texts!.map(([text, weight, width]) => [`${weight} ${text}`, width]));
    const measure: TextMeasure = async ({ strings, style }) => ({ family: "Acme Sans", widths: strings.map((text) => widths.get(`${style === "bold" ? 600 : 400} ${text}`)!) });
    const height = vector.expected.naturalHeight === undefined ? (vector.input.height ?? defaults.height) : undefined;
    const root = parsed((await drawSvg(prepared(vector), { fontSize: 10, height, measure })).svg);
    expect(ofSvg(root, root)).toEqual(ofScene(vector.expected.children!));
    expect(root.getAttribute("font-family")).toBe("Acme Sans");
  });

  const labelled = (label: string) =>
    prepareChart({ ...defaults, row: { type: "object", properties: {} }, rows: [{}], chart: { kind: "Visualization.Plot", marks: [{ kind: "Visualization.TextMark", x: { value: 1 }, y: { value: 1 }, text: { value: label } }] } });

  it("writes a text out of a row as text, whatever it holds", async () => {
    const hostile = `</text><script>alert("1")</script> & 'x'  \u0007\ud800 end`;
    const { svg } = await drawSvg(labelled(hostile), { fontSize: 10, title: `</title><script/>${hostile}`, description: hostile });
    const root = parsed(svg);
    const shown = hostile.replace("\u0007\ud800", "\ufffd\ufffd");
    const all = root.getElementsByTagName("*");
    expect([...new Set(Array.from(all, ({ tagName }) => tagName))].sort()).toEqual(["desc", "g", "path", "text", "title"]);
    expect(elements(root).slice(0, 2).map(({ textContent }) => textContent)).toEqual([`</title><script/>${shown}`, shown]);
    expect(Array.from(root.getElementsByTagName("text"), ({ textContent }) => textContent)).toContain(shown);
  });

  it.each(["url(https://acme.example/paint.svg#a)", "var(--brand)", 'red" onload="alert(1)', "color-mix(in srgb, url(#a), red)"])("refuses the colour %s", async (fill) => {
    const scales = { color: { kind: "Visualization.OrdinalScale", colors: { North: fill } } };
    const marks = [{ kind: "Visualization.BarMark", x: { value: "a" }, y: { value: 1 }, color: { value: "North" } }];
    const chart = prepareChart({ ...defaults, row: { type: "object", properties: {} }, rows: [{}], chart: { kind: "Visualization.Plot", scales, marks } });
    await expect(drawSvg(chart, { fontSize: 10 })).rejects.toThrow(`${JSON.stringify(fill)} is no colour a picture can be painted in.`);
  });
});
