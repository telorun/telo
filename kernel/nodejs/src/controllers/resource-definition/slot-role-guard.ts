import { isRosterEntry, kindRole, rolesUnder, slotRoleProblems, type DefResolver } from "@telorun/analyzer";
import { RuntimeError, type ResourceDefinition } from "@telorun/sdk";

/**
 * A reference slot admitting a task while declaring what the holder passes or
 * what it does with the answer, refused when a kind registers, through the
 * analyzer's reader — `telo check` reports the same problems under each key's
 * `X_TELO_REF_INVALID_*` code, and this is what refuses them in a dependency's
 * schema, which no load's analysis of the consumer reaches. A slot kind not
 * registered yet defers the definition, its own kind excepted.
 */
export function refuseSlotRoleProblems(definition: ResourceDefinition, ownSchema: unknown, resolveDef: DefResolver): void {
  const name = String(definition.metadata?.name);
  const module = definition.metadata?.module;
  const self = new Set([`Self.${name}`, `${module}.${name}`]);
  const pending = new Set<string>();
  const [problem] = slotRoleProblems(ownSchema, `${definition.kind} '${name}'`, (kind) => {
    if (isRosterEntry(kind)) return rolesUnder(kind);
    const found = self.has(kind) ? definition : resolveDef(kind);
    if (!found) {
      pending.add(kind);
      return undefined;
    }
    const role = kindRole(found, resolveDef);
    return role === undefined ? undefined : [role];
  });
  if (problem) {
    throw new RuntimeError(`ERR_${problem.code}`, `${problem.message} (at '${problem.path}')`);
  }
  if (pending.size > 0) {
    throw new RuntimeError(
      "ERR_LOCAL_REF_PENDING",
      `${definition.kind} '${name}': the kind '${[...pending][0]}' a reference slot names is not loaded yet.`,
    );
  }
}
