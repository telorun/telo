import { useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { addressReads, changeKey, resolveRequest, type AddressWire } from "./address-wire.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { fillAttribute, styleAttribute } from "./bindings.js";
import { bodyReads, resolveBody, type BodyTemplate } from "./body-template.js";
import { useFormRoot } from "./form-records.js";
import { ResponseWatchContext, useHost, useHostStore, type ResponseWatcher } from "./host.js";
import { Nodes, type SpecNode } from "./nodes.js";
import { queryRoot } from "./query-root.js";
import { QueryReads, type Holder, type QueryRequest, type QueryTerms, type ReadState } from "./query-reads.js";
import { QueryAddressContext, RendererContext, RootsContext, underMount, VisibleContext } from "./renderer-context.js";
import { extendRoots, withoutRoots } from "./scope.js";
import { useSay } from "./texts.js";
import { REQUEST_ERROR_SCHEMA, type RequestError } from "./ui-error.js";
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

/**
 * One query's answer drawn: `content` once an answer is in, `loading` before
 * the node's first, `failure` when the read does not succeed — laid out as a
 * box lays out its children. Every node naming the same query and resolving to
 * the same request draws from one read; a node whose request changes keeps
 * drawing its last answer until the new one is in. A failed read keeps the
 * content out of sight, but a failed tick of `reloadEvery` keeps it drawn, the
 * failure beside it. A query naming a form reads its settled, valid record as
 * `form`: it reads nothing and draws nothing while the form is not on the page,
 * or — when its `url` or body reads `form` — before the form first holds one.
 */
export function QueryNode({ node }: { node: SpecNode }) {
  const reads = useHostStore().queries;
  const host = useHost();
  const say = useSay();
  const { prefix } = useContext(RendererContext);
  const outer = useContext(RootsContext);
  const visible = useContext(VisibleContext);
  const watchers = useContext(ResponseWatchContext);
  const spec = node.query as QuerySpec;
  const query = useMemo(() => queryRoot(spec.query, host.location.search), [spec.query, host.location.search]);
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
  const resolved = waiting ? undefined : resolveRequest(spec.url, scope, `query '${spec.id}' url`);
  const body = resolved === undefined || !resolved.ok || spec.input === null ? undefined : resolveBody(spec.input.body, scope);
  // A body with an expression that fails is not sent: the query draws its failure.
  const bodyFailure = body !== undefined && !body.present ? body.failure : undefined;
  const request = useMemo<QueryRequest | undefined>(() => {
    if (resolved === undefined || !resolved.ok || bodyFailure !== undefined) return undefined;
    return {
      method: spec.method,
      url: underMount(prefix, resolved.address),
      changeAt: changeKey(resolved.address),
      ...(body?.present ? { body: { value: body.value } } : {}),
    };
  }, [resolved, spec, body, bodyFailure, prefix]);
  const key = request === undefined ? undefined : QueryReads.keyOf(spec.id, request);

  const current = useRef(key);
  current.current = key;
  const holder = useRef<Holder>(undefined as unknown as Holder);
  holder.current ??= {
    visible,
    watchers,
    say,
    own: (response) => {
      if (response.status === 401 && current.current !== undefined) reads.trigger(current.current);
    },
  };
  Object.assign(holder.current, { visible, watchers, say });

  const terms: QueryTerms = { id: spec.id, schema: spec.schema, reloadOn: spec.reloadOn, ...(spec.reloadEvery === undefined ? {} : { reloadEvery: spec.reloadEvery }) };
  useEffect(() => (key === undefined || request === undefined ? undefined : reads.hold(key, terms, request, holder.current)), [key]);
  useEffect(() => reads.shown(holder.current), [visible]);

  const subscribe = useCallback((listener: () => void) => (key === undefined ? () => {} : reads.subscribe(key, listener)), [key]);
  const state = useSyncExternalStore(subscribe, () => (key === undefined ? undefined : reads.state(key)));
  const last = useRef<ReadState>(undefined);
  // The address the drawn answer was read at: it moves with the answer, not with the request.
  const answeredAt = useRef<string>(undefined);
  // The record of the followed form the drawn answer was read for: one snapshot per answer, never a newer settled record.
  const answeredFor = useRef<{ record: Record<string, unknown> | undefined; schema: unknown }>({ record: undefined, schema: undefined });
  if (state?.outcome !== undefined) {
    if (last.current !== state) answeredFor.current = { record: form, schema: followed?.schema };
    last.current = state;
    answeredAt.current = request?.url;
  }
  const drawn = state?.outcome !== undefined ? state : last.current;

  const unauthorized = spec.reloadOn.includes("unauthorized");
  const inside = useMemo<readonly ResponseWatcher[]>(() => (unauthorized ? [holder.current.own, ...watchers] : watchers), [unauthorized, watchers]);
  const data = drawn?.data;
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
  // A failed tick leaves what was read on show, the failure beside it.
  const hidden = failed && !(drawn?.outcome?.tick === true && resolved?.ok === true);
  const status = failed ? "error" : data === undefined ? "loading" : "idle";

  // Before the form it follows is there to read, nothing is drawn — not even the loading tree.
  if (resolved === undefined) return null;
  return (
    <div data-telo-part="query" data-state={status} data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
      <ResponseWatchContext.Provider value={inside}>
        {data !== undefined && (
          <div style={{ display: hidden ? "none" : "contents" }}>
            <VisibleContext.Provider value={visible && !hidden}>
              <RootsContext.Provider value={contentRoots}>
                <QueryAddressContext.Provider value={answeredAt.current}>
                  <Nodes nodes={node.content} />
                </QueryAddressContext.Provider>
              </RootsContext.Provider>
            </VisibleContext.Provider>
          </div>
        )}
        {status === "loading" && (
          <RootsContext.Provider value={scope}>
            <Nodes nodes={node.loading} />
          </RootsContext.Provider>
        )}
        {failed && (
          <RootsContext.Provider value={extendRoots(scope, { error: failure }, { error: REQUEST_ERROR_SCHEMA })}>
            <Nodes nodes={node.failure} />
          </RootsContext.Provider>
        )}
      </ResponseWatchContext.Provider>
    </div>
  );
}
