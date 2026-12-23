import type { ResourceManifest } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";
import { liveInstance } from "./live-instance.js";
import { isNeedFulfilment } from "./need-fulfilment.js";
import { handleOfInstance } from "./resource-handle.js";

/**
 * Instance → the manifest it was DECLARED with, recorded at `create()` — the
 * kernel's single instance-production site, beside where the handle is minted
 * and the contract is bound.
 *
 * A contract typed from a referenced declaration
 * (`x-telo-schema-projection-from`) is bound AFTER Phase-5 injection has already
 * replaced the reference in the slot with the live instance, so the reference is
 * gone by the time the contract needs it. This is what recovers the declaration
 * behind it — and recovering it is what lets the kernel enforce exactly the
 * schema the analyzer checked, rather than a reopened one.
 *
 * Its own module rather than a second table in `resource-handle.ts`, which
 * guards an exact export list precisely so a new direction gets looked at: the
 * rule there is that a HANDLE must never become someone else's live instance,
 * and this is the unrelated instance→declaration direction. Weak and one-way —
 * a manifest is obtainable FROM an instance, never an instance from a manifest —
 * so nothing here extends a lifetime or hands out a reference to live state.
 */
const declarations = new WeakMap<object, ResourceManifest>();

/** Record what a live instance was declared with. First record wins, matching
 *  the handle rule: a `base:` child IS its parent instance, and the parent's
 *  declaration is the one that produced it. */
export function recordInstanceDeclaration(instance: object, manifest: ResourceManifest): void {
  if (!declarations.has(instance)) declarations.set(instance, manifest);
}

/** The manifest a live instance was declared with, if it is one of ours. */
export function declarationOfInstance(instance: unknown): ResourceManifest | undefined {
  return instance && typeof instance === "object"
    ? declarations.get(liveInstance(instance as object))
    : undefined;
}

const outermost = new WeakMap<object, ResourceManifest>();

/** Record the declaration an instance was created for at the OUTERMOST level.
 *  Last record wins: a `base:` child IS its parent's instance, and the parent's
 *  declaration (the first record above) is a mapping the author never wrote —
 *  what a reader of the child's own fields wants is the child's. */
export function recordOutermostDeclaration(instance: object, manifest: ResourceManifest): void {
  outermost.set(instance, manifest);
}

/** The declaration an instance was created for, as the resource that is the
 *  instance's own kind declared it. */
export function outermostDeclarationOf(instance: unknown): ResourceManifest | undefined {
  return instance && typeof instance === "object" ? outermost.get(liveInstance(instance as object)) : undefined;
}

/**
 * The declaration a read past a live instance continues in: its OUTERMOST, the
 * one its author wrote — for a `base:` child its own, not the mapping its parent
 * was built from. Undefined for a value that is no live instance. Every instance
 * is minted and has its declaration recorded at `create()`, so one with a handle
 * and no declaration is an invariant failure — except a fulfilment an import or
 * the environment built, which no `create()` produced.
 */
export function instanceDeclaration(value: unknown): ResourceManifest | undefined {
  if (!value || typeof value !== "object") return undefined;
  const handle = handleOfInstance(value);
  if (!handle) return undefined;
  const declaration = outermostDeclarationOf(value);
  if (!declaration && !isNeedFulfilment(value)) {
    throw new RuntimeError(
      "ERR_FATAL",
      `Resource instance '${handle.ref.kind}/${handle.ref.name}' has no recorded declaration; ` +
        `every instance records the declaration it was created for.`,
    );
  }
  return declaration;
}
