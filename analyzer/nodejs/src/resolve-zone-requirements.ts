/**
 * The zone projection — a CONSUMER of the call-graph service, with no traversal
 * of its own (see `plans/execution-zones.md`): it filters the graph's edges by
 * `use`, propagates zone requirements callee→caller along `call` edges,
 * discharges them at providing slots under the correlation rule, and fires at
 * terminating edges and at boot.
 *
 * Polarity: zones UNDER-approximate. A requirement is asserted only where the
 * manifest states it, a correlation only where a key pointer resolves, and an
 * edge whose `use` is unknown neither propagates nor terminates — it warns.
 * The runtime (`requireZone`) stays the enforcement; a path this pass cannot
 * see degrades to the runtime error at the right place, never to silence.
 *
 * Browser-safe: no Node built-ins.
 */
import { isGeneratedDeclaration, shownDeclaration } from "./generated-name.js";
import { parseConcretePath, parseFieldPath, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import type { AliasResolver } from "./alias-resolver.js";
import {
  buildCallGraph,
  type CallGraph,
  type CallGraphEdge,
  type ResourceGraphNode,
} from "./call-graph.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import {
  enclosingOf,
  propertySchemas,
  resolveLocalRef,
} from "./manifest-navigation.js";
import type { ModuleDocuments } from "./module-documents.js";
import { readProvidesZone, readRequiresZone, readZoneEnlists } from "./zone-slot.js";
import { transfersControl } from "./ref-slot.js";
import { ITEMS, MAP_VALUES, type Pattern, type PatternSegment } from "./reference-reach.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { isResolvedReference } from "./resolved-reference.js";
import type { ScopeSite } from "./scope-address.js";
import { addressOf, importPathOf, referenceLookup, ScopedNameResolver, type ReferenceName } from "./scoped-name-resolver.js";
import { injectedNeedOf } from "./need-type.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { NOT_AN_INPUT, resourceInputBinding } from "./resource-input-binding.js";
import { libraryCoReferrerReading } from "./co-referrer-stand-ins.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { importAnchoredDiagnostic, importReach, type ReachingImport, type ImportReach } from "./reaching-import.js";
import { entryKindScope, kindScopeOf, printKind, printedKindOf, type KindSpeller } from "./kind-spelling.js";
import { stampedReexports } from "./reexport-selection.js";

const SOURCE = "telo-analyzer";

/** One open requirement on a library's exported resource — the contract an
 *  importer must satisfy. Plain data, so it caches and crosses the
 *  per-library derivation boundary. */
export interface ZoneRequirementSpec {
  /** Canonical `<module>.<Kind>` of the required zone. Absent = kindless: any
   *  zone declaring every one of {@link attributes}. */
  zone?: string;
  /** Correlation identity — the resolved declaration site of the instance the
   *  requirement correlates on (see {@link correlationIdOf}). Absent =
   *  uncorrelated. */
  correlation?: string;
  /** The correlation target's declaration site, its instance path relative to
   *  the library: an importer rebases it onto the instance it imported. */
  correlationAt?: CorrelationSite;
  /** Human label of the correlation target (`sqlite.Connection 'billingDb'`). */
  correlationLabel?: string;
  /** Bare name of the correlation target — what the export-satisfiability
   *  check compares against `exports.resources`. */
  correlationName?: string;
  /** Set when the correlation target is one of the library's own resource
   *  inputs: an importer rebinds it to the declaration it supplied. */
  correlationInput?: string;
  reason?: string;
  /** Attributes the satisfying zone must declare. Carried across the export
   *  boundary with the rest of the requirement: a consumer discharging a
   *  library's open requirement must meet the same guarantee the library's own
   *  internals would have. */
  attributes?: string[];
  /** Label of the requiring resource (`sql.Command 'charge'`). */
  origin: string;
  /** Resource names on the propagation path so far, origin first. */
  via: string[];
}

/** A module-level declaration's site, as a correlation identity is built from. */
export interface CorrelationSite {
  source: string;
  path: string[];
  name: string;
}

/** Per-library derived export contracts: export name → open requirements. */
export type ZoneExportRequirements = Map<string, ZoneRequirementSpec[]>;

export interface ZoneExportCacheEntry {
  signature: string;
  exports: ZoneExportRequirements;
}

/**
 * Host-lifetime cache for per-library export derivation, keyed by the
 * library's source identity with a content signature guarding staleness. The
 * HOST owns it (the editor re-analyzes on every keystroke and must not rebuild
 * every dependency's graph each time); the CLI passes none. It deliberately
 * does not live in `AnalysisRegistry`, which the editor constructs fresh per
 * closure per run — a cache there dies at exactly the boundary it must cross.
 */
export type ZoneExportCache = Map<string, ZoneExportCacheEntry>;

interface Requirement {
  zone?: string;
  /** Kinds that discharge it: the zone kind plus everything extending it.
   *  Absent for a kindless requirement, which any kind declaring its
   *  attributes discharges. */
  accepted?: ReadonlySet<string>;
  /** Attributes the discharging zone must declare — the GUARANTEE half of the
   *  requirement, checked at the slot that would otherwise discharge it. */
  attributes: string[];
  correlation?: string;
  correlationAt?: CorrelationSite;
  correlationLabel?: string;
  correlationName?: string;
  correlationInput?: string;
  reason?: string;
  origin: string;
  /** The module the requirement arose in: the origin's, or the library whose
   *  summary seeded it. */
  originModule?: string;
  /** Identity for memoization / dedup: {@link requirementKey}. */
  key: string;
}

/** A requirement's identity for memoization and dedup: the zone it names (or,
 *  kindless, the attributes it asks for) and its correlation. */
export function requirementKey(zone: string | undefined, attributes: readonly string[], correlation: string | undefined): string {
  return `${zone ?? `*${[...attributes].sort().join(",")}`}\0${correlation ?? ""}`;
}

/** The zones a requirement accepts: its kind and every kind extending it, or —
 *  kindless — any. */
export function acceptedFor(defs: DefinitionRegistry, zone: string | undefined): ReadonlySet<string> | undefined {
  return zone === undefined ? undefined : acceptedZones(defs, zone);
}

/** Whether a providing kind is one a requirement accepts. */
export function acceptsKind(accepted: ReadonlySet<string> | undefined, kind: string): boolean {
  return accepted === undefined || accepted.has(kind);
}

