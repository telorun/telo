/**
 * **`CALLABLE_REFERENCE_NOT_DATA`** — what a native function's data site may
 * hold, the static half of the kernel's delivery at creation.
 *
 * At `create()` a native callable's data site (`callable-data-slot.ts`) is
 * handed the referent's configuration as its controller received it, every
 * reference inside replaced the same way. That configuration is data only when
 * nothing in it is still to be produced: an expression evaluated after creation
 * (a runtime-eval field, a CEL region, a step or function body), a scope whose
 * resources its controller creates later, a need — supplied from outside the
 * manifest when the application loads — or a reference cycle, which would make
 * the configuration contain itself. Each is refused at the callable's slot. An
 * accessor or a delegated field is data: what it holds is a binding.
 *
 * Entry-module-scoped and anchored at the callable instance's slot — inside the
 * resource declaring its scope for a `with:` member, whose references resolve
 * among its scope's members first, as the kernel resolves them — the
 * `X_TELO_REF_UNRESOLVED` posture: a dependency's callable is that dependency's
 * own `telo check`, and the kernel refuses it at boot. Referents resolve through
 * the projection scope — the flat set, then a library's own documents, then a
 * resource input continued to what the import supplies. A library's resource
 * input is a stand-in its own pass cannot judge, so it is skipped there and
 * judged at each `imports:` entry of the entry's modules that supplies it,
 * against the declaration supplied.
 *
 * A native function written as an entry of a template body is judged at the
 * `Telo.Definition` declaring the body, against what the template's child
 * context gives it (`template-body-lookup.ts`): a sibling entry and an export
 * through the defining module's imports are judged as referents; a resource of
 * the defining module is refused, since the body does not reach it; an
 * expression the template evaluates before the entry is created is data. What
 * a consumer forwards with a bare `self.<path>` is the consumer's: judged in
 * the consumer's pass, on the forward views (`template-forward.ts`), where it
 * lands at the function itself or in a sibling the function holds.
 *
 * The walk is `callable-data-walk.ts`'s, in any connectives: this file reads a
 * declaration as written — of the analysed set, of a library's own documents or
 * of a template body — and is the plain driver over one set of declarations;
 * `callable-data-findings.ts` reads every configuration at once through the
 * same reader. Linear: a declaration is judged once per pass.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import { joinConcretePath } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import {
  callableReferenceNotDataMessage,
  isDataSite,
  isNativeCallableKind,
  type NotData,
  type NotDataReason,
} from "./callable-data-slot.js";
import { DataJudge, type DataFinding, type DataRead, type DataReason, type DataStep } from "./callable-data-walk.js";
import { BOOLEAN_LOGIC, type LoopLogic } from "./dependency-graph.js";
import { celEvalModeAt, governedCelEvalSites, type CelEvalSites, type KindMeanings, type NamedShapeLookup } from "./eval-paths.js";
import type { DefResolver } from "./extends-resolution.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { isKindDocument } from "./kind-declaration.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import type { ModuleDocuments } from "./module-documents.js";
import { isModuleKind } from "./module-kinds.js";
import { injectedNeedOf, needTypeOf, readNeeds } from "./need-type.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import type { ReachSite } from "./reach-sites.js";
import { isInlineDeclaration } from "./resolved-reference.js";
import { computedValue } from "./ref-slot-computed.js";
import { isInjectedDeclaration, readSuppliedResources } from "./resource-input.js";
import { declaredScopes, isScopeMember, type DeclaredScope } from "./scope-declarations.js";
import { templateBodyEntries } from "./template-body.js";
import {
  expandedAtTemplateInit,
  templateBodyReference,
  type TemplateBodyScope,
} from "./template-body-lookup.js";
import type { TemplateForwardViews } from "./template-forward.js";
import { readProjectionRef, type ProjectionScope, type ProjectionTrail } from "./schema-projection.js";
import { isJudgedDeclaration } from "./judged-declaration.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { scopeAddress, type ScopeAddress, type ScopeSite } from "./scope-address.js";
import { ScopedNameResolver } from "./scoped-name-resolver.js";
import { declaringScopeOf, isScopeMemberDeclaration } from "./scope-members.js";
import { kindScopeOf, printWrittenKind, printedKindOf } from "./kind-spelling.js";
import { isGeneratedDeclaration } from "./generated-name.js";

const SOURCE = "telo-analyzer";
export const CALLABLE_DATA_CODE = "CALLABLE_REFERENCE_NOT_DATA";

type Keys = readonly (string | number)[];

/** How a refusal names a declaration it followed a reference to: as written,
 *  or an inline declaration a configuration's extraction names. */
export type CallableName = string | { readonly extracted: string };

