// The verdicts at one place a reference is written: a reference slot's shape,
// kind and resolution, what a `with:` scope entry may hold, and what judging a
// site reads — from a resource set's own names, or through a relation door.

import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isRefSentinel } from "@telorun/templating";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { CallableSlotContext } from "./callable-slot.js";
import { isStandInDeclaration } from "./choice-expansion.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { scopeEntryKindProblem } from "./document-kind-refusal.js";
import { kindCelEvalSites, NO_CEL_EVAL_SITES } from "./eval-paths.js";
import { isForwardedDeclaration, isForwardedExport } from "./forwarded-declaration.js";
import { isKindDocument } from "./kind-declaration.js";
import { kindScopeOf, printKind, printedKindOf, quotedKindFor, printedModuleName } from "./kind-spelling.js";
import type { RefSiteEvent } from "./manifest-visitor.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { acceptsInline } from "./normalize-inline-resources.js";
import { withQuotedPath } from "./quoted-place.js";
import { computedRefSlots, evaluatedField } from "./ref-slot-computed.js";
import { callableKindVerdict, checkKind } from "./reference-kind-check.js";
import { siteValuePlan, valueBranchOutcomeOf, type RefFieldEntry } from "./reference-field-map.js";
import type { RelationDoor } from "./relation-sites.js";
import { isInlineDeclaration, isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration } from "./resource-input.js";
import type { ScopeSite } from "./scope-address.js";
import { outOfReachNames } from "./scope-members.js";
import {
  answerLookup,
  importPathThrough,
  referenceLookup,
  type ReferenceResolver,
} from "./scoped-name-resolver.js";
import { declared, mapJudgement, type Judgement } from "./schema-comparison.js";

const SOURCE = "telo-analyzer";

/** A JSON Schema node's type, as a reader names it. */
function valuePhrase(branch: Record<string, any>): string {
  if ("const" in branch) return `the value ${JSON.stringify(branch.const)}`;
  if (Array.isArray(branch.enum)) return `one of ${branch.enum.map((v: unknown) => JSON.stringify(v)).join(", ")}`;
  const names: Record<string, string> = {
    string: "a string",
    integer: "an integer",
    number: "a number",
    boolean: "true or false",
    object: "an object",
    array: "a list",
    null: "null",
  };
  const types = (Array.isArray(branch.type) ? branch.type : [branch.type]).filter(
    (type: unknown): type is string => typeof type === "string",
  );
  return types.length > 0 ? types.map((type: string) => names[type] ?? type).join(" or ") : "a value";
}

/**
 * What a reference slot accepts, read from its own schema: each value branch by
 * its title and type, a `!ref` to a resource of its kinds, and — where the slot
 * takes one — an inline declaration. Kinds are spelled through `scope`, the
 * aliases of the module reading the slot.
 */
function acceptedAtSlot(
  entry: RefFieldEntry,
  inline: boolean,
  registry: DefinitionLookup,
  scope: AliasResolver,
): string {
  const kinds = entry.refs.map((ref) => {
    const canonical = registry.resolveRef(ref) ?? ref;
    return {
      canonical,
      written: printKind(canonical, scope),
      abstract: registry.resolve(canonical)?.kind === "Telo.Abstract",
    };
  });
  const ofKinds = kinds
    .map((k) =>
      k.abstract
          ? `a kind extending ${k.written}`
          : `kind ${k.written} or one extending it`,
    )
    .join(", or ");
  const parts = new Set<string>();
  for (const branch of entry.valueBranches ?? []) {
    const value = valuePhrase(branch);
    parts.add(typeof branch.title === "string" ? `${branch.title} — ${value}` : value);
  }
  parts.add(`!ref <name> naming a resource of ${ofKinds}`);
  if (inline) parts.add(`an inline declaration { kind: <${ofKinds}>, … }`);
  const list = [...parts];
  return list.length === 1 ? list[0]! : `${list.slice(0, -1).join("; ")}; or ${list[list.length - 1]}`;
}

/** True when `value` carries every required key of one of the slot's own
 *  object value branches — the form the slot declares, whose values (a CEL
 *  guard, a nested reference) are not resolved yet, so matching the whole
 *  branch would be premature. */
