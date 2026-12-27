/**
 * Derived named shapes: a declaration of a `Telo.Type` kind whose schema ROOT
 * carries `x-telo-synthesized-schema` stands for the shape that root computes
 * from the declaration. It is a named shape like any `Telo.JsonSchema`:
 * registered under `telo:<module>/<name>` by the analysis and by the kernel, and
 * read by every shape reader through {@link declaredShapeOf}.
 *
 * Browser-safe: no Node built-ins.
 */
import { canonicalTypeSchemaId } from "@telorun/sdk";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { SchemaSynthesis } from "./synthesized-schema.js";
import { schemaNestsPastValueDepth } from "./value-depth.js";

/** The shape `declaration` stands for under its kind's synthesizing root, or
 *  undefined where the root carries no `x-telo-synthesized-schema`. */
export function derivedShapeOf(
  declaration: Record<string, any>,
  synthesis: SchemaSynthesis,
): Record<string, any> | undefined {
  return synthesis.schemaAt(declaration, []);
}

/**
 * The schema a named-shape declaration holds or stands for: its own `schema`,
 * else — a declaration writing none, a derived shape — the shape registered
 * under its canonical id, which `requests` answer through their derived-shape
 * lookup, else what `requests` read off the declaration itself. An inline
 * declaration, stamped with the module it is written in and no name, has no
 * registered shape and is read off itself.
 * The caller has established that the declaration's kind is a `Telo.Type`.
 */
export function declaredShapeOf(
  declaration: Record<string, any> | undefined,
  requests: Pick<DeclarationRequests, "derivedShapes" | "derivedShapeOf">,
): Record<string, any> | undefined {
  if (!declaration) return undefined;
  const own = writtenShapeSchema(declaration.schema);
  if (own && typeof own === "object" && !Array.isArray(own)) return own as Record<string, any>;
  if (own !== undefined) return undefined;
  const metadata = declaration.metadata as { module?: unknown; name?: unknown } | undefined;
  if (typeof metadata?.module !== "string") return undefined;
  if (metadata.name === undefined) return requests.derivedShapeOf?.(declaration);
  if (typeof metadata.name !== "string") return undefined;
  return requests.derivedShapes?.(canonicalTypeSchemaId(metadata.module, metadata.name)) ?? requests.derivedShapeOf?.(declaration);
}

/** Each written shape schema as {@link writtenShapeSchema} reads it, measured once. */
const measured = new WeakMap<object, unknown>();

/**
 * The schema a shape declaration writes at its `schema:`, or the empty schema
 * when that nests past the depth a validation follows, counted from the
 * declaration's root: such a shape stays declared, its own validation is its one
 * report, and no walk recurses over it. A top-level declaration's was measured at
 * registration (`shape-schema-depth-refusal.ts`), so this is for one declared
 * inside another. Every reader that folds, announces or resolves a shape's schema
 * reads it here.
 */
export function writtenShapeSchema(written: unknown): unknown {
  if (!written || typeof written !== "object") return written;
  let read = measured.get(written);
  if (!read) measured.set(written, (read = schemaNestsPastValueDepth(written, { landed: 2, written: 0 }) ? {} : written));
  return read;
}
