import { RuntimeError, type ResourceContext } from "@telorun/sdk";

type Schema = Record<string, any>;

/** Keywords holding data, where a `$ref` is a member like any other. */
const DATA: ReadonlySet<string> = new Set(["enum", "const", "default", "examples"]);

/** What a reference read in `document` names, with the document its own references are read in. */
function resolvedReference(ctx: ResourceContext, reference: string, document: Schema): { schema: Schema; document: Schema } {
  const [id, pointer = ""] = reference.split("#") as [string, string?];
  const named = id === "" ? document : (ctx.lookupSchema(id) as Schema | undefined);
  const schema = pointer
    .split("/")
    .slice(1)
    .reduce<any>((at, step) => at?.[step.replace(/~1/g, "/").replace(/~0/g, "~")], named);
  if (named === undefined || typeof schema !== "object" || schema === null) throw new RuntimeError("ERR_REF_UNRESOLVED", `the schema '${reference}' is not known here.`);
  return { schema, document: named };
}

/**
 * The JSON Schema of one element of the list at `path` of a contract, needing nothing else to be
 * read: every shape it names, itself included, is an entry of its `$defs`. An element nothing types is `{}`.
 */
export function elementSchema(ctx: ResourceContext, contract: Schema, path: readonly (string | number)[]): Schema {
  let schema: unknown = contract;
  let document = contract;
  const follow = (): Schema => {
    while (typeof (schema as Schema | undefined)?.$ref === "string") {
      const named = resolvedReference(ctx, (schema as Schema).$ref, document);
      schema = named.schema;
      document = named.document;
    }
    return (schema ?? {}) as Schema;
  };
  for (const step of path) schema = typeof step === "number" ? follow().items : (follow().properties?.[step] ?? follow().additionalProperties);
  schema = follow().items;
  return closedSchema(ctx, follow(), document);
}

/** `written`, a schema of `document`, needing nothing else to be read: every shape it names is an entry of its `$defs`. */
export function closedSchema(ctx: ResourceContext, written: Schema, document: Schema): Schema {
  const names = new Map<unknown, string>();
  const definitions: Record<string, unknown> = {};
  const closed = (node: unknown, within: Schema): unknown => {
    if (Array.isArray(node)) return node.map((item) => closed(item, within));
    if (typeof node !== "object" || node === null) return node;
    const own = Object.fromEntries(Object.entries(node).filter(([key]) => key !== "$ref" && key !== "$defs").map(([key, value]) => [key, DATA.has(key) ? value : closed(value, within)]));
    if (typeof (node as Schema).$ref !== "string") return own;
    const named = resolvedReference(ctx, (node as Schema).$ref, within);
    let name = names.get(named.schema);
    if (name === undefined) {
      names.set(named.schema, (name = `S${names.size}`));
      definitions[name] = closed(named.schema, named.document);
    }
    return { ...own, $ref: `#/$defs/${name}` };
  };
  const schema = closed(written, document) as Schema;
  return names.size === 0 ? schema : { ...schema, $defs: definitions };
}
