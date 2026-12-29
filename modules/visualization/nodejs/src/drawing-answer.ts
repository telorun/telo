/**
 * Holds what a drawing function answers to the scene's closed set, so no renderer meets a node, a
 * key or a number it does not know. A shape painted with nothing takes the mark's colour.
 */

import { ChartFailure } from "./chart-failure.js";
import type { DrawnDatum, SceneCanvas } from "./scene-canvas.js";
import type { SceneNode } from "./scene-contract.js";
import { rounded, type Rectangle } from "./scene-geometry.js";

type Kind = "number" | "length" | "text" | "color" | "path" | "share" | "datum" | "dash" | "box" | "anchor" | "weight";

const PAINT = { fill: "color", stroke: "color", strokeWidth: "length", strokeDash: "dash", opacity: "share" } as const;

const NODES: Readonly<Record<string, { readonly required: readonly string[]; readonly keys: Readonly<Record<string, Kind>> }>> = {
  path: { required: ["d"], keys: { d: "path", datum: "datum", ...PAINT } },
  rectangle: { required: ["x", "y", "width", "height"], keys: { x: "number", y: "number", width: "length", height: "length", datum: "datum", ...PAINT } },
  text: {
    required: ["text", "x", "y"],
    keys: { text: "text", x: "number", y: "number", anchor: "anchor", fill: "color", size: "length", weight: "weight", rotate: "number", opacity: "share", datum: "datum" },
  },
  group: { required: ["children"], keys: { x: "number", y: "number", clip: "box", datum: "datum" } },
};

const PATH = /^[\s,]*[Mm][MmLlHhVvCcSsQqTtAaZzEe\d\s,.+-]*$/;
const DIGITS = /[-+]?(?:\d+\.\d{3,}|\.\d{3,})(?:[eE][-+]?\d+)?|[-+]?(?:\d+\.?\d*|\.\d+)[eE][-+]?\d+/g;

