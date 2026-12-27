/**
 * `CALLABLE_REFERENCE_NOT_DATA` over every configuration at once: one pass over
 * the conditioned call graph, the walk (`callable-data-walk.ts`) computed once
 * over its connectives — and once in each branch no configuration takes, at
 * its witness.
 *
 * A node of the graph is read once per chain of its options (each of the
 * graph's views of its declaration), and within it once per class of the
 * varying named shapes its kind reaches: its own refusals — a scope it
 * declares, an expression its kind leaves to after creation — each where its
 * class and its place in the view hold, and, in the graph's order, its edges at
 * reference sites, each target the member of a scope the conditioned name index
 * locates, else the declaration of the name present in its module, else the
 * library's own documents — with where it holds. A library's documents hold in
 * every configuration: a declaration of one is read as written
 * (`validate-callable-data.ts`) and continues, at a resource input, at what the
 * import it was entered through supplies, which is the union's where the
 * import is the entry's; a verdict reading nothing an import supplies is kept
 * once for every import. A template body is read as written, entry by entry;
 * one holding a choice or a repeat is judged unit by unit over its reading
 * (`lifted-body-findings.ts`), held over the definition's own fields.
 *
 * A finding is in the raw form a configuration's own takes, about the node it
 * is reported at — placement moves it to where it is written.
 *
 * Browser-safe.
 */
import { joinConcretePath } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { moduleScopedDefResolver, type AliasResolver } from "./alias-resolver.js";
import { callableReferenceNotDataMessage, isNativeCallableKind } from "./callable-data-slot.js";
import { nodeIdFor } from "./call-graph.js";
import { reachedBy, type ConditionedCallGraph, type Held, type HeldGraphEdge, type HeldGraphNode, type HeldView } from "./conditioned-call-graph.js";
import {
  takenAt,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type ConditionedView,
  type ViewPlace,
  type World,
  viewPlaceWhere,
} from "./conditioned-expansion.js";
import type { ConditionedNameIndex } from "./conditioned-name-index.js";
import type { DefinitionRegistry, VaryingShapeClasses } from "./definition-registry.js";
import { BOOLEAN_LOGIC, type LoopLogic } from "./dependency-graph.js";
import { governedCelEvalSites, type NamedShapeLookup } from "./eval-paths.js";
import type { DefResolver } from "./extends-resolution.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { projectionModules } from "./invocation-contract.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import type { ModuleDocuments } from "./module-documents.js";
import type { KeyParts } from "./key-parts.js";
import { liftedBodyFindings } from "./lifted-body-findings.js";
import { isModuleKind } from "./module-kinds.js";
import { injectedNeedOf, needTypeOf } from "./need-type.js";
import { aboutDeclaration } from "./placement.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import type { DataReason } from "./callable-data-walk.js";
import type { ReachSite } from "./reach-sites.js";
import type { ResolutionOutcome } from "./reference-resolution.js";
import { isInlineDeclaration } from "./resolved-reference.js";
import { isInjectedDeclaration, readSuppliedResources } from "./resource-input.js";
import { readProjectionRef } from "./schema-projection.js";
import type { ScopeSite } from "./scope-address.js";
import { importPathOf, importPathThrough, referenceLookup, scopeReadAt } from "./scoped-name-resolver.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { parseKeys, pathText } from "./template-expansion.js";
import type { TemplateBodyUnit } from "./template-body-sites.js";
import { templateRunnerOf } from "./template-forward.js";
import type { AnalysisDiagnostic } from "./types.js";
import { readDeadBranches, type PassBodyFinding, type PassTable } from "./union-passes.js";
import { splitByReads } from "./world-reader.js";
import {
  CALLABLE_DATA_CODE,
  CallableDataReader,
  callableDataDiagnostic,
  callableLabel,
  callableMemoKey,
  callableNameKey,
  declaredNeeds,
  evaluatedAsData,
  isInstanceDocument,
  isPlainContainer,
  moduleOf,
  nameOf,
  notDataOf,
  ownRefusals,
  type CallableFinding,
  type CallableName,
  type CallablePlace,
  type CallableRead,
  type CallableResolver,
  type CallableStep,
  type CallableTrail,
} from "./validate-callable-data.js";
import type { DeadBranchRun, WorldReader } from "./world-reader.js";
import { printedKindOf } from "./kind-spelling.js";

type Keys = readonly (string | number)[];

/** A refusal a declaration makes of its own, at a place in it. */
type OwnReason = Extract<DataReason<string>, { readonly at: string }>;

export interface CallableDataPassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  readonly names: ConditionedNameIndex;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly libraries?: LibraryDeclarations;
  readonly moduleDocuments: readonly ModuleDocuments[];
  /** The definitions whose bodies hold a choice or a repeat: read lifted,
   *  never as written. */
  readonly liftedBodies?: ReadonlySet<ResourceManifest>;
  /** How a lifted body is read unit by unit: each definition normalized at a
   *  witness, a configuration the definitions are read at, and each lifted
   *  definition's units. */
  readonly lifted?: {
    readonly parts: KeyParts;
    readonly base: World;
    readonly bodyUnits: ReadonlyMap<ResourceManifest, readonly TemplateBodyUnit[]>;
  };
  /** The configurations kept. */
  readonly universe: Condition;
  /** Runs `read` with the named shapes some configuration varies registered. */
  readonly withShapes: <R>(read: () => R) => R;
  /** The named shapes some configuration varies, by their classes: what a
   *  node's own refusals are read through, once per class. */
  readonly varying?: VaryingShapeClasses<Condition>;
  /** True when a forward view's value at `keys` was evaluated before it was
   *  forwarded. */
  readonly evaluatedBefore?: (view: ConditionedView, place: ViewPlace) => boolean;
  readonly deadBranches: readonly DeadBranchRun[];
}