/** A place in a declaration: a path as written, or the union keys of a place
 *  of a node of the call graph over every configuration — in the declaration
 *  of the union it is read in, where the node stands at `base`. */
export type CallablePlace =
  | string
  | { readonly node: string; readonly declaration: unknown; readonly base: Keys; readonly keys: Keys };

/** The import each library was entered through, by the library's module — of
 *  the analysed set, a library's own documents, or a reader's own entry. */
export type CallableTrail = ReadonlyMap<string, unknown>;

/** A declaration read as written. */
export interface WrittenNode {
  readonly manifest: ResourceManifest;
  readonly trail?: CallableTrail;
}

/** A declaration the walk judges: written, or one its resolver reads itself. */
export type CallableNode<U> = { readonly written: WrittenNode } | { readonly other: U };

export type CallableRead<T, U> = DataRead<CallableNode<U>, T, CallableName>;
export type CallableStep<T, U> = DataStep<CallableNode<U>, T, CallableName, CallablePlace>;
export type CallableFinding<T> = DataFinding<T, CallableName, CallablePlace>;

/** What a reader asks of the world it reads in. */
export interface CallableResolver<T, U> {
  readonly logic: LoopLogic<T>;
  /** Where `name`, written in `module`, names one of its needs. */
  need(module: string | undefined, name: string): T;
  /** Whether `name`, written in `module`, names a resource input. */
  isInput(module: string | undefined, name: string): boolean;
  /** Where `module` declares a resource `name`, which a template body of it
   *  does not reach. */
  moduleDeclares(module: string | undefined, name: string): T;
  /** What the reference `value` written in `holder` names past its scopes and
   *  its body, each read where it holds. */
  resolve(value: unknown, holder: Record<string, any>, trail: CallableTrail | undefined, viaInput: boolean): Iterable<CallableRead<T, U>>;
  /** The steps, identity and memo key of a declaration the resolver reads. */
  steps(node: U): Iterable<CallableStep<T, U>>;
  identity(node: U): unknown;
  memoKey(node: U): unknown;
  /** Where the resolver counts every read of what the import a walk entered a
   *  library through supplies: a declaration's key across every such import. */
  readonly sharing?: { key(node: U): unknown; trailReads(): number };
}

/** One entry of a template body, as the template creates it: in the defining
 *  module. */
interface BodyEntry {
  readonly view: ResourceManifest;
  readonly prefix: string;
  /** Its literal name; undefined for one named by an expression. */
  readonly name: string | undefined;
  /** How a message names it — never an extraction's generated name. */
  readonly display: string;
  readonly label: string;
}

/** Where a declaration sits in a template body: its body, the entry holding
 *  it, and its path inside that entry — empty for the entry itself, the path to
 *  it for a member of a scope the entry declares. */
interface Placement {
  readonly body: Body;
  readonly entry: BodyEntry;
  readonly within: string;
}

/** A template body: its entries and the lookup they resolve references through. */
interface Body {
  readonly entries: readonly BodyEntry[];
  readonly byName: ReadonlyMap<string, BodyEntry>;
  readonly scope: TemplateBodyScope;
}

export const moduleOf = (manifest: unknown): string | undefined => {
  const meta = (manifest as { metadata?: { module?: unknown; declaringModule?: unknown } } | undefined)
    ?.metadata;
  const module = meta?.declaringModule ?? meta?.module;
  return typeof module === "string" ? module : undefined;
};

export const nameOf = (manifest: unknown): string =>
  String((manifest as { metadata?: { name?: unknown } } | undefined)?.metadata?.name ?? "<inline>");

const key = (module: string | undefined, name: string): string => scopeAddress(module, name).key;

export function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isInstanceDocument(manifest: ResourceManifest): boolean {
  return (
    typeof manifest.kind === "string" &&
    !isModuleKind(manifest.kind) &&
    manifest.kind !== "Telo.Import" &&
    !isKindDocument(manifest)
  );
}

/** Every need a module declares, by the name a reference in that module
 *  writes: the analysed set's injected needs, then each library's own. */
export function declaredNeeds(
  manifests: readonly ResourceManifest[],
  moduleDocuments: readonly ModuleDocuments[],
): { readonly analysed: readonly ResourceManifest[]; readonly libraries: ReadonlySet<string> } {
  const analysed = manifests.filter((m) => isInjectedDeclaration(m) && !!injectedNeedOf(m));
  const libraries = new Set<string>();
  for (const library of moduleDocuments) {
    for (const manifest of library.manifests) {
      if (!isModuleKind(manifest.kind)) continue;
      for (const need of readNeeds(manifest)) libraries.add(key(library.module, need.name));
    }
  }
  return { analysed, libraries };
}

/** The key a need or an input is filed under. */
export const callableNameKey = key;