/**
 * Every declaration a zone keyed on `key` is keyed on: `key` itself, then
 * breadth-first each resource the declaration's kind enlists
 * (`x-telo-zone-enlists`), each pointer resolved from that declaration where it
 * was written. A declaration reached twice is walked once, so a cycle ends.
 */
export function enlistedDeclarations<N extends { readonly id: string }>(
  key: N,
  enlistsOf: (node: N) => readonly string[],
  resolve: (node: N, pointer: string) => N | undefined,
): N[] {
  const out: N[] = [key];
  const seen = new Set<string>([key.id]);
  for (let i = 0; i < out.length; i++) {
    const node = out[i]!;
    for (const pointer of enlistsOf(node)) {
      const next = resolve(node, pointer);
      if (next && !seen.has(next.id)) {
        seen.add(next.id);
        out.push(next);
      }
    }
  }
  return out;
}

interface ProjectionArgs {
  graph: CallGraph;
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  aliasesByModule: Map<string, AliasResolver>;
  /** Modules whose files diagnostics may be reported against (the analysis
   *  entry's own modules). Empty = derive-only, report nothing. */
  reportModules: ReadonlySet<string>;
  /** Extra requirements seeded at forwarded export nodes, keyed
   *  `${module}\0${name}` — an imported library's derived contracts. */
  seeds?: Map<string, ZoneRequirementSpec[]>;
  /** When set, record every requirement that reaches a module-level resource
   *  this returns an export name for. */
  exportOf?: (node: ResourceGraphNode) => string | undefined;
  /** The set the graph was built over, whose `Telo.Import` documents say what
   *  each library resource input names. */
  manifests?: readonly ResourceManifest[];
  /** Where a finding at a library's own edge is reported when only the entry's
   *  composition of modules makes it — the entry's import first reaching the
   *  library it arose in. Absent, such a finding is not reported. */
  composed?: {
    reach: ImportReach;
    /** Whether `module` imports `target`, directly or through its imports. */
    imports(module: string, target: string): boolean;
  };
  /** How a path names a declaration whose own name is not the author's (a
   *  template body entry's view); undefined keeps the default. */
  shownAs?: (manifest: ResourceManifest) => string | undefined;
}

interface ProjectionResult {
  diagnostics: AnalysisDiagnostic[];
  openExports: ZoneExportRequirements;
}

/** Resolve a possibly alias-form kind to its definition in the DECLARING
 *  module's scope — the same layering `AnalysisRegistry.resolveDefinitionIn`
 *  uses. */
export function definitionResolver(
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
) {
  return (kind: string, module?: string): ResourceDefinition | undefined => {
    const scope = moduleAliasScope({ module }, aliases, aliasesByModule);
    const canonical = scope.resolveKind(kind);
    return defs.resolve(kind) ?? (canonical ? defs.resolve(canonical) : undefined);
  };
}

export const canonicalOf = (def: ResourceDefinition): string =>
  `${def.metadata.module}.${def.metadata.name}`;

/**
 * Correlation identity — the resolved DECLARATION SITE, mirroring runtime
 * instance identity exactly. A named module-level resource is its declaring
 * file, its module instance and its name — the file, not the owning module
 * name, because a re-exported instance is forwarded once per re-exporting
 * module under that module's name while its declaration site survives the copy;
 * the instance, because two `isolated` imports of one library are two
 * instances. A `with:`-scoped resource is its scope site plus name (one
 * instance per scope run); an inline declaration is its own generated node.
 */
function correlationIdOf(node: ResourceGraphNode, instancePath: readonly string[]): string {
  if (node.scoped) return `${node.scopeOwner}\0${node.scopeSite}\0${node.name}`;
  const source = (node.manifest.metadata as { source?: string } | undefined)?.source ?? "";
  return declarationIdentity(source, instancePath, node.name);
}

const shownName = (node: ResourceGraphNode): string => shownDeclaration(node.kind, node.name, node.manifest);

const labelOf = (node: ResourceGraphNode): string =>
  isGeneratedDeclaration(node.manifest) ? shownName(node) : `${printedKindOf(node.manifest)} '${node.name}'`;

/** The schema node at a slot pattern (`steps`, `routes[].handler`), following
 *  `[]` into `items`, `{}` into `additionalProperties` and local `$defs` refs —
 *  where a slot's zone annotations live. A property name is read as written. */
export function schemaNodeAt(
  rootSchema: Record<string, any> | undefined,
  slot: Pattern,
): Record<string, any> | undefined {
  if (!rootSchema) return undefined;
  let current: Record<string, any> | undefined = rootSchema;
  for (const segment of slot) {
    if (!current) return undefined;
    const next: Record<string, any> | undefined =
      typeof segment === "string"
        ? propertySchemas(current).find(([k]) => k === segment)?.[1]
        : ((segment.wildcard === "[]" ? current.items : current.additionalProperties) as
            | Record<string, any>
            | undefined);
    current = resolveLocalRef(next, rootSchema);
    if (!current || typeof current !== "object") return undefined;
  }
  return current;
}

/** A slot pattern from its dotted spelling — for a step array, and an edge the
 *  reference reach did not find (a value-tree or module-call site), neither of
 *  which carries segments. */
export function dottedPattern(text: string): Pattern {
  const segments = parseFieldPath(text);
  if (!segments) throw new Error(`'${text}' is not a field path`);
  return segments.map((segment) =>
    typeof segment === "string" ? segment : typeof segment === "number" || segment.wildcard === "[]" ? ITEMS : MAP_VALUES,
  );
}

/** The pattern of the list a step array's concrete path opens in: its keys up
 *  to the first index (`steps[0].do` → `steps`). */
export function stepArrayRootPattern(array: string): Pattern {
  const keys = parseConcretePath(array);
  if (!keys) throw new Error(`'${array}' is not a concrete path`);
  const end = keys.findIndex((key) => typeof key === "number");
  return (end === -1 ? keys : keys.slice(0, end)) as string[];
}

/** A reference a key pointer reads, in either shape it is written in: the name
 *  and, for one written through an import, the alias (`Self.<name>` is the bare
 *  name). Undefined for any other value. */
export type KeyReference = ReferenceName;

export function keyReference(value: unknown): KeyReference | undefined {
  const sentinel = refSentinelTarget(value);
  const written = sentinel ?? (isResolvedReference(value) ? value : undefined);
  if (!written) return undefined;
  if (isResolvedReference(written) && written.bound) return { name: written.name, bound: written.bound };
  const alias = typeof written.alias === "string" && written.alias !== "Self" ? written.alias : undefined;
  return alias === undefined ? { name: written.name } : { name: written.name, alias };
}

