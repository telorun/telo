import type { ResourceManifest } from "@telorun/sdk";
import { canonicalTypeSchemaId } from "@telorun/sdk";
import { SYNTHESIZED_SCHEMA, withReachedFragmentDefs } from "@telorun/analyzer";
import type { ResourceContextImpl } from "./resource-context.js";

/**
 * A declaration of a `Telo.Type` kind whose schema root carries
 * `x-telo-synthesized-schema` is a named shape: the shape that root computes
 * from the declaration (`ctx.resolveSynthesizedSchema("")`), registered under
 * the ids the built-in `Telo.JsonSchema` controller registers a shape under —
 * `<module>.<name>`, `<name>` and `telo:<module>/<name>` — whatever controller
 * the kind has.
 */
export function registerDerivedShape(
  resource: ResourceManifest,
  effective: { capability?: string; schema?: unknown } | undefined,
  ctx: ResourceContextImpl,
): void {
  if (effective?.capability !== "Telo.Type") return;
  const root = effective.schema;
  if (!root || typeof root !== "object" || !(SYNTHESIZED_SCHEMA in root)) return;
  const module = resource.metadata?.module;
  const name = resource.metadata?.name;
  if (typeof module !== "string" || typeof name !== "string") return;
  const synthesized = ctx.resolveSynthesizedSchema("");
  if (!synthesized) return;
  const schema = withReachedFragmentDefs(
    synthesized as Record<string, any>,
    (id) => ctx.lookupSchema(id) as Record<string, any> | undefined,
  );
  ctx.registerSchema(`${module}.${name}`, schema);
  ctx.registerSchema(name, schema);
  ctx.registerSchema(canonicalTypeSchemaId(module, name), schema);
}