/** The refusal `finding` is, its names and places as `text` gives them. */
export function notDataOf<T>(
  finding: CallableFinding<T>,
  name: (name: CallableName) => string,
  place: (place: CallablePlace) => string,
): NotData {
  return { chain: finding.chain.map(name), reason: notDataReason(finding.reason, place) };
}

function notDataReason(reason: DataReason<CallablePlace>, place: (place: CallablePlace) => string): NotDataReason {
  switch (reason.kind) {
    case "expression":
      return { kind: "expression", path: place(reason.at), tag: reason.tag };
    case "scope":
      return { kind: "scope", path: place(reason.at) };
    default:
      return reason;
  }
}

/** What a reader reads declarations with. */
export interface CallableReaderInput {
  readonly rootModules: ReadonlySet<string>;
  /** A kind resolved in the module that declared the document it is read off. */
  readonly resolveDef: DefResolver;
  readonly shapes: NamedShapeLookup;
  readonly kinds: KindMeanings;
  /** The concrete reference and scope sites of a declaration, its kind resolved
   *  in its own module. */
  readonly sitesOf: (manifest: ResourceManifest) => readonly ReachSite[];
  /** The scope members a reference written in one reads first. */
  readonly scopeMembers: readonly ResourceManifest[];
  /** True when the value a forward view holds at `path` was evaluated before
   *  it was forwarded. */
  readonly evaluatedBefore?: (manifest: ResourceManifest, path: string) => boolean;
}

/** One refusal at a data site of a native function, before it is worded. */
export interface DataSiteFinding<T> {
  readonly site: ReachSite;
  readonly finding: CallableFinding<T>;
}

/**
 * The reader of declarations as written: their steps, what their references
 * name, the template bodies their native functions are judged in, and a
 * library's functions reaching its resource inputs.
 */
export class CallableDataReader<T, U> {
  readonly judge: DataJudge<CallableNode<U>, T, CallableName, CallablePlace>;
  private readonly bodies = new WeakMap<object, Body | null>();
  private readonly placements = new WeakMap<object, Placement>();
  private readonly entrySites = new WeakMap<BodyEntry, CelEvalSites | null>();
  private readonly scopeNames: ScopedNameResolver<ResourceManifest>;
  private readonly memberScope = new WeakMap<object, ScopeSite>();
  private readonly memberAddress = new WeakMap<object, ScopeAddress>();

  constructor(
    private readonly input: CallableReaderInput,
    private readonly resolver: CallableResolver<T, U>,
  ) {
    this.scopeNames = new ScopedNameResolver<ResourceManifest>(input.scopeMembers.filter(isScopeMemberDeclaration), {
      nameOf,
      moduleOf,
      scopeOf: declaringScopeOf,
    });
    this.judge = new DataJudge({
      logic: resolver.logic,
      identity: (node) => ("written" in node ? node.written.manifest : resolver.identity(node.other)),
      memoKey: (node) => ("written" in node ? this.writtenKey(node.written) : resolver.memoKey(node.other)),
      steps: (node) => ("written" in node ? this.writtenSteps(node.written) : resolver.steps(node.other)),
      ...(resolver.sharing
        ? {
            sharing: {
              key: (node: CallableNode<U>) => ("written" in node ? node.written.manifest : resolver.sharing!.key(node.other)),
              trailReads: resolver.sharing.trailReads,
            },
          }
        : {}),
    });
  }

  written(manifest: ResourceManifest, trail?: CallableTrail): CallableNode<U> {
    return { written: { manifest, ...(trail && trail.size > 0 ? { trail } : {}) } };
  }

  /** A written declaration's verdict is kept per declaration and trail. */
  private writtenKey(node: WrittenNode): unknown {
    return callableMemoKey(node.manifest, node.trail);
  }

  /** Every data site of a native callable instance. */
  dataSites(manifest: ResourceManifest): ReachSite[] {
    const definition = this.input.resolveDef(manifest.kind, manifest as unknown as ResourceDefinition);
    if (!isNativeCallableKind(definition, this.input.resolveDef)) return [];
    return this.input.sitesOf(manifest).filter((site) => isDataSite(site, manifest));
  }

  /** What each data site of `manifest` holds that is not data, read from it. */
  dataSiteFindings(manifest: ResourceManifest, trail?: CallableTrail): DataSiteFinding<T>[] {
    const out: DataSiteFinding<T>[] = [];
    for (const site of this.dataSites(manifest)) {
      for (const finding of this.judge.reads(this.valueReads(site.data, manifest, trail), [manifest])) {
        out.push({ site, finding });
      }
    }
    return out;
  }

