import type { SceneGroup, SceneNode } from "@telorun/visualization";
import { createElement, memo, useContext, useId, createContext, type KeyboardEvent, type ReactNode } from "react";
import type { Fading } from "./scene-canvas.js";
import { svgElement } from "./scene-markup.js";

/** An entry of the legend, as pressing it hides and shows its series. */
export interface LegendControl {
  /** What the entry says, by the key of its series. */
  label(series: string): string;
  hidden(series: string): boolean;
  toggle(series: string): void;
  /** How wide a text is drawn. */
  widthOf(text: string): number;
}

interface Drawing {
  fontSize: number;
  legend: LegendControl;
  fading?: Fading;
}

const DrawingContext = createContext<Drawing | null>(null);

const REACT_NAMES: Readonly<Record<string, string>> = {
  "text-anchor": "textAnchor",
  "font-size": "fontSize",
  "font-weight": "fontWeight",
  "stroke-width": "strokeWidth",
  "stroke-dasharray": "strokeDasharray",
  "xml:space": "xmlSpace",
};

/** The room an entry is pressed in: its swatch and its words, with a little around them. */
function entryArea(entry: SceneGroup, { fontSize, legend }: Drawing): { x: number; y: number; width: number; height: number } | undefined {
  const swatch = entry.children.find((child) => child.type === "rectangle");
  const words = entry.children.find((child) => child.type === "text");
  if (!swatch || !words) return undefined;
  const height = Math.round(fontSize * 1.5);
  return { x: swatch.x - 3, y: swatch.y + swatch.height / 2 - height / 2, width: words.x - swatch.x + legend.widthOf(words.text) + 6, height };
}

function Shape({ node }: { node: SceneNode }): ReactNode {
  const clip = useId();
  const drawing = useContext(DrawingContext)!;
  const { tag, attributes, text } = svgElement(node, drawing);
  const props: Record<string, unknown> = Object.fromEntries(Object.entries(attributes).map(([name, value]) => [REACT_NAMES[name] ?? name, value]));
  if (node.datum !== undefined && drawing.fading?.faded(node.datum)) props["data-faded"] = "true";
  if (node.type !== "group") return createElement(tag, props, text);

  const children = node.children.map((child, index) => <Shape key={index} node={child} />);
  const { series } = node;
  if (node.part === "legend-entry" && series !== undefined) {
    const { legend } = drawing;
    const area = entryArea(node, drawing);
    const toggle = () => legend.toggle(series);
    return (
      <g
        {...props}
        data-telo-part="chart-legend-item"
        role="button"
        tabIndex={0}
        aria-pressed={!legend.hidden(series)}
        aria-label={legend.label(series)}
        onClick={toggle}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle();
        }}
      >
        {area && <rect {...area} rx={3} fill="transparent" />}
        {children}
      </g>
    );
  }
  if (!node.clip) return <g {...props}>{children}</g>;
  return (
    <g {...props}>
      <clipPath id={clip}>
        <rect {...node.clip} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>{children}</g>
    </g>
  );
}

/** The nodes of a scene as SVG elements, drawn again only when the scene is another. */
export const Scene = memo(function Scene({ nodes, ...drawing }: Drawing & { nodes: readonly SceneNode[] }): ReactNode {
  return (
    <DrawingContext.Provider value={drawing}>
      {nodes.map((node, index) => (
        <Shape key={index} node={node} />
      ))}
    </DrawingContext.Provider>
  );
});
