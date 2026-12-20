import { refSentinelTarget, RuntimeError, type ResourceDefinition } from "@telorun/sdk";
import { isRefSentinel } from "@telorun/templating";
import {
  bodyTargetProblem,
  effectiveContractField,
  isInheritedDelegation,
  kindImplementationMissing,
  kindRole,
  kindRoleMissingMessage,
  nonDispatchThrowsProblem,
  quoteKind,
  templateDispatchRoleProblems,
  type DefResolver,
  type KindSpelling,
} from "@telorun/analyzer";

const BODY_TARGET_SLOTS = ["invoke", "run", "provide", "mount"] as const;

/**
 * What a kind document's role says of it, refused at registration by the
 * readers `telo check` reports through, so a dependency's definition — outside
 * the consumer's entry-scoped check — is refused for everyone who imports it:
 *
 *  - `ERR_KIND_ROLE_MISSING`: an `extends:` chain reaching no role;
 *  - `ERR_THROWS_ON_NON_DISPATCH_ROLE`: a derived `throws:` union on a role no
 *    caller catches from;
 *  - for a `Telo.Definition`, `ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH` (a body key
 *    its role's `dispatchTargets` does not list) and `ERR_KIND_IMPLEMENTATION_MISSING`
 *    (no controller, inherited controller or body).
 *
 * Called once every hop of `extends` is loaded. Answers the kind's role.
 */
export function refuseRoleProblems(
  definition: ResourceDefinition,
  resolveDef: DefResolver,
  spelling: KindSpelling | undefined,
): string | undefined {
  const record = definition as unknown as Record<string, unknown>;
  const label = `${definition.kind} '${definition.metadata?.name}'`;
  const role = kindRole(definition, resolveDef);
  // The built-in vocabulary's roots carry their own role or none by design.
  if (definition.metadata?.module === "Telo") return role;
  if (role === undefined) {
    throw new RuntimeError("ERR_KIND_ROLE_MISSING", `${label}: ${kindRoleMissingMessage(chainEnd(definition, resolveDef, spelling))}`);
  }
  const throwsProblem = nonDispatchThrowsProblem(
    definition.kind,
    String(definition.metadata?.name),
    record.throws as Record<string, unknown> | undefined,
    role,
  );
  if (throwsProblem) throw new RuntimeError("ERR_THROWS_ON_NON_DISPATCH_ROLE", throwsProblem.message);
  if (definition.kind !== "Telo.Definition") return role;

  const [dispatch] = templateDispatchRoleProblems(record, role);
  if (dispatch) throw new RuntimeError(`ERR_${dispatch.code}`, `${label}: ${dispatch.message}`);

  const missing = kindImplementationMissing(record, role, isInheritedDelegation(definition, resolveDef));
  if (missing) throw new RuntimeError("ERR_KIND_IMPLEMENTATION_MISSING", `${label}: ${missing}`);
  return role;
}

/** The kind `definition`'s `extends:` chain ends at, quoted as its file spells
 *  it, or undefined when the definition itself declares no `extends:`. Called
 *  once every hop is loaded. */
function chainEnd(definition: ResourceDefinition, resolveDef: DefResolver, spelling: KindSpelling | undefined): string | undefined {
  const written = typeof definition.extends === "string" && definition.extends.length > 0 ? definition.extends : undefined;
  if (written === undefined) return undefined;
  const direct = resolveDef(written, definition);
  const seen = new Set<ResourceDefinition>();
  let end = direct;
  while (end && !seen.has(end) && typeof end.extends === "string" && end.extends.length > 0) {
    seen.add(end);
    end = resolveDef(end.extends, end) ?? end;
  }
  if (!end) return `'${written}'`;
  const canonical = end.metadata?.module ? `${end.metadata.module}.${end.metadata.name}` : String(end.metadata?.name);
  return quoteKind(canonical, spelling, end === direct ? written : undefined);
}

/**
 * A template body's `invoke:` / `run:` / `provide:` / `mount:` naming an entry of a kind
 * the definition's role does not list for that key — `ERR_REFERENCE_KIND_MISMATCH`, the
 * twin of the same finding `telo check` reports through `bodyTargetProblem`.
 */
export function refuseBodyTargetRoles(definition: ResourceDefinition, resolveDef: DefResolver): void {
  const record = definition as unknown as Record<string, unknown>;
  const label = `${definition.kind} '${definition.metadata?.name}'`;
  const definingRole = kindRole(definition, resolveDef);
  const entries = Array.isArray(record.resources) ? (record.resources as unknown[]) : [];
  for (const slot of BODY_TARGET_SLOTS) {
    const value = record[slot];
    if (!isRefSentinel(value)) continue;
    const target = refSentinelTarget(value);
    if (!target) continue;
    const entry = entries.find(
      (each) => (each as { metadata?: { name?: unknown } } | undefined)?.metadata?.name === target.name,
    ) as { kind?: unknown } | undefined;
    if (typeof entry?.kind !== "string") continue;
    const entryDefinition = resolveDef(entry.kind);
    if (!entryDefinition) continue;
    const problem = bodyTargetProblem(
      slot,
      (value as { source: string }).source,
      definingRole,
      kindRole(entryDefinition, resolveDef),
      effectiveContractField(entryDefinition, resolveDef, "outputType") != null,
    );
    if (problem) throw new RuntimeError("ERR_REFERENCE_KIND_MISMATCH", `${label}: ${problem}`);
  }
}
