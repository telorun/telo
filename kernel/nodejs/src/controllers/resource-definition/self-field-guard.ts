import { undeclaredSelfFieldClause, undeclaredSelfReads } from "@telorun/analyzer";
import { RuntimeError, type ResourceContext, type ResourceManifest } from "@telorun/sdk";

/**
 * `ERR_CEL_UNKNOWN_FIELD` — a definition whose own CEL reads `self.name` while
 * its kind declares no field `name`, refused where the kind registers, in every
 * position and whatever the schema admits, unless a `$ref` of it cannot be
 * followed. A module published when `self.name` was the resource's own name
 * would otherwise read another value unnoticed, or fail mid-run. Any other
 * undeclared field is `telo check`'s alone to refuse, at the module declaring
 * the kind, and reads here as what the resource holds. `authorSchema` is the
 * kind's schema with its inheritance folded, so every hop of `extends` is
 * loaded. A named shape it references that is not registered yet defers the
 * definition where `name` could be that shape's.
 */
export function refuseUndeclaredSelfName(
  definition: ResourceManifest,
  authorSchema: Record<string, unknown> | undefined,
  ctx: Pick<ResourceContext, "lookupSchema">,
): void {
  const pending = new Set<string>();
  const read = undeclaredSelfReads(definition, authorSchema, (id) => {
    const shape = ctx.lookupSchema(id) as Record<string, any> | undefined;
    if (!shape) pending.add(id);
    return shape ?? {};
  }).find(({ field }) => field === "name");
  if (!read) return;
  if (pending.size > 0) {
    throw new RuntimeError(
      "ERR_LOCAL_REF_PENDING",
      `Telo.Definition '${definition.metadata.name}': the shape '${[...pending][0]}' its schema references is not loaded yet.`,
    );
  }
  throw new RuntimeError(
    "ERR_CEL_UNKNOWN_FIELD",
    `Telo.Definition '${definition.metadata.name}': \`${read.path}\` reads \`self.name\`, ` +
      `but the kind declares no field \`name\`.${undeclaredSelfFieldClause("name")}`,
  );
}
