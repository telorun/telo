import { RuntimeError, type ResourceInstance } from "@telorun/sdk";
import type { EntryPoint } from "@telorun/analyzer";
import { liveInstance } from "./live-instance.js";

/**
 * The role each kernel-created instance's kind reaches and the entry point it is
 * entered through — the role's `entryPoint` — recorded once at the
 * instance-production site. Dispatch is nominal: every dispatch site reads this,
 * never which methods an instance happens to have, so a method beyond the entry
 * point is never called; a site deciding whether a target may stand somewhere
 * reads its role.
 */
const ENTRY_POINTS = new WeakMap<object, { readonly entryPoint: EntryPoint; readonly role: string }>();

/** The method each entry point requires of a controller's instance at creation.
 *  `mount` and `none` require nothing: a mount is reached by its holder. */
const ENTRY_METHODS: Readonly<Record<EntryPoint, string | undefined>> = {
  invoke: "invoke",
  run: "run",
  start: "run",
  provide: "provide",
  call: "call",
  write: "write",
  mount: undefined,
  none: undefined,
};

export function bindEntryPoint(instance: ResourceInstance, entryPoint: EntryPoint, role: string): void {
  ENTRY_POINTS.set(instance, { entryPoint, role });
}

/** The entry point `instance` is entered through; undefined for an instance no
 *  kernel created. */
export function entryPointOfInstance(instance: object): EntryPoint | undefined {
  return ENTRY_POINTS.get(liveInstance(instance))?.entryPoint;
}

/** Every method some role is entered through. */
export const ENTRY_POINT_METHODS: ReadonlySet<PropertyKey> = new Set(
  Object.values(ENTRY_METHODS).filter((method) => method !== undefined),
);

/** The method `instance` is entered through; undefined for a kind the kernel
 *  never enters. */
export function entryMethodOf(instance: object): string | undefined {
  const entryPoint = entryPointOfInstance(instance);
  return entryPoint && ENTRY_METHODS[entryPoint];
}

/** The role `instance`'s kind reaches; undefined for an instance no kernel
 *  created. */
export function roleOfInstance(instance: object): string | undefined {
  return ENTRY_POINTS.get(liveInstance(instance))?.role;
}

/**
 * Refuse a controller's instance that lacks the method its role's entry point
 * names — `ERR_CONTROLLER_ENTRY_POINT_MISSING`, at creation. A provider's
 * `provide()` is required only when its kind declares an `outputType`, since a
 * provider without one is read through its published state alone.
 */
export function refuseMissingEntryPoint(
  instance: ResourceInstance,
  entryPoint: EntryPoint,
  role: string,
  label: string,
  declaresOutput: boolean,
): void {
  const method = ENTRY_METHODS[entryPoint];
  if (method === undefined) return;
  if (entryPoint === "provide" && !declaresOutput) return;
  if (typeof (instance as unknown as Record<string, unknown>)[method] === "function") return;
  throw new RuntimeError(
    "ERR_CONTROLLER_ENTRY_POINT_MISSING",
    `${label}: a '${role}' is entered through ${method}(), but its controller's instance has no ${method}(). ` +
      `Implement ${method}() in the controller, or extend the role whose entry point the controller implements.`,
  );
}