  /** The steps of a declaration as written, in order. */
  private *writtenSteps(node: WrittenNode): Iterable<CallableStep<T, U>> {
    const { manifest, trail } = node;
    const { logic } = this.resolver;
    const definition = this.input.resolveDef(manifest.kind, manifest as unknown as ResourceDefinition);
    if (needTypeOf(definition)) {
      yield { own: { kind: "need" }, held: logic.TRUE };
      return;
    }
    // A kind that resolves to nothing is reported where it is written.
    if (!definition) return;
    const sites = this.input.sitesOf(manifest);
    for (const reason of ownRefusals(manifest, sites, this.expressionJudge(manifest, definition))) {
      yield { own: reason, held: logic.TRUE };
      return;
    }
    for (const site of sites) {
      if (site.refs.length === 0) continue;
      yield { site: site.path, reads: this.valueReads(site.data, manifest as Record<string, any>, trail) };
    }
  }

  /** Whether an expression a written declaration holds is created as data. */
  private expressionJudge(manifest: ResourceManifest, definition: ResourceDefinition): ExpressionJudge {
    // A declaration in a template body is created after the template's
    // `init()` has evaluated every expression its entry's kind does not defer;
    // one deferred there reaches the declaration's own creation compiled.
    const placement = this.placements.get(manifest);
    const evalSites = governedCelEvalSites(definition, this.input.kinds, this.input.shapes);
    return (path, computed) => {
      if (this.input.evaluatedBefore?.(manifest, path)) return true;
      const createdAsData = evaluatedAsData(evalSites, path);
      return placement ? this.expandedBeforeCreation(placement, path, computed) || createdAsData : createdAsData;
    };
  }

  /** True when the template's `init()` evaluates an expression a body
   *  declaration holds at `path`: its entry's kind does not defer the path, or
   *  the expression reads only `self`. */
  private expandedBeforeCreation(placement: Placement, path: string, computed: { tag: string; source: string }): boolean {
    const inEntry = joinConcretePath(placement.within, path);
    const sites = this.sitesOfEntry(placement.entry);
    const mode = sites ? celEvalModeAt(sites, inEntry) : null;
    return (mode !== "runtime" && mode !== "accessor" && mode !== "delegated") || expandedAtTemplateInit(computed);
  }

  private sitesOfEntry(entry: BodyEntry): CelEvalSites | undefined {
    if (!this.entrySites.has(entry)) {
      const definition = this.input.resolveDef(entry.view.kind, entry.view as unknown as ResourceDefinition);
      this.entrySites.set(entry, definition ? governedCelEvalSites(definition, this.input.kinds, this.input.shapes) ?? null : null);
    }
    return this.entrySites.get(entry) ?? undefined;
  }

  /** What a value written at a reference site of `holder` reads, in order. */
  *valueReads(value: unknown, holder: Record<string, any>, trail: CallableTrail | undefined): Iterable<CallableRead<T, U>> {
    const { logic } = this.resolver;
    if (Array.isArray(value)) {
      for (const item of value) yield* this.valueReads(item, holder, trail);
      return;
    }
    if (isPlainContainer(value) && isInlineDeclaration(value)) {
      const module = moduleOf(holder);
      const inline = {
        ...(value as Record<string, unknown>),
        metadata: { ...((value as { metadata?: object }).metadata ?? {}), ...(module ? { module } : {}) },
      } as unknown as ResourceManifest;
      yield { held: logic.TRUE, name: "<inline>", node: this.written(inline, trail), viaInput: false };
      return;
    }
    const ref = readProjectionRef(value);
    if (!ref) return;
    const module = moduleOf(holder);
    const local = !ref.alias || ref.alias === "Self";
    const placement = this.placements.get(holder);
    // A scope run's lookup reaches its own members first, then the lookup of
    // the context the scope opened in — in a template body, the body's.
    const site = this.memberScope.get(holder) ?? declaringScopeOf(holder);
    const scoped = site && (!ref.alias || (placement && local)) ? this.scopeNames.resolve(ref.name, module, site) : undefined;
    if (scoped) {
      yield { held: logic.TRUE, name: ref.name, node: this.written(scoped, trail), viaInput: false };
      return;
    }
    if (placement) {
      yield* this.bodyReads(value, ref, placement.body, holder, trail);
      return;
    }
    if (local) {
      const need = this.resolver.need(module, ref.name);
      if (!logic.isFalse(need)) yield { held: need, name: ref.name, ends: { kind: "need" }, viaInput: false };
    }
    yield* this.resolver.resolve(value, holder, trail, local && this.resolver.isInput(module, ref.name));
  }

