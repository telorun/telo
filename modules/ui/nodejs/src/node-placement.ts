import type { SpecNode } from "./composite.js";
import type { Binding } from "./row-binding.js";

export type Style = string | string[];

/** What a placement lays over the node it places. A member holding nothing is one left out. */
export interface PlacementKeys {
  style?: Style | null;
  visible?: Binding | null;
  fill?: boolean | null;
}

function mergedStyles(own: Style | undefined, added: Style | null | undefined): Style | undefined {
  if (added == null) return own;
  if (own === undefined) return added;
  return [...new Set([own, added].flat())];
}

/**
 * A node where a placement places it: the placement's style joins the node's
 * own, its `fill` fills it, and its `visible` governs it, around it when the
 * node has a condition of its own, so both must hold. An error node takes no style.
 */
export function placedNode(node: SpecNode, { style: added, visible, fill: filling }: PlacementKeys): SpecNode {
  if (added == null && visible == null && filling !== true) return node;
  const style = node.type === "error" ? undefined : mergedStyles(node.style as Style | undefined, added);
  const fill = node.fill === true || filling === true;
  const styled: SpecNode = { ...node, ...(style === undefined ? {} : { style }), fill };
  if (visible == null) return styled;
  if (styled.visible === undefined) return { ...styled, visible };
  return { type: "box", children: [styled], press: null, visible, fill };
}
