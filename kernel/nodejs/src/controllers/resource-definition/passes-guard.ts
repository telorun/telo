import {
  effectiveAuthorSchema,
  effectiveContractField,
  passesProblems,
  type DefResolver,
  type KindSchemas,
} from "@telorun/analyzer";
import { RuntimeError, type ResourceDefinition } from "@telorun/sdk";

/** What the guard reads of the kernel: a shape by name, and the kinds assignable to a kind. */
export interface PassesGuardHost {
  lookupSchema(name: string): object | undefined;
  assignableKinds(kind: string): string[];
}

/**
 * `passes` on a reference slot, refused when a kind registers, through the
 * analyzer's reader — `telo check` reports the same problems as
 * `X_TELO_REF_INVALID_PASSES`, and this is what refuses them in a dependency's
 * schema no load's analysis reaches. A location crossing a reference slot is
 * walked into the effective schema of the slot kind and each kind assignable to
 * it; an abstract slot kind is not walked past, since an implementation
 * registered later may declare the field.
 * A slot kind not registered yet defers the definition, its own kind excepted.
 */
export function refuseInvalidPasses(
  definition: ResourceDefinition,
  effectiveSchema: unknown,
  resolveDef: DefResolver,
  ctx: PassesGuardHost,
): void {
  const name = String(definition.metadata?.name);
  const kindOf = (definition as unknown as { kind: string }).kind;
  const module = definition.metadata?.module;
  const self = new Set([`Self.${name}`, `${module}.${name}`]);
  const pending = new Set<string>();
  const resolve = (kind: string): ResourceDefinition | undefined => {
    if (self.has(kind)) return definition;
    const found = resolveDef(kind);
    if (!found) pending.add(kind);
    return found;
  };
  // A slot may hold the kind or any kind assignable to it, as the analyzer reads it.
  const kindSchemas: KindSchemas = (kind) => {
    const found = resolve(kind);
    if (!found || (found as { kind?: string }).kind === "Telo.Abstract") return [];
    const canonical = found.metadata?.module ? `${found.metadata.module}.${found.metadata.name}` : String(found.metadata?.name);
    const assignable = ctx.assignableKinds(canonical).filter((sub) => sub !== canonical);
    return [found, ...assignable.map((sub) => resolveDef(sub))].flatMap((definition) => {
      if (!definition) return [];
      const schema = effectiveAuthorSchema(definition, resolveDef);
      return schema && typeof schema === "object" ? [{ schema: schema as Record<string, any>, module: definition.metadata?.module }] : [];
    });
  };
  const [problem] = passesProblems(effectiveSchema, `'${name}'`, {
    module,
    shapes: (id) => {
      const schema = ctx.lookupSchema(id) as Record<string, any> | undefined;
      return schema ? { schema, module: undefined } : undefined;
    },
    kindSchemas,
    inputType: effectiveContractField(definition, resolveDef, "inputType"),
    slotInputType: (kind) => {
      const found = resolve(kind);
      return found ? effectiveContractField(found, resolveDef, "inputType") : undefined;
    },
  });
  if (problem) {
    throw new RuntimeError(`ERR_${problem.code}`, `${kindOf} ${problem.message} (at '${problem.path}')`);
  }
  if (pending.size > 0) {
    throw new RuntimeError(
      "ERR_LOCAL_REF_PENDING",
      `${kindOf} '${name}': the kind '${[...pending][0]}' a 'passes' location crosses is not loaded yet.`,
    );
  }
}
