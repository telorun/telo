import { keepsSpaces, type SceneNode } from "@telorun/visualization";

/** One SVG element of a scene: written into the page and into a file from the same place. */
export interface SvgElement {
  tag: "path" | "rect" | "text" | "g";
  attributes: Readonly<Record<string, string | number>>;
  text?: string;
}

export interface TextStyle {
  fontSize: number;
}

const present = (attributes: Record<string, string | number | undefined>): Record<string, string | number> =>
  Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined)) as Record<string, string | number>;

/** A node of a scene as the SVG element drawing it, a group's children left to the caller. */
export function svgElement(node: SceneNode, { fontSize }: TextStyle): SvgElement {
  switch (node.type) {
    case "group":
      return { tag: "g", attributes: node.x || node.y ? { transform: `translate(${node.x ?? 0},${node.y ?? 0})` } : {} };
    case "text": {
      const { text, x, y, anchor, fill, size, weight, rotate, opacity } = node;
      return {
        tag: "text",
        text,
        attributes: present({
          x,
          y,
          "text-anchor": anchor === "start" ? undefined : anchor,
          fill,
          "font-size": size ?? fontSize,
          "font-weight": weight,
          transform: rotate ? `rotate(${rotate} ${x} ${y})` : undefined,
          opacity,
          "xml:space": keepsSpaces(text) ? "preserve" : undefined,
        }),
      };
    }
    default: {
      const paint = {
        fill: node.fill ?? "none",
        stroke: node.stroke,
        "stroke-width": node.strokeWidth,
        "stroke-dasharray": node.strokeDash?.join(" "),
        opacity: node.opacity,
      };
      if (node.type === "path") return { tag: "path", attributes: present({ d: node.d, ...paint }) };
      const { x, y, width, height } = node;
      return { tag: "rect", attributes: present({ x, y, width, height, ...paint }) };
    }
  }
}

/** A chart's marks: what may be moved to a canvas, and what a selection fades. */
export const isMarks = (node: SceneNode): boolean => node.type === "group" && (node.part === "marks" || node.part === "overlay");

const escaped = (text: string): string => text.replace(/[&<>"]/g, (mark) => `&#${mark.charCodeAt(0)};`);

/** A scene as a file of its own: called `title`, drawn on `surface`, its words in `fontFamily`. */
export function sceneFile(scene: { width: number; height: number; children: readonly SceneNode[] }, style: TextStyle & { title?: string; surface: string; fontFamily: string }): string {
  let clips = 0;
  const write = (node: SceneNode): string => {
    const { tag, attributes, text } = svgElement(node, style);
    const written = Object.entries(attributes)
      .map(([name, value]) => ` ${name}="${escaped(String(value))}"`)
      .join("");
    if (node.type !== "group") return text === undefined ? `<${tag}${written}/>` : `<${tag}${written}>${escaped(text)}</${tag}>`;
    const inside = node.children.map(write).join("");
    if (!node.clip) return `<g${written}>${inside}</g>`;
    const { x, y, width, height } = node.clip;
    const id = `clip-${++clips}`;
    return `<g${written}><clipPath id="${id}"><rect x="${x}" y="${y}" width="${width}" height="${height}"/></clipPath><g clip-path="url(#${id})">${inside}</g></g>`;
  };
  const { width, height, children } = scene;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${escaped(style.fontFamily)}">${style.title === undefined ? "" : `<title>${escaped(style.title)}</title>`}<rect width="${width}" height="${height}" fill="${style.surface}"/>${children.map(write).join("")}</svg>`;
}
