/**
 * What is written beneath a declaration: the declarations an analysis of one
 * expansion draws out of it or finds in its scopes, and the records of the
 * union that may be one, each where it is written and under the options on the
 * way.
 *
 * Browser-safe.
 */
import { isCompiledValue, type ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { Assignment } from "./configuration-dimensions.js";
import {
  holdingOf,
  isAlternatives,
  meet,
  type ConditionedDeclaration,
  type DeadBranchWorld,
  type Forcing,
  type Holding,
} from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import type { ConditionSpace } from "./presence-condition.js";
import type { ScopeSite } from "./scope-address.js";
import { collectScopeMembers, declaringScopeOf } from "./scope-members.js";
import { parseKeys } from "./template-expansion.js";

type Segment = string | number;

/** A container the walk reads into — never a choice, an expression or a reference. */
export function isWalkedContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return !!value && typeof value === "object" && !isAlternatives(value) && !isTaggedSentinel(value) && !isCompiledValue(value);
}

const moduleOf = (manifest: ResourceManifest): string | undefined =>
  (manifest.metadata as { module?: string } | undefined)?.module;

/** A declaration an analysis of one expansion analyses beneath one of `declarations`:
 *  an inline one at any depth, extracted, or a scope member — where it is
 *  written in that declaration, and the name the run gives it. */
export interface NestedDeclaration {
  /** The index of the declaration holding it. */
  readonly top: number;
  /** Its keys in that declaration, as given. */
  readonly keys: readonly Segment[];
  readonly name: string;
  /** The scope the run declares it in: where its names resolve first. */
  readonly scope: ScopeSite | undefined;
  /** How the run comes to analyse it: drawn out by inline normalization, its
   *  place left holding a reference, or a scope member left in place. */
  readonly via: "extraction" | "scope";
  /** The declaration as the run holds it. */
  readonly manifest: ResourceManifest;
  /** The keys, in the declaration holding it, of the scope list it is declared in. */
  readonly scopeAt?: readonly Segment[];
}

/**
 * Every declaration an analysis of one expansion analyses beneath `declarations` (one
 * configuration's, as expanded): what inline normalization extracts, at any
 * depth, and every scope member — each unfolded, innermost first, through its
 * extraction origin and its scope membership to where it is written in the
 * declaration holding it. The runs' own enumeration, read so a lifted reading
 * of the same declarations can be held to it.
 */
export function nestedDeclarationsOf(
  declarations: readonly ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): NestedDeclaration[] {
  const normalized = normalizeInlineResources([...declarations], registry, aliases, aliasesByModule);
  const members = collectScopeMembers(normalized, (d) => registry.referenceSites(d, aliases, aliasesByModule)).analysed;
  const memberOf = new Map(members.map((member) => [member.declaration, member] as const));
  const all = [...normalized, ...members.map((member) => member.declaration)];
  const named = new Map<string, ResourceManifest>();
  const identity = (kind: unknown, name: unknown, module: unknown) => JSON.stringify([kind, name, module ?? null]);
  for (const m of all) named.set(identity(m.kind, m.metadata?.name, moduleOf(m)), m);
  const landings = new Map<ResourceManifest, { top: number; keys: readonly Segment[] } | undefined>();
  const landing = (m: ResourceManifest): { top: number; keys: readonly Segment[] } | undefined => {
    if (landings.has(m)) return landings.get(m);
    landings.set(m, undefined);
    let found: { top: number; keys: readonly Segment[] } | undefined;
    const top = normalized.indexOf(m);
    const origin = (m.metadata as { xTeloOrigin?: { parentKind: string; parentName: string; pathFromParent: string; keysFromParent?: Segment[] } } | undefined)
      ?.xTeloOrigin;
    const member = memberOf.get(m);
    if (top >= 0 && top < declarations.length && !origin) {
      found = { top, keys: [] };
    } else if (origin) {
      const parent = named.get(identity(origin.parentKind, origin.parentName, moduleOf(m)));
      const at = parent && landing(parent);
      if (at) found = { top: at.top, keys: [...at.keys, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent))] };
    } else if (member) {
      const at = landing(member.holder);
      if (at) found = { top: at.top, keys: [...at.keys, ...member.scope.keys, member.scope.declarations.indexOf(m)] };
    }
    landings.set(m, found);
    return found;
  };
  const out: NestedDeclaration[] = [];
  for (const m of all) {
    const at = landing(m);
    if (!at || at.keys.length === 0 || typeof m.metadata?.name !== "string") continue;
    const member = memberOf.get(m);
    const holder = member && landing(member.holder);
    out.push({
      ...at,
      name: m.metadata.name,
      scope: declaringScopeOf(m),
      via: member ? "scope" : "extraction",
      manifest: m,
      ...(member && holder ? { scopeAt: [...holder.keys, ...member.scope.keys] } : {}),
    });
  }
  return out;
}

/** A value of the union written beneath one of its declarations that
 *  an analysis of one expansion may analyse as a consumer of its own. */
export interface NestedCandidate {
  readonly declaration: ConditionedDeclaration;
  readonly value: Record<string, unknown>;
  /** Where it is written in the declaration's holder. */
  readonly written: readonly Segment[];
  /** Its union keys in the declaration, choices transparent. */
  readonly unionKeys: readonly Segment[];
  readonly holding: Holding;
  /** For one only a branch no configuration takes holds: the innermost such
   *  option on the way — a configuration reaching its choice, and the choices
   *  forced to take it there. */
  readonly dead?: { readonly baseline: Assignment; readonly forcing: Forcing; readonly world: DeadBranchWorld };
}

/**
 * Every object written beneath `declaration` of the union, at any depth and in
 * every option, that `accept` takes — each where it is written in the
 * declaration's holder, under the declaration's holding AND the options on the
 * way to it.
 */
export function recordsBeneath(
  space: ConditionSpace,
  declaration: ConditionedDeclaration,
  accept: (record: Record<string, unknown>) => boolean,
): NestedCandidate[] {
  const out: NestedCandidate[] = [];
  const visit = (
    value: unknown,
    written: readonly Segment[],
    unionKeys: readonly Segment[],
    holding: Holding,
    dead: NestedCandidate["dead"],
    root: boolean,
  ): void => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (!option.present) continue;
        const deadHere =
          option.unreachable && option.baseline && option.forcing ? { baseline: option.baseline, forcing: option.forcing, world: option.world! } : dead;
        visit(option.value, option.at, unionKeys, meet(space, holding, holdingOf(option)), deadHere, root);
      }
      return;
    }
    if (!isWalkedContainer(value)) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, [...written, i], [...unionKeys, i], holding, dead, false));
      return;
    }
    const record = value as Record<string, unknown>;
    if (!root && accept(record)) out.push({ declaration, value: record, written, unionKeys, holding, ...(dead ? { dead } : {}) });
    for (const [key, field] of Object.entries(record)) {
      if (root && (key === "kind" || key === "metadata")) continue;
      visit(field, [...written, key], [...unionKeys, key], holding, dead, false);
    }
  };
  visit(declaration.manifest, declaration.at, [], { condition: declaration.condition, path: declaration.path }, undefined, true);
  return out;
}
