// Whether a referent's kind fits what a reference slot accepts — the registry's
// one acceptance rule, a function standing in for a callable abstract included —
// and the sentences a mismatch is worded in.

import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { callableSlotVerdict, type CallableSlotContext } from "./callable-slot.js";
import type { DefinitionLookup, DefinitionRegistry } from "./definition-registry.js";
import { kindRole } from "./extends-resolution.js";
import { type KindSpeller, printKind, quoteKind } from "./kind-spelling.js";
import type { RefFieldEntry } from "./reference-field-map.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { isRosterEntry, rolesUnder } from "./role-roster.js";
import { mapJudgement, type Judgement } from "./schema-comparison.js";

/**
 * Is `resolved` (a canonical `<module>.<Kind>`) accepted where `targetKind` is
 * required? The registry's one acceptance rule (`isAssignable`) — a roster
 * entry by role, any other kind by `extends:` — after the constraint is read
 * canonical. `checkKind` below builds a MESSAGE from it and adds nothing to the
 * rule, so a resource input's injection site and an ordinary ref slot cannot
 * come to disagree about what satisfies a constraint.
 *
 * An abstract is satisfied only by an implementer, never by the abstract itself,
 * because a resource declared `kind: <some abstract>` is refused at `create()`
 * and reported as `ABSTRACT_KIND_INSTANTIATED` at its declaration. `isDeclaration`
 * is the ONE exception and it is not an instance: a library's `resources:` entry
 * is constrained by kind alone, so its kind-only stand-in routinely IS an
 * abstract (`connection: {kind: Acme.Connection}`).
 */
export function kindSatisfies(
  resolved: string,
  targetKind: string,
  registry: DefinitionLookup,
  /** The referent is a kind-only stand-in for a `resources:` entry rather than a
   *  resource anything instantiates, so identity satisfies an abstract slot. */
  isDeclaration = false,
): boolean {
  return registry.isAssignable(resolved, registry.resolveRef(targetKind) ?? targetKind, isDeclaration);
}

/** `a 'Telo.Operation' or a 'Telo.Task'` — the roles under roster entry
 *  `entry`, each as `quote` writes it. */
function takenRoles(entry: string, quote: (role: string) => string): string {
  const roles = rolesUnder(entry).map((role) => `a ${quote(role)}`);
  return roles.length <= 1 ? (roles[0] ?? "") : `${roles.slice(0, -1).join(", ")} or ${roles[roles.length - 1]}`;
}

/**
 * Why a referent of role `role` fits no slot naming roster entries `targets`:
 * the role it extends, the roles the slot names, and what each one standing for
 * several roles (`Telo.Executable`) takes. One sentence however many roles the
 * slot names. `referent` is the referent's kind as the reading file spells it.
 */
export function roleSlotMismatch(
  referent: string,
  role: string | undefined,
  targets: readonly string[],
  quote: (kind: string) => string,
): string {
  const named = targets.map(quote).join(" or ");
  const what = role === undefined ? `${referent} reaches no role` : `${referent} extends ${quote(role)}`;
  const takes = targets
    .filter((target) => rolesUnder(target).length > 1 || !rolesUnder(target).includes(target))
    .map((target) => `${quote(target)} takes ${takenRoles(target, quote)}`);
  return `${what}, not ${named}${takes.length > 0 ? ` — ${takes.join("; ")}` : ""}`;
}

/** {@link kindSatisfies} at every kind a slot accepts, rendered as messages.
 *  The acceptance rule is not restated here — only what to say when it fails,
 *  which needs the slot's alternatives and the target's flavour. */
