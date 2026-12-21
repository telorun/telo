/**
 * **A registered schema as one self-contained document** — for a reader holding
 * no registry: a contract stored by one process and judged against by another
 * running other code (`ctx.resolveContract`).
 *
 * Every named shape the schema reaches through a `$ref`, at any depth, is
 * hoisted under the document's `$defs` as `lookup` answers it (its `extends`
 * folded) and the reference made local; a recursive shape reaches itself by
 * pointer and stays one entry. The reserved fragment definitions a hoisted
 * shape carries (`telo:<Fragment>`) are lifted to the document's own `$defs`,
 * where their pointers already point. Annotations and data are carried
 * untouched. Browser-safe.
 */
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { linkedDefKey } from "./linked-schemas.js";
import { isHoistedFragmentDefKey } from "./manifest-schemas.js";
import { schemaReferenceParts, type NamedShapeLookup } from "./schema-reference.js";

type Schema = Record<string, any>;

const DATA_KEYS: ReadonlySet<string> = new Set(["default", "const", "enum", "examples"]);

const isSchema = (value: unknown): value is Schema => value !== null && typeof value === "object" && !Array.isArray(value);

const escapeSegment = (segment: string): string => segment.replace(/~/g, "~0").replace(/\//g, "~1");

/** Whether a local pointer names a reserved fragment definition. */
function namesFragment(pointer: string): boolean {
  const match = /^#\/\$defs\/([^/]*)/.exec(pointer);
  return match !== null && isHoistedFragmentDefKey(match[1]!.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** `schema` self-contained, and the ids of the named shapes it reaches that
 *  `lookup` answers nothing for — each left as written. */
export function selfContainedSchema(schema: Schema, lookup: NamedShapeLookup): { schema: Schema; unresolved: string[] } {
  const keys = new Map<string, string>();
  const takenKeys = new Set<string>();
  const pending: { id: string; key: string; document: Schema }[] = [];
  const unresolved = new Set<string>();

  const keyOf = (id: string): string | undefined => {
    const known = keys.get(id);
    if (known !== undefined) return known;
    const document = lookup(id);
    if (!isSchema(document)) {
      unresolved.add(id);
      return undefined;
    }
    const canonical = parseCanonicalTypeSchemaId(id);
    const label = canonical ? `${canonical.moduleName}.${canonical.typeName}` : id;
    let key = linkedDefKey(label);
    for (let n = 2; takenKeys.has(key); n++) key = linkedDefKey(`${label}@${n}`);
    takenKeys.add(key);
    keys.set(id, key);
    pending.push({ id, key, document });
    return key;
  };

  /** `node` with every reference resolving in the document being built; `home`
   *  is the key of the hoisted shape it was written in. */
  const rewrite = (node: unknown, home: string | undefined): unknown => {
    if (Array.isArray(node)) return node.map((item) => rewrite(item, home));
    if (!isSchema(node)) return node;
    const out: Schema = {};
    for (const [key, value] of Object.entries(node)) {
      out[key] = key.startsWith("x-telo-") || DATA_KEYS.has(key) ? value : rewrite(value, home);
    }
    if (typeof node.$ref !== "string") return out;
    const { shape, pointer } = schemaReferenceParts(node.$ref);
    const rest = pointer === "#" ? "" : pointer.slice(1);
    if (shape !== undefined) {
      const key = keyOf(shape);
      if (key !== undefined) out.$ref = `#/$defs/${escapeSegment(key)}${rest}`;
    } else if (home !== undefined && !namesFragment(pointer)) {
      out.$ref = `#/$defs/${escapeSegment(home)}${rest}`;
    }
    return out;
  };

  const root = rewrite(schema, undefined) as Schema;
  const hoisted: Record<string, unknown> = {};
  const fragments: Record<string, unknown> = {};
  for (let next = pending.shift(); next; next = pending.shift()) {
    // An `$id` would rebase the pointers written inside the hoisted document.
    const own: Schema = { ...next.document };
    const $defs = own.$defs;
    delete own.$id;
    delete own.$schema;
    delete own.$defs;
    const kept: Schema = {};
    if (isSchema($defs)) {
      for (const [key, body] of Object.entries($defs)) {
        if (isHoistedFragmentDefKey(key)) fragments[key] ??= body;
        else kept[key] = body;
      }
    }
    const document = Object.keys(kept).length > 0 ? { ...own, $defs: kept } : own;
    hoisted[next.key] = rewrite(document, next.key);
  }
  if (Object.keys(hoisted).length === 0) return { schema: root, unresolved: [...unresolved] };
  const ownDefs = isSchema(root.$defs) ? root.$defs : {};
  const lifted = Object.fromEntries(Object.entries(fragments).filter(([key]) => !Object.hasOwn(ownDefs, key)));
  return { schema: { ...root, $defs: { ...ownDefs, ...lifted, ...hoisted } }, unresolved: [...unresolved] };
}