function carriesDeclaredBranchKeys(
  value: Record<string, unknown>,
  branches: readonly Record<string, any>[] | undefined,
): boolean {
  return (branches ?? []).some(
    (branch) =>
      branch.type === "object" &&
      Array.isArray(branch.required) &&
      branch.required.length > 0 &&
      branch.required.every((key: unknown) => typeof key === "string" && key in value),
  );
}

/** A forwarded export of an imported library: a cross-module `!ref` target. */
export function isExportTarget(r: ResourceManifest): boolean {
  return !!r.metadata?.name && !isKindDocument(r) && isForwardedExport(r) && moduleOfManifest(r) !== undefined;
}

// A module document reads names in the module it is, which carries no stamp.
const moduleOfManifest = (r: ResourceManifest): string | undefined => moduleIdentityOfDocument(r);

/**
 * Modules whose import subtree was actually loaded in this analysis. A resolved
 * `Telo.Import` carries `resolvedModule` (stamped only once the edge — and
 * thus the imported module — resolved); forwarded exports carry
 * `metadata.module`. Either marks the module loaded independent of how many
 * instances it exports, so a loaded library that exports nothing still reports
 * invalid cross-module refs, while partial single-file analysis (neither
 * present) is skipped to avoid false `UNRESOLVED_REFERENCE`.
 */
export function loadedModulesOf(resources: Iterable<ResourceManifest>): Set<string> {
  const loaded = new Set<string>();
  for (const r of resources) {
    if (r.kind === "Telo.Import") {
      const m = (r.metadata as { resolvedModule?: unknown } | undefined)?.resolvedModule;
      if (typeof m === "string") loaded.add(m);
      continue;
    }
    if (isExportTarget(r)) loaded.add(moduleOfManifest(r)!);
  }
  return loaded;
}

/** What judging one reference site reads beside the site. */
export interface ReferenceSiteScope {
  readonly registry: DefinitionLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver> | undefined;
  moduleLoaded(module: string): boolean;
  /** The forwarded export `name` of `module`'s instance at `importPath`. */
  exportedIn(name: string, module: string, importPath: readonly string[] | undefined): ResourceManifest | undefined;
  /** What a bare name resolves to among the resolution targets, scope first. */
  resolveLocal(name: string, module: string | undefined, within: ScopeSite | undefined): ResourceManifest | undefined;
  /** Every declaration the analysis holds, where a bound reference is read. */
  readonly boundIn: ReferenceResolver<ResourceManifest>;
  callableSlots(): CallableSlotContext;
}

/** One reference site of `r`, as the walk reaches it. */
export type ReferenceSite = Pick<RefSiteEvent, "concretePath" | "value" | "entry" | "refs" | "within">;

/** A target the reference checks resolve a name to: what Phase 3 holds by
 *  name — no kind document, import or dependency's code. */
export function isResolutionTarget(m: ResourceManifest | undefined): m is ResourceManifest {
  return !!m?.metadata?.name && !isKindDocument(m) && m.kind !== "Telo.Import" && !isForwardedDeclaration(m);
}

/** What one reference site is judged against, through a door. */
export function referenceSiteScopeOf(door: RelationDoor): ReferenceSiteScope {
  let slots: CallableSlotContext | undefined;
  return {
    registry: door.defs,
    aliases: door.aliases,
    aliasesByModule: door.aliasesByModule,
    moduleLoaded: (module) => door.moduleLoaded(module),
    exportedIn: (name, module, importPath) => {
      const found = door.requests.names.inModule(name, module, importPath);
      return found && isExportTarget(found) ? found : undefined;
    },
    resolveLocal: (name, module, within) => {
      const found = door.requests.names.resolve(name, module, within);
      return isResolutionTarget(found) ? found : undefined;
    },
    boundIn: door.requests.names,
    callableSlots: () => {
      if (!slots) {
        slots = {
          resources: door.requests.kindDocuments(),
          registry: door.defs,
          resolveDef: (kind) => door.defs.resolve(kind) ?? door.defs.resolve(door.aliases.resolveKind(kind) ?? kind),
          functions: door.callables,
        };
      }
      return slots;
    },
  };
}