/** How the union holds, in the connectives `logic` computes in: under
 *  conditions over every configuration, or at the witness of a branch no
 *  configuration takes. */
interface CallableWorld<T> {
  readonly logic: LoopLogic<T>;
  at(element: Held): T;
  present(declaration: ConditionedDeclaration): T;
  /** What `name` read in `module` inside `within` names among the members of
   *  its scopes, innermost out, each where it holds. */
  scoped(name: string, module: string | undefined, within: ScopeSite): { outcome: ResolutionOutcome; held: T }[];
  /** `render` once per class of the varying named shapes it reads through
   *  `holds`, each where that class holds. */
  split<V>(render: (holds: (condition: Condition) => boolean) => V): { held: T; value: V }[];
}

/** A node of the call graph, read with the import each library on the way was
 *  entered through. */
interface GraphNode {
  readonly id: string;
  readonly trail?: CallableTrail;
}

/** An import of the union a walk entered a library through. */
class UnionImport {
  constructor(readonly declaration: ConditionedDeclaration) {}

  get holder(): Record<string, any> {
    return this.declaration.manifest;
  }
}

/** A refusal of the pass, where it holds and what it says there. */
interface Entry<T> {
  readonly held: T;
  render(read: ChoiceDecider): AnalysisDiagnostic[];
}

/** A reference place of a node, as one of its views holds it. */
interface WrittenRef {
  readonly view: HeldView;
  readonly value: unknown;
  readonly site: Keys;
}

export function callableDataPass(inputs: CallableDataPassInputs): PassTable {
  return inputs.withShapes(() => {
    const { union, graph, names } = inputs;
    const { space } = union;
    const live = new CallableData<Condition>(inputs, {
      logic: {
        TRUE,
        FALSE,
        and: (a, b) => space.and(a, b),
        or: (a, b) => space.or(a, b),
        not: (a) => space.not(a),
        isFalse: (a) => a === FALSE,
      },
      at: (element) => graph.conditionOf(element),
      present: (declaration) => declaration.condition,
      scoped: (name, module, within) => names.locate("localNodes", name, module, within).map((o) => ({ outcome: o.outcome, held: o.condition })),
      split: (render) => splitByReads(space, inputs.universe, (read) => render(read.holds)).map((part) => ({ held: part.condition, value: part.value })),
    });
    const found = live.entries();
    return {
      body: liftedEntries(inputs, live),
      found: found.filter((entry) => entry.held !== FALSE).map((entry) => ({ held: entry.held, render: (read: WorldReader<Condition>) => entry.render(read) })),
      dead: readDeadBranches("callableData", inputs.deadBranches, (branch) => {
        const witness = branch.world;
        return new CallableData<boolean>(inputs, {
          logic: BOOLEAN_LOGIC,
          at: (element) => graph.holdsAt(element, witness),
          present: (declaration) => takenAt(space, declaration.condition, declaration.path, witness.assignment, witness.forcing),
          scoped: (name, module, within) => [{ outcome: names.locateAt("localNodes", name, module, within, witness).outcome, held: true }],
          split: (render) => [{ held: true, value: render((condition) => space.holds(condition, witness.assignment)) }],
        })
          .entries()
          .filter((entry) => entry.held)
          .map((entry) => ({ branch, render: (read: ChoiceDecider) => entry.render(read) }));
      }),
    };
  });
}

/** A native function written in a lifted template body, judged unit by unit
 *  over the body's reading (`lifted-body-findings.ts`), at the definition. */
function liftedEntries(inputs: CallableDataPassInputs, live: CallableData<Condition>): PassBodyFinding[] {
  const { union, lifted, liftedBodies, universe } = inputs;
  if (!lifted || !liftedBodies) return [];
  const { space } = union;
  const out: PassBodyFinding[] = [];
  for (const declaration of union.declarations) {
    const definition = declaration.manifest;
    const units = lifted.bodyUnits.get(definition);
    if (!units || !liftedBodies.has(definition) || !lifted.parts.lifted(definition)) continue;
    if (declaration.condition === FALSE || declaration.unreachable) continue;
    out.push(
      ...liftedBodyFindings({
        space,
        universe,
        declaration,
        units,
        partAt: (witness) => lifted.parts.partAt(declaration, witness.over(lifted.base.assignment)),
        // Each worded once per way the configurations it holds in decide it.
        find: (part) =>
          live.bodyFindingsIn(part.manifests[0]!).flatMap((found) =>
            splitByReads(space, found.held, (read) => found.render(read)).map((each) => ({ diagnostic: each.value, held: each.condition })),
          ),
      }),
    );
  }
  return out;
}

