/**
 * What a `Telo.Definition`'s role says of how it is implemented: the template
 * body keys its role writes (`TEMPLATE_DISPATCH_ROLE_MISMATCH`), that a
 * concrete kind has a controller, an inherited one or a body
 * (`KIND_IMPLEMENTATION_MISSING`), and which kinds each key's target may be
 * (`REFERENCE_KIND_MISMATCH`). Read from the role's `dispatchTargets`, never a
 * role's name: a key accepts its target by kind, as a reference slot does, and
 * the entry point decides only how the kernel enters it.
 *
 * One reader, shared by `telo check` and the kernel's definition registration,
 * so the two refuse the same definitions with the same words. Browser-safe.
 */
import {
  acceptsRole,
  declarableRoles,
  dispatchKeysOf,
  dispatchTargetsOf,
  entryPointOf,
  quotedKindList,
  TEMPLATE_DISPATCH_KEYS,
  type TemplateDispatchKey,
} from "./role-roster.js";

export interface TemplateDispatchRoleProblem {
  readonly code: "TEMPLATE_DISPATCH_ROLE_MISMATCH";
  /** The body key written, the path the problem is reported at. */
  readonly path: string;
  readonly message: string;
}

const written = (definition: Record<string, unknown>, key: string): boolean =>
  definition[key] !== undefined && definition[key] !== null;

/** `'provide:'`, `'run:' or 'targets:'` — the keys a role's kinds write. */
function keyList(keys: readonly string[]): string {
  const quoted = keys.map((key) => `'${key}:'`);
  return quoted.length <= 1 ? (quoted[0] ?? "") : `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/**
 * Every template body key `definition` writes that its role `role` does not
 * list in its `dispatchTargets`, naming the keys it does and the declarable
 * roles whose kinds write the key. A role not yet known (an unresolved
 * ancestor) is not judged.
 */
export function templateDispatchRoleProblems(
  definition: Record<string, unknown>,
  role: string | undefined,
): TemplateDispatchRoleProblem[] {
  if (role === undefined) return [];
  const allowed = dispatchKeysOf(role);
  const out: TemplateDispatchRoleProblem[] = [];
  for (const key of TEMPLATE_DISPATCH_KEYS) {
    if (!written(definition, key) || allowed.includes(key)) continue;
    const dispatching = declarableRoles().filter((other) => dispatchKeysOf(other).includes(key));
    out.push({
      code: "TEMPLATE_DISPATCH_ROLE_MISMATCH",
      path: key,
      message:
        `'${key}:' is not how a '${role}' is dispatched — ` +
        (allowed.length > 0
          ? `write ${keyList(allowed)}`
          : entryPointOf(role) === "none"
            ? `a '${role}' is never entered, so its kinds write no body key`
            : `a '${role}' is implemented by 'controllers:'`) +
        (dispatching.length > 0 ? `, or extend ${quotedKindList(dispatching)}` : ""),
    });
  }
  return out;
}

/** Whether `definition` writes a template body: `resources:` or a dispatch key. */
export function writesTemplateBody(definition: Record<string, unknown>): boolean {
  return written(definition, "resources") || TEMPLATE_DISPATCH_KEYS.some((key) => written(definition, key));
}

/**
 * Why a concrete kind of role `role` has no implementation, or undefined when it
 * has one: its own `controllers:`, a body key its role writes, or a controller it
 * inherits along `extends` (`inherits`). A role never entered (entry point
 * `none`) needs none; a role not yet known is not judged.
 */
export function kindImplementationMissing(
  definition: Record<string, unknown>,
  role: string | undefined,
  inherits: boolean,
): string | undefined {
  // A role no module kind may take is refused where it is extended.
  if (role === undefined || !declarableRoles().includes(role) || entryPointOf(role) === "none") return undefined;
  // A malformed `controllers:` is the schema's to report.
  const controllers = definition.controllers;
  if (controllers !== undefined && controllers !== null && !(Array.isArray(controllers) && controllers.length === 0)) {
    return undefined;
  }
  const keys = dispatchKeysOf(role);
  if (inherits || keys.some((key) => written(definition, key))) return undefined;
  return keys.length > 0
    ? `has no controller, no inherited controller and no ${keyList(keys)}`
    : `has no controller and no inherited controller`;
}

/**
 * What is wrong with a template body's `invoke:` / `run:` / `provide:` /
 * `mount:` naming an entry of role `role` (`source` the reference as written)
 * under a definition of role `definingRole`, or undefined: the entry's kind
 * must be one the defining role's `dispatchTargets` lists for the key — and a
 * provider at `provide:` must declare an `outputType` (`providesOutput`), since
 * only then does its `provide()` answer. A role not yet known, and a key the
 * defining role does not write (`TEMPLATE_DISPATCH_ROLE_MISMATCH`'s), are not
 * judged. Reported as `REFERENCE_KIND_MISMATCH`.
 */
export function bodyTargetProblem(
  slot: Exclude<TemplateDispatchKey, "targets">,
  source: string,
  definingRole: string | undefined,
  role: string | undefined,
  providesOutput: boolean,
): string | undefined {
  const accepted = dispatchTargetsOf(definingRole, slot);
  if (role === undefined || accepted === undefined) return undefined;
  if (!acceptsRole(accepted, role)) {
    return (
      `'${slot}: !ref ${source}' names an entry whose kind extends '${role}', which '${slot}:' cannot ` +
      `enter — it enters a kind extending ${quotedKindList(accepted)}.`
    );
  }
  if (slot === "provide" && entryPointOf(role) === "provide" && !providesOutput) {
    return (
      `'${slot}: !ref ${source}' names a provider whose kind declares no 'outputType', so its ` +
      `'provide()' answers nothing — declare an 'outputType' on its kind, or provide through an operation.`
    );
  }
  return undefined;
}