/**
 * Phase 3 at one reference site of `r`:
 *   1. Structural — the value is a `{kind, name}` reference; anything else that
 *      is neither an inline declaration nor a value the slot's own union
 *      accepts is refused, naming what the slot takes.
 *   2. Kind — the alias-resolved kind satisfies the x-telo-ref constraint
 *      (abstract: must extend the target; concrete: must equal it exactly).
 *   3. Resolution — a resource with that name exists in the visible set.
 * `computed`: an expression the kernel evaluates sits at the slot, which
 * `REF_SLOT_COMPUTED` reports.
 */
export function referenceSiteDiagnostics(
  r: ResourceManifest,
  site: ReferenceSite,
  computed: boolean,
  scope: ReferenceSiteScope,
): Judgement<AnalysisDiagnostic[]> {
  const { registry, aliases } = scope;
  const resourceLabel = `${printedKindOf(r)}/${r.metadata!.name as string}`;
  const resourceData = { kind: r.kind, name: r.metadata!.name as string };
  const filePath = (r.metadata as { source?: string } | undefined)?.source;
  const { value: val, concretePath, entry, within } = site;
  const found = (code: string, message: string): AnalysisDiagnostic =>
    withQuotedPath(
      { severity: DiagnosticSeverity.Error, code, source: SOURCE, message, data: { resource: resourceData, filePath, path: concretePath } },
      concretePath,
    );

  const kindVerdict = (kindErrors: string[], referent: ResourceManifest | undefined, label: string): Judgement<string[]> =>
    callableKindVerdict(kindErrors, referent, label, entry.refs, scope.callableSlots);

  // `!ref <name>` left unresolved by Phase 2.5.
  if (isRefSentinel(val)) {
    const refName = val.source;
    const dot = refName.indexOf(".");
    const aliasPrefix = dot > 0 ? refName.slice(0, dot) : undefined;

    // Cross-module: if that module's exports are loaded in this analysis, the
    // miss is real (name not in exports.resources, or a typo); if not (partial
    // single-file analysis), skip rather than emit a false UNRESOLVED_REFERENCE.
    if (aliasPrefix && aliasPrefix !== "Self" && aliases.hasAlias(aliasPrefix)) {
      const module = aliases.moduleForAlias(aliasPrefix);
      if (module && !scope.moduleLoaded(module)) return [];
      // A choice nothing decides stands in for the export: it resolves and is
      // judged by kind only once its choice is decided.
      if (module && isStandInDeclaration(scope.exportedIn(refName.slice(dot + 1), module, importPathThrough(r, aliasPrefix)))) {
        return [];
      }
      return [
        found(
          "UNRESOLVED_REFERENCE",
          `${resourceLabel}: reference at '${concretePath}' → '${refName}' is not exported by module '${module === undefined ? aliasPrefix : printedModuleName(module)}' (add it to exports.resources)`,
        ),
      ];
    }

    // Local reference (bare name or explicit `Self.`-qualified), read scope
    // first: a shadowed name is validated against the resource the kernel
    // binds, never the one it shadows.
    const localName = aliasPrefix === "Self" ? refName.slice(dot + 1) : refName;
    const target = scope.resolveLocal(localName, moduleOfManifest(r), within);
    if (!target) {
      // A scoped name out of this declaration's reach has its own diagnostic,
      // which says why; this one would say only "not found".
      if (outOfReachNames(r).has(localName)) return [];
      return [found("UNRESOLVED_REFERENCE", `${resourceLabel}: reference at '${concretePath}' → resource '${localName}' not found`)];
    }
    if (isStandInDeclaration(target)) return [];
    return mapJudgement(
      kindVerdict(
        checkKind(target.kind as string, entry, registry, aliases, isInjectedDeclaration(target), kindScopeOf(r), quotedKindFor(r, target)),
        target,
        refName,
      ),
      (kindErrors) =>
        kindErrors.length > 0
          ? [found("REFERENCE_KIND_MISMATCH", `${resourceLabel}: reference at '${concretePath}' → ${kindErrors.join("; ")}`)]
          : [],
    );
  }

  // Bare strings are no longer a reference shape — `validateReferenceForms`
  // rejects an author-written string at a ref slot before this pass runs.
  if (typeof val !== "object") return [];
  const refVal = val as Record<string, unknown>;

  // A value the slot's own union describes is a value, not a reference — the
  // same narrowing `validateReferenceForms` applies, through the same function:
  // an OBJECT-shaped value branch would otherwise reach the structural check
  // below and be refused as a value the slot does not take.
  // A value whose branch could not finish validating is `validateReferenceForms`'s
  // one finding at the slot.
  return declared([siteValuePlan(val, site.refs)], ([verdict]) =>
    valueBranchOutcomeOf(verdict!) !== "refuses" ? [] : referenceObjectDiagnostics(r, site, computed, scope, refVal, found, kindVerdict),
  );
}