/** What a value of each kind reads as, or undefined where it is not one. */
const READ: Readonly<Record<Kind, (value: unknown, rows: number) => unknown>> = {
  number: (value) => (typeof value === "number" && Number.isFinite(value) ? rounded(value) : undefined),
  length: (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? rounded(value) : undefined),
  share: (value) => (typeof value === "number" && value >= 0 && value <= 1 ? value : undefined),
  text: (value) => (typeof value === "string" ? value : undefined),
  // A paint that names an address would have the page load it.
  color: (value) => (typeof value === "string" && value !== "" && !/url\s*\(|[;"'<>\\]/i.test(value) ? value : undefined),
  path: (value) => (typeof value === "string" && PATH.test(value) ? value.replace(DIGITS, (number) => String(rounded(Number(number)))) : undefined),
  datum: (value, rows) => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < rows ? value : undefined),
  dash: (value) => (Array.isArray(value) && value.every((length) => typeof length === "number" && Number.isFinite(length) && length >= 0) ? value : undefined),
  anchor: (value) => (value === "start" || value === "middle" || value === "end" ? value : undefined),
  weight: (value) => (value === 400 || value === 600 ? value : undefined),
  box: (value) => {
    if (typeof value !== "object" || value === null) return undefined;
    const box = value as Record<string, unknown>;
    const read = ["x", "y", "width", "height"].map((key) => [key, READ[key.length === 1 ? "number" : "length"](box[key], 0)] as const);
    return Object.keys(box).length === 4 && read.every(([, at]) => at !== undefined) ? Object.fromEntries(read) : undefined;
  },
};

/** What a drawing function answers. What it throws is no fault of the engine's, so it says whose it is; `part` is the mark or chart it draws. */
export function drawnBy<Call>(drawing: (call: Call) => unknown, call: Call, part: string): unknown {
  try {
    return drawing(call);
  } catch (error) {
    if (error instanceof ChartFailure) throw error;
    const named = drawing.name === "" ? "" : ` \`${drawing.name}\``;
    throw new ChartFailure(`The drawing function${named} of ${part} failed: ${error instanceof Error ? error.message : String(error)}`, undefined, { function: drawing.name }, { cause: error });
  }
}

/** Draws an answer into an area of the scene, with a datum for each row its nodes name. */
export function placeDrawing(
  canvas: SceneCanvas,
  answer: unknown,
  rows: number,
  paint: { readonly color: string; readonly text: string },
  area: Rectangle,
  datumOf: (row: number, hit: Rectangle) => Omit<DrawnDatum, "hit">,
): void {
  const { nodes, bounds } = readDrawing(answer, rows, paint);
  const data = new Map<number, number>();
  for (const [row, box] of [...bounds].sort(([a], [b]) => a - b)) {
    const hit = { x: area.x + box.x, y: area.y + box.y, width: box.width, height: box.height };
    data.set(row, canvas.datum({ ...datumOf(row, hit), hit: { type: "rectangle", ...hit } }));
  }
  const named = (node: SceneNode): SceneNode => {
    const { datum, ...rest } = node;
    // A group naming a row and drawing nothing for it has no datum to be of.
    const own = datum === undefined || !data.has(datum) ? rest : { ...rest, datum: data.get(datum)! };
    return (node.type === "group" ? { ...own, children: node.children.map(named) } : own) as SceneNode;
  };
  if (nodes.length > 0) canvas.draw({ type: "group", x: area.x, y: area.y, children: nodes.map(named) });
}

interface ReadDrawing {
  readonly nodes: readonly SceneNode[];
  /** What the nodes naming a row cover together, by that row. */
  readonly bounds: ReadonlyMap<number, Rectangle>;
}

function readDrawing(answer: unknown, rows: number, paint: { readonly color: string; readonly text: string }): ReadDrawing {
  const bounds = new Map<number, Rectangle>();
  const refuse = (pointer: string, why: string): ChartFailure =>
    new ChartFailure(`The drawing function answered what no scene holds, at \`${pointer || "/"}\`: ${why}.`, undefined, { pointer });

  const list = (value: unknown, pointer: string, moved: { x: number; y: number }, owner: number | undefined): SceneNode[] => {
    if (!Array.isArray(value)) throw refuse(pointer, "a list of nodes is expected");
    return value.map((node, index) => read(node, `${pointer}/${index}`, moved, owner));
  };

  const read = (value: unknown, pointer: string, moved: { x: number; y: number }, owner: number | undefined): SceneNode => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw refuse(pointer, "a node is expected");
    const { type, ...written } = value as Record<string, unknown>;
    const kind = typeof type === "string" && Object.hasOwn(NODES, type) ? NODES[type]! : undefined;
    if (kind === undefined) throw refuse(`${pointer}/type`, `${JSON.stringify(type)} is not one of ${Object.keys(NODES).join(", ")}`);
    const node: Record<string, unknown> = { type };
    for (const [key, given] of Object.entries(written)) {
      if (given === undefined || (type === "group" && key === "children")) continue;
      const expected = Object.hasOwn(kind.keys, key) ? kind.keys[key]! : undefined;
      if (expected === undefined) throw refuse(`${pointer}/${key}`, `a ${type as string} has no such key`);
      const held = READ[expected](given, rows);
      if (held === undefined) throw refuse(`${pointer}/${key}`, `${String(JSON.stringify(given) ?? given).slice(0, 80)} is no ${expected === "datum" ? "index of a row" : expected}`);
      node[key] = held;
    }
    for (const key of kind.required) if (written[key] === undefined) throw refuse(`${pointer}/${key}`, `a ${type as string} needs it`);
    const datum = (node.datum as number | undefined) ?? owner;
    if (type === "group") {
      node.children = list(written.children, `${pointer}/children`, { x: moved.x + Number(node.x ?? 0), y: moved.y + Number(node.y ?? 0) }, datum);
      return node as unknown as SceneNode;
    }
    if (type === "text") node.fill ??= paint.text;
    else if (node.fill === undefined && node.stroke === undefined) node.fill = paint.color;
    if (datum !== undefined) {
      const box = boxOf(node as unknown as SceneNode);
      if (box) bounds.set(datum, joined(bounds.get(datum), { ...box, x: box.x + moved.x, y: box.y + moved.y }));
    }
    return node as unknown as SceneNode;
  };

  return { nodes: list(answer, "", { x: 0, y: 0 }, undefined), bounds };
}

function joined(a: Rectangle | undefined, b: Rectangle): Rectangle {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/** A text covers the point it stands at: its width is not known here. */
function boxOf(node: SceneNode): Rectangle | undefined {
  if (node.type === "rectangle") return node;
  if (node.type === "text") return { x: node.x, y: node.y, width: 0, height: 0 };
  return node.type === "path" ? pathBox(node.d) : undefined;
}

const ARGUMENTS: Readonly<Record<string, number>> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** The box around the points a path passes through or is pulled towards. */
function pathBox(d: string): Rectangle | undefined {
  let [x, y, left, top] = [0, 0, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  let [right, bottom, startX, startY] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, 0];
  const reach = (atX: number, atY: number): void => {
    left = Math.min(left, atX);
    right = Math.max(right, atX);
    top = Math.min(top, atY);
    bottom = Math.max(bottom, atY);
  };
  for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-df-zA-DF-Z]*)/g)) {
    const command = letter!.toLowerCase();
    const relative = letter === command;
    const size = ARGUMENTS[command]!;
    if (command === "z") {
      [x, y] = [startX, startY];
      continue;
    }
    const numbers = command === "a" ? arcNumbers(rest!) : Array.from(rest!.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g), ([number]) => Number(number));
    for (let at = 0; at + size <= numbers.length; at += size) {
      const part = numbers.slice(at, at + size);
      const [beforeX, beforeY] = [x, y];
      const [fromX, fromY] = relative ? [x, y] : [0, 0];
      if (command === "h") x = fromX + part[0]!;
      else if (command === "v") y = fromY + part[0]!;
      else {
        const pairs = command === "a" ? part.slice(5) : part;
        for (let pair = 0; pair < pairs.length; pair += 2) reach(fromX + pairs[pair]!, fromY + pairs[pair + 1]!);
        [x, y] = [fromX + pairs.at(-2)!, fromY + pairs.at(-1)!];
      }
      if (command === "a") {
        // A half circle bulges half the distance between its ends past the line joining them.
        const half = Math.sqrt((x - beforeX) ** 2 + (y - beforeY) ** 2) / 2;
        reach((x + beforeX) / 2 - half, (y + beforeY) / 2 - half);
        reach((x + beforeX) / 2 + half, (y + beforeY) / 2 + half);
      }
      reach(x, y);
      if (command === "m" && at === 0) [startX, startY] = [x, y];
    }
  }
  return right >= left ? { x: left, y: top, width: right - left, height: bottom - top } : undefined;
}

/** An arc's flags may stand against the number after them: `a5,5 0 0110,0`. */
function arcNumbers(text: string): number[] {
  const numbers: number[] = [];
  let rest = text;
  while (rest !== "") {
    rest = rest.replace(/^[\s,]+/, "");
    const place = numbers.length % 7;
    const read = (place === 3 || place === 4 ? /^[01]/ : /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/).exec(rest);
    if (!read) break;
    numbers.push(Number(read[0]));
    rest = rest.slice(read[0].length);
  }
  return numbers;
}