/** The module a declaration's own references are written in — a re-exported
 *  copy's declaring module, never the module it is forwarded under. */
export function writerModuleOf(manifest: ResourceManifest): string | undefined {
  const meta = manifest.metadata as { module?: string; declaringModule?: string } | undefined;
  return meta?.declaringModule ?? meta?.module;
}

/**
 * The module-instance path of a declaration: its own import path, or for a
 * re-exported copy the path of the instance it stands for — the declaration of
 * its declaring module whose path the copy's extends — so a resource reached
 * directly and through a re-export is one identity, and two `isolated`
 * instances of one library are two.
 */
export function instancePathOf(
  manifest: ResourceManifest,
  sameNamed: (name: string) => readonly ResourceManifest[],
): readonly string[] {
  const own = importPathOf(manifest) ?? [];
  const meta = manifest.metadata as
    | { name?: string; module?: string; declaringModule?: string; source?: string; forwardedExport?: boolean }
    | undefined;
  if (!meta?.forwardedExport || !meta.declaringModule || meta.declaringModule === meta.module) return own;
  const owners = sameNamed(String(meta.name)).filter((candidate) => {
    const m = candidate.metadata as { module?: string; source?: string } | undefined;
    if (candidate === manifest || m?.module !== meta.declaringModule || m?.source !== meta.source) return false;
    const path = importPathOf(candidate) ?? [];
    return path.length > own.length && own.every((segment, i) => path[i] === segment);
  });
  return owners.length === 1 ? (importPathOf(owners[0]!) ?? own) : own;
}

/** A library's correlation identity read in the instance of the library at
 *  `instancePath`: its site's path is relative to the library. */
export function rebasedCorrelation(spec: ZoneRequirementSpec, instancePath: readonly string[]): string | undefined {
  const at = spec.correlationAt;
  return at ? declarationIdentity(at.source, [...instancePath, ...at.path], at.name) : spec.correlation;
}

/** A module-level declaration's correlation identity: where it is written, the
 *  module instance it belongs to, and its name. */
export function declarationIdentity(source: string, path: readonly string[], name: string): string {
  return `${source}\0${path.join("\u0001")}\0${name}`;
}

/** Where a reference through `alias`, written in `writer`, lands: the module the
 *  writer's import of that alias names and the import's instance path. */
export function aliasedReach(
  alias: string,
  writer: ResourceManifest,
  writerPath: readonly string[],
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): { module: string; importPath: readonly string[] } | undefined {
  const module = moduleAliasScope({ module: writerModuleOf(writer) }, aliases, aliasesByModule)?.moduleForAlias(alias);
  return module === undefined ? undefined : { module, importPath: [...writerPath, alias] };
}

/**
 * Resolve an ordered correlation-key pointer list against a resource's
 * manifest, first hit winning — the static counterpart of the kernel's crossing.
 * A pointer may traverse a `!ref` into the referenced resource's own manifest
 * (read field → resolve reference → read field), each hop and the final value
 * resolved where it was written, across modules; no kind is named here.
 * Returns undefined when nothing resolves — the requirement then discharges
 * uncorrelated, the under-approximating side; a need is never crossed.
 */
function resolveStaticKey(
  start: ResourceGraphNode,
  pointers: readonly string[],
  resolveRef: (ref: KeyReference, from: ResourceGraphNode) => ResourceGraphNode | undefined,
): ResourceGraphNode | undefined {
  for (const pointer of pointers) {
    if (!pointer.startsWith("/")) continue;
    let manifest: Record<string, unknown> | undefined = start.manifest as Record<string, unknown>;
    let context = start;
    let value: unknown = undefined;
    let failed = false;
    const segments = pointer.slice(1).split("/");
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!.replace(/~1/g, "/").replace(/~0/g, "~");
      if (i > 0) {
        // Each hop is resolved in the scope of the declaration that wrote it.
        const ref = keyReference(value);
        const target = ref ? resolveRef(ref, context) : undefined;
        if (!target) {
          failed = true;
          break;
        }
        manifest = target.manifest as Record<string, unknown>;
        context = target;
      }
      value = manifest?.[segment];
      if (value === undefined || value === null) {
        failed = true;
        break;
      }
    }
    if (failed) continue;
    const terminal = keyReference(value);
    const target = terminal ? resolveRef(terminal, context) : undefined;
    if (target) return target;
  }
  return undefined;
}

/** Anchor a provider-side single pointer at the object enclosing the slot,
 *  then resolve exactly like a requirer key. */
function resolveProviderKey(
  provider: ResourceGraphNode,
  edge: CallGraphEdge,
  pointer: string,
  resolveRef: (ref: KeyReference, from: ResourceGraphNode) => ResourceGraphNode | undefined,
): ResourceGraphNode | undefined {
  const enclosing = enclosingOf(provider.manifest, edge.path);
  if (enclosing === provider.manifest || enclosing === undefined) {
    return resolveStaticKey(provider, [pointer], resolveRef);
  }
  // Slot inside an array item: resolve the first hop off the item, further
  // hops through references as usual.
  const synthetic: ResourceGraphNode = { ...provider, manifest: enclosing as ResourceManifest };
  return resolveStaticKey(synthetic, [pointer], resolveRef);
}

/** What a requirement reaching an edge's target does at the edge, past a
 *  discharge: nothing (`stop`), climb to the caller (`continue`), or a finding. */
export type RequirementEdgeVerdict =
  | { readonly kind: "stop" }
  | { readonly kind: "continue" }
  | { readonly kind: "emit"; readonly severity: DiagnosticSeverity; readonly code: string; readonly why: string };

