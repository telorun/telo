import type { DashboardDocument, Path } from "./dashboard-document.js";
import { pointerOf } from "./dashboard-layout.js";
import { isMapping } from "./document-writer.js";

type SpecNode = Readonly<Record<string, unknown>> & { readonly type?: unknown };
const nodesOf = (value: unknown): readonly SpecNode[] => (Array.isArray(value) ? value.filter(isMapping) : []);
const gridIn = (node: SpecNode | undefined): SpecNode | undefined => nodesOf(node?.children).find(({ type }) => type === "grid");

/** What each panel of a preview is drawn with, by its pointer in the document that was sent; `above` stands over the grid. */
export interface Pictures {
  readonly above: readonly SpecNode[];
  readonly panels: ReadonlyMap<string, readonly SpecNode[]>;
}

/** A panel's nodes where its title is said beside them already: a chart holds its own, any other's is the first. */
export function untitled([first, ...rest]: readonly SpecNode[]): readonly SpecNode[] {
  if (first?.type !== "chart") return rest;
  const { title, ...chart } = first;
  return [chart, ...rest];
}

/** Reads a preview's nodes back to the panels they are of: a grid's cells are answered in the document's order. */
export function picturesOf(document: DashboardDocument, children: readonly unknown[]): Pictures {
  const panels = new Map<string, readonly SpecNode[]>();
  const grid = (node: SpecNode | undefined, list: Path): void => nodesOf(node?.cells).forEach((cell, index) => panel(cell.content, [...list, index, "panel"]));
  const panel = (content: unknown, path: Path): void => {
    const value = document.at(path);
    const nodes = nodesOf(isMapping(content) ? content.children : []);
    panels.set(pointerOf(path), nodes);
    if (!isMapping(value)) return;
    if (value.kind === "Dashboards.SectionPanel") grid(gridIn(nodes.find(({ type }) => type === "collapsible")), [...path, "cells"]);
    if (value.kind === "Dashboards.TabsPanel") nodesOf(nodes.find(({ type }) => type === "tabs")?.tabs).forEach((tab, index) => grid(gridIn(tab), [...path, "tabs", index, "cells"]));
    if (value.kind === "Dashboards.RepeatPanel") panel(nodesOf(nodes.find(({ type }) => type === "grid")?.cells)[0]?.content, [...path, "panel"]);
  };
  const nodes = nodesOf(children);
  const at = nodes.findLastIndex(({ type }) => type === "grid");
  grid(nodes[at], ["cells"]);
  return { above: at < 0 ? nodes : nodes.slice(0, at), panels };
}