/** The pass in one world. */
class CallableData<T> {
  private readonly logic: LoopLogic<T>;
  private readonly resolveDef: DefResolver;
  private readonly reader: CallableDataReader<T, GraphNode>;
  private readonly modules: ReturnType<typeof projectionModules>;
  /** Each declaration's views, and each node's readings and references. */
  private readonly viewsOf = new Map<ConditionedDeclaration, HeldView[]>();
  private readonly readings = new Map<string, HeldGraphNode[]>();
  private readonly refsOf = new Map<string, Map<string, WrittenRef[]>>();
  /** The declarations of each (module, name), views included; the imports;
   *  the needs, inputs and resources a template body does not reach. */
  private readonly named = new Map<string, ConditionedDeclaration[]>();
  private readonly imports = new Map<string, ConditionedDeclaration[]>();
  private readonly needs = new Map<string, ConditionedDeclaration[]>();
  private readonly libraryNeeds: ReadonlySet<string>;
  private readonly inputNames = new Set<string>();
  private readonly resources = new Map<string, ConditionedDeclaration[]>();
  private readonly unionImports = new Map<ConditionedDeclaration, UnionImport>();
  private readonly forwardViews: ReadonlySet<ConditionedDeclaration>;
  private readonly viewNames: ReadonlySet<unknown>;
  /** Every read of what the import a walk entered a library through supplies. */
  private trailReads = 0;