/** The one rule a requirement follows through an edge it did not discharge at. */
export function requirementEdgeVerdict(edge: CallGraphEdge): RequirementEdgeVerdict {
  const emit = (severity: DiagnosticSeverity, code: string, why: string): RequirementEdgeVerdict => ({ kind: "emit", severity, code, why });
  // A dynamic selector is already a hard diagnostic (validate-ref-slots);
  // zones do not re-report it — and must not propagate through a use they
  // cannot read.
  if (edge.unresolvedReason === "dynamic") return { kind: "stop" };
  if (edge.use.length === 0) {
    return emit(
      DiagnosticSeverity.Warning,
      "ZONE_REQUIREMENT_DEFERRED",
      "reaches a slot that declares no use, so whether the zone survives it cannot be decided statically; the runtime check remains the enforcement",
    );
  }
  if (edge.unresolved) {
    return emit(
      DiagnosticSeverity.Warning,
      "ZONE_REQUIREMENT_DEFERRED",
      `reaches a slot whose use selector could not be resolved (${edge.unresolvedReason}), so whether the zone survives it cannot be decided statically; the runtime check remains the enforcement`,
    );
  }
  // Reading a target (`dependency`) says nothing about when it runs.
  const dispatches = edge.use.filter(transfersControl);
  if (dispatches.length === 0) return { kind: "stop" };
  if (dispatches.length > 1) {
    // The zone's lifetime extends through the edge only if EVERY member is
    // `call` — a set says several relations hold at once, not that one of
    // them might.
    if (dispatches.every((u) => u === "call")) return { kind: "continue" };
    // A member the runtime guarantees is cleared makes the set decidably
    // wrong, not undecidable: the detached dispatch is NEVER inside the
    // caller's zone, so the requirement — a universal claim — is violated on
    // that path. A cache view's detach is a case map, so a set appears only
    // where its detach really happens.
    const guaranteedCleared = dispatches.filter((u) => u === "detached" || u === "trigger.inbound");
    if (guaranteedCleared.length > 0) {
      return emit(
        DiagnosticSeverity.Error,
        "ZONE_REQUIREMENT_UNSATISFIED",
        `reaches a slot that dispatches its target several ways in one invocation ([${dispatches.join(", ")}]), and the ${guaranteedCleared.join(" / ")} dispatch is guaranteed a fresh context — so on that path the zone is gone`,
      );
    }
    // A `trigger.consumer` member means a drain site MIGHT be inside the
    // zone, which no static reading can settle.
    return emit(
      DiagnosticSeverity.Warning,
      "ZONE_REQUIREMENT_DEFERRED",
      `reaches a slot whose declared use is the set [${dispatches.join(", ")}]; whether the zone survives depends on where the consumer drains it, so it cannot be decided statically and the runtime check remains the enforcement`,
    );
  }
  switch (dispatches[0]) {
    case "call":
      return { kind: "continue" };
    case "detached":
      return emit(
        DiagnosticSeverity.Error,
        "ZONE_REQUIREMENT_UNSATISFIED",
        "detaches there — the runtime guarantees the detached work a fresh context, outside every zone its caller was in",
      );
    case "trigger.inbound":
      return emit(
        DiagnosticSeverity.Error,
        "ZONE_REQUIREMENT_UNSATISFIED",
        "is an inbound trigger registration — the handler runs on a fresh context driven by a request or timer, outside every zone",
      );
    case "trigger.consumer":
      return emit(
        DiagnosticSeverity.Warning,
        "ZONE_REQUIREMENT_DEFERRED",
        "is dispatched when a returned value is drained, so where it runs is the drain site's choice; the runtime check remains the enforcement",
      );
  }
  return { kind: "stop" };
}

/** Why a requirement climbing to an Application's boot targets fails there. */
export const BOOT_TARGETS_WHY = "reaches the application's boot targets, which nothing encloses";

/** The message of a requirement's finding at the path it took. */
export function requirementMessage(
  req: {
    readonly zone?: string;
    readonly attributes?: readonly string[];
    readonly correlationLabel?: string;
    readonly reason?: string;
    readonly origin: string;
  },
  path: string,
  why: string,
  /** The scope of the file the message lands in. */
  reader?: KindSpeller,
): string {
  const zone = wantedZone(req, reader);
  const wanted = req.correlationLabel ? `${zone} on ${req.correlationLabel}` : zone;
  const reason = req.reason ? ` ${req.reason}.` : "";
  return `${req.origin} requires ${wanted}, and the path ${path} ${why}.${reason}`;
}

/** The zone a requirement asks for, in prose: `a Acme.Batch zone`, or —
 *  kindless — `a zone declaring atomic`. */
export function wantedZone(req: { readonly zone?: string; readonly attributes?: readonly string[] }, reader?: KindSpeller): string {
  return req.zone !== undefined ? `a ${printKind(req.zone, reader)} zone` : `a zone declaring ${(req.attributes ?? []).join(", ")}`;
}

/** Why a discharging zone does not hold a requirement's guarantee. */
export function attributesMissingWhy(zone: string, missing: readonly string[], reader?: KindSpeller): string {
  return (
    `reaches a ${printKind(zone, reader)} zone that does not declare ` +
    `${missing.join(", ")}, so the guarantee this requirement is built on ` +
    `does not hold inside it`
  );
}

/** The requirements a kind declares: at its schema root (every instance) and on
 *  each top-level property (an instance writing that field). */
export function requirementSlotsOf(
  schema: Record<string, any>,
): { readonly requires: NonNullable<ReturnType<typeof readRequiresZone>>; readonly field: string | undefined }[] {
  const slots: [Record<string, any>, string | undefined][] = [[schema, undefined]];
  for (const [field, propSchema] of Object.entries((schema.properties ?? {}) as Record<string, Record<string, any>>)) {
    slots.push([propSchema, field]);
  }
  const out: { requires: NonNullable<ReturnType<typeof readRequiresZone>>; field: string | undefined }[] = [];
  for (const [slotSchema, field] of slots) {
    const requires = readRequiresZone(slotSchema);
    if (requires) out.push({ requires, field });
  }
  return out;
}

/** The zone kind and every kind assignable to it — what discharges a requirement. */
export function acceptedZones(defs: DefinitionRegistry, zone: string): ReadonlySet<string> {
  const out = new Set<string>([zone]);
  for (const def of defs.assignableKinds(zone)) {
    const module = (def.metadata as { module?: string } | undefined)?.module;
    if (module && def.metadata?.name) out.add(`${module}.${def.metadata.name as string}`);
  }
  return out;
}

