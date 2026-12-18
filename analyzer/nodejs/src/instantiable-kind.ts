import type { DefinitionRegistry } from "./definition-registry.js";
import { printKind, type KindSpeller, canonicalKindName } from "./kind-spelling.js";

/**
 * "Can this kind be written as a resource?" — asked in one place.
 *
 * `Telo.Abstract` is the non-instantiable flavor of a base kind: it names a
 * contract for `x-telo-ref` slots and has no controller to construct, so the
 * kernel refuses one at `create()`. Four surfaces have to agree with that —
 * the checker, the "did you mean" list, completion, and the editor's
 * create-and-link picker — and each one that answers it independently is a
 * surface free to offer a kind the runtime will reject, which is exactly what
 * the create picker did with `Telo.Invocable`.
 */
export function isInstantiableDefinition(def: { kind?: string } | undefined): boolean {
  return def != null && def.kind !== "Telo.Abstract";
}

/**
 * The kinds an author could write in place of an abstract one: every
 * instantiable definition that extends it, each named as the scope that wrote
 * the declaration spells it (`printKind`).
 *
 * The subtree is walked, not just its first level: an abstract extending an
 * abstract (`Telo.Runnable` under `Telo.Executable`) contributes its own
 * implementations rather than itself.
 */
export function userFacingImplementationsOf(
  kind: string,
  scope: KindSpeller,
  defs: Pick<DefinitionRegistry, "getByExtends">,
): string[] {
  const out = new Set<string>();
  for (const def of defs.getByExtends(kind)) {
    if (!isInstantiableDefinition(def)) continue;
    const module = (def.metadata as { module?: string } | undefined)?.module;
    const name = def.metadata?.name as string | undefined;
    if (!module || !name) continue;
    out.add(printKind(`${module}.${name}`, scope));
  }
  return [...out].sort();
}

/**
 * The sentence every abstract-instantiation site reports, so the wording does
 * not depend on which shape the declaration was written in.
 *
 * Worded exactly as the kernel's own refusal is (`kernel.ts`), because the
 * static check exists to predict that refusal: a reader who hits one and then
 * the other must not have to work out that they are the same fact.
 */
export function abstractKindMessage(quotedKind: string, implementations: string[]): string {
  const hint = implementations.length
    ? `instantiate a concrete implementation: ${implementations.map((kind) => canonicalKindName(kind)).join(", ")}`
    : "no concrete implementations are registered — import a module that provides one";
  return `Kind ${quotedKind} is abstract and cannot be instantiated directly; ${hint}.`;
}
