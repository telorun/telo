import type { SceneNode } from "@telorun/visualization";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isMarks } from "./scene-markup.js";

/** More shapes than this and the marks are painted on a canvas: an element each would make every redraw slow. */
export const DENSE = 1500;

const sizeOf = (node: SceneNode): number => (node.type === "group" ? node.children.reduce((count, child) => count + sizeOf(child), 0) : 1);

/** Whether the marks of a scene are too many for elements. */
export function isDense(children: readonly SceneNode[]): boolean {
  let count = 0;
  const visit = (nodes: readonly SceneNode[]): void => {
    for (const node of nodes) if (isMarks(node)) count += sizeOf(node);
      else if (node.type === "group") visit(node.children);
  };
  visit(children);
  return count > DENSE;
}

/** A scene cut at its marks: what lies beneath them, the marks alone, and what lies over them. */
export interface SceneLayers {
  below: readonly SceneNode[];
  marks: readonly SceneNode[];
  above: readonly SceneNode[];
}

export function layersOf(children: readonly SceneNode[]): SceneLayers {
  let met = false;
  const cut = (nodes: readonly SceneNode[]): SceneLayers => {
    const layers = { below: [] as SceneNode[], marks: [] as SceneNode[], above: [] as SceneNode[] };
    for (const node of nodes) {
      if (isMarks(node)) {
        layers.marks.push(node);
        met = true;
      } else if (node.type === "group" && node.children.some((child) => isMarks(child) || child.type === "group")) {
        const inside = cut(node.children);
        for (const layer of ["below", "marks", "above"] as const) if (inside[layer].length > 0) layers[layer].push({ ...node, children: inside[layer] });
      } else (met ? layers.above : layers.below).push(node);
    }
    return layers;
  };
  return cut(children);
}

export interface Fading {
  /** Whether what stands for the datum is faded, one beside a selected one. */
  faded(datum: number): boolean;
}

const FADED = 0.25;

function paint(context: CanvasRenderingContext2D, node: SceneNode, font: { size: number; family: string }, fading: Fading | undefined): void {
  context.save();
  if (node.datum !== undefined && fading?.faded(node.datum)) context.globalAlpha *= FADED;
  if (node.type === "group") {
    context.translate(node.x ?? 0, node.y ?? 0);
    if (node.clip) {
      context.beginPath();
      context.rect(node.clip.x, node.clip.y, node.clip.width, node.clip.height);
      context.clip();
    }
    for (const child of node.children) paint(context, child, font, fading);
  } else {
    context.globalAlpha *= node.opacity ?? 1;
    if (node.type === "text") {
      context.translate(node.x, node.y);
      context.rotate(((node.rotate ?? 0) * Math.PI) / 180);
      context.font = `${node.weight ?? 400} ${node.size ?? font.size}px ${font.family}`;
      context.textAlign = node.anchor === "middle" ? "center" : node.anchor === "end" ? "right" : "left";
      context.fillStyle = node.fill ?? "#000";
      context.fillText(node.text, 0, 0);
    } else {
      const shape = node.type === "path" ? new Path2D(node.d) : new Path2D();
      if (node.type === "rectangle") shape.rect(node.x, node.y, node.width, node.height);
      if (node.fill !== undefined && node.fill !== "none") {
        context.fillStyle = node.fill;
        context.fill(shape);
      }
      if (node.stroke !== undefined && node.stroke !== "none") {
        context.strokeStyle = node.stroke;
        context.lineWidth = node.strokeWidth ?? 1;
        context.setLineDash([...(node.strokeDash ?? [])]);
        context.stroke(shape);
      }
    }
  }
  context.restore();
}

/** The marks of a dense scene as one picture, sharp on the screen it is on. */
export function MarksCanvas({ marks, width, height, fontSize, fontFamily, fading }: { marks: readonly SceneNode[]; width: number; height: number; fontSize: number; fontFamily: string; fading?: Fading }): ReactNode {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!canvas.current || !context) return;
    const density = window.devicePixelRatio || 1;
    canvas.current.width = Math.round(width * density);
    canvas.current.height = Math.round(height * density);
    canvas.current.style.width = `${width}px`;
    canvas.current.style.height = `${height}px`;
    context.scale(density, density);
    for (const node of marks) paint(context, node, { size: fontSize, family: fontFamily || "sans-serif" }, fading);
  }, [marks, width, height, fontSize, fontFamily, fading]);
  return <canvas ref={canvas} aria-hidden="true" />;
}
