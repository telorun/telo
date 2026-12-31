import { useContext, useMemo, useRef } from "react";
import { addressReads, changeKey, resolveRequest, type AddressWire, type Resolution } from "./address-wire.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { ChartPlace } from "./chart/chart-heading.js";
import { fillAttribute, styleAttribute } from "./bindings.js";
import { bodyReads, resolveBody, type BodyTemplate } from "./body-template.js";
import { FormRecordsContext, useFormRoot } from "./form-records.js";
import { useHeldRead } from "./held-read.js";
import { ResponseWatchContext, useHost, useHostStore, type ResponseWatcher } from "./host.js";
import { Nodes, type SpecNode } from "./nodes.js";
import { queryRoot } from "./query-root.js";
import { LastRead } from "./last-read.js";
import { QueryReads, type AskedNow, type QueryRequest, type QueryTerms, type ReadState } from "./query-reads.js";
import { DrawnQueryContext, RendererContext, RootsContext, underMount, VisibleContext, type DrawnQuery } from "./renderer-context.js";
import { extendRoots, withoutRoots, type Roots } from "./scope.js";
import { REQUEST_ERROR_SCHEMA, type RequestError } from "./ui-error.js";
import type { ChartNodeSpec } from "./chart/chart-spec.js";
import type { JsonSchema } from "./validation.js";

/** A query as the page document carries it, every member present (`reloadEvery` when set). */
interface QuerySpec {
  id: string;
  schema: JsonSchema;
  method: "GET" | "QUERY" | "POST";
  url: AddressWire;
  input: { body: BodyTemplate } | null;
  query: Record<string, JsonSchema>;
  /** The id of the form whose settled record `form` reads; null when none. */
  form: string | null;
  reloadOn: string[];
  reloadEvery?: number;
}

/** What a query asks over the roots in scope: its address, and its request where that and the body can be read. */
function asked(spec: QuerySpec, scope: Roots, prefix: string): { resolved: Resolution; bodyFailure?: string; request?: QueryRequest } {
  const resolved = resolveRequest(spec.url, scope, `query '${spec.id}' url`);
  if (!resolved.ok) return { resolved };
  const body = spec.input === null ? undefined : resolveBody(spec.input.body, scope);
  // A body with an expression that fails is not sent: the query draws its failure.
  if (body !== undefined && !body.present && body.failure !== undefined) return { resolved, bodyFailure: body.failure };
  return {
    resolved,
    request: { method: spec.method, url: underMount(prefix, resolved.address), changeAt: changeKey(resolved.address), ...(body?.present ? { body: { value: body.value } } : {}) },
  };
}

/**
 * One query's answer drawn: `content` once an answer is in, `loading` before
 * the node's first, `failure` when the read does not succeed — laid out as a
 * box lays out its children. Every node naming the same query and resolving to
 * the same request draws from one read; a node whose request changes keeps
 * drawing its last answer until the new one is in, and one coming back into
 * sight reads again, drawing it meanwhile. A failed read of the same request keeps the content drawn, the failure and when it was read beneath it,
 * unless the failure says the viewer may no longer see it; any other failed
 * read takes the content out of sight until an answer comes. `failure` reads `data`: what `content`
 * stands drawn over, null where it does not. A query naming a form reads its settled, valid record as
 * `form`: it reads nothing and draws nothing while the form is not on the page,
 * or — when its `url` or body reads `form` — before the form first holds one.
 */
