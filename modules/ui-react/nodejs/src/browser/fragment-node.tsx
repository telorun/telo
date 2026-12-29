import { useContext, useEffect, useMemo } from "react";
import { changeKey, resolveRequest, type AddressWire } from "./address-wire.js";
import { fillAttribute, styleAttribute } from "./bindings.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { useHeldRead } from "./held-read.js";
import { useHostStore } from "./host.js";
import { ErrorNode, Loading, Node, type SpecNode } from "./nodes.js";
import { usePlacedNodes } from "./placed-nodes.js";
import { LastRead } from "./last-read.js";
import { type QueryRequest, type QueryTerms } from "./query-reads.js";
import { RendererContext, RootsContext, underMount } from "./renderer-context.js";
import { useInView } from "./sight.js";
import type { ErrorSpec, RequestError } from "./ui-error.js";

/** What a fragment's address answers: `{ children }`, the nodes standing for it. */
const TERMS: QueryTerms = {
  id: "fragment",
  schema: { type: "object", required: ["children"], properties: { children: { type: "array" } } },
  reloadOn: [],
};
const errorOf = ({ code, message }: RequestError): ErrorSpec => ({ type: "error", code: code ?? "ERR_UI_REQUEST_FAILED", message: message ?? "" });

/**
 * Nodes read from an address of this application after the page was delivered,
 * drawn in the fragment's place over the roots bound there. A changed address
 * reads again and lets go of the read it supersedes, the last nodes staying
 * drawn until the new answer is in. They stay too where a read of the same
 * address fails, with when they were read, unless the viewer may no longer see
 * them; a changed address that fails draws its failure alone.
 */
export function FragmentNode({ node }: { node: SpecNode }) {
  const { fragments } = useHostStore();
  const { prefix } = useContext(RendererContext);
  const roots = useContext(RootsContext);
  const visible = useInView();
  const url = node.url as AddressWire;
  useClockOutcomes(useMemo(() => clockBindings(url), [url]), roots);
  const resolved = resolveRequest(url, roots, "'fragment' url");
  const address = resolved.ok ? resolved.address : undefined;
  const request = useMemo<QueryRequest | undefined>(
    () => (address === undefined ? undefined : { method: "GET", url: underMount(prefix, address), changeAt: changeKey(address), sameOrigin: true, mount: prefix }),
    [address, prefix],
  );
  const { state, drawn, withdrawn } = useHeldRead(TERMS, request, !resolved.ok);

  const failure: RequestError | undefined = !resolved.ok ? resolved.error : state?.outcome?.ok === false ? state.outcome.error : undefined;

  const kept = failure !== undefined && !withdrawn ? state : undefined;
  const { answered, nodes } = usePlacedNodes(drawn?.answer?.data.children as unknown[] | undefined, withdrawn);

  const settled = answered !== undefined || failure !== undefined;
  const standingNodes = useMemo(() => nodes.map((each) => each.node), [nodes]);
  useEffect(() => {
    if (settled) fragments.settle(node, standingNodes);
  }, [fragments, node, settled, standingNodes]);

  const stale = answered !== undefined && (failure !== undefined || state?.outcome === undefined);
  return (
    <div
      data-telo-part="fragment"
      data-state={stale ? "stale" : failure !== undefined ? "error" : answered === undefined ? "loading" : "idle"}
      aria-busy={visible && request !== undefined && state?.outcome === undefined ? true : undefined}
      data-fill={fillAttribute(node)}
      data-style={styleAttribute(node.style)}
    >
      {nodes.map((each) => (
        <Node key={each.key} node={each.node} />
      ))}
      {failure !== undefined ? <ErrorNode error={errorOf(failure)} /> : answered === undefined ? <Loading /> : null}
      {kept && <LastRead at={kept.readAt!} />}
    </div>
  );
}
