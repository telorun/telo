import { useCallback, useContext, useRef, type ReactNode } from "react";
import { HostedNodes } from "../component-abi.js";
import abi from "../contract/abi.json" with { type: "json" };
import layouts from "../contract/layouts.json" with { type: "json" };
import { Node, type SpecNode } from "./nodes.js";
import { addressedNode } from "./page-addresses.js";
import { RendererContext } from "./renderer-context.js";

/** Components are judged as the server judges those of a document it delivers, and what is no node, or a malformed one, is replaced where it stands. */
const hosted = new HostedNodes(
  { abis: [abi.generation], layoutAbis: [layouts.generation], specifiers: abi.specifiers },
  (error) => console.error(`${error.code}: ${error.message}`),
  true,
);

/** One node drawn where it was placed, under a key kept while the same one is answered. */
export interface Placed {
  key: number;
  written: string;
  node: SpecNode;
}

/**
 * The nodes placed now, one equal to a node standing before keeping its place,
 * whatever its index, so what it holds and read stays. A changed grid takes the
 * place of one standing, which keeps the cells the two share.
 */
function placedNodes(children: readonly unknown[], standing: readonly Placed[], mint: () => number, read: (child: unknown) => SpecNode): readonly Placed[] {
  const free = [...standing];
  const take = (at: number): Placed | undefined => (at < 0 ? undefined : free.splice(at, 1)[0]);
  const written = children.map((child) => JSON.stringify(child) ?? "null");
  const same = written.map((text) => take(free.findIndex((each) => each.written === text)));
  return children.map((child, index) => {
    if (same[index]) return same[index]!;
    const node = read(child);
    const grid = node.type === "grid" ? take(free.findIndex((each) => each.node.type === "grid")) : undefined;
    return { key: grid?.key ?? mint(), written: written[index]!, node };
  });
}

const NOTHING = Symbol("nothing");
const EMPTY: { nodes: readonly Placed[] } = { nodes: [] };

/** Each of `children` in its place, over the ones standing at the last draw; the last ones while there are none, and none at all where `children` says so. */
function usePlaces(children: readonly unknown[] | typeof NOTHING | undefined, read: (child: unknown) => SpecNode): { answered?: readonly unknown[]; nodes: readonly Placed[] } {
  const minted = useRef(0);
  const standing = useRef<{ answered?: readonly unknown[]; nodes: readonly Placed[] }>({ nodes: [] });
  const readBy = useRef(read);
  // Read otherwise — a page moved — every node is read again in the place it has.
  if (readBy.current !== read) {
    readBy.current = read;
    standing.current = { ...standing.current, nodes: standing.current.nodes.map((each) => ({ ...each, node: read(JSON.parse(each.written)) })) };
  }
  if (children === NOTHING) standing.current = EMPTY;
  else if (children !== undefined && standing.current.answered !== children) {
    standing.current = { answered: children, nodes: placedNodes(children, standing.current.nodes, () => ++minted.current, read) };
  }
  return standing.current;
}

/**
 * The nodes answered last, each keeping its place through a new answer that
 * holds it again; the last ones while there is none. Those of a `withdrawn`
 * answer are let go for good, so no later read stands them there again.
 */
export function usePlacedNodes(answered: readonly unknown[] | undefined, withdrawn = false): { answered?: readonly unknown[]; nodes: readonly Placed[] } {
  const { pageAddresses } = useContext(RendererContext);
  return usePlaces(withdrawn ? NOTHING : answered, useCallback((child: unknown) => addressedNode(hosted.node(child as SpecNode), pageAddresses), [pageAddresses]));
}

const readDrawn = (child: unknown): SpecNode => child as SpecNode;

/** The nodes of a list delivered already read, each keeping its place while the list still holds it. */
export const useKeptNodes = (nodes: readonly SpecNode[]): readonly Placed[] => usePlaces(nodes, readDrawn).nodes;

/** Nodes a component of the page was answered, drawn over the roots bound around it. */
export function DrawnNodes({ nodes }: { nodes: readonly unknown[] }): ReactNode {
  return usePlacedNodes(nodes).nodes.map((each) => <Node key={each.key} node={each.node} />);
}