export function QueryNode({ node }: { node: SpecNode }) {
  const host = useHost();
  const reads = useHostStore().queries;
  const { prefix } = useContext(RendererContext);
  const outer = useContext(RootsContext);
  const visible = useContext(VisibleContext);
  const watchers = useContext(ResponseWatchContext);
  const spec = node.query as QuerySpec;
  const query = useMemo(() => queryRoot(spec.query, host.location.search), [spec.query, host.location.search]);
  const forms = useContext(FormRecordsContext);
  const followed = useFormRoot(spec.form);
  const form = followed?.record;
  // `form` is the query's own: a query naming no form withholds one bound around it.
  const scope = useMemo(() => {
    const rest = withoutRoots(outer, ["form"]);
    return spec.form === null ? extendRoots(rest, { query }) : extendRoots(rest, { query, form }, { form: followed?.schema });
  }, [outer, query, spec.form, form, followed?.schema]);
  // The request is this node's place: an address or body reading `clock` is read again only when the request changes.
  const requestReads = useMemo(() => clockBindings([spec.url, spec.input]), [spec.url, spec.input]);
  useClockOutcomes(requestReads, scope);
  const readsForm = useMemo(() => addressReads(spec.url, "form") || (spec.input !== null && bodyReads(spec.input.body, "form")), [spec.url, spec.input]);
  const waiting = followed !== undefined && (!followed.placed || (readsForm && form === undefined));
  // Resolved only once there is a record to read: a url over `form` is not judged while it holds nothing.
  // Read at every draw, never memoized on the scope: a tick that changes what the address or body reads (`clock`) redraws this place, and must be seen.
  const asking = waiting ? undefined : asked(spec, scope, prefix);
  const resolved = asking?.resolved;
  const bodyFailure = asking?.bodyFailure;
  const now = (): AskedNow | undefined => {
    const record = spec.form === null ? undefined : forms.now(spec.form);
    const request = record && asked(spec, extendRoots(scope, { form: record }, { form: followed?.schema }), prefix).request;
    return request && { request, form: record };
  };
  const terms: QueryTerms = { id: spec.id, schema: spec.schema, reloadOn: spec.reloadOn, ...(spec.reloadEvery === undefined ? {} : { reloadEvery: spec.reloadEvery }) };
  const { state, drawn, withdrawn, own } = useHeldRead(terms, asking?.request, asking !== undefined && asking.request === undefined, now);
  const last = useRef<ReadState>(undefined);
  // The request the drawn answer was read by: it moves with the answer, not with the request.
  const answeredAt = useRef<{ key: string; address: string; path?: string }>(undefined);
  // The record of the followed form the drawn answer was read for: one snapshot per answer, never a newer settled record.
  const answeredFor = useRef<{ record: Record<string, unknown> | undefined; schema: unknown }>({ record: undefined, schema: undefined });
  if (state?.outcome !== undefined) {
    if (last.current !== state) answeredFor.current = { record: state.form ?? form, schema: followed?.schema };
    last.current = state;
    const request = asking?.request;
    const key = request && QueryReads.keyOf(spec.id, request);
    if (key !== undefined && answeredAt.current?.key !== key) answeredAt.current = { key, address: request!.url, path: request!.changeAt };
  }

  const unauthorized = spec.reloadOn.includes("unauthorized");
  const inside = useMemo<readonly ResponseWatcher[]>(() => (unauthorized ? [own, ...watchers] : watchers), [unauthorized, watchers, own]);
  const answer = drawn?.answer;
  const data = answer?.data;
  const drawnAt = answeredAt.current;
  const drawnQuery = useMemo<DrawnQuery | undefined>(
    () => (drawnAt === undefined || answer === undefined ? undefined : { address: drawnAt.address, path: drawnAt.path, schema: spec.schema, answer, latest: () => reads.state(drawnAt.key)?.answer ?? answer }),
    [reads, drawnAt, spec.schema, answer],
  );
  const { record: drawnForm, schema: drawnFormSchema } = answeredFor.current;
  const contentRoots = useMemo(
    () =>
      spec.form === null
        ? extendRoots(scope, { data }, { data: spec.schema })
        : extendRoots(scope, { data, form: drawnForm }, { data: spec.schema, form: drawnFormSchema }),
    [scope, data, spec.schema, spec.form, drawnForm, drawnFormSchema],
  );
  // An address that does not resolve sends nothing and draws the failure.
  const failure: RequestError | undefined = resolved !== undefined && !resolved.ok
    ? { code: resolved.error.code, message: resolved.error.message }
    : bodyFailure !== undefined
      ? { code: "ERR_UI_REQUEST_FAILED", message: `The request body could not be built: ${bodyFailure}.` }
      : drawn?.outcome !== undefined && !drawn.outcome.ok
      ? drawn.outcome.error
      : undefined;
  const failed = failure !== undefined;
  const stale = failed && !withdrawn ? drawn : undefined;
  const status = stale ? "stale" : failed ? "error" : data === undefined || withdrawn ? "loading" : "idle";
  const chart = (node.content as SpecNode[]).find(({ type }) => type === "chart");

  // Before the form it follows is there to read, nothing is drawn — not even the loading tree.
  if (resolved === undefined) return null;
  return (
    <div data-telo-part="query" data-state={status} data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
      <ResponseWatchContext.Provider value={inside}>
        {data !== undefined && (
          <div hidden={withdrawn} style={{ display: withdrawn ? "none" : "contents" }}>
            <VisibleContext.Provider value={visible && !withdrawn}>
              <RootsContext.Provider value={contentRoots}>
                <DrawnQueryContext.Provider value={drawnQuery}>
                  <Nodes nodes={node.content} />
                </DrawnQueryContext.Provider>
              </RootsContext.Provider>
            </VisibleContext.Provider>
          </div>
        )}
        {status === "loading" && (
          <RootsContext.Provider value={scope}>
            {chart ? <ChartPlace chart={chart as unknown as ChartNodeSpec}>{node.loading}</ChartPlace> : <Nodes nodes={node.loading} />}
          </RootsContext.Provider>
        )}
        {failed && (
          <RootsContext.Provider value={extendRoots(scope, { error: failure, data: stale?.answer?.data ?? null }, { error: REQUEST_ERROR_SCHEMA, data: { ...spec.schema, type: ["object", "null"] } })}>
            <Nodes nodes={node.failure} />
          </RootsContext.Provider>
        )}
        {stale && <LastRead at={stale.readAt!} />}
      </ResponseWatchContext.Provider>
    </div>
  );
}
