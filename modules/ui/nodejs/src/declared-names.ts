import { RuntimeError, type ResourceContext, type ResourceManifest } from "@telorun/sdk";
import { referenceOf } from "./address-spec.js";

/** A page or router as a served answer names it, `<Module>.<name>`; undefined for a declaration of no named module. */
export function qualifiedName(manifest: { metadata?: { name?: unknown; module?: unknown } }): string | undefined {
  const { name, module } = manifest.metadata ?? {};
  return typeof name === "string" && typeof module === "string" ? `${module}.${name}` : undefined;
}

/** Live page or router → its `<Module>.<name>`, told by whoever holds the reference to it: an instance knows its kind and no module's name. */
const names = new WeakMap<object, string>();

/** Records what `reference`, the slot's value as written, names, for the `instance` it resolved to. */
export function nameHeld<T extends object>(instance: T, reference: unknown, ctx: ResourceContext): T {
  const written = referenceOf(reference);
  const manifest = written && (ctx.resolveDeclaredManifest?.(written.name, written.alias) as ResourceManifest | undefined);
  const name = manifest && qualifiedName(manifest);
  if (name !== undefined) names.set(instance, name);
  return instance;
}

/** The `<Module>.<name>` a live page or router is linked by; undefined where nobody holding it knew. */
export const heldName = (instance: object): string | undefined => names.get(instance);

/** The name a link by reference crosses the wire under. */
export function requiredName(name: string | undefined, label: string): string {
  if (name === undefined) {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", `${label} names a declaration whose module this host does not tell, so no other page can be linked from what an address answers.`);
  }
  return name;
}