/** {@link referenceSiteDiagnostics} for an object that is no value the slot
 *  takes. */
function referenceObjectDiagnostics(
  r: ResourceManifest,
  site: ReferenceSite,
  computed: boolean,
  scope: ReferenceSiteScope,
  refVal: Record<string, unknown>,
  found: (code: string, message: string) => AnalysisDiagnostic,
  kindVerdict: (kindErrors: string[], referent: ResourceManifest | undefined, label: string) => Judgement<string[]>,
): Judgement<AnalysisDiagnostic[]> {
  const { registry, aliases, aliasesByModule } = scope;
  const resourceLabel = `${printedKindOf(r)}/${r.metadata!.name as string}`;
  const { concretePath, entry, within } = site;

  // Inline resources are extracted by Phase 2 normalization — where the slot
  // accepts one. Elsewhere normalization leaves it, and the kernel cannot dispatch it.
  if (isInlineDeclaration(refVal)) {
    if (acceptsInline(r.kind, entry)) return [];
    return [
      found(
        "INVALID_REFERENCE",
        `${resourceLabel}: '${concretePath}' holds an inline declaration of ${refVal.kind}, but this slot only names a resource — ` +
          `declare it as its own resource and reference it with !ref <name>.`,
      ),
    ];
  }

  // Polymorphic ref slots accept object forms whose references live in nested
  // slots — Application `targets`' inline `{ invoke }` and gated `{ ref }`, and
  // any object a slot's own value branch declares by its required keys (the
  // sink lists' `{ sink, when }`). Those nested refs are validated via their own
  // sites, and the object's own shape by the schema.
  if (
    typeof refVal.kind !== "string" &&
    ("invoke" in refVal || "ref" in refVal || carriesDeclaredBranchKeys(refVal, entry.valueBranches))
  ) {
    return [];
  }

  // An EXPRESSION at the slot has its own verdict (`REF_SLOT_COMPUTED`), which
  // says why a reference cannot come out of CEL; a list of what the slot takes
  // is no repair for an expression.
  if (computed) return [];

  // 1. Neither a reference, an inline declaration nor a value: say what the
  //    slot takes, from its own schema.
  if (!isResolvedReference(refVal)) {
    return [
      found(
        "INVALID_REFERENCE",
        `${resourceLabel}: the value at '${concretePath}' is not one this slot accepts. It takes ` +
          acceptedAtSlot(entry, acceptsInline(r.kind, entry), registry, moduleAliasScope(r.metadata, aliases, aliasesByModule)) +
          ".",
      ),
    ];
  }

  // What the reference names, through the one resolution seam: a bound
  // reference where its binding locates it, wherever this site stands.
  const lookup = referenceLookup(refVal, moduleOfManifest(r), (alias) => aliases.moduleForAlias(alias), within, r);
  const referent =
    lookup === undefined
      ? undefined
      : answerLookup(
          lookup,
          { resolve: scope.resolveLocal, inModule: (name, module, path) => scope.exportedIn(name, module!, path) },
          scope.boundIn,
        );
  // 2. Kind check. Whether the referent is a library input's stand-in is read
  // off what the name resolves to here, unless the reference is bound.
  const injected = lookup?.by === "bound" ? referent : scope.resolveLocal(refVal.name, moduleOfManifest(r), within);
  const kindJudgement = kindVerdict(
    checkKind(
      refVal.kind,
      entry,
      registry,
      aliases,
      isInjectedDeclaration(injected),
      kindScopeOf(r),
      referent ? quotedKindFor(r, referent) : undefined,
    ),
    referent,
    lookup?.by === "bound" || refVal.alias === undefined || refVal.alias === "Self" ? refVal.name : `${refVal.alias}.${refVal.name}`,
  );

  // 3. Resolution check — resource with this name must exist. A cross-module
  // reference into a module this analysis did not load (a partial context), or
  // through an alias reaching none, is resolvable.
  const exists =
    lookup === undefined || (lookup.by === "imported" && !scope.moduleLoaded(lookup.module)) || referent !== undefined;
  return mapJudgement(kindJudgement, (kindErrors) => {
    const out: AnalysisDiagnostic[] = [];
    if (kindErrors.length > 0) {
      out.push(found("REFERENCE_KIND_MISMATCH", `${resourceLabel}: reference at '${concretePath}' → ${kindErrors.join("; ")}`));
    }
    if (!exists) {
      out.push(found("UNRESOLVED_REFERENCE", `${resourceLabel}: reference at '${concretePath}' → resource '${refVal.name}' not found`));
    }
    return out;
  });
}

