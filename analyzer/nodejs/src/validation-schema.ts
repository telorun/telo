import { frozenSchemaCopy, isFrozenSchema } from "./frozen-kind-schema.js";

const validationSchemas = new WeakMap<object, Record<string, any>>();

/** What a declaration is validated against: its kind's author schema, `kind`
 *  and `metadata` admitted where it is closed. One object per author schema,
 *  so every validation of a kind reads one compiled validator. */
export function validationSchemaOf(author: Record<string, any>): Record<string, any> {
  let known = validationSchemas.get(author);
  if (!known) {
    const admitted =
      author.additionalProperties === false
        ? { ...author, properties: { kind: { type: "string" }, metadata: { type: "object" }, ...author.properties } }
        : author;
    // Frozen beside a frozen author schema, so the registry's validator cache
    // holds what it compiles.
    known = admitted !== author && isFrozenSchema(author) ? frozenSchemaCopy(admitted) : admitted;
    validationSchemas.set(author, known);
  }
  return known;
}