export function checkKind(
  kind: string,
  entry: Pick<RefFieldEntry, "refs">,
  registry: DefinitionLookup,
  aliases: AliasResolver,
  /** See {@link kindSatisfies}: the referent is a `resources:` stand-in. */
  isDeclaration: boolean,
  /** The scope of the file reading the slot, which spells the kinds it expects. */
  reader: KindSpeller | undefined,
  /** The referent's kind as that file names it, where the caller holds the referent. */
  referentShown?: string,
): string[] {
  const resolved = aliases.resolveKind(kind) ?? kind;
  const referentKind = referentShown ?? quoteKind(resolved, aliases, kind);
  const spell = (canonical: string) => printKind(canonical, reader);
  // A qualified kind whose prefix names no import in this scope is a bad NAME
  // rather than a bad type — `{kind: NotAnAlias.Script}` where only `Lib` is
  // imported — and this check is the only place it surfaces, so it is never
  // waved through as partial context. Asked of the resolver, which reports
  // `unknown` for exactly that case: a kind reached through a DECLARED alias
  // resolves (`ok`) even when the target's definitions are not loaded, and a
  // gated one says so separately.
  const unknownAlias =
    kind.includes(".") &&
    aliases.resolveKindResult(kind).status === "unknown" &&
    // …and the registry does not hold it under the name as written either. A
    // manifest may carry a canonical `<module>.<Kind>`, which no alias resolves
    // and which is nonetheless perfectly identified.
    registry.resolve(resolved) === undefined;
  const errors: string[] = [];
  const targets: string[] = [];
  for (const refStr of entry.refs) {
    const targetKind = registry.resolveRef(refStr);
    if (!targetKind) return [];
    if (!registry.resolve(targetKind)) return [];
    if (!unknownAlias && kindSatisfies(resolved, targetKind, registry, isDeclaration)) return [];
    targets.push(targetKind);
  }
  // What this kind IS, beside what would fit: its role is the half the author
  // acts on, so it is stated whatever follows.
  const role = kindRole(registry.resolve(resolved), (k) => registry.resolve(k));
  // A slot naming roles only takes kinds by role: one sentence for all of them.
  if (!unknownAlias && targets.every(isRosterEntry)) {
    return [roleSlotMismatch(referentKind, role, targets, (k) => quoteKind(k, reader))];
  }
  const ownRole = role ? ` (role '${role}')` : "";
  for (const targetKind of targets) {
    const targetDef = registry.resolve(targetKind)!;
    const subtypes = registry.assignableKinds(targetKind).filter(
      (d) => `${d.metadata.module}.${d.metadata.name}` !== targetKind,
    );
    const subtypeKinds = new Set(subtypes.map((d) => `${d.metadata.module}.${d.metadata.name}`));
    if (targetDef.kind === "Telo.Abstract") {
      // Suggest only what an author can actually wire: the subtree may hold
      // abstracts, which are non-instantiable and would read as fixes that
      // cannot work.
      const concrete = subtypes
        .filter((d) => d.kind !== "Telo.Abstract")
        .map((d) => spell(`${d.metadata.module}.${d.metadata.name}`));
      const options = concrete.length > 0 ? concrete : [...subtypeKinds].map(spell);
      errors.push(
        `${referentKind}${ownRole} does not implement ${quoteKind(targetKind, reader)}` +
          (options.length > 0 ? ` (known implementations: ${options.join(", ")})` : ""),
      );
    } else {
      const options = subtypeKinds.size > 0 ? ` or a subtype (${[...subtypeKinds].map(spell).join(", ")})` : "";
      errors.push(`${referentKind} does not match required ${quoteKind(targetKind, reader)}${options}`);
    }
  }
  return errors;
}

/** The nominal verdict at a slot, overruled where a function stands in for a
 *  callable abstract by structure — and explained by it where it does not. */
export function callableKindVerdict(
  kindErrors: string[],
  referent: ResourceManifest | undefined,
  label: string,
  refs: readonly string[],
  callableSlots: () => CallableSlotContext,
): Judgement<string[]> {
  if (kindErrors.length === 0 || !referent) return kindErrors;
  return mapJudgement(callableSlotVerdict(referent, label, refs, callableSlots()), (verdict) =>
    !verdict ? kindErrors : verdict.satisfied ? [] : [...verdict.reasons],
  );
}

/**
 * Why the kind of `referent`, spelled in `scope`, does not satisfy a slot of
 * `refs`: empty where it does, and at a slot taking a function, which one of
 * another kind satisfies by its signature.
 */
export function nominalKindErrors(
  referent: ResourceManifest,
  refs: readonly string[],
  registry: DefinitionRegistry,
  scope: AliasResolver,
): string[] {
  const resolve = (kind: string) => registry.resolve(kind);
  const takesFunction = refs.some((ref) => kindRole(registry.resolve(registry.resolveRef(ref) ?? ref), resolve) === "Telo.Callable");
  return takesFunction ? [] : checkKind(referent.kind, { refs: [...refs] }, registry, scope, false, scope);
}

/**
 * Why a reference to `referent` does not satisfy a slot of `refs`, as the
 * per-reference check words it after `reference at '<path>' → `; empty when it
 * does. `scope` spells the referent's kind — the aliases of the module that
 * wrote it.
 */
export function referentKindErrors(
  referent: ResourceManifest,
  label: string,
  refs: readonly string[],
  registry: DefinitionRegistry,
  scope: AliasResolver,
  callableSlots: () => CallableSlotContext,
  /** The scope of the file reading the slot. */
  reader: KindSpeller | undefined,
): Judgement<string[]> {
  if (typeof referent.kind !== "string") return [];
  return callableKindVerdict(
    checkKind(referent.kind, { refs: [...refs] }, registry, scope, isInjectedDeclaration(referent), reader),
    referent,
    label,
    refs,
    callableSlots,
  );
}
