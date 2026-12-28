// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SceneNode } from "@telorun/visualization";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { sceneFile } from "../src/browser/chart/scene-markup.js";
import { Scene } from "../src/browser/chart/scene-view.js";
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";

interface Vector {
  id: string;
  expected: { children?: SceneNode[] };
}

const folder = join(import.meta.dirname, "../../../visualization/conformance");
const scenes = readdirSync(folder)
  .filter((name) => name.endsWith(".json") && name !== "defaults.json")
  .flatMap((name) => (JSON.parse(readFileSync(join(folder, name), "utf8")) as Vector[]).flatMap(({ id, expected: { children } }): [string, SceneNode[]][] => (children === undefined ? [] : [[`${name} ${id}`, children]])));

const FONT_SIZE = 10;

/** What is drawn, in order: each shape or text with its place, its paint and what moves or cuts it. */
type Drawn = readonly unknown[];

const moved = (x: number, y: number): Drawn => (x === 0 && y === 0 ? [] : [["moved", x, y]]);

function ofScene(nodes: readonly SceneNode[], around: Drawn = []): Drawn[] {
  return nodes.flatMap((node): Drawn[] => {
    if (node.type === "group") {
      const { x = 0, y = 0, clip, children } = node;
      return ofScene(children, [...around, ...moved(x, y), ...(clip === undefined ? [] : [["cut", clip.x, clip.y, clip.width, clip.height]])]);
    }
    if (node.type === "text") return [["text", node.text, node.x, node.y, node.fill, node.anchor ?? "start", node.size ?? FONT_SIZE, node.weight ?? 400, node.rotate ?? 0, node.opacity, around]];
    const paint = [node.fill ?? "none", node.stroke, node.strokeWidth, node.strokeDash?.join(" "), node.opacity, around];
    return [node.type === "path" ? ["path", node.d, ...paint] : ["rect", node.x, node.y, node.width, node.height, ...paint]];
  });
}

const childrenOf = (node: Element): Element[] => [...node.children];

function ofSvg(at: Element, around: Drawn = []): Drawn[] {
  const text = (name: string) => at.getAttribute(name) ?? undefined;
  const number = (name: string) => (at.hasAttribute(name) ? Number(at.getAttribute(name)) : undefined);
  const box = (node: Element) => ["x", "y", "width", "height"].map((name) => Number(node.getAttribute(name)));
  const paint = () => [text("fill"), text("stroke"), number("stroke-width"), text("stroke-dasharray"), number("opacity"), around];
  const turn = /^(?:translate|rotate)\((.*)\)$/.exec(text("transform") ?? "")?.[1]!.split(/[ ,]/).map(Number) ?? [0, 0];
  switch (at.tagName) {
    case "g": {
      const id = /^url\(#(.*)\)$/.exec(text("clip-path") ?? "")?.[1];
      const clip = id === undefined ? undefined : childrenOf(at.parentElement!).find((each) => each.id === id)!;
      const within = [...around, ...moved(turn[0]!, turn[1]!), ...(clip === undefined ? [] : [["cut", ...box(childrenOf(clip)[0]!)]])];
      return childrenOf(at).flatMap((child) => ofSvg(child, within));
    }
    case "clipPath":
      return [];
    case "text": {
      // As SVG draws it: spaces are kept only where the element says so.
      const words = text("xml:space") === "preserve" ? at.textContent! : at.textContent!.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");
      return [["text", words, number("x"), number("y"), text("fill"), text("text-anchor") ?? "start", number("font-size"), number("font-weight") ?? 400, turn[0], number("opacity"), around]];
    }
    case "path":
      return [["path", text("d"), ...paint()]];
    case "rect":
      // The room a legend's entry is pressed in.
      return text("fill") === "transparent" ? [] : [["rect", ...box(at), ...paint()]];
    default:
      throw new Error(`a chart draws no <${at.tagName}>`);
  }
}

const parsed = (svg: string): Element[] => {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  expect(root.tagName).toBe("svg");
  return childrenOf(root);
};

describe("every scene of the engine's vectors", () => {
  it.each(scenes)("%s is drawn whole, on the page and in its file", (_name, children) => {
    const drawn = ofScene(children);
    const legend = { label: (series: string) => series, hidden: () => false, toggle: () => {}, widthOf: () => 10 };
    const page = renderToStaticMarkup(
      <svg xmlns="http://www.w3.org/2000/svg">
        <Scene nodes={children} fontSize={FONT_SIZE} legend={legend} />
      </svg>,
    );
    expect(parsed(page).flatMap((each) => ofSvg(each))).toEqual(drawn);
    const [surface, ...file] = parsed(sceneFile({ width: 240, height: 140, children }, { fontSize: FONT_SIZE, surface: "#ffffff", fontFamily: "Acme Sans" }));
    expect(surface!.getAttribute("fill")).toBe("#ffffff");
    expect(file.flatMap((each) => ofSvg(each))).toEqual(drawn);
  });
});

describe("the entries a legend has no room for", () => {
  let rendered: Rendered | undefined;
  afterEach(() => {
    rendered?.unmount();
    rendered = undefined;
  });

  /** 30 rows, each of its own colour. */
  const show = async (color: string, scales: object) => {
    const row = { type: "object", properties: { at: { type: "integer" }, team: { type: "string" } } };
    const rows = Array.from({ length: 30 }, (_, at) => ({ at, team: `Team ${at}` }));
    const chart = { kind: "Visualization.Plot", scales, marks: [{ kind: "Visualization.PointMark", x: boundTo("row", "at"), y: { value: 1 }, color: boundTo("row", color) }] };
    const node = { type: "chart", chart, row, rows: { value: rows }, overlays: [], weekStart: "monday", fill: false };
    rendered = await render({ path: "/", pages: { "/": { title: "Charts", children: [node] as never } } });
    await act(async () => void (await import("../src/browser/chart/chart-view.js")));
    await rendered.settle();
    const texts = [...rendered.part("chart-picture").querySelectorAll("text")].map(({ textContent }) => textContent!);
    const list = [...rendered.part("chart-legend").children];
    return { rendered, texts, list, entries: list.map((each) => ({ name: each.textContent!.trim(), color: each.querySelector("rect")!.getAttribute("fill") })) };
  };

  it("are counted in the picture and listed below it, each beside its colour and able to be hidden", async () => {
    const { rendered, texts, list, entries } = await show("team", {});
    const left = entries.length;
    expect(left).toBeGreaterThan(0);
    expect(texts).toContain(`+${left}`);
    expect(entries.map(({ name }) => name)).toEqual(Array.from({ length: left }, (_, index) => `Team ${30 - left + index}`));
    const dots = [...rendered.part("chart-picture").querySelectorAll('path[opacity="0.8"]')].map((dot) => dot.getAttribute("fill"));
    expect(entries.map(({ color }) => color)).toEqual(dots.slice(-left));
    await rendered.click(list[0] as HTMLElement);
    expect(rendered.part("chart-legend").children[0]!.getAttribute("aria-pressed")).toBe("false");
  });

  it("are listed without a control where they are bands of values", async () => {
    const thresholds = Array.from({ length: 30 }, (_, from) => ({ from, color: `#0000${(from + 16).toString(16)}`, label: `Band ${from}` }));
    const { texts, list, entries } = await show("at", { color: { kind: "Visualization.ThresholdScale", thresholds } });
    expect(texts).toContain(`+${entries.length}`);
    expect(entries.at(-1)).toEqual({ name: "Band 29", color: "#00002d" });
    expect(list.map(({ localName }) => localName)).not.toContain("button");
  });
});