  /** A reference a template body entry writes, resolved as the template's
   *  child context resolves it. */
  private *bodyReads(
    value: unknown,
    ref: { name: string; alias?: string },
    body: Body,
    holder: Record<string, any>,
    trail: CallableTrail | undefined,
  ): Iterable<CallableRead<T, U>> {
    const { logic } = this.resolver;
    const target = templateBodyReference(ref, { ...body.scope, moduleDeclares: () => true });
    switch (target.kind) {
      case "sibling": {
        const entry = body.byName.get(target.name)!;
        yield { held: logic.TRUE, name: entry.display, node: this.written(entry.view), viaInput: false };
        return;
      }
      case "import":
        yield* this.resolver.resolve(value, holder, trail, false);
        return;
      case "module": {
        const held = this.resolver.moduleDeclares(moduleOf(holder), target.name);
        if (!logic.isFalse(held)) yield { held, name: target.name, ends: { kind: "module" }, viaInput: false };
        return;
      }
      default:
        return;
    }
  }

  /** A template body's entries, built once per definition; each entry → its body. */
  bodyOf(definition: ResourceManifest): Body | undefined {
    const memo = this.bodies.get(definition);
    if (memo !== undefined) return memo ?? undefined;
    const module = moduleOf(definition);
    const raw = (definition as { resources?: unknown }).resources;
    const written = Array.isArray(raw) ? raw : [];
    const entries: BodyEntry[] = templateBodyEntries(definition).map(({ prefix, manifest, kind }) => {
      const meta = (manifest.metadata ?? {}) as { name?: unknown };
      const name = typeof meta.name === "string" ? meta.name : undefined;
      const generated = isGeneratedDeclaration(manifest);
      return {
        view: {
          ...manifest,
          metadata: { ...(manifest.metadata ?? {}), ...(module !== undefined ? { module } : {}) },
        } as ResourceManifest,
        prefix,
        name,
        display: generated || name === undefined ? "<inline>" : name,
        label: generated
          ? `the inline ${printWrittenKind(kind, kindScopeOf(definition))}`
          : `the ${printWrittenKind(kind, kindScopeOf(definition))} entry '${name ?? prefix}'`,
      };
    });
    if (entries.length === 0) {
      this.bodies.set(definition, null);
      return undefined;
    }
    const byName = new Map<string, BodyEntry>();
    for (const entry of entries) if (entry.name !== undefined) byName.set(entry.name, entry);
    const body: Body = {
      entries,
      byName,
      scope: {
        siblings: new Set(byName.keys()),
        dynamicSiblings: written.some((entry) => {
          const name = (entry as { metadata?: { name?: unknown } } | undefined)?.metadata?.name;
          return name !== undefined && typeof name !== "string";
        }),
        // A resource of the defining module is told by the resolver, where it holds.
        moduleDeclares: () => true,
      },
    };
    for (const entry of entries) this.placements.set(entry.view, { body, entry, within: "" });
    this.bodies.set(definition, body);
    return body;
  }

