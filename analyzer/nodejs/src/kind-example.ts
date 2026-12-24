import { parseConcretePath } from "@telorun/sdk";
import { isKindDocument } from "./kind-declaration.js";
import { DATA_KEYWORDS, NAME_MAP_KEYWORDS, schemaRootDepth } from "./manifest-schemas.js";

/** Annotations whose value is a schema. */
const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set(["x-telo-context", "x-telo-error-context"]);
/** Annotations whose value maps names — the annotation's own arguments, or an author's — to
 *  schemas among other values. */
const SCHEMA_MAP_ANNOTATIONS: ReadonlySet<string> = new Set(["x-telo-ref", "x-telo-type", "x-telo-schema-map"]);

/**
 * Whether the place at `path` of `doc` is beneath the JSON Schema keyword `examples` in a
 * schema a kind document holds — the one answer every walk over a document's expressions
 * asks. A tag there is text shown to a reader, written for whoever uses the kind: it names
 * nothing in the declaring module's scope, reads nothing and calls nothing, so it is held to
 * its engine and its syntax alone, in the declaring module's own analysis (`cel-judge.ts`).
 *
 * The keyword, never a name: a property called `examples` is reached through the keyword
 * `properties`, and a template body holds configuration, no schema.
 *
 * Browser-safe: no Node built-ins.
 */
export function isKindExample(doc: { kind?: unknown } | undefined, path: string | readonly (string | number)[]): boolean {
  if (!path.includes("examples") || typeof doc?.kind !== "string" || !isKindDocument(doc)) return false;
  const keys = typeof path === "string" ? parseConcretePath(path) : path;
  const root = keys && schemaRootDepth(doc.kind, keys);
  if (root === undefined) return false;
  let names = false;
  for (const key of keys!.slice(root)) {
    if (typeof key === "number") continue;
    if (names) {
      names = false;
      continue;
    }
    if (key === "examples") return true;
    if (DATA_KEYWORDS.has(key)) return false;
    if (key.startsWith("x-telo-") && !SCHEMA_ANNOTATIONS.has(key) && !SCHEMA_MAP_ANNOTATIONS.has(key)) return false;
    names = NAME_MAP_KEYWORDS.has(key) || SCHEMA_MAP_ANNOTATIONS.has(key);
  }
  return false;
}