/** Run the projection over one graph. */
export function projectZoneRequirements(args: ProjectionArgs): ProjectionResult {
  const { graph, defs, aliases, aliasesByModule, reportModules, seeds, exportOf, manifests, composed } = args;
  const shown = (node: ResourceGraphNode): string => args.shownAs?.(node.manifest) ?? shownName(node);
  const label = (node: ResourceGraphNode): string => args.shownAs?.(node.manifest) ?? labelOf(node);
  const resolveDef = definitionResolver(defs, aliases, aliasesByModule);
  const diagnostics: AnalysisDiagnostic[] = [];
  const openExports: ZoneExportRequirements = new Map();
  const reported = new Set<string>();

  // A scoped resource's pointers resolve against its scope siblings first, then
  // the module. Scoped nodes are grouped by the scope the graph files them under.
  const resources = [...graph.nodes.values()].filter(
    (node): node is ResourceGraphNode => node.type === "resource",
  );
  const moduleOfNode = (node: ResourceGraphNode): string | undefined =>
    (node.manifest.metadata as { module?: string } | undefined)?.module;
  const names = new ScopedNameResolver(
    resources.filter((node) => !node.scoped),
    { nameOf: (node) => node.name, moduleOf: moduleOfNode, importPathOf: (node) => importPathOf(node.manifest) },
  );
  const siteOf = (node: ResourceGraphNode): ScopeSite | undefined => {
    if (!node.scoped || !node.scopeOwner || !node.scopeSite) return undefined;
    const owner = graph.nodes.get(node.scopeOwner);
    if (owner?.type !== "resource") return undefined;
    const holder = addressOf(owner.manifest);
    return holder ? { holder, field: node.scopeSite } : undefined;
  };
  for (const node of resources) {
    const site = siteOf(node);
    if (site) names.declareScope(site, [node]);
  }
  // A library's resource input is the importer's declaration, borrowed: a key
  // naming one correlates on what the importer supplied in that instance.
  const inputs = resourceInputBinding<ResourceGraphNode>(
    manifests ?? [],
    { inModule: (name, module, importPath) => names.inModule(name, module, importPath) },
    aliases,
    aliasesByModule,
  );
  const sameNamed = (name: string): readonly ResourceManifest[] =>
    names.declarationsOf(name).map((node) => node.manifest);
  const pathOf = (node: ResourceGraphNode): readonly string[] => instancePathOf(node.manifest, sameNamed);
  const identityOf = (node: ResourceGraphNode): string => correlationIdOf(node, pathOf(node));
  const correlationAtOf = (node: ResourceGraphNode): CorrelationSite => ({
    source: (node.manifest.metadata as { source?: string } | undefined)?.source ?? "",
    path: [...pathOf(node)],
    name: node.name,
  });
  // In the scope that WROTE the reference: a bare name means the writer's own
  // module instance, two libraries may each declare one, and an aliased one is
  // the writer's import's. A need is never crossed nor correlated on.
  const resolveRef = (ref: KeyReference, from: ResourceGraphNode): ResourceGraphNode | undefined => {
    const found = resolveWritten(ref, from);
    return found && injectedNeedOf(found.manifest) ? undefined : found;
  };
  const resolveWritten = (ref: KeyReference, from: ResourceGraphNode): ResourceGraphNode | undefined => {
    const path = pathOf(from);
    const lookup = referenceLookup(ref, undefined, () => undefined);
    if (lookup?.by === "bound") {
      return lookup.within ? names.resolve(ref.name, lookup.module, lookup.within) : names.inModule(ref.name, lookup.module, lookup.importPath);
    }
    if (ref.alias !== undefined) {
      const reach = aliasedReach(ref.alias, from.manifest, path, aliases, aliasesByModule);
      return reach ? names.inModule(ref.name, reach.module, reach.importPath) : undefined;
    }
    const site = siteOf(from);
    const member = names.scopeMember(ref.name, site);
    if (member) return member;
    const module = writerModuleOf(from.manifest);
    const bound = inputs.bound(ref.name, module, path.length > 0 ? path : undefined);
    if (bound !== NOT_AN_INPUT) return bound;
    return (path.length > 0 ? names.inModule(ref.name, module, path) : undefined) ?? names.resolve(ref.name, module, site);
  };

  // A zone keyed on a declaration is keyed on each one its kind enlists, so its
  // correlation is a set of identities.
  const keyedOn = (key: ResourceGraphNode): Set<string> =>
    new Set(
      enlistedDeclarations(
        key,
        (node) => readZoneEnlists(defs.effectiveSchemaOf(resolveDef(node.kind, moduleOf(node))) as Record<string, any> | undefined),
        (node, pointer) => resolveStaticKey(node, [pointer], resolveRef),
      ).map(identityOf),
    );

  const moduleOf = (node: ResourceGraphNode): string | undefined =>
    (node.manifest.metadata as { module?: string } | undefined)?.module;

  const reportable = (node: ResourceGraphNode): boolean => {
    const module = moduleOf(node);
    return module === undefined || reportModules.has(module);
  };

  const emit = (
    severity: DiagnosticSeverity,
    code: string,
    edge: CallGraphEdge,
    caller: ResourceGraphNode,
    req: Requirement,
    via: string[],
    why: string,
  ): void => {
    // At a library's own edge. A requirement arising in the entry is reported
    // at the entry's import reaching that library. One arising in a library is
    // the own check's of whichever of the two modules contains the other — at
    // the edge, or at its import of the other — and only one neither contains
    // is reported here, at the entry's import first reaching where it arose.
    let anchor: { module: string; via: ReachingImport } | undefined;
    if (!reportable(caller)) {
      const at = moduleOf(caller);
      const arose = req.originModule;
      if (!composed || at === undefined || arose === undefined) return;
      const fromEntry = reportModules.has(arose);
      if (!fromEntry && (arose === at || composed.imports(at, arose) || composed.imports(arose, at))) return;
      const module = fromEntry ? at : arose;
      const via = composed.reach.of(module);
      if (!via) return;
      anchor = { module, via };
    }
    const dedupe = `${code}\0${edge.from}\0${edge.path}\0${req.key}`;
    if (reported.has(dedupe)) return;
    reported.add(dedupe);
    const path = [...via, `${shown(caller)}.${edge.path}`].join(" → ");
    if (anchor) {
      diagnostics.push({
        // Arising from what the consumer composes, no library's own check reports it.
        ...importAnchoredDiagnostic(code, anchor.module, anchor.via, requirementMessage(req, path, why, entryKindScope()), null),
        severity,
      });
      return;
    }
    diagnostics.push({
      severity,
      code,
      source: SOURCE,
      message: requirementMessage(req, path, why, kindScopeOf(caller.manifest)),
      data: {
        resource: { kind: caller.kind, name: caller.name },
        filePath: (caller.manifest.metadata as { source?: string } | undefined)?.source,
        path: edge.path,
      },
    });
  };

  const visited = new Set<string>();

  const propagate = (node: ResourceGraphNode, req: Requirement, via: string[]): void => {
    const visitKey = `${node.id}\0${req.key}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    // A requirement reaching an exported instance is part of that export's
    // contract — recorded, and propagation continues (the export may also be
    // reached internally, where an enclosing provider can discharge it).
    const exportName = exportOf?.(node);
    if (exportName !== undefined) {
      let bucket = openExports.get(exportName);
      if (!bucket) openExports.set(exportName, (bucket = []));
      if (!bucket.some((r) => requirementKey(r.zone, r.attributes ?? [], r.correlation) === req.key)) {
        bucket.push({
          ...(req.zone !== undefined ? { zone: req.zone } : {}),
          ...(req.attributes.length > 0 ? { attributes: req.attributes } : {}),
          correlation: req.correlation,
          ...(req.correlationAt ? { correlationAt: req.correlationAt } : {}),
          correlationLabel: req.correlationLabel,
          correlationName: req.correlationName,
          ...(req.correlationInput !== undefined ? { correlationInput: req.correlationInput } : {}),
          reason: req.reason,
          origin: req.origin,
          via: [...via],
        });
      }
    }

    for (const edge of graph.edgesTo(node.id)) {
      const from = graph.nodes.get(edge.from);
      if (!from) continue;
      const caller =
        from.type === "step"
          ? (graph.nodes.get(from.owner) as ResourceGraphNode | undefined)
          : from;
      if (!caller || caller.type !== "resource") continue;

      // Discharge: the slot provides a zone whose kind satisfies the
      // requirement and whose correlation payload is the same declaration
      // site. Checked BEFORE termination, so a terminating provider slot
      // (a detached durable body) still discharges its own zone.
      const callerDef = resolveDef(caller.kind, moduleOf(caller));
      // WHICH slot establishes the zone depends on the body's SHAPE, and both
      // shapes are real. A ref body annotates the slot the edge itself names
      // (a transaction's `steps`, holding a `!ref` to an executable). A NATIVE
      // body annotates the step ARRAY, while the edge comes from a step inside
      // it and names that step's own `invoke:` — so looking only at `edge.slot`
      // finds no annotation and the enclosing zone never discharges anything.
      // Handling one shape would make every requirement inside a natively-bodied
      // zone unsatisfiable, which is exactly what a durable workflow's body is.
      const bodySlot =
        from.type === "step"
          ? stepArrayRootPattern(from.array)
          : (edge.slotKeys ?? dottedPattern(edge.slot));
      const slotSchema = schemaNodeAt(
        defs.effectiveSchemaOf(callerDef) as Record<string, any> | undefined,
        bodySlot,
      );
      const provides = readProvidesZone(slotSchema);
      if (provides && callerDef && acceptsKind(req.accepted, canonicalOf(callerDef))) {
        // A native body's annotation sits on the array, whose enclosing object
        // IS the resource root — so its correlation pointer anchors there,
        // rather than at the step item the edge happens to come from.
        const providerKey = provides.key
          ? from.type === "step"
            ? resolveStaticKey(caller, [provides.key], resolveRef)
            : resolveProviderKey(caller, edge, provides.key, resolveRef)
          : undefined;
        const correlated =
          req.correlation === undefined ||
          (providerKey !== undefined && keyedOn(providerKey).has(req.correlation));
        // Kindless, the attributes ARE what is asked for: a zone lacking one is
        // simply not a zone the requirement accepts.
        const missing = req.attributes.filter((a) => !(a in provides.attributes));
        const discharged = correlated && (req.zone !== undefined || missing.length === 0);
        if (discharged) {
          // The zone is the right KIND but may not make the promise the
          // requirement is built on. Reported here rather than at the providing
          // module, because this is the only point where both halves are in
          // hand: the requirement's demanded attributes and the slot that would
          // satisfy it. The requirement still discharges — the zone IS open, so
          // reporting it unsatisfied as well would name the same defect twice
          // with opposite words.
          if (missing.length > 0) {
            emit(DiagnosticSeverity.Error, "ZONE_ATTRIBUTE_MISSING", edge, caller, req, via, attributesMissingWhy(canonicalOf(callerDef), missing, kindScopeOf(caller.manifest)));
          }
          continue;
        }
      }

      const verdict = requirementEdgeVerdict(edge);
      if (verdict.kind === "continue") continueUp(caller, edge, req, via);
      else if (verdict.kind === "emit") emit(verdict.severity, verdict.code, edge, caller, req, via, verdict.why);
    }
  };

  const continueUp = (
    caller: ResourceGraphNode,
    edge: CallGraphEdge,
    req: Requirement,
    via: string[],
  ): void => {
    // Nothing encloses an Application's boot targets: an open requirement
    // arriving there surfaces at boot.
    if (caller.kind === "Telo.Application") {
      emit(DiagnosticSeverity.Error, "ZONE_REQUIREMENT_UNSATISFIED", edge, caller, req, via, BOOT_TARGETS_WHY);
      return;
    }
    propagate(caller, req, [...via, shown(caller)]);
  };

  // ── Origins: instances of the entry graph whose annotated field is present.
  for (const node of graph.nodes.values()) {
    if (node.type !== "resource") continue;
    const meta = node.manifest.metadata as
      | { module?: string; forwardedExport?: boolean }
      | undefined;
    // A forwarded export's requirements are derived by ITS library's own stage
    // (with the internal graph in hand) and seeded below — deriving them here
    // against the flattened view would resolve correlation against a graph
    // that no longer holds the library's internals.
    if (isForwardedDeclaration(node.manifest)) continue;
    const def = resolveDef(node.kind, meta?.module);
    const schema = defs.effectiveSchemaOf(def) as Record<string, any> | undefined;
    if (!def || !schema) continue;
    // A requirement at the SCHEMA ROOT is unconditional: every instance of the
    // kind must be inside the zone, whatever it is configured with. A parking
    // kind is exactly that shape — it has no option that turns the requirement
    // on — and a field-level annotation would have to be attached to some
    // arbitrary property and would then read "…when you set this one".
    for (const { requires, field } of requirementSlotsOf(schema)) {
      if (field !== undefined && (node.manifest as Record<string, unknown>)[field] === undefined) {
        continue;
      }
      let zone: string | undefined;
      if (requires.zone !== undefined) {
        const zoneDef = resolveDef(requires.zone, def.metadata.module);
        if (!zoneDef) continue; // ZONE_PROVIDER_UNRESOLVED is reported at registration
        zone = canonicalOf(zoneDef);
      }
      const target = resolveStaticKey(node, requires.key, resolveRef);
      const req: Requirement = {
        ...(zone !== undefined ? { zone } : {}),
        accepted: acceptedFor(defs, zone),
        attributes: requires.attributes,
        correlation: target ? identityOf(target) : undefined,
        ...(target && !target.scoped ? { correlationAt: correlationAtOf(target) } : {}),
        correlationLabel: target ? label(target) : undefined,
        correlationName: target?.name,
        ...(target && isInjectedDeclaration(target.manifest) ? { correlationInput: target.name } : {}),
        reason: requires.reason,
        origin: label(node),
        ...(meta?.module !== undefined ? { originModule: meta.module } : {}),
        key: "",
      };
      req.key = requirementKey(req.zone, req.attributes, req.correlation);
      propagate(node, req, [shown(node)]);
    }
  }

  // ── Seeds: imported libraries' derived export contracts, attached at the
  // forwarded nodes the importer's graph actually holds.
  if (seeds && seeds.size > 0) {
    for (const node of graph.nodes.values()) {
      if (node.type !== "resource") continue;
      const meta = node.manifest.metadata as
        | { module?: string; forwardedExport?: boolean; forwardedInternal?: boolean; xTeloOrigin?: unknown }
        | undefined;
      // An export, or a library's co-referrer forwarded as its stand-in.
      if (!(meta?.forwardedExport || meta?.forwardedInternal) || meta.xTeloOrigin || !meta.module) continue;
      const specs = seeds.get(`${meta.module}\0${node.name}`);
      if (!specs) continue;
      for (const spec of specs) {
        const zoneDef = spec.zone === undefined ? undefined : defs.resolve(spec.zone);
        // Correlated on one of the library's inputs: here, in this instance,
        // that is the declaration its importer supplied — or nothing, and the
        // requirement is uncorrelated, as the kernel then finds no instance.
        const rebound =
          spec.correlationInput === undefined
            ? NOT_AN_INPUT
            : inputs.bound(spec.correlationInput, meta.module, importPathOf(node.manifest));
        const correlation =
          rebound === NOT_AN_INPUT
            ? {
                correlation: rebasedCorrelation(spec, pathOf(node)),
                correlationLabel: spec.correlationLabel,
                correlationName: spec.correlationName,
              }
            : {
                correlation: rebound ? identityOf(rebound) : undefined,
                correlationLabel: rebound ? label(rebound) : undefined,
                correlationName: rebound?.name,
                ...(rebound && isInjectedDeclaration(rebound.manifest) ? { correlationInput: rebound.name } : {}),
              };
        const req: Requirement = {
          ...(spec.zone !== undefined ? { zone: spec.zone } : {}),
          accepted: spec.zone === undefined ? undefined : zoneDef ? acceptedFor(defs, spec.zone) : new Set([spec.zone]),
          attributes: spec.attributes ?? [],
          ...correlation,
          reason: spec.reason,
          origin: spec.origin,
          originModule: meta.module,
          key: requirementKey(spec.zone, spec.attributes ?? [], correlation.correlation),
        };
        // The recorded path already ends at the entry point it was recorded at.
        propagate(node, req, [...spec.via]);
      }
    }
  }

  return { diagnostics, openExports };
}

/** Content signature over a library's loaded documents — what makes a
 *  workspace library invalidate on the keystroke that changed it while a
 *  published library (immutable bytes) hits every time. FNV-1a over the JSON
 *  projection; collisions only stale a warning-level derivation, and the
 *  projection is cheap relative to the graph build it guards. */
export function zoneDocumentsSignature(manifests: readonly ResourceManifest[]): string {
  let hash = 0x811c9dc5;
  const mix = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  for (const m of manifests) mix(JSON.stringify(m) ?? "");
  return (hash >>> 0).toString(16);
}

/**
 * Derive one library's export contracts: build the library-scoped graph from
 * its full documents (which the flattened analysis view no longer holds), run
 * the projection derive-only, and keep what reaches an exported instance.
 */
export function deriveLibraryExportRequirements(
  docs: ModuleDocuments,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  cache?: ZoneExportCache,
): ZoneExportRequirements {
  // Its co-referrers are entry points as its exports are: the importer's
  // graph calls them through every holder its fan-out reaches.
  const coReferrers = libraryCoReferrerReading(docs, { defs, aliases, aliasesByModule }).coReferrers;
  const signature = `${docs.signature ?? zoneDocumentsSignature(docs.manifests)}\0${[...coReferrers].join(",")}`;
  const cached = cache?.get(docs.sourceId);
  if (cached && cached.signature === signature) return cached.exports;

  const exported = new Set([...docs.exportedNames, ...coReferrers]);
  // Derived without the fan-out, which only the entry's graph wires, so no
  // requirement reaches the importer twice.
  // Inline declarations extracted, as the importer's set holds them, so an
  // inline target's requirement is an origin here too.
  const manifests = normalizeInlineResources(docs.manifests, defs, aliases, aliasesByModule);
  const graph = buildCallGraph(manifests, defs, { aliases, aliasesByModule, coReferrers: false });
  const { openExports } = projectZoneRequirements({
    graph,
    defs,
    aliases,
    aliasesByModule,
    manifests,
    reportModules: new Set(),
    exportOf: (node) =>
      !node.scoped && exported.has(node.name) ? node.name : undefined,
  });
  cache?.set(docs.sourceId, { signature, exports: openExports });
  return openExports;
}

export interface ZoneAnalysisArgs {
  /** The entry analysis set (post inline-normalization + sentinel resolution). */
  manifests: ResourceManifest[];
  graph: CallGraph;
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  aliasesByModule: Map<string, AliasResolver>;
  rootModules: ReadonlySet<string>;
  moduleDocuments?: readonly ModuleDocuments[];
  cache?: ZoneExportCache;
  shownAs?: (manifest: ResourceManifest) => string | undefined;
}

/**
 * The zone stage of `analyze()`: per-library export derivation (cached), the
 * entry projection with those contracts seeded, and — when the entry is a
 * library — the export-satisfiability check, at the one desk where it is
 * fixable.
 */
export function runZoneAnalysis(args: ZoneAnalysisArgs): AnalysisDiagnostic[] {
  const { manifests, graph, defs, aliases, aliasesByModule, rootModules } = args;
  const seeds = requirementSeeds(args.moduleDocuments, defs, aliases, aliasesByModule, args.cache);
  const rootLibraries = rootLibraryExports(manifests, rootModules);
  const exportOf =
    rootLibraries.length > 0
      ? (node: ResourceGraphNode): string | undefined =>
          node.scoped ? undefined : exportNameOf(rootLibraries, node.manifest, node.name)
      : undefined;

  const { diagnostics, openExports } = projectZoneRequirements({
    graph,
    defs,
    aliases,
    aliasesByModule,
    reportModules: rootModules,
    seeds: seeds.size > 0 ? seeds : undefined,
    exportOf,
    manifests,
    composed: { reach: importReach(manifests, rootModules), imports: importsClosure(manifests) },
    shownAs: args.shownAs,
  });

  // An export whose requirement correlates on a resource importers cannot
  // reach is unsatisfiable by construction — raised HERE, at the exporting
  // library, never by an importer against a file it does not own.
  for (const lib of rootLibraries) {
    for (const [exportName, specs] of openExports) {
      if (!lib.exportedNames.has(exportName)) continue;
      const node = graph.resourceByName(exportName, lib.module);
      if (!node || (node.manifest.metadata as { module?: string } | undefined)?.module !== lib.module) {
        continue;
      }
      for (const spec of specs) {
        const found = exportUnsatisfiable(lib, exportName, spec, node);
        if (found) diagnostics.push(found);
      }
    }
  }

  return diagnostics;
}

/** Each imported library's derived export contracts, keyed `${module}\0${name}`. */
export function requirementSeeds(
  moduleDocuments: readonly ModuleDocuments[] | undefined,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  cache: ZoneExportCache | undefined,
): Map<string, ZoneRequirementSpec[]> {
  const seeds = new Map<string, ZoneRequirementSpec[]>();
  const scope = { defs, aliases, aliasesByModule };
  for (const docs of moduleDocuments ?? []) {
    // A library exporting no instance and declaring no co-referrer has no
    // contract to derive.
    if (docs.exportedNames.length === 0 && libraryCoReferrerReading(docs, scope).coReferrers.size === 0) continue;
    const contracts = deriveLibraryExportRequirements(docs, defs, aliases, aliasesByModule, cache);
    for (const [exportName, specs] of contracts) {
      if (specs.length > 0) seeds.set(`${docs.module}\0${exportName}`, specs);
    }
  }
  return seeds;
}

/** An entry library exporting instances, and the names it exports. */
export interface RootLibraryExports {
  readonly module: string;
  readonly exportedNames: ReadonlySet<string>;
}

/** The entry libraries' own export surfaces, for the satisfiability check. */
export function rootLibraryExports(
  manifests: readonly ResourceManifest[],
  rootModules: ReadonlySet<string>,
): RootLibraryExports[] {
  const out: RootLibraryExports[] = [];
  for (const m of manifests) {
    if (m.kind !== "Telo.Library") continue;
    const name = m.metadata?.name as string | undefined;
    if (!name || !rootModules.has(name)) continue;
    const exportedNames = new Set<string>();
    const written = (m as { exports?: { resources?: unknown[] } }).exports?.resources ?? [];
    for (const entry of [...written, ...stampedReexports(m).resources]) {
      if (typeof entry !== "string") continue;
      const dot = entry.indexOf(".");
      exportedNames.add(dot > 0 ? entry.slice(dot + 1) : entry);
    }
    if (exportedNames.size > 0) out.push({ module: name, exportedNames });
  }
  return out;
}

/** The export name a module-level declaration is listed under by an entry library. */
export function exportNameOf(
  libraries: readonly RootLibraryExports[],
  manifest: ResourceManifest,
  name: string,
): string | undefined {
  const module = (manifest.metadata as { module?: string } | undefined)?.module;
  const lib = libraries.find((l) => l.module === module);
  return lib?.exportedNames.has(name) ? name : undefined;
}

/** An exported resource's open requirement no importer can satisfy. */
export function exportUnsatisfiable(
  lib: RootLibraryExports,
  exportName: string,
  spec: ZoneRequirementSpec,
  node: { kind: string; name: string; manifest: ResourceManifest },
): AnalysisDiagnostic | undefined {
  if (spec.correlationName === undefined) return undefined; // uncorrelated — satisfiable by any zone
  if (lib.exportedNames.has(spec.correlationName)) return undefined; // importers can reach it
  if (spec.correlationInput !== undefined) return undefined; // importers supply it
  return {
    severity: DiagnosticSeverity.Error,
    code: "ZONE_EXPORT_UNSATISFIABLE",
    source: SOURCE,
    message:
      `exported resource '${exportName}' carries an open requirement: ${spec.origin} requires ` +
      `${wantedZone(spec)} on ${spec.correlationLabel}, which this library does not export — ` +
      `no importer can satisfy it. Export '${spec.correlationName}' too (importers wrap ` +
      `'${exportName}' in their own zone on it), or export a resource that goes through the ` +
      `provider instead of '${exportName}' directly.` +
      (spec.reason ? ` ${spec.reason}.` : ""),
    data: {
      resource: { kind: node.kind, name: node.name },
      filePath: (node.manifest.metadata as { source?: string } | undefined)?.source,
      path: "",
    },
  };
}

/** Whether one module imports another, directly or through its imports, read
 *  off the set's `Telo.Import` documents. */
export function importsClosure(manifests: readonly ResourceManifest[]): (module: string, target: string) => boolean {
  const direct = new Map<string, string[]>();
  for (const m of manifests) {
    if (m.kind !== "Telo.Import") continue;
    const meta = m.metadata as { module?: unknown; resolvedModule?: unknown } | undefined;
    if (typeof meta?.module !== "string" || typeof meta.resolvedModule !== "string") continue;
    const list = direct.get(meta.module);
    if (list) list.push(meta.resolvedModule);
    else direct.set(meta.module, [meta.resolvedModule]);
  }
  const closures = new Map<string, Set<string>>();
  return (module, target) => {
    let reached = closures.get(module);
    if (!reached) {
      reached = new Set();
      const queue = [...(direct.get(module) ?? [])];
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (reached.has(next)) continue;
        reached.add(next);
        queue.push(...(direct.get(next) ?? []));
      }
      closures.set(module, reached);
    }
    return reached.has(target);
  };
}
