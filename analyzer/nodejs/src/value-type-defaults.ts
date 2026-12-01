/**
 * **A schema `default:` at a slot whose value type is held as an instance, filled
 * decoded before AJV runs.**
 *
 * A default is text the kind's author wrote, so at a slot whose value type is held as
 * an instance (a URL, a duration, a timestamp) it is decoded exactly as the same
 * literal written in a manifest is — by the one decoding walk — never handed over as
 * raw text. AJV's `useDefaults` cannot do that: it writes the JSON literal, which the
 * value-type assertion then refuses. So where a schema declares such a default at any
 * position the one default rule fills (`schema-defaults.ts`: `properties`, `items` in
 * both forms, `additionalItems`, `additionalProperties`, `patternProperties`, a
 * `dependencies` schema, `then` / `else`), the rule fills every default of the value
 * first, decoded, and AJV finds each member present — every one, so an `if` is judged
 * on the value as the validator would have filled it. A schema declaring none is left
 * to AJV whole.
 *
 * A default whose text does not decode is filled as written, and the assertion refuses
 * it naming the form, as it refuses such a literal. A json-represented type (a host
 * path, a port) needs nothing: its text is its value. Browser-safe.
 */
import { isInstanceSlot } from "@telorun/sdk";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { schemaDefaults, type SchemaDefaultsOptions, type SchemaPart } from "./schema-defaults.js";

export { decodedSchemaDefault } from "./schema-defaults.js";

const isSchemaObject = (node: unknown): node is Record<string, any> =>
  !!node && typeof node === "object" && !Array.isArray(node);

/**
 * What fills a value's defaults, in place — or undefined when `schema` declares no
 * instance-typed one, so a caller holding it pays nothing per value. Built once per
 * schema; `decide` judges an `if` (`schema-if-judgement.ts`), and without it no
 * `then` / `else` fills.
 */
export function valueTypeDefaultFiller(
  schema: Record<string, any>,
  external?: ExternalSchemaResolver,
  decide?: SchemaDefaultsOptions["decide"],
): ((value: unknown) => void) | undefined {
  const holdsInstance = instanceReach(external);
  if (!schemaDefaults(schema, { external, admits: holdsInstance }).fillsAny) return undefined;
  const reader = schemaDefaults(schema, { external, inPlace: true, ...(decide ? { decide } : {}) });
  return (value) => {
    reader.fill(value);
  };
}

/** Whether a node's subtree holds a value type held as an instance, anywhere a
 *  decoding walk reaches: a default there has something to decode. Remembered per
 *  node, so a recursive schema is answered rather than cut at its cycle. */
function instanceReach(external: ExternalSchemaResolver | undefined): (part: SchemaPart) => boolean {
  const answers = new Map<object, boolean>();
  return (start) => {
    const known = answers.get(start.schema);
    if (known !== undefined) return known;
    const seen = new Set<object>();
    const pending: SchemaPart[] = [start];
    let reached = false;
    while (pending.length > 0 && !reached) {
      const part = pending.pop()!;
      if (seen.has(part.schema)) continue;
      seen.add(part.schema);
      const answered = answers.get(part.schema);
      if (answered !== undefined) {
        reached = answered;
        continue;
      }
      const s = part.schema;
      if (isInstanceSlot(s)) {
        reached = true;
        continue;
      }
      const children: unknown[] = [
        ...Object.values(isSchemaObject(s.properties) ? s.properties : {}),
        ...Object.values(isSchemaObject(s.patternProperties) ? s.patternProperties : {}),
        ...Object.values(isSchemaObject(s.dependencies) ? s.dependencies : {}),
        ...(Array.isArray(s.items) ? s.items : [s.items]),
        s.additionalItems,
        s.additionalProperties,
        s.then,
        s.else,
        ...(["allOf", "anyOf", "oneOf"] as const).flatMap((key) => (Array.isArray(s[key]) ? s[key] : [])),
      ];
      pending.push(...children.filter(isSchemaObject).map((child) => ({ schema: child, root: part.root })));
      if (typeof s.$ref === "string") {
        const target = resolveRefIn(s, part.root, external);
        if (target.schema !== s) pending.push(target);
      }
    }
    answers.set(start.schema, reached);
    return reached;
  };
}
