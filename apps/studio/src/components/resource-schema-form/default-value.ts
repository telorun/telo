import { inferType } from "./field-control";
import {
  collectRefTargets,
  refSlotOf,
  resolveRefCandidates,
  toRefValue,
  type RefResolver,
} from "./ref-candidates";
import type { JsonSchemaProperty, ResolvedResourceOption } from "./types";

/** Editor-coupled default-value builder. Aware of `x-telo-ref` resolution
 *  against `ResolvedResourceOption[]`, so it does not belong in a generic
 *  JSON Schema utility — keep the editor-scoped name to discourage lifting. */
export function buildEditorDefaultValue(
  prop: JsonSchemaProperty,
  resolvedResources: ResolvedResourceOption[],
  registry?: RefResolver | null,
): unknown {
  if (prop.default !== undefined) return prop.default;

  // Every accepted kind, not just a directly-annotated one: a slot whose ref
  // sits in an `anyOf` branch renders as a picker, so it must seed a default
  // ref too or the widget opens on a value its own control cannot produce.
  const refTargets = collectRefTargets(prop);
  if (refTargets.length > 0) {
    const options = resolveRefCandidates(refTargets, resolvedResources, registry, refSlotOf(prop));
    if (options.length === 0) return undefined;
    return toRefValue(options[0]);
  }

  const kind = inferType(prop);
  if (kind === "boolean") return false;
  if (kind === "integer" || kind === "number") return 0;
  if (kind === "array") return [];
  if (kind === "object") return {};
  if (Array.isArray(prop.enum) && prop.enum.length > 0) return prop.enum[0];
  return "";
}

/** The initial value of a required member of a NEW object item. A required
 *  scalar is left unset unless the schema gives its value (`default`, `const`
 *  or a single `enum` entry): an invented `0` or `""` is a value the author
 *  never chose, and often one the schema refuses (`minimum`, `minLength`). */
export function buildMemberDefaultValue(
  prop: JsonSchemaProperty,
  resolvedResources: ResolvedResourceOption[],
  registry?: RefResolver | null,
): unknown {
  if (prop.default !== undefined) return prop.default;
  if ("const" in prop && prop.const !== undefined) return prop.const;
  if (Array.isArray(prop.enum) && prop.enum.length === 1) return prop.enum[0];
  const scalar = ["string", "integer", "number", "boolean"].includes(prop.type ?? "");
  if (scalar && collectRefTargets(prop).length === 0) return undefined;
  return buildEditorDefaultValue(prop, resolvedResources, registry);
}
