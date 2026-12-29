import type { RuntimeResource } from "@telorun/sdk";
import type { SpecNode } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { elementController, preparedElement, type PlacedFields } from "./element-controller.js";
import type { JsonSchema } from "./model-schema.js";
import { PAGE_PARAMS } from "./page-path.js";
import { prepareElements } from "./prepared-elements.js";
import { isQuery, type QuerySpec } from "./query-controller.js";
import { failureNode, REQUEST_ERROR } from "./request-failure.js";
import { uiText } from "./spec-texts.js";

type QueryViewResource = RuntimeResource & PlacedFields & { query: unknown; content: unknown[]; loading?: unknown[] | null; failure?: unknown[] | null };

/** What `loading` is when the author leaves it out. */
const DEFAULT_LOADING: SpecNode = { type: "text", text: uiText("loading"), style: "muted", fill: false };

/** The roots each list of a query view reads: `data` in `content`, `error` in
 *  `failure` and the `data` drawn above it, null where none is, the query's own `query` and `form` in all three, over the ones
 *  bound around it. */
function listRoots(spec: QuerySpec, formSchema: JsonSchema | undefined, { form: around, ...outer }: RootSchemas) {
  const shared: RootSchemas = {
    ...outer,
    query: { type: "object", properties: spec.query, additionalProperties: false },
    params: outer.params ?? PAGE_PARAMS,
    // A query naming no form withholds `form`, even where an enclosing query names one.
    ...(formSchema ? { form: formSchema } : {}),
  };
  return { content: { ...shared, data: spec.schema }, loading: shared, failure: { ...shared, error: REQUEST_ERROR, data: { ...spec.schema, type: ["object", "null"] } } };
}

export const QueryViewController = elementController<QueryViewResource>("QueryView", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const queried = ctx.resolveRef(resource.query, isQuery, () => `'query' of the element at ${where}`, "Ui.Query");
    const spec = queried.spec();
    const over = listRoots(spec, queried.formShape(), roots);
    const list = (name: "content" | "loading" | "failure") => prepareElements(resource[name], { at: `/${name}`, roots: over[name], where: `${where}.${name}` }, ctx);
    const [content, loading, failure] = [await list("content"), await list("loading"), await list("failure")];
    const failed = [failureNode(over.failure, { ctx, owner: where })];
    return {
      fields: {},
      holds: [content, loading, failure],
      node: async (own, bindings, context) => ({
        type: "query",
        query: spec,
        content: await content.deliver(bindings, context),
        loading: resource.loading == null ? [DEFAULT_LOADING] : await loading.deliver(bindings, context),
        failure: resource.failure == null ? failed : await failure.deliver(bindings, context),
      }),
    };
  }),
);