  constructor(
    private readonly pass: CallableDataPassInputs,
    private readonly world: CallableWorld<T>,
  ) {
    const { union, graph, defs, aliases, aliasesByModule, rootModules, libraries } = pass;
    this.logic = world.logic;
    this.resolveDef = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, { aliasesByModule, rootModules });
    this.modules = projectionModules(defs, aliases, { aliasesByModule, rootModules, ...(libraries ? { libraries } : {}) });
    for (const view of graph.views) {
      const list = this.viewsOf.get(view.declaration) ?? [];
      list.push(view);
      this.viewsOf.set(view.declaration, list);
    }
    for (const node of graph.nodes) {
      const list = this.readings.get(node.id) ?? [];
      list.push(node);
      this.readings.set(node.id, list);
    }
    const push = (into: Map<string, ConditionedDeclaration[]>, at: string, declaration: ConditionedDeclaration) => {
      const list = into.get(at);
      if (list) list.push(declaration);
      else into.set(at, [declaration]);
    };
    for (const declaration of [...union.declarations, ...union.views]) {
      const m = declaration.manifest;
      const name = m.metadata?.name;
      if (typeof name !== "string" || typeof m.kind !== "string") continue;
      const at = callableNameKey(moduleOf(m), name);
      if (m.kind === "Telo.Import") {
        push(this.imports, at, declaration);
        continue;
      }
      if (isModuleKind(m.kind) || isKindDocumentOrImport(m)) continue;
      push(this.named, at, declaration);
      push(this.resources, at, declaration);
      if (!isInjectedDeclaration(m)) continue;
      if (injectedNeedOf(m)) push(this.needs, at, declaration);
      else this.inputNames.add(at);
    }
    this.libraryNeeds = declaredNeeds([], pass.moduleDocuments).libraries;
    this.forwardViews = new Set(union.views);
    this.viewNames = new Set(union.views.map((view) => view.manifest.metadata?.name));
    this.reader = new CallableDataReader<T, GraphNode>(
      {
        rootModules,
        resolveDef: this.resolveDef,
        shapes: defs.shapeLookup,
        kinds: defs,
        sitesOf: (manifest) => this.sitesOf(manifest),
        scopeMembers: [],
      },
      this.resolver(),
    );
  }

  private sitesOf(manifest: ResourceManifest): readonly ReachSite[] {
    const { defs, aliases, aliasesByModule } = this.pass;
    return defs.referenceSites(manifest, aliases, aliasesByModule);
  }

  /** Where any of `declarations` is present. */
  private anyPresent(declarations: readonly ConditionedDeclaration[] | undefined): T {
    let held = this.logic.FALSE;
    for (const declaration of declarations ?? []) held = this.logic.or(held, this.world.present(declaration));
    return held;
  }

  private resolver(): CallableResolver<T, GraphNode> {
    const { logic } = this;
    return {
      logic,
      need: (module, name) => this.needHeld(module, name),
      isInput: (module, name) => this.isInput(module, name),
      moduleDeclares: (module, name) => this.anyPresent(this.resources.get(callableNameKey(module, name))),
      resolve: (value, holder, trail, viaInput) => this.resolveIn(value, holder, scopeReadAt(holder), trail, logic.TRUE, viaInput),
      steps: (node) => this.nodeSteps(node),
      identity: (node) => node.id,
      memoKey: (node) => callableMemoKey(node.id, node.trail),
      sharing: { key: (node) => node.id, trailReads: () => this.trailReads },
    };
  }

  /** Where `name`, written in `module`, names one of its needs. */
  private needHeld(module: string | undefined, name: string): T {
    const at = callableNameKey(module, name);
    return this.libraryNeeds.has(at) ? this.logic.TRUE : this.anyPresent(this.needs.get(at));
  }

  private isInput(module: string | undefined, name: string): boolean {
    return this.inputNames.has(callableNameKey(module, name)) || (module !== undefined && !!this.pass.libraries?.isInput(module, name));
  }

  private node(id: string, trail: CallableTrail | undefined): { other: GraphNode } {
    return { other: { id, ...(trail && trail.size > 0 ? { trail } : {}) } };
  }

  /**
   * What `value`, a reference written in `holder` in module scope, names —
   * the projection scope's rule over every configuration: a bound reference
   * where its binding locates it, an aliased one in the module the alias
   * imports — entered through that import — and a bare one in the holder's
   * module, `within` its scope first.
   */
  private *resolveIn(
    value: unknown,
    holder: Record<string, any>,
    within: ScopeSite | undefined,
    trail: CallableTrail | undefined,
    held: T,
    viaInput: boolean,
    /** The name a refusal shows for it: the one written where the walk
     *  reached a resource input, past the import supplying it. */
    reported?: string,
  ): Iterable<CallableRead<T, GraphNode>> {
    const ref = readProjectionRef(value);
    if (!ref) return;
    const module = moduleOf(holder);
    const lookup = referenceLookup(ref, module, () => undefined);
    if (lookup?.by === "bound") {
      yield* this.declaredIn(ref.name, lookup.module, trail, lookup.within, lookup.importPath, held, viaInput, reported ?? ref.name);
      return;
    }
    if (ref.alias && ref.alias !== "Self") {
      const target = this.modules.moduleForAlias(module, ref.alias);
      if (target === undefined) return;
      const importPath = importPathThrough(holder, ref.alias);
      for (const entered of this.importsNamed(ref.alias, module)) {
        const at = this.logic.and(held, entered.held);
        if (this.logic.isFalse(at)) continue;
        const next = entered.entry === undefined ? trail : new Map(trail).set(target, entered.entry);
        yield* this.declaredIn(ref.name, target, next, undefined, importPath, at, viaInput, reported ?? ref.name);
      }
      return;
    }
    yield* this.declaredIn(ref.name, module, trail, within, undefined, held, viaInput, reported ?? ref.name);
  }

  /** The import `module` declares under `alias`: the first present of the
   *  union's, else a library document's. */
  private importsNamed(alias: string, module: string | undefined): { entry: unknown; held: T }[] {
    const { logic } = this;
    const out: { entry: unknown; held: T }[] = [];
    let before = logic.FALSE;
    for (const declaration of this.imports.get(callableNameKey(module, alias)) ?? []) {
      const present = this.world.present(declaration);
      const held = logic.and(present, logic.not(before));
      before = logic.or(before, present);
      if (logic.isFalse(held)) continue;
      let entry = this.unionImports.get(declaration);
      if (!entry) this.unionImports.set(declaration, (entry = new UnionImport(declaration)));
      out.push({ entry, held });
    }
    const rest = logic.not(before);
    if (!logic.isFalse(rest)) {
      const document = module !== undefined ? this.pass.libraries?.importOf(module, alias) : undefined;
      out.push({ entry: document, held: rest });
    }
    return out;
  }

  /**
   * `name` among `module`'s declarations, where `held` does: a member of the
   * scopes `within` chains through, the one declaration of it present (of the
   * instance at `importPath` where several are), else the library's own
   * documents — a resource input continued to what the import entering the
   * library supplies. Several present name nothing.
   */
  private *declaredIn(
    name: string,
    module: string | undefined,
    trail: CallableTrail | undefined,
    within: ScopeSite | undefined,
    importPath: readonly string[] | undefined,
    held: T,
    viaInput: boolean,
    reported: string,
  ): Iterable<CallableRead<T, GraphNode>> {
    const { logic } = this;
    let rest = held;
    if (within) {
      let scoped = logic.FALSE;
      for (const { outcome, held: at } of this.world.scoped(name, module, within)) {
        if (outcome.status === "unresolved" || !outcome.address.scope) continue;
        scoped = logic.or(scoped, at);
        const here = logic.and(rest, at);
        if (logic.isFalse(here)) continue;
        yield { held: here, name: reported, node: this.node(memberIdOf(outcome), trail), viaInput };
      }
      rest = logic.and(rest, logic.not(scoped));
      if (logic.isFalse(rest)) return;
    }
    const candidates = this.named.get(callableNameKey(module, name)) ?? [];
    const present = candidates.map((c) => this.world.present(c));
    // Where two or more are present: one of the instance reached is read then.
    let several = logic.FALSE;
    let some = logic.FALSE;
    for (const p of present) {
      several = logic.or(several, logic.and(some, p));
      some = logic.or(some, p);
    }
    const effective = candidates.map((c, i) =>
      importPath === undefined || sameInstance(c.manifest, importPath) ? present[i]! : logic.and(present[i]!, logic.not(several)),
    );
    let none = rest;
    for (const e of effective) none = logic.and(none, logic.not(e));
    for (let i = 0; i < candidates.length; i++) {
      let alone = logic.and(rest, effective[i]!);
      for (let j = 0; j < candidates.length; j++) if (j !== i) alone = logic.and(alone, logic.not(effective[j]!));
      if (logic.isFalse(alone)) continue;
      const declaration = candidates[i]!.manifest;
      if (isInjectedDeclaration(declaration)) yield* this.supplied(name, module, trail, alone, viaInput, reported);
      else yield { held: alone, name: reported, node: this.node(nodeIdFor(declaration), trail), viaInput };
    }
    if (logic.isFalse(none) || module === undefined) return;
    const libraries = this.pass.libraries;
    if (!libraries) return;
    if (libraries.isInput(module, name)) {
      yield* this.supplied(name, module, trail, none, viaInput, reported);
      return;
    }
    const internal = libraries.declaration(module, name);
    if (internal) yield { held: none, name: reported, node: this.reader.written(internal, trail), viaInput };
  }

  /** What the import the walk entered `module` through supplies for its
   *  resource input `name`, where it supplies it. */
  private *supplied(
    name: string,
    module: string | undefined,
    trail: CallableTrail | undefined,
    held: T,
    viaInput: boolean,
    reported: string,
  ): Iterable<CallableRead<T, GraphNode>> {
    this.trailReads++;
    const entry = module === undefined ? undefined : trail?.get(module);
    if (!entry) return;
    if (!(entry instanceof UnionImport)) {
      const value = readSuppliedResources(entry as ResourceManifest)[name];
      if (value !== undefined) yield* this.resolveIn(value, entry as Record<string, any>, scopeReadAt(entry), trail, held, viaInput, reported);
      return;
    }
    const keys = ["resources", name];
    for (const view of this.viewsOf.get(entry.declaration) ?? []) {
      if (!this.pass.graph.homeOf(view, keys)) continue;
      const value = readSuppliedResources(view.manifests[0]!.manifest)[name];
      if (value === undefined) continue;
      const at = this.logic.and(held, this.world.at(this.pass.graph.heldAtOf(view, keys)));
      if (this.logic.isFalse(at)) continue;
      yield* this.resolveIn(value, entry.holder, scopeReadAt(entry.holder), trail, at, viaInput, reported);
    }
  }

  /** The definition node `id`'s kind names, its manifest as a run holds it. */
  private definitionOf(id: string): { manifest: ResourceManifest; definition: ResourceDefinition | undefined } {
    const manifest = this.pass.graph.manifestOf(id);
    return { manifest, definition: this.resolveDef(manifest.kind, manifest as unknown as ResourceDefinition) };
  }

  /** Node `id`'s object in `view`, and the module its kind resolves in. */
  private objectIn(view: HeldView, keys: Keys, module: string | undefined): Record<string, any> | undefined {
    let best: (typeof view.manifests)[number] | undefined;
    for (const each of view.manifests) {
      if (each.keys.length > keys.length || !each.keys.every((key, i) => key === keys[i])) continue;
      if (!best || each.keys.length > best.keys.length) best = each;
    }
    if (!best) return undefined;
    let node: unknown = best.manifest;
    for (const key of keys.slice(best.keys.length)) {
      if (node === null || typeof node !== "object") return undefined;
      node = (node as Record<string | number, unknown>)[key];
    }
    if (!isPlainContainer(node) || Array.isArray(node)) return undefined;
    const object = node as Record<string, any>;
    const own = (object.metadata as { module?: unknown } | undefined)?.module;
    return own !== undefined || module === undefined ? object : { ...object, metadata: { ...object.metadata, module } };
  }

  /** Where node `id` is written: each declaration a reading of it is read
   *  off, and its keys there — a choice of whole documents declares one name
   *  under each of its branches. */
  private writtenOf(id: string): { declaration: ConditionedDeclaration; keys: Keys }[] {
    const out: { declaration: ConditionedDeclaration; keys: Keys }[] = [];
    for (const reading of this.readings.get(id) ?? []) {
      if (!out.some((each) => each.declaration === reading.declaration)) out.push({ declaration: reading.declaration, keys: reading.keys });
    }
    return out;
  }

  /**
   * Every reference place of node `id` in each view of each declaration it is
   * written in, by its keys there: the value written there and its site.
   */
  private referencesOf(id: string): Map<string, WrittenRef[]> {
    const known = this.refsOf.get(id);
    if (known) return known;
    const out = new Map<string, WrittenRef[]>();
    this.refsOf.set(id, out);
    const module = moduleOf(this.pass.graph.manifestOf(id));
    for (const { declaration, keys: at } of this.writtenOf(id)) {
      for (const view of this.viewsOf.get(declaration) ?? []) {
        const object = this.objectIn(view, at, module);
        if (!object) continue;
        for (const site of this.sitesOf(object as ResourceManifest)) {
          if (site.refs.length === 0) continue;
          const visit = (value: unknown, keys: Keys): void => {
            if (Array.isArray(value)) {
              value.forEach((item, i) => visit(item, [...keys, i]));
              return;
            }
            if (!(isPlainContainer(value) && isInlineDeclaration(value)) && !readProjectionRef(value)) return;
            const place = JSON.stringify(keys);
            const list = out.get(place) ?? [];
            list.push({ view, value, site: [...at, ...site.keys] });
            out.set(place, list);
          };
          visit(site.data, [...at, ...site.keys]);
        }
      }
    }
    return out;
  }

  /** The reference place `edge` stands at: the value written there, by the
   *  view holding it, and its site. */
  private writtenAt(edge: HeldGraphEdge, id: string): WrittenRef | undefined {
    const places = this.referencesOf(id).get(JSON.stringify(edge.keys));
    if (!places) return undefined;
    const home = places.filter((place) => place.view.declaration === edge.declaration && this.pass.graph.homeOf(place.view, edge.keys));
    return (
      home.find((place) => {
        const ref = readProjectionRef(place.value);
        return ref ? ref.name === edge.edge.toName || `${ref.alias}.${ref.name}` === edge.edge.toName : true;
      }) ?? home[0]
    );
  }

  /** Node `id`'s edges at its own reference sites, in the order a run adds them. */
  private referenceEdges(id: string): HeldGraphEdge[] {
    return this.pass.graph
      .edgesOf(id)
      .filter((edge) => edge.from === id && !edge.edge.moduleCall && !edge.edge.coReferrer && !edge.edge.nested);
  }

  /** What `edge`, written in node `id`, reads. */
  private *edgeReads(edge: HeldGraphEdge, id: string, place: WrittenRef, trail: CallableTrail | undefined): Iterable<CallableRead<T, GraphNode>> {
    const { logic } = this;
    const held = this.world.at(edge);
    if (logic.isFalse(held)) return;
    const request = edge.target;
    if (request.form === "extracted" || request.form === "entry") {
      yield { held, name: { extracted: request.id }, node: this.node(request.id, trail), viaInput: false };
      return;
    }
    const ref = readProjectionRef(place.value);
    if (!ref) return;
    const holder = this.pass.graph.manifestOf(id) as Record<string, any>;
    const module = moduleOf(holder);
    const local = !ref.alias || ref.alias === "Self";
    const within = this.pass.graph.node(id)?.site;
    let rest = held;
    // A scope run's lookup reaches its own members first.
    if (within && !ref.alias) {
      let scoped = logic.FALSE;
      for (const { outcome, held: at } of this.world.scoped(ref.name, module, within)) {
        if (outcome.status === "unresolved" || !outcome.address.scope) continue;
        scoped = logic.or(scoped, at);
        const here = logic.and(rest, at);
        if (!logic.isFalse(here)) yield { held: here, name: ref.name, node: this.node(memberIdOf(outcome), trail), viaInput: false };
      }
      rest = logic.and(rest, logic.not(scoped));
    }
    if (local) {
      const need = logic.and(rest, this.needHeld(module, ref.name));
      if (!logic.isFalse(need)) yield { held: need, name: ref.name, ends: { kind: "need" }, viaInput: false };
    }
    yield* this.resolveIn(place.value, holder, within, trail, rest, local && this.isInput(module, ref.name));
  }

  /** Where node `id` is present: any of its readings. */
  private presence(id: string): T {
    let held = this.logic.FALSE;
    for (const reading of this.readings.get(id) ?? []) held = this.logic.or(held, this.world.at(reading));
    return held;
  }

  /** Node `id`'s steps: its own refusals in order, each read once per chain
   *  of its options and per class of the varying named shapes its kind
   *  reaches, then its edges at its reference sites. */
  private *nodeSteps(node: GraphNode): Iterable<CallableStep<T, GraphNode>> {
    const { logic } = this;
    const { id, trail } = node;
    const { manifest, definition } = this.definitionOf(id);
    if (needTypeOf(definition)) {
      yield { own: { kind: "need" }, held: this.presence(id) };
      return;
    }
    if (!definition) return;
    // Each refusal once per place, where some class of the shapes it was read
    // through holds and the place does.
    const own = new Map<string, { reason: DataReason<CallablePlace>; held: T; order: number[] }>();
    this.writtenOf(id).forEach(({ declaration, keys: at }, written) => {
      const view = this.forwardView(declaration, at);
      for (const each of this.viewsOf.get(declaration) ?? []) {
        const object = this.objectIn(each, at, moduleOf(manifest));
        if (!object) continue;
        for (const part of this.world.split((holds) => this.ownReasonsIn(object, definition, view && ((path) => this.evaluatedIn(view, each, parseKeys(path))), holds))) {
          for (const reason of part.value) {
            const keys = [...at, ...parseKeys(reason.at)];
            if (!this.pass.graph.homeOf(each, keys)) continue;
            const held = logic.and(part.held, this.world.at(this.pass.graph.heldAtOf(each, keys)));
            if (logic.isFalse(held)) continue;
            const identity = JSON.stringify([written, reason.kind, keys, reason.kind === "expression" ? reason.tag : null]);
            const known = own.get(identity);
            if (known) {
              known.held = logic.or(known.held, held);
              continue;
            }
            const place: CallablePlace = { node: id, declaration, base: at, keys };
            own.set(identity, {
              reason: reason.kind === "scope" ? { kind: "scope", at: place } : { kind: "expression", at: place, tag: reason.tag },
              held,
              order: [reason.kind === "scope" ? 0 : 1, ...this.pass.graph.orderOf(each, keys)],
            });
          }
        }
      }
    });
    const ordered = [...own.values()];
    ordered.sort((a, b) => compareOrder(a.order, b.order));
    for (const { reason, held } of ordered) yield { own: reason, held };
    for (const edge of this.referenceEdges(id)) {
      const place = this.writtenAt(edge, id);
      if (!place) continue;
      yield { site: { node: id, declaration: edge.declaration, base: this.baseIn(id, edge.declaration), keys: place.site }, reads: this.edgeReads(edge, id, place, trail) };
    }
  }

  /**
   * What `object`, a node of `definition`'s kind, holds of its own that is not
   * data, where `holds` decides each varying named shape its kind reaches: its
   * eval sites, reference sites and scope sites read through that class.
   */
  private ownReasonsIn(
    object: Record<string, any>,
    definition: ResourceDefinition,
    evaluatedBefore: ((path: string) => boolean) | undefined,
    holds: (condition: Condition) => boolean,
  ): OwnReason[] {
    const { defs, varying } = this.pass;
    const read = (): OwnReason[] => {
      const evalSites = governedCelEvalSites(definition, defs, this.shapesAt(holds));
      const isData = (path: string) =>
        evaluatedBefore?.(path) === true || evaluatedAsData(evalSites, path);
      return [...ownRefusals(object, this.sitesOf(object as ResourceManifest), isData)].filter(
        (reason): reason is OwnReason => reason.kind === "expression" || reason.kind === "scope",
      );
    };
    return varying ? defs.withDecidedReach(varying, (condition) => holds(condition), read, holds) : read();
  }

  /** Whether the value `view`, read as `held`, holds at `keys` was evaluated
   *  before it was forwarded. */
  private evaluatedIn(view: ConditionedView, held: HeldView, keys: Keys): boolean {
    const { graph, union, evaluatedBefore } = this.pass;
    return evaluatedBefore?.(view, viewPlaceWhere(view, keys, graph.heldAtOf(held, keys).condition, union.space)) === true;
  }

  /** The named shapes as `holds` decides each varying one. */
  private shapesAt(holds: (condition: Condition) => boolean): NamedShapeLookup {
    const { defs, varying } = this.pass;
    if (!varying) return defs.shapeLookup;
    return (id) => {
      const classes = varying.classesOf(id);
      return classes ? classes.find((each) => holds(each.condition))?.schema : defs.shapeLookup(id);
    };
  }

  /** The forward view a node's place in `declaration` at `keys` is, when it is one. */
  private forwardView(declaration: ConditionedDeclaration, keys: Keys): ConditionedView | undefined {
    return keys.length === 0 && this.forwardViews.has(declaration) ? (declaration as ConditionedView) : undefined;
  }

  /** Every refusal the pass makes in this world. */
  entries(): Entry<T>[] {
    const out: Entry<T>[] = [];
    out.push(...this.instanceEntries());
    out.push(...this.bodyEntries());
    out.push(...this.forwardEntries());
    out.push(...this.importEntries());
    return out;
  }

  /** The entry's own callables, at each data site. */
  private instanceEntries(): Entry<T>[] {
    const { graph, rootModules } = this.pass;
    const out: Entry<T>[] = [];
    const seen = new Set<string>();
    for (const held of graph.nodes) {
      if (held.node.type !== "resource" || seen.has(held.id)) continue;
      seen.add(held.id);
      const id = held.id;
      const { manifest, definition } = this.definitionOf(id);
      const module = moduleOf(manifest);
      if (module !== undefined && !rootModules.has(module)) continue;
      if (!isInstanceDocument(manifest) || isInjectedDeclaration(manifest)) continue;
      if (isForwardedDeclaration(manifest)) continue;
      if (!isNativeCallableKind(definition, this.resolveDef)) continue;
      // Each data site, its edges in the order a run reads them.
      const sites = new Map<string, { declaration: ConditionedDeclaration; base: Keys; keys: Keys; reads: CallableRead<T, GraphNode>[] }>();
      const declarations = new Map<ConditionedDeclaration, number>();
      for (const edge of this.referenceEdges(id)) {
        if (edge.edge.use.length === 0 || !edge.edge.use.every((use) => use === "dependency")) continue;
        const place = this.writtenAt(edge, id);
        if (!place) continue;
        // A body entry's sibling, as one consumer instantiates it, is judged
        // where that consumer wrote what it holds.
        const base = this.baseIn(id, edge.declaration);
        const named = readProjectionRef(place.value)?.name;
        if (named !== undefined && this.viewNames.has(named) && this.forwardView(edge.declaration, base)?.body?.siblings.includes(pathText(place.site))) continue;
        if (!declarations.has(edge.declaration)) declarations.set(edge.declaration, declarations.size);
        const at = JSON.stringify([declarations.get(edge.declaration), place.site]);
        let site = sites.get(at);
        if (!site) sites.set(at, (site = { declaration: edge.declaration, base, keys: place.site, reads: [] }));
        site.reads.push(...this.edgeReads(edge, id, place, undefined));
      }
      for (const site of sites.values()) {
        for (const finding of this.reader.judge.reads(site.reads, [id])) {
          out.push({
            held: finding.held,
            render: (read) => {
              const identity = graph.identityBy(id, read);
              const path = this.pathIn(site.declaration, site.base, site.keys, read);
              const label = callableLabel({ ...identity.manifest, kind: identity.kind, metadata: { ...identity.manifest.metadata, name: identity.name } } as ResourceManifest);
              const found = callableDataDiagnostic(callableReferenceNotDataMessage(label, path, this.notData(finding, read)), {
                resource: { kind: identity.kind, name: identity.name },
                filePath: (identity.manifest.metadata as { source?: string } | undefined)?.source,
                path,
              });
              return [held.keys.length > 0 ? aboutDeclaration(found, id) : found];
            },
          });
        }
      }
    }
    return out;
  }

  /** A native function written in a template body, at the definition. */
  private bodyEntries(): Entry<T>[] {
    const definitions = this.pass.union.declarations
      .map((d) => d.manifest)
      .filter((m) => m.kind === "Telo.Definition" && !this.pass.liftedBodies?.has(m));
    return this.reader.bodyFindings(definitions).map((found) => ({
      held: found.finding.held,
      render: (read) => [this.bodyDiagnostic(found, read)],
    }));
  }

  /** What `definition`, a lifted definition as one reading decides its body,
   *  holds in its body, each where it holds and in the raw form `read` words. */
  bodyFindingsIn(definition: ResourceManifest): { held: T; render(read: ChoiceDecider): AnalysisDiagnostic }[] {
    return this.reader.bodyFindings([definition]).map((found) => ({ held: found.finding.held, render: (read) => this.bodyDiagnostic(found, read) }));
  }

  private bodyDiagnostic(
    found: ReturnType<CallableDataReader<T, GraphNode>["bodyFindings"]>[number],
    read: ChoiceDecider,
  ): AnalysisDiagnostic {
    const { definition, holder, at, site, finding } = found;
    return callableDataDiagnostic(`${callableLabel(definition)}: ${callableReferenceNotDataMessage(holder, site.path, this.notData(finding, read))}`, {
      resource: { kind: definition.kind, name: nameOf(definition) },
      filePath: (definition.metadata as { source?: string } | undefined)?.source,
      path: joinConcretePath(at, site.path),
    });
  }

  /** What a consumer forwards into a sibling a body's native function holds,
   *  on the sibling's view. */
  private forwardEntries(): Entry<T>[] {
    const { union } = this.pass;
    const { logic } = this;
    const out: Entry<T>[] = [];
    const holders = new Map<ResourceManifest, ConditionedView[]>();
    for (const view of union.views) {
      const list = holders.get(view.upstream.manifest) ?? [];
      list.push(view);
      holders.set(view.upstream.manifest, list);
    }
    const reported = new Map<string, T>();
    for (const [holder, views] of holders) {
      const definition = this.resolveDef(holder.kind, holder as unknown as ResourceDefinition);
      const runner = definition ? templateRunnerOf(definition, this.resolveDef) : undefined;
      const body = runner ? this.reader.bodyOf(runner as unknown as ResourceManifest) : undefined;
      if (!body) continue;
      for (const fn of body.entries) {
        for (const site of this.reader.dataSites(fn.view)) {
          for (const { entry, via } of this.reader.siblingsHeld(site.data, body)) {
            if (entry === fn || entry.name === undefined) continue;
            for (const view of views) {
              if (view.entryName !== entry.name) continue;
              const id = nodeIdFor(view.manifest);
              for (const found of this.reader.judge.verdict(this.node(id, undefined))) {
                const identity = `${id}\0${JSON.stringify(found.at === undefined || typeof found.at === "string" ? (found.at ?? null) : found.at.keys)}\0${fn.prefix}`;
                const before = reported.get(identity) ?? logic.FALSE;
                const held = logic.and(found.held, logic.not(before));
                reported.set(identity, logic.or(before, found.held));
                if (logic.isFalse(held)) continue;
                out.push({
                  held,
                  render: (read) => {
                    const notData = this.notData(found, read);
                    return [
                      callableDataDiagnostic(callableReferenceNotDataMessage(fn.label, site.path, { chain: [...via, ...notData.chain], reason: notData.reason }), {
                        resource: { kind: view.manifest.kind, name: nameOf(view.manifest) },
                        filePath: (view.manifest.metadata as { source?: string } | undefined)?.source,
                        path: found.at === undefined ? "" : this.placeText(found.at, read),
                      }),
                    ];
                  },
                });
              }
            }
          }
        }
      }
    }
    return out;
  }

  /** A library's callables reaching one of its resource inputs, at each import
   *  of the entry's own modules supplying it. */
  private importEntries(): Entry<T>[] {
    const out: Entry<T>[] = [];
    for (const declaration of this.pass.union.declarations) {
      if (declaration.manifest.kind !== "Telo.Import") continue;
      let entry = this.unionImports.get(declaration);
      if (!entry) this.unionImports.set(declaration, (entry = new UnionImport(declaration)));
      out.push(...this.suppliedEntries(entry));
    }
    return out;
  }

  /** A library's callables reaching one of its resource inputs, judged with
   *  what `entry` supplies. */
  private suppliedEntries(entry: UnionImport): Entry<T>[] {
    const { rootModules, moduleDocuments } = this.pass;
    const owner = moduleOf(entry.holder);
    if (owner !== undefined && !rootModules.has(owner)) return [];
    const meta = entry.holder.metadata as { name?: unknown; resolvedModule?: unknown; source?: string };
    const target = meta.resolvedModule;
    if (typeof target !== "string" || typeof meta.name !== "string") return [];
    const views = this.viewsOf.get(entry.declaration) ?? [];
    if (!views.some((view) => Object.keys(readSuppliedResources(view.manifests[0]!.manifest)).length > 0)) return [];
    const library = moduleDocuments.find((documents) => documents.module === target);
    if (!library) return [];
    const anchor = { alias: meta.name, filePath: meta.source, path: `imports.${meta.name}` };
    return this.reader.inputFindings(library, new Map([[target, entry]])).map(({ manifest, site, finding }) => ({
      held: finding.held,
      render: (read) => [
        importAnchoredDiagnostic(
          CALLABLE_DATA_CODE,
          target,
          anchor,
          callableReferenceNotDataMessage(callableLabel(manifest), site.path, this.notData(finding, read)),
          // What the consumer supplies decides it.
          null,
        ),
      ],
    }));
  }

  private notData(finding: CallableFinding<T>, read: ChoiceDecider) {
    return notDataOf(
      finding,
      (name) => this.nameText(name, read),
      (place) => this.placeText(place, read),
    );
  }

  private nameText(name: CallableName, read: ChoiceDecider): string {
    return typeof name === "string" ? name : this.pass.graph.identityBy(name.extracted, read).name;
  }

  private placeText(place: CallablePlace, read: ChoiceDecider): string {
    return typeof place === "string" ? place : this.pathIn(place.declaration as ConditionedDeclaration, place.base, place.keys, read);
  }

  /** The projected path of the place at `keys` of `declaration`, relative to
   *  the node standing at `base` there, where `read` decides the choices. */
  private pathIn(declaration: ConditionedDeclaration, base: Keys, keys: Keys, read: ChoiceDecider): string {
    const { union } = this.pass;
    const at = placeByUnionKeysBy(union, declaration, keys, read).at;
    const own = base.length === 0 ? [] : placeByUnionKeysBy(union, declaration, base, read).at;
    return pathText(at.slice(own.length));
  }

  /** Where node `id` stands in `declaration`. */
  private baseIn(id: string, declaration: ConditionedDeclaration): Keys {
    return this.writtenOf(id).find((each) => each.declaration === declaration)?.keys ?? [];
  }
}

/** The node of the scope member `outcome` names. */
function memberIdOf(outcome: ResolutionOutcome): string {
  const { to } = reachedBy({ outcome, condition: TRUE });
  if (to === undefined) throw new Error("internal: a scope member's outcome names no node.");
  return to;
}

function sameInstance(manifest: ResourceManifest, importPath: readonly string[]): boolean {
  const path = importPathOf(manifest);
  return path !== undefined && path.length === importPath.length && path.every((segment, i) => segment === importPath[i]);
}

function compareOrder(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1;
    const y = b[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}