  /** Every sibling entry a value written in a body entry reaches through
   *  sibling references alone, with the names followed to it. */
  siblingsHeld(value: unknown, body: Body): { entry: BodyEntry; via: string[] }[] {
    const out: { entry: BodyEntry; via: string[] }[] = [];
    const seen = new Set<BodyEntry>();
    const visit = (node: unknown, via: readonly string[]): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item, via);
        return;
      }
      const ref = readProjectionRef(node);
      if (!ref) return;
      const target = templateBodyReference(ref, body.scope);
      if (target.kind !== "sibling") return;
      const entry = body.byName.get(target.name)!;
      if (seen.has(entry)) return;
      seen.add(entry);
      const path = [...via, entry.display];
      out.push({ entry, via: path });
      for (const site of this.input.sitesOf(entry.view)) {
        if (site.refs.length > 0) visit(site.data, path);
      }
    };
    visit(value, []);
    return out;
  }

  /**
   * A native function written as an entry of a template body of the entry's
   * modules, or as a member of a scope an entry declares, at any depth: each
   * refusal at one of its data sites, with how the message names its holder
   * and where in the definition it stands.
   */
  bodyFindings(definitions: readonly ResourceManifest[]): {
    readonly definition: ResourceManifest;
    readonly holder: string;
    readonly at: string;
    readonly site: ReachSite;
    readonly finding: CallableFinding<T>;
  }[] {
    const out: ReturnType<CallableDataReader<T, U>["bodyFindings"]> = [];
    for (const definition of definitions) {
      if (definition.kind !== "Telo.Definition") continue;
      const module = moduleOf(definition);
      if (module !== undefined && !this.input.rootModules.has(module)) continue;
      const body = this.bodyOf(definition);
      if (!body) continue;
      const judgeAt = (declaration: ResourceManifest, holder: string, at: string): void => {
        for (const { site, finding } of this.dataSiteFindings(declaration)) out.push({ definition, holder, at, site, finding });
      };
      // A member of a scope an entry declares, at any depth, anchored at the
      // member inside the entry.
      const visitBodyScopes = (entry: BodyEntry, declaration: ResourceManifest, address: ScopeAddress, within: string): void => {
        for (const declared of declaredScopes(this.input.sitesOf(declaration))) {
          const members = declared.declarations.map((member) =>
            isScopeMember(member)
              ? ({ ...member, metadata: { ...member.metadata, ...(module !== undefined ? { module } : {}) } } as ResourceManifest)
              : undefined,
          );
          this.declareScopes(address, declared, members);
          const at = (index: number) => `${within === "" ? "" : `${within}.`}${declared.path}[${index}]`;
          members.forEach((member, index) => {
            if (!member) return;
            this.placements.set(member, { body, entry, within: at(index) });
          });
          members.forEach((member, index) => {
            if (!member || isKindDocument(member)) return;
            judgeAt(member, `the ${printedKindOf(member)} '${nameOf(member)}' declared in ${entry.label}`, `${entry.prefix}.${at(index)}`);
            visitBodyScopes(entry, member, this.memberAddress.get(member)!, at(index));
          });
        }
      };
      for (const entry of body.entries) {
        judgeAt(entry.view, entry.label, entry.prefix);
        // An entry is addressed by its place in the body, which no resource
        // name can spell.
        visitBodyScopes(entry, entry.view, scopeAddress(module, `${nameOf(definition)}.${entry.prefix}`), "");
      }
    }
    return out;
  }

  /** Record what a declaration's scopes declare; each member with its own scope. */
  private declareScopes(holder: ScopeAddress, scope: DeclaredScope, members: readonly (ResourceManifest | undefined)[]): void {
    const site: ScopeSite = { holder, field: scope.path };
    const declared = members.filter((m): m is ResourceManifest => m !== undefined);
    this.scopeNames.declareScope(site, declared);
    for (const member of declared) {
      this.memberScope.set(member, site);
      this.memberAddress.set(member, scopeAddress(site, nameOf(member)));
    }
  }

  /**
   * A library's callables reaching one of its resource inputs, judged with
   * the import entering it: each refusal reached through an input, per data
   * site of each instance the library declares.
   */
  inputFindings(library: ModuleDocuments, trail: CallableTrail): { readonly manifest: ResourceManifest; readonly site: ReachSite; readonly finding: CallableFinding<T> }[] {
    const out: { manifest: ResourceManifest; site: ReachSite; finding: CallableFinding<T> }[] = [];
    for (const manifest of library.manifests) {
      if (!isInstanceDocument(manifest)) continue;
      for (const { site, finding } of this.dataSiteFindings(manifest, trail)) {
        if (finding.viaInput) out.push({ manifest, site, finding });
      }
    }
    return out;
  }
}

const objectIds = new WeakMap<object, number>();
let nextObjectId = 0;

/** A number telling `value` from every other object a key is built of. */
function objectId(value: object): number {
  let id = objectIds.get(value);
  if (id === undefined) objectIds.set(value, (id = nextObjectId++));
  return id;
}

/** The key a declaration's verdict is kept under: the declaration alone, or
 *  with the imports `trail` entered the libraries on the way through. */
export function callableMemoKey(declaration: object | string, trail: CallableTrail | undefined): unknown {
  if (!trail || trail.size === 0) return declaration;
  const ids: (string | number)[] = [typeof declaration === "string" ? declaration : objectId(declaration)];
  for (const [module, entry] of trail) ids.push(`${module}\0${objectId(entry as object)}`);
  return `\0${ids.join("\0\0")}`;
}

/** Whether an expression at `path`, of `computed`, is created as data. */
export type ExpressionJudge = (path: string, computed: { tag: string; source: string }) => boolean;

/** Whether the kind's eval mode at `path` creates its value as data. */
export function evaluatedAsData(evalSites: CelEvalSites | undefined, path: string): boolean {
  const mode = evalSites ? celEvalModeAt(evalSites, path) : null;
  return mode === "compile" || mode === "accessor" || mode === "delegated";
}

/**
 * What a declaration holds of its own that is not data, in the order the walk
 * meets it: a scope it declares, then each expression its kind leaves to after
 * creation, in written order — a reference site and an inline declaration
 * aside.
 */
export function* ownRefusals(
  manifest: Record<string, any>,
  sites: readonly ReachSite[],
  isData: ExpressionJudge,
): Iterable<DataReason<string>> {
  const referencePaths = new Set<string>();
  for (const site of sites) {
    if (site.scopes.length > 0 && site.data !== undefined) yield { kind: "scope", at: site.path };
    if (site.refs.length > 0) referencePaths.add(site.path);
  }
  yield* expressionRefusals(manifest, "", referencePaths, isData);
}

