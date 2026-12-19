/**
 * What a `Telo.Definition`'s role says of how it is implemented: the template
 * body keys its role's entry point names (`TEMPLATE_DISPATCH_ROLE_MISMATCH`),
 * and that a concrete kind has a controller, an inherited one or a body
 * (`KIND_IMPLEMENTATION_MISSING`). Read from the role's `entryPoint`, never a
 * role's name.
 *
 * One reader, shared by `telo check` and the kernel's definition registration,
 * so the two refuse the same definitions with the same words. Browser-safe.
 */
import {
  bodyTargetEntryPoints,
  declarableRoles,
  entryPointOf,
  roleRoster,
  TEMPLATE_DISPATCH_KEYS,
  templateBodyKeysOf,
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

/** `'Telo.Operation'`, `'Telo.Service' or 'Telo.Task'` — roles a message offers. */
function roleNameList(roles: readonly string[]): string {
  const quoted = roles.map((role) => `'${role}'`);
  return quoted.length <= 1 ? (quoted[0] ?? "") : `${quoted.slice(0, -1).join(", ")} or ${quoted[quoted.length - 1]}`;
}

/**
 * Every template body key `definition` writes that the entry point of its role
 * `role` does not name — `invoke:` for `invoke`, `run:` / `targets:` for `run`
 * and `start`, `provide:` for `provide`, `mount:` for `mount`, none for a role
 * never entered — naming the declarable roles whose entry point does. A role
 * not yet known (an unresolved ancestor) is not judged.
 */
export function templateDispatchRoleProblems(
  definition: Record<string, unknown>,
  role: string | undefined,
): TemplateDispatchRoleProblem[] {
  if (role === undefined) return [];
  const entryPoint = entryPointOf(role);
  const allowed = templateBodyKeysOf(entryPoint);
  const out: TemplateDispatchRoleProblem[] = [];
  for (const key of TEMPLATE_DISPATCH_KEYS) {
    if (!written(definition, key) || allowed.includes(key)) continue;
    const dispatching = declarableRoles().filter((other) => templateBodyKeysOf(entryPointOf(other)).includes(key));
    out.push({
      code: "TEMPLATE_DISPATCH_ROLE_MISMATCH",
      path: key,
      message:
        `'${key}:' is not how a '${role}' is dispatched — ` +
        (allowed.length > 0
          ? `write ${keyList(allowed)}`
          : entryPoint === "none"
            ? `a '${role}' is never entered, so its kinds write no body key`
            : `a '${role}' is implemented by 'controllers:'`) +
        (dispatching.length > 0 ? `, or extend ${roleNameList(dispatching)}` : ""),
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
 * has one: its own `controllers:`, a body key its role's entry point dispatches
 * through, or a controller it inherits along `extends` (`inherits`). A role
 * never entered (entry point `none`) needs none; a role not yet known is not
 * judged.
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
  const keys = templateBodyKeysOf(entryPointOf(role));
  if (inherits || keys.some((key) => written(definition, key))) return undefined;
  return keys.length > 0
    ? `has no controller, no inherited controller and no ${keyList(keys)}`
    : `has no controller and no inherited controller`;
}

/**
 * What is wrong with a template body's `invoke:` / `run:` / `provide:` /
 * `mount:` naming an entry of role `role` (`source` the reference as written),
 * or undefined: an `invoke:` target must be entered by `invoke`, a `run:` target
 * by `run` or `start`, a `mount:` target by `mount`, a `provide:` target by
 * `provide` or `invoke` — and a provider there
 * must declare an `outputType` (`providesOutput`), since only then does its
 * `provide()` answer. A role not yet known is not judged. Reported as
 * `REFERENCE_KIND_MISMATCH`.
 */
export function bodyTargetProblem(
  slot: "invoke" | "run" | "provide" | "mount",
  source: string,
  role: string | undefined,
  providesOutput: boolean,
): string | undefined {
  if (role === undefined) return undefined;
  const entryPoint = entryPointOf(role);
  if (slot === "provide" && entryPoint === "provide") {
    return providesOutput
      ? undefined
      : `'${slot}: !ref ${source}' names a provider whose kind declares no 'outputType', so its ` +
          `'provide()' answers nothing — declare an 'outputType' on its kind, or provide through an operation.`;
  }
  const accepted = bodyTargetEntryPoints(slot);
  if (entryPoint !== undefined && accepted.includes(entryPoint)) return undefined;
  const roles = roleRoster()
    .filter((each) => each.declarable && each.entryPoint !== undefined && accepted.includes(each.entryPoint))
    .map((each) => `'${each.name}'`);
  return (
    `'${slot}: !ref ${source}' names an entry whose kind extends '${role}', which '${slot}:' cannot ` +
    `enter — it enters a kind extending ${roles.join(" or ")}.`
  );
}
