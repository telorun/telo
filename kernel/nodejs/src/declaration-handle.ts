import { RuntimeError } from "@telorun/sdk";
import { authoredDeclarationOf, declarationScopeOf } from "./declaration-scope.js";
import { outermostDeclarationOf } from "./instance-declaration.js";

/**
 * Registered declaration → the opaque text naming it, minted on first ask and
 * kept for the life of the declaration. The key is the declaration as registered
 * (`authoredDeclarationOf`), so a lookup's answer, a creation's expanded copy and
 * the instance made from either meet at one object. Weak and one-way: a handle
 * names a declaration and never leads back to one.
 */
const handles = new WeakMap<object, string>();
let counter = 0;

/** The handle of the declaration `target` is — one a lookup returned — or the
 *  declaration a live instance was created from; undefined for neither. */
export function declarationHandleOf(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const declaration = outermostDeclarationOf(target) ?? (declarationScopeOf(target) ? target : undefined);
  if (!declaration) return undefined;
  const registered = authoredDeclarationOf(declaration) ?? declaration;
  let handle = handles.get(registered);
  if (!handle) {
    handle = `decl-${++counter}`;
    handles.set(registered, handle);
  }
  return handle;
}

/** {@link declarationHandleOf}, refusing a target that is no declaration. */
export function requireDeclarationHandle(target: unknown): string {
  const handle = declarationHandleOf(target);
  if (handle === undefined) {
    throw new RuntimeError(
      "ERR_REF_UNRESOLVED",
      "ctx.declarationHandle was given something that is neither a declaration a lookup returned nor a live resource created from a declaration.",
    );
  }
  return handle;
}