function* expressionRefusals(
  node: unknown,
  path: string,
  referencePaths: ReadonlySet<string>,
  isData: ExpressionJudge,
): Iterable<DataReason<string>> {
  if (referencePaths.has(path)) return;
  const computed = computedValue(node);
  if (computed) {
    if (!isData(path, computed)) yield { kind: "expression", at: path, tag: computed.tag };
    return;
  }
  if (!isPlainContainer(node)) return;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index++) yield* expressionRefusals(node[index], `${path}[${index}]`, referencePaths, isData);
    return;
  }
  if (path !== "" && isInlineDeclaration(node)) return;
  for (const [field, child] of Object.entries(node)) {
    if (path === "" && (field === "kind" || field === "metadata")) continue;
    yield* expressionRefusals(child, appendConcreteKey(path, field), referencePaths, isData);
  }
}

export interface CallableDataInput {
  /** The flattened set the analysis runs over. */
  readonly manifests: readonly ResourceManifest[];
  readonly rootModules: ReadonlySet<string>;
  /** A kind resolved in the module that declared the document it is read off. */
  readonly resolveDef: DefResolver;
  /** The named-shape lookup the eval-site walk takes. */
  readonly shapes: NamedShapeLookup;
  /** What each kind means along `extends`. */
  readonly kinds: KindMeanings;
  /** The concrete reference and scope sites of a declaration, its kind resolved
   *  in its own module. */
  readonly sitesOf: (manifest: ResourceManifest) => readonly ReachSite[];
  readonly scope: ProjectionScope;
  readonly libraries?: LibraryDeclarations;
  readonly moduleDocuments: readonly ModuleDocuments[];
  /** The analysis's template forward views — what a consumer hands a template
   *  body, judged at the consumer's own paths. */
  readonly forwards?: TemplateForwardViews;
}

const plainText = (value: CallableName | CallablePlace): string => {
  if (typeof value !== "string") throw new Error("internal: a plain analysis names a declaration of every configuration.");
  return value;
};

/** `finding` worded as the plain analysis words it. */
const plainNotData = (finding: CallableFinding<boolean>): NotData => notDataOf(finding, plainText, plainText);

/** `found`, the refusal at the data site `sitePath` of a function `holder` names, reported at `data`. */
export function callableDataDiagnostic(message: string, data: Record<string, unknown>): AnalysisDiagnostic {
  return { severity: DiagnosticSeverity.Error, code: CALLABLE_DATA_CODE, source: SOURCE, message, data };
}

/** How a message names a native function instance. */
export const callableLabel = (manifest: ResourceManifest): string => `${printedKindOf(manifest)}/${nameOf(manifest)}`;