/** `SCOPE_ENTRY_NOT_INLINE` at each scope entry of `r` written as a reference. */
export function scopeEntryDiagnostics(
  r: ResourceManifest,
  entries: readonly { readonly path: string; readonly refName: string }[],
): AnalysisDiagnostic[] {
  const resourceLabel = `${printedKindOf(r)}/${r.metadata!.name as string}`;
  const resourceData = { kind: r.kind, name: r.metadata!.name as string };
  const filePath = (r.metadata as { source?: string } | undefined)?.source;
  return entries.map(({ path: concretePath, refName }) => {
    const scopeField = concretePath.split(/[.[]/)[0];
    return withQuotedPath(
      {
        severity: DiagnosticSeverity.Error,
        code: "SCOPE_ENTRY_NOT_INLINE",
        source: SOURCE,
        message: `${resourceLabel}: scope entry at '${concretePath}' is a reference (\`!ref ${refName}\`), but a scope declares inline resource definitions (a \`kind:\` with its config). Declare the resource inline under '${scopeField}:', or reference an outer resource from a sibling field such as 'targets:'.`,
        data: { resource: resourceData, filePath, path: concretePath },
      },
      concretePath,
    );
  });
}

/** `SCHEMA_VIOLATION` at the `kind:` of each scope entry of `r` whose kind is
 *  not text: it names no kind, so it declares nothing. */
export function scopeEntryKindDiagnostics(
  r: ResourceManifest,
  entries: readonly { readonly path: string; readonly kind: unknown }[],
): AnalysisDiagnostic[] {
  const resourceLabel = `${printedKindOf(r)}/${r.metadata!.name as string}`;
  const resourceData = { kind: r.kind, name: r.metadata!.name as string };
  const filePath = (r.metadata as { source?: string } | undefined)?.source;
  return entries.map(({ path: entryPath, kind }) => {
    const concretePath = `${entryPath}.kind`;
    return withQuotedPath(
      {
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_VIOLATION",
        source: SOURCE,
        message: `${resourceLabel}: at '${concretePath}', ${scopeEntryKindProblem(kind)}`,
        data: { resource: resourceData, filePath, path: concretePath },
      },
      concretePath,
    );
  });
}

/** The positions `REF_SLOT_COMPUTED` claims in `r` — an expression at or above
 *  a reference slot in a field the kind evaluates — read from the one reader
 *  that owns the rule, so the reference checks report no second verdict there. */
export function computedReferencePaths(
  r: ResourceManifest,
  definition: ResourceDefinition | undefined,
  registry: DefinitionLookup,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver> | undefined,
): ReadonlySet<string> {
  const sites = definition ? kindCelEvalSites(definition, registry, registry.shapeLookup) : NO_CEL_EVAL_SITES;
  return new Set(
    computedRefSlots(registry.referencePositions(r, aliases, aliasesByModule), (path) => evaluatedField(sites, path)).map(
      (slot) => slot.path,
    ),
  );
}