/** The plain analysis of one set of declarations, every one present. */
export function validateCallableData(input: CallableDataInput): AnalysisDiagnostic[] {
  const { manifests, rootModules, scope, libraries } = input;
  const needs = declaredNeeds(manifests, input.moduleDocuments);
  const needKeys = new Set([...needs.analysed.map((m) => key(moduleOf(m), nameOf(m))), ...needs.libraries]);
  const inputs = new Set<string>();
  for (const manifest of manifests) {
    if (isInjectedDeclaration(manifest) && !injectedNeedOf(manifest)) inputs.add(key(moduleOf(manifest), nameOf(manifest)));
  }
  // Every resource a module declares, by name — what a template body of that
  // module does not reach.
  const declared = new Set<string>();
  for (const manifest of manifests) {
    if (typeof manifest.kind !== "string" || isModuleKind(manifest.kind)) continue;
    if (manifest.kind === "Telo.Import" || isKindDocument(manifest)) continue;
    const name = manifest.metadata?.name;
    if (typeof name === "string") declared.add(key(moduleOf(manifest), name));
  }
  const resolver: CallableResolver<boolean, never> = {
    logic: BOOLEAN_LOGIC,
    need: (module, name) => needKeys.has(key(module, name)),
    isInput: (module, name) => inputs.has(key(module, name)) || (module !== undefined && !!libraries?.isInput(module, name)),
    moduleDeclares: (module, name) => declared.has(key(module, name)),
    *resolve(value, holder, trail, viaInput) {
      const ref = readProjectionRef(value)!;
      const lookup = scope.resolveManifest(value, holder, trail as ProjectionTrail | undefined);
      // A reference that names nothing, or several, is the reference check's to
      // report; a stand-in no import supplies here is judged where one does.
      if (!lookup || !("manifest" in lookup)) return;
      yield { held: true, name: ref.name, node: reader.written(lookup.manifest as ResourceManifest, lookup.trail), viaInput };
    },
    steps: () => [],
    identity: (node) => node,
    memoKey: () => undefined,
  };
  const reader: CallableDataReader<boolean, never> = new CallableDataReader(
    {
      rootModules,
      resolveDef: input.resolveDef,
      shapes: input.shapes,
      kinds: input.kinds,
      sitesOf: input.sitesOf,
      scopeMembers: manifests,
      ...(input.forwards ? { evaluatedBefore: (manifest: ResourceManifest, path: string) => input.forwards!.evaluatedBefore(manifest, path) } : {}),
    },
    resolver,
  );

  const diagnostics: AnalysisDiagnostic[] = [];

  // The entry's own callables, at the slot — a scope member's included, which
  // the analysis reports at its place inside the resource declaring the scope.
  for (const manifest of manifests) {
    const module = moduleOf(manifest);
    if (module !== undefined && !rootModules.has(module)) continue;
    if (!isInstanceDocument(manifest) || isInjectedDeclaration(manifest)) continue;
    if (isForwardedDeclaration(manifest)) continue;
    for (const site of reader.dataSites(manifest)) {
      // A body entry's sibling, as one consumer instantiates it, is judged
      // below, where that consumer wrote what it holds.
      if (input.forwards?.holdsSiblingReference(manifest, site.path)) continue;
      const [found] = reader.judge.reads(reader.valueReads(site.data, manifest as Record<string, any>, undefined), [manifest]);
      if (!found) continue;
      diagnostics.push(
        callableDataDiagnostic(callableReferenceNotDataMessage(isJudgedDeclaration(manifest) ? undefined : callableLabel(manifest), site.path, plainNotData(found)), {
          resource: { kind: manifest.kind, name: nameOf(manifest) },
          filePath: (manifest.metadata as { source?: string } | undefined)?.source,
          path: site.path,
        }),
      );
    }
  }

  // A native function written as an entry of a template body, at the definition
  // declaring the body.
  for (const { definition, holder, at, site, finding } of reader.bodyFindings(manifests)) {
    diagnostics.push(
      callableDataDiagnostic(`${callableLabel(definition)}: ${callableReferenceNotDataMessage(holder, site.path, plainNotData(finding))}`, {
        resource: { kind: definition.kind, name: nameOf(definition) },
        filePath: (definition.metadata as { source?: string } | undefined)?.source,
        path: joinConcretePath(at, site.path),
      }),
    );
  }

  // What a consumer forwards into a sibling a body's native function holds —
  // the function's own forwards are its view's, judged above as any function.
  // Reported on the sibling's view, at the forwarded path, which the views move
  // to the consumer's own path.
  if (input.forwards) {
    const reported = new Set<string>();
    for (const [holder, runner] of input.forwards.holders()) {
      const body = reader.bodyOf(runner as unknown as ResourceManifest);
      if (!body) continue;
      for (const fn of body.entries) {
        for (const site of reader.dataSites(fn.view)) {
          for (const { entry, via } of reader.siblingsHeld(site.data, body)) {
            if (entry === fn || entry.name === undefined) continue;
            const view = input.forwards.viewFor(holder, entry.name);
            if (!view) continue;
            const [found] = reader.judge.verdict(reader.written(view));
            if (!found) continue;
            const at = found.at === undefined ? "" : plainText(found.at);
            const identity = `${nameOf(view)}\0${at}\0${fn.prefix}`;
            if (reported.has(identity)) continue;
            reported.add(identity);
            const notData = plainNotData(found);
            diagnostics.push(
              callableDataDiagnostic(callableReferenceNotDataMessage(fn.label, site.path, { chain: [...via, ...notData.chain], reason: notData.reason }), {
                resource: { kind: view.kind, name: nameOf(view) },
                filePath: (view.metadata as { source?: string } | undefined)?.source,
                path: at,
              }),
            );
          }
        }
      }
    }
  }

  // A library's callables reaching one of its resource inputs, at each import
  // of the entry's own modules that supplies it.
  for (const entry of manifests) {
    if (entry.kind !== "Telo.Import") continue;
    const owner = moduleOf(entry);
    if (owner !== undefined && !rootModules.has(owner)) continue;
    const meta = entry.metadata as { name?: unknown; resolvedModule?: unknown; source?: string };
    const target = meta.resolvedModule;
    if (typeof target !== "string" || typeof meta.name !== "string") continue;
    if (Object.keys(readSuppliedResources(entry)).length === 0) continue;
    const library = input.moduleDocuments.find((documents) => documents.module === target);
    if (!library) continue;
    const anchor = { alias: meta.name, filePath: meta.source, path: `imports.${meta.name}` };
    for (const { manifest, site, finding } of reader.inputFindings(library, new Map([[target, entry]]))) {
      diagnostics.push(
        importAnchoredDiagnostic(
          CALLABLE_DATA_CODE,
          target,
          anchor,
          callableReferenceNotDataMessage(callableLabel(manifest), site.path, plainNotData(finding)),
          // What the consumer supplies decides it.
          null,
        ),
      );
    }
  }

  return diagnostics;
}
