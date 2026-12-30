import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { scopeResolverForModule, type AliasResolver } from "./alias-resolver.js";
import { enclosingObject, slotArguments, STEP_ARGUMENTS, writtenInputs } from "./call-arguments.js";
import { resolveSlotUseAt } from "./call-graph.js";
import { BOOLEAN_LOGIC } from "./dependency-graph.js";
import type { ScopeSite } from "./scope-address.js";
import { addressOf, importPathOf, importPathThrough, manifestNames, scopeReadAt } from "./scoped-name-resolver.js";
import { refSentinelTarget, type RefSentinelTarget } from "./ref-sentinel-target.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { effectiveContractField, type DefResolver } from "./extends-resolution.js";
import { contractInputs, raisingInputs } from "./raises-slot.js";
import { contractOfItsOwn } from "./repeat-clearing.js";
import type { DrivenSlot } from "./schema-walk.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { dispatchesThrows, kindThrowsDeclarer, type ThrowsBlock } from "./throws-ceiling.js";
import { controllerConfiguration, type ControllerConfiguration } from "./controller-configuration.js";
import {
  hasDeclaredUse,
  possibleUses,
  transfersControl,
  type RefSlot,
  type RefUse,
} from "./ref-slot.js";
import { retryForSites, retryForTargetField } from "./retry-for-slot.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import type { StepSlot } from "./step-slot.js";
import { isTargetStandIn } from "./target-stand-in.js";
import { navigateConcretePath } from "./validate-cel-context.js";
import { ThrowsSites, valueAt } from "./throws-sites.js";

export interface ThrowsCodeMeta {
  data?: Record<string, any>;
  /** The inputs whose presence in a call raises it (`x-telo-raises` on an
   *  input). Only on a target's own union, before a call of it is read
   *  ({@link raisedAtCall}); absent, every call may raise it. */
  inputs?: readonly string[];
}

/** Code a non-`InvokeError` failure surfaces as inside a `catch` block. Mirrors
 *  `PLAIN_ERROR_CODE` in the sequence controller's `toSequenceError`: any invoke can throw
 *  a plain error, which the catch sees as `error.code === "INTERNAL_ERROR"`. */
export const PLAIN_ERROR_CODE = "INTERNAL_ERROR";

export interface ThrowsUnion {
  /** Code → per-code metadata (data schema, etc). Keys are the declared codes. */
  codes: Map<string, ThrowsCodeMeta>;
  /** The codes a dispatched kind declares that this dispatch raises nowhere: each
   *  is raised by an input no call here writes. A list may name them and owes
   *  them no coverage. A code in `codes` too is raised. */
  unraised?: Map<string, ThrowsCodeMeta>;
  /** True when the union cannot be fully resolved statically — e.g. a
   *  `passthrough` call site uses a CEL expression the analyzer can't narrow,
   *  an unknown kind was encountered, or a cycle short-circuited resolution.
   *  Callers must treat unbounded unions as requiring a catch-all entry. */
  unbounded: boolean;
  /** True when the block can fail with a non-`InvokeError` (any `invoke:` step).
   *  Such a failure surfaces inside an enclosing `catch` as `PLAIN_ERROR_CODE`,
   *  so a `throw: { code: "${{ error.code }}" }` rethrow can propagate it. Not
   *  injected into `codes` — only seeds `enclosingTryCodes` at a try/catch site,
   *  leaving non-rethrow unions untouched. */
  canThrowPlain?: boolean;
}

export interface ResolveCtx {
  allManifests: ResourceManifest[];
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  /** Per-imported-library alias resolvers, keyed by module name. A manifest that
   *  originated in an imported library resolves its kind aliases against its own
   *  module's resolver, not the consumer's — an inline handler extracted from an
   *  imported router inherits the lexical scope of the library that declares it. */
  aliasesByModule: Map<string, AliasResolver>;
  /** The consumer/root module names; resources owned by these resolve against `aliases`. */
  rootModules: Set<string>;
  /**
   * Every imported library's FULL manifest list, keyed by module name.
   *
   * A consumer's flat set holds a library's EXPORTED instances and nothing else,
   * so the siblings an exported entry point invokes are not in it. Without this
   * the walk stops at the first such hop, and the difference is not academic: a
   * library whose entry point raises its own code through an internal guard
   * presented an empty union to its consumer, which then had its `catches:`
   * rejected for the very code the entry point documents.
   *
   * Consulted only as a FALLBACK, after the flat set — the flat set is what the
   * consumer's own resources resolve against, and a library-internal name must
   * never shadow one of them.
   */
  moduleManifests: Map<string, ResourceManifest[]>;
  /** Keyed `<module>\0<name>`: resource names are module-scoped, so two
   *  libraries each declaring a `query` are two different unions. */
  memo: Map<string, ThrowsUnion>;
  inProgress: Set<string>;
  /** How a contract's named shapes are read; absent, as the registry holds them. */
  shapes?: NamedShapeLookup;
  /** How the contract of the kind `caller` names is read, where the instance of
   *  its module decides it. */
  shapesFor?: (caller: ResourceManifest) => NamedShapeLookup;
  /** Per definition, the codes its input contract raises, by input. */
  raising: Map<ResourceDefinition, ReadonlyMap<string, readonly string[]>>;
  /** The one reading of every declaration's throws sites. */
  sites: ThrowsSites;
}

export function createResolveCtx(
  allManifests: ResourceManifest[],
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver> = new Map(),
  rootModules: Set<string> = new Set(),
  moduleManifests: Map<string, ResourceManifest[]> = new Map(),
  /** The analysis's reading of throws sites; one of its own by default. */
  sites: ThrowsSites = createThrowsSites(defs, aliases, aliasesByModule, rootModules),
): ResolveCtx {
  return {
    allManifests,
    defs,
    aliases,
    aliasesByModule,
    rootModules,
    moduleManifests,
    memo: new Map(),
    inProgress: new Set(),
    raising: new Map(),
    sites,
  };
}

/** A reading of throws sites resolving kinds as a resolve context over the
 *  same scopes does; `writtenOf` names the declaration as written a copy was
 *  made of. */
export function createThrowsSites(
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver> = new Map(),
  rootModules: Set<string> = new Set(),
  writtenOf?: (value: object) => object | undefined,
): ThrowsSites {
  const resolveDef: DefResolver = (kind, from) =>
    definitionFor(kind, defs, aliases, scopeResolverForModule((from?.metadata as { module?: string } | undefined)?.module, rootModules, aliasesByModule));
  // A slot no use of which transfers control, and through which no throws
  // surface, is read by no throws question.
  const readsSlot = (slot: RefSlot) => slot.throwsThrough === true || throwsUses(slot).some(transfersControl);
  return new ThrowsSites(defs, resolveDef, readsSlot, writtenOf);
}

/**
 * A dispatch target named by a resolved `{kind, name}` ref.
 *
 * The flat set is the scope such a ref was resolved in, so it is asked first;
 * the owning library's own documents are the fallback for a name the flattened
 * view dropped. `kindMatches` applies to BOTH — one function, one rule, or the
 * next caller inherits whichever half it happened to hit.
 */
function findTarget(
  ctx: ResolveCtx,
  name: string,
  origin: RefOrigin,
  kindMatches: (m: ResourceManifest) => boolean,
): ResourceManifest | undefined {
  const flat = manifestNames(ctx.allManifests).resolve(name, origin.module, origin.within, kindMatches);
  if (flat) return flat;
  if (!origin.module) return undefined;
  const own = ctx.moduleManifests.get(origin.module);
  return own ? manifestNames(own).resolve(name, origin.module, undefined, kindMatches) : undefined;
}

/**
 * The target of a `!ref` that still carries its sentinel — a library-internal
 * reference inside a manifest forwarded into a consumer's flat set, where Phase
 * 2.5 had nothing to resolve it against.
 *
 * A member of a scope the reference is read in comes first: it shadows every
 * module-level name. Among those, **the declaring library is asked FIRST**, and
 * that ordering is the whole rule: a bare name in a library manifest is
 * unambiguously library-internal, so searching the consumer's flat set first
 * let any consumer resource that happened to share the name supply another
 * library's throw union — the same false `{∅}` this branch exists to remove,
 * arrived at from the other side.
 *
 * An ALIAS-qualified source is the cross-module case and is resolved through the
 * declaring module's own alias table, never by dropping the alias and matching
 * the bare name anywhere.
 *
 * Ambiguity resolves to NOTHING rather than to a guess (`resolveScopedName`'s
 * rule), and the caller reads that as unbounded — the safe direction here, since
 * a union that cannot be enumerated must not read as empty.
 */
function findSentinelTarget(
  ctx: ResolveCtx,
  target: RefSentinelTarget,
  origin: RefOrigin,
): ResourceManifest | undefined {
  if (target.alias !== undefined && target.alias !== "Self") {
    // A forwarded export: its module is whatever the DECLARING module aliases
    // that prefix to, and it keeps its export name in the flat set.
    // A root-owned manifest resolves aliases against the global table, which is
    // what `scopeResolverForModule` returns undefined for — so fall back to it
    // rather than reading a root's own alias as unresolvable.
    const resolver = scopeResolverFor(ctx, origin.module) ?? ctx.aliases;
    const module = resolver.moduleForAlias(target.alias);
    if (!module) return undefined;
    return manifestNames(ctx.allManifests).inModule(
      target.name,
      module,
      importPathThrough(origin.writer, target.alias),
    );
  }

  // A scope member the reference's scope chain declares shadows every
  // module-level name, the library's own included.
  const flat = manifestNames(ctx.allManifests);
  const member = flat.scopeMember(target.name, origin.within);
  if (member) return member;
  const own = ctx.moduleManifests.get(origin.module ?? "");
  return (
    (own ? manifestNames(own).resolve(target.name, origin.module) : undefined) ??
    flat.resolve(target.name, origin.module, origin.within)
  );
}


/** Memo key: the declaration's address, since a name is unique only inside
 *  one module and one scope. */
function memoKey(manifest: ResourceManifest): string | undefined {
  return addressOf(manifest)?.key;
}

/** Where a reference is read: the module that wrote it, and the scope a bare
 *  name written there reads in. */
export interface RefOrigin {
  readonly module: string | undefined;
  readonly within?: ScopeSite;
  /** The declaration the reference is written in. */
  readonly writer?: ResourceManifest;
}

/** The origin of a reference written at `path` of `manifest`. */
export function refOrigin(manifest: ResourceManifest, path?: string): RefOrigin {
  return {
    module: (manifest.metadata as { module?: string } | undefined)?.module,
    within: scopeReadAt(manifest, path),
    writer: manifest,
  };
}

function emptyUnion(): ThrowsUnion {
  return { codes: new Map(), unbounded: false };
}

/** The owning module's alias resolver for a manifest in this resolve context. */
function scopeResolverFor(ctx: ResolveCtx, ownModule: string | undefined): AliasResolver | undefined {
  return scopeResolverForModule(ownModule, ctx.rootModules, ctx.aliasesByModule);
}

function unionInto(target: ThrowsUnion, src: ThrowsUnion): void {
  for (const [code, meta] of src.codes) {
    const known = target.codes.get(code);
    if (!known) target.codes.set(code, meta);
    // Raised by an input alone on one side and unconditionally on the other.
    else if (known.inputs && !meta.inputs) target.codes.set(code, { data: known.data });
  }
  for (const [code, meta] of src.unraised ?? []) {
    if (!target.unraised?.has(code)) (target.unraised ??= new Map()).set(code, meta);
  }
  if (src.unbounded) target.unbounded = true;
  if (src.canThrowPlain) target.canThrowPlain = true;
}

function definitionFor(
  kind: string,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopeResolver?: AliasResolver,
): ResourceDefinition | undefined {
  const direct = defs.resolve(kind);
  if (direct) return direct;
  const scoped = scopeResolver?.resolveKind(kind);
  if (scoped) {
    const d = defs.resolve(scoped);
    if (d) return d;
  }
  const resolved = aliases.resolveKind(kind);
  return resolved ? defs.resolve(resolved) : undefined;
}

/** Resolves a kind written in a definition's own module, for the `extends` walk. */
function defResolverFor(ctx: ResolveCtx): DefResolver {
  return (kind, from) =>
    definitionFor(
      kind,
      ctx.defs,
      ctx.aliases,
      scopeResolverFor(ctx, (from?.metadata as { module?: string } | undefined)?.module),
    );
}

/** The `throws:` block governing `definition` along `extends`; one the registry
 *  does not hold, as written. */
function governingThrows(definition: ResourceDefinition, ctx: ResolveCtx): ThrowsBlock | undefined {
  const effective = ctx.defs.effectiveKindOf(definition);
  return effective ? effective.throws : (definition as { throws?: ThrowsBlock }).throws;
}

/** The codes a definition contributes to a union: none for a kind no caller
 *  dispatches and catches, whose `throws.codes` only name what it answers with. */
export function codesFromDefinition(
  definition: ResourceDefinition,
  ctx: ResolveCtx,
  /** The kind whose input contract the calls are written against, when it is
   *  not the one declaring the codes. */
  called: ResourceDefinition = definition,
): Map<string, ThrowsCodeMeta> {
  return dispatchesThrows(definition, defResolverFor(ctx)) ? declaredCodes(definition, ctx, called) : new Map();
}

/** Every code the `throws:` block governing `definition` lists, each with the
 *  inputs its contract says raise it. */
export function declaredCodes(
  definition: ResourceDefinition,
  ctx: ResolveCtx,
  called: ResourceDefinition = definition,
): Map<string, ThrowsCodeMeta> {
  const out = new Map<string, ThrowsCodeMeta>();
  const raising = raisingInputsOf(called, ctx);
  for (const [code, meta] of Object.entries(governingThrows(definition, ctx)?.codes ?? {})) {
    const inputs = raising.get(code);
    out.set(code, { data: (meta as { data?: Record<string, any> }).data, ...(inputs ? { inputs } : {}) });
  }
  return out;
}

function raisingInputsOf(definition: ResourceDefinition, ctx: ResolveCtx): ReadonlyMap<string, readonly string[]> {
  let known = ctx.raising.get(definition);
  if (!known) {
    known = raisingInputs(
      effectiveContractField(definition, defResolverFor(ctx), "inputType"),
      ctx.defs.effectiveSchemaOf(definition),
      contractShapes(ctx),
    );
    ctx.raising.set(definition, known);
  }
  return known;
}

/** The inputs a call of the kind `definition` declares may write. */
export function kindInputs(definition: ResourceDefinition, ctx: ResolveCtx): ReadonlySet<string> {
  return contractInputs(effectiveContractField(definition, defResolverFor(ctx), "inputType"), contractShapes(ctx));
}

const contractShapes = (ctx: ResolveCtx): NamedShapeLookup => ctx.shapes ?? ctx.defs.shapeLookup;

/** `ctx` reading each contract's named shapes through `shapes`: nothing it
 *  resolved otherwise is kept. */
export function readingShapes(ctx: ResolveCtx, shapes: NamedShapeLookup): ResolveCtx {
  return { ...ctx, shapes, memo: new Map(), inProgress: new Set(), raising: new Map() };
}

/** `ctx` reading the contract of `caller`'s kind as `caller` names it. */
export function contractsNamedBy(ctx: ResolveCtx, caller: ResourceManifest): ResolveCtx {
  return ctx.shapesFor ? readingShapes(ctx, ctx.shapesFor(caller)) : ctx;
}

/** `codes` of a resource writing an input contract of its own, which replaces the
 *  one the marks are on: every call may raise each. */
export function codesUnderOwnContract(codes: Map<string, ThrowsCodeMeta>, resource: unknown): Map<string, ThrowsCodeMeta> {
  if (!contractOfItsOwn(resource)) return codes;
  return new Map([...codes].map(([code, { data }]) => [code, { data }]));
}

/** What a call of a target whose union is `union` raises, `written` saying which
 *  inputs the call writes. */
export function raisedAtCall(union: ThrowsUnion, written: () => (input: string) => boolean): ThrowsUnion {
  if (![...union.codes.values()].some((meta) => meta.inputs)) return union;
  const isWritten = written();
  const out: ThrowsUnion = { ...union, codes: new Map(), unraised: new Map(union.unraised) };
  for (const [code, { data, inputs }] of union.codes) {
    (!inputs || inputs.some(isWritten) ? out.codes : out.unraised!).set(code, { data });
  }
  return out;
}

/** The inputs written at a reference slot of a configuration: those its place
 *  says, read beneath the object enclosing it. */
function slotWritten(configuration: unknown, driven: Extract<DrivenSlot, { kind: "ref" }>): (input: string) => boolean {
  const enclosing = enclosingObject(driven.keys);
  return writtenInputs(slotArguments(driven.slots.map((slot) => slot.ref)), BOOLEAN_LOGIC, (keys) => [
    { value: valueAt(configuration, [...enclosing, ...keys]), held: true },
  ]);
}

/**
 * The inputs written at the call through the reference held at `path` of
 * `manifest`: read off the reference slots its controller's configuration
 * holds it at. Every input, where no slot holds it.
 */
export function writtenAt(
  manifest: ResourceManifest,
  definition: ResourceDefinition,
  path: string,
  ctx: ResolveCtx,
): (input: string) => boolean {
  const sites = ctx.sites.of(manifest, definition);
  const value = sites.data === manifest ? undefined : navigateConcretePath(manifest, path);
  const readings = sites.driven.flatMap((driven) => {
    if (driven.kind !== "ref") return [];
    const here = sites.data === manifest ? driven.path === path : driven.data === value;
    return here ? [slotWritten(sites.data, driven)] : [];
  });
  return (input) => readings.length === 0 || readings.some((written) => written(input));
}

const stepWritten = (step: Record<string, any>) => (): ((input: string) => boolean) =>
  writtenInputs(STEP_ARGUMENTS, BOOLEAN_LOGIC, (keys) => [{ value: valueAt(step, keys), held: true }]);

/**
 * What a declaration supplied from outside may throw, known by its kind: the
 * ceiling of `definition`, or anything where no list bounds it. A target
 * stand-in holds the contract its calls are written against, so which input
 * raises a code is read off that one — the target's own where it writes one.
 */
export function injectedUnion(manifest: ResourceManifest, definition: ResourceDefinition, ctx: ResolveCtx): ThrowsUnion {
  const declarer = kindThrowsDeclarer(definition, defResolverFor(ctx));
  if (!declarer) return { codes: new Map(), unbounded: true };
  const contracts = contractsNamedBy(ctx, manifest);
  const codes = codesFromDefinition(declarer, contracts, definition);
  if (!isTargetStandIn(manifest)) return { codes, unbounded: false };
  const raising = raisingInputs(
    (manifest as { inputType?: unknown }).inputType,
    ctx.defs.effectiveSchemaOf(definition),
    contractShapes(contracts),
  );
  const held = new Map<string, ThrowsCodeMeta>();
  for (const [code, { data }] of codes) {
    const inputs = raising.get(code);
    held.set(code, { data, ...(inputs ? { inputs } : {}) });
  }
  return { codes: held, unbounded: false };
}

/** Resolve the effective throw union for a named manifest. The result combines
 *  explicit `throws.codes`, `throws.inherit: true` dataflow (step bodies with
 *  try/catch subtraction, plus reference slots that hand a failure back), and
 *  unbounded markers for unresolvable passthrough call sites. Cycles
 *  short-circuit to an empty result so resolution always terminates. */
export function resolveThrowsUnion(
  manifest: ResourceManifest,
  ctx: ResolveCtx,
): ThrowsUnion {
  const name = memoKey(manifest);

  if (name) {
    const cached = ctx.memo.get(name);
    if (cached) return cached;
    if (ctx.inProgress.has(name)) return emptyUnion();
  }

  const ownModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const scopeResolver = scopeResolverFor(ctx, ownModule);
  const definition = definitionFor(manifest.kind, ctx.defs, ctx.aliases, scopeResolver);
  if (!definition) {
    const u: ThrowsUnion = { codes: new Map(), unbounded: true };
    if (name) ctx.memo.set(name, u);
    return u;
  }

  // A library's `resources:` input: what the importer hands in is any kind
  // satisfying this one, so its union is the kind's ceiling, and a kind with no
  // declared list may throw anything.
  if (isInjectedDeclaration(manifest)) {
    const u = injectedUnion(manifest, definition, ctx);
    if (name) ctx.memo.set(name, u);
    return u;
  }

  const throws = governingThrows(definition, ctx);
  if (!throws) {
    const u = emptyUnion();
    if (name) ctx.memo.set(name, u);
    return u;
  }

  if (name) ctx.inProgress.add(name);
  try {
    const result: ThrowsUnion = { codes: new Map(), unbounded: false };

    for (const [code, meta] of codesUnderOwnContract(codesFromDefinition(definition, contractsNamedBy(ctx, manifest)), manifest)) {
      result.codes.set(code, meta);
    }

    if (throws.passthrough) {
      // Definition-level passthrough can't be resolved without a call site.
      // resolveStepInvokeThrows handles passthrough call sites directly.
      result.unbounded = true;
    }

    if (throws.inherit) {
      const inherited = resolveInherited(manifest, definition, ctx);
      unionInto(result, inherited);
    }

    if (name) ctx.memo.set(name, result);
    return result;
  } finally {
    if (name) ctx.inProgress.delete(name);
  }
}

/**
 * True for a use through which a target's failure reaches the declaring
 * resource's CALLER: `call` returns into my invocation, and `trigger.consumer`
 * rejects the value my caller drains. `detached` and `trigger.inbound` run where
 * no caller of mine awaits them; `dependency` and `schema` dispatch nothing.
 *
 * The reduction `inherit` is read through — by the resolver and by the check
 * that a definition declaring it has something to inherit from.
 */
export function handsFailureBack(use: RefUse): boolean {
  return use === "call" || use === "trigger.consumer";
}

/**
 * The uses a throws consumer reads off a slot. A slot that declares no use —
 * the legacy bare-string form — reads as `call`: the throws union must assume
 * `call` to keep an error path, the direction the call graph takes for the same
 * slot. The zone projection reads it the opposite way, deliberately.
 *
 * `uses` defaults to every use the slot can take; a consumer that resolved the
 * slot's case map for one instance passes that answer instead.
 */
export function throwsUses(
  slot: RefSlot,
  uses: readonly RefUse[] = possibleUses(slot),
): readonly RefUse[] {
  return hasDeclaredUse(slot) ? uses : ["call"];
}

/**
 * `throws.inherit: true` — the union of what the resource dispatches: its step
 * bodies (try/catch subtraction included) and every reference slot whose use,
 * resolved for THIS instance, hands a failure back ({@link handsFailureBack}).
 *
 * Only on a kind that DECLARES `inherit`: it is a claim that the kind lets what
 * it dispatches escape, and a kind catching a slot internally does not make it.
 * What a CATCH SCOPE encloses is a different question, answered below.
 */
function resolveInherited(
  manifest: ResourceManifest,
  definition: ResourceDefinition,
  ctx: ResolveCtx,
): ThrowsUnion {
  const result: ThrowsUnion = { codes: new Map(), unbounded: false };
  const sites = ctx.sites.of(manifest, definition);
  if (sites.computedAboveSlot) result.unbounded = true;
  const received = sites.data as ResourceManifest;

  for (const driven of sites.driven) {
    const origin = drivenOrigin(manifest, sites, driven.data, driven.path);
    if (driven.kind === "step") {
      unionInto(result, stepSiteThrows(driven.data, driven.slots, ctx, origin));
      continue;
    }
    // Several slots at one site are the branches declaring it; any one that
    // hands a failure back counts, since a branch not applying can only add codes.
    const handsBack = driven.slots.some(({ slot, ref }) =>
      throwsUses(slot, resolveSlotUseAt(slot, received, ref, driven.path).use).some(
        handsFailureBack,
      ),
    );
    if (handsBack) {
      unionInto(result, raisedAtCall(resolveRefTargetThrows(driven.data, ctx, origin), () => slotWritten(sites.data, driven)));
    }
  }

  return result;
}

/**
 * The union a SCOPE-LEVEL `catches:` list can be asked to render — everything
 * the resource it is written on drives, transitively.
 *
 * `x-telo-catches-for: ""` is itself the claim that this is the denominator, so
 * nothing is inferred from a kind that did not opt in, and no definition has to
 * declare a `throws:` block to carry a catch scope (the kernel forbids one on a
 * `Telo.Service` and a `Telo.Mount`, and rightly: what a router renders is not
 * what a router THROWS).
 *
 * Three edges, three answers. A **step body** contributes its own traversal,
 * subtraction included. A **control-transferring ref** contributes the target's
 * own declared union — a route handler is a leaf here, and asking what IT drives
 * would credit this scope with codes the handler catches internally. A
 * **`throwsThrough` ref** recurses, because the target is another scope on the
 * same ladder: a server renders what its mounts' routes throw, not what the
 * mounts themselves declare.
 */
export function resolveScopeUnion(
  manifest: ResourceManifest,
  definition: ResourceDefinition,
  ctx: ResolveCtx,
  seen: Set<ResourceManifest> = new Set(),
): ThrowsUnion {
  const result: ThrowsUnion = { codes: new Map(), unbounded: false };
  if (seen.has(manifest)) return result;
  seen.add(manifest);
  const sites = ctx.sites.of(manifest, definition);
  if (sites.computedAboveSlot) result.unbounded = true;

  for (const driven of sites.driven) {
    const origin = drivenOrigin(manifest, sites, driven.data, driven.path);
    if (driven.kind === "step") {
      unionInto(result, stepSiteThrows(driven.data, driven.slots, ctx, origin));
      continue;
    }
    if (
      driven.slots.some(({ slot }) => !slot.throwsThrough && throwsUses(slot).some(transfersControl))
    ) {
      unionInto(result, raisedAtCall(resolveRefTargetThrows(driven.data, ctx, origin), () => slotWritten(sites.data, driven)));
    }
    if (driven.slots.some(({ slot }) => slot.throwsThrough)) {
      const target = resolveRefManifest(driven.data, ctx, origin);
      const targetDef = target
        ? definitionFor(
            target.kind,
            ctx.defs,
            ctx.aliases,
            scopeResolverFor(ctx, (target.metadata as { module?: string } | undefined)?.module),
          )
        : undefined;
      if (target && targetDef) unionInto(result, resolveScopeUnion(target, targetDef, ctx, seen));
      // A target that cannot be resolved says nothing about what it throws, so
      // the scope's union is no longer enumerable.
      else result.unbounded = true;
    }
  }

  return result;
}

/** The `throws:` block that governs `definition` — the nearest declaration
 *  along `extends`, itself first. */
export function throwsBlockOf(definition: ResourceDefinition, ctx: ResolveCtx) {
  return governingThrows(definition, ctx);
}

/**
 * The configuration `manifest`'s controller receives — what every walk of what
 * it drives reads, rather than the declaration or the definition's own schema:
 * an inheriting kind's is its author schema over the declaration, or what its
 * `base:` mapping builds.
 */
export function receivedConfiguration(
  manifest: ResourceManifest,
  definition: ResourceDefinition,
  ctx: ResolveCtx,
): ControllerConfiguration {
  return controllerConfiguration(manifest, definition, defResolverFor(ctx), (def) =>
    ctx.defs.effectiveSchemaOf(def),
  );
}

/** Where a name at a driven site is read: the module of the mapping that wrote
 *  it, else the declaration's own place. */
function drivenOrigin(
  manifest: ResourceManifest,
  sites: Pick<ControllerConfiguration, "writerOf">,
  data: unknown,
  path: string,
): RefOrigin {
  const writer = sites.writerOf(data);
  return writer !== undefined ? { module: writer } : refOrigin(manifest, path);
}

/** The code a step raises itself when one attempt overruns its `timeout:` —
 *  part of what its own retry sees fail, whatever the target declares. */
const STEP_TIMEOUT_CODE = "ERR_STEP_TIMEOUT";

/** A retry policy over one dispatch, with everything its re-attempts can see
 *  fail. */
export interface RetriedDispatch {
  /** The policy object as written. */
  readonly policy: Record<string, any>;
  /** Where the policy is written, from the resource root (`steps[1].retry`,
   *  `retry`). */
  readonly path: string;
  /** The target's union, plus what the holder raises into the loop itself — a
   *  step's `timeout:`, the codes an `x-telo-retry-for` annotation lists. */
  readonly union: ThrowsUnion;
}

/**
 * Every retry policy of `manifest` over a dispatch, with that dispatch's union:
 * each step of its step bodies carrying a `retry:` object, at every nesting
 * depth the throws walk descends, and each field its kind annotates
 * `x-telo-retry-for`, over the slot the annotation names. The union is the one
 * `catches:` coverage reads for the same dispatch, so a retry policy and a catch
 * list are judged against one answer.
 */
export function forEachRetriedDispatch(
  manifest: ResourceManifest,
  definition: ResourceDefinition,
  ctx: ResolveCtx,
  visit: (site: RetriedDispatch) => void,
): void {
  const sites = ctx.sites.of(manifest, definition);
  const walk = (steps: unknown[], invokeField: string, path: string, origin: RefOrigin): void => {
    steps.forEach((raw, i) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const step = raw as Record<string, any>;
      const at = `${path}[${i}]`;
      if (step[invokeField]) {
        if (step.retry && typeof step.retry === "object" && !Array.isArray(step.retry)) {
          const union = cloneUnion(resolveStepInvokeThrows(step, invokeField, undefined, ctx, origin));
          if (step.timeout !== undefined) union.codes.set(STEP_TIMEOUT_CODE, {});
          visit({ policy: step.retry, path: `${at}.retry`, union });
        }
        return;
      }
      for (const key of ["try", "catch", "finally", "then", "else", "do", "default"]) {
        if (Array.isArray(step[key])) walk(step[key], invokeField, appendConcreteKey(at, key), origin);
      }
      if (Array.isArray(step.elseif)) {
        step.elseif.forEach((branch: any, b: number) => {
          if (Array.isArray(branch?.then)) {
            walk(branch.then, invokeField, `${at}.elseif[${b}].then`, origin);
          }
        });
      }
      if (step.cases && typeof step.cases === "object") {
        for (const [key, arr] of Object.entries(step.cases as Record<string, unknown>)) {
          if (Array.isArray(arr)) walk(arr, invokeField, `${at}.cases.${key}`, origin);
        }
      }
    });
  };
  for (const driven of sites.driven) {
    if (driven.kind !== "step") continue;
    const origin = drivenOrigin(manifest, sites, driven.data, driven.path);
    for (const invoke of new Set(driven.slots.map((slot) => slot.invoke))) {
      walk(driven.data, invoke, driven.path, origin);
    }
  }
  const fields = manifest as unknown as Record<string, unknown>;
  for (const { field, retryFor } of retryForSites(ctx.defs.effectiveSchemaOf(definition))) {
    const policy = fields[field];
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) continue;
    const target = retryForTargetField(retryFor);
    const union = cloneUnion(
      raisedAtCall(resolveRefTargetThrows(fields[target], ctx, refOrigin(manifest, target)), () =>
        writtenAt(manifest, definition, target, ctx),
      ),
    );
    for (const [code, meta] of retryFor.codes) union.codes.set(code, meta);
    visit({ policy: policy as Record<string, any>, path: field, union });
  }
}

/** The union a step-body site reaches — once per distinct invoke field, since
 *  several branches may declare a body at one site. */
function stepSiteThrows(
  steps: unknown[],
  slots: StepSlot[],
  ctx: ResolveCtx,
  origin: RefOrigin,
): ThrowsUnion {
  const result = emptyUnion();
  for (const invoke of new Set(slots.map((slot) => slot.invoke))) {
    unionInto(result, collectStepArrayThrows(steps, invoke, undefined, ctx, origin));
  }
  return result;
}

function collectStepArrayThrows(
  steps: unknown[],
  invokeField: string,
  enclosingTryCodes: CaughtCodes | undefined,
  ctx: ResolveCtx,
  origin: RefOrigin,
): ThrowsUnion {
  const result = emptyUnion();
  for (const step of steps) {
    if (!step || typeof step !== "object") continue;
    unionInto(
      result,
      collectStepThrows(step as Record<string, any>, invokeField, enclosingTryCodes, ctx, origin),
    );
  }
  return result;
}

/** Walk one step, dispatching by shape. Generic for any Telo.Sequence-style
 *  composer: the step keys it recognises (`try` / `catch` / `finally` / `then`
 *  / `else` / `elseif` / `do` / `cases` / `default`) are the same set already
 *  traversed by the analyzer's step-body walk, so future
 *  composers that reuse those shape conventions work without changes here. */
function collectStepThrows(
  step: Record<string, any>,
  invokeField: string,
  enclosingTryCodes: CaughtCodes | undefined,
  ctx: ResolveCtx,
  origin: RefOrigin,
): ThrowsUnion {
  if (step[invokeField]) {
    // Any invoked resource can throw a non-InvokeError at runtime, which an
    // enclosing catch surfaces as PLAIN_ERROR_CODE — record that possibility.
    const u = cloneUnion(
      resolveStepInvokeThrows(step, invokeField, enclosingTryCodes, ctx, origin),
    );
    u.canThrowPlain = true;
    return u;
  }

  if (step.throw && typeof step.throw === "object") {
    return resolveThrowStepCode(step.throw as Record<string, any>, enclosingTryCodes);
  }

  // A rethrow re-raises the caught failure: the enclosing try's propagated
  // union, exactly what a `code: !cel "error.code"` throw resolves to.
  if (step.rethrow && typeof step.rethrow === "object") {
    return caughtCodesUnion(enclosingTryCodes);
  }

  if (Array.isArray(step.try)) {
    const tryUnion = collectStepArrayThrows(step.try, invokeField, enclosingTryCodes, ctx, origin);
    let propagated: ThrowsUnion;
    if (Array.isArray(step.catch)) {
      // Catch absorbs the try block's codes; the catch's own throws propagate
      // out instead. Sequence-specific subtraction — the plan explicitly
      // anchors this to Telo.Sequence's try/catch schema shape.
      const tryCodes: CaughtCodes = { codes: new Set(tryUnion.codes.keys()), unraised: new Set(tryUnion.unraised?.keys()) };
      // A plain (non-InvokeError) failure in the try block reaches the catch as
      // `error.code === PLAIN_ERROR_CODE`, so a `throw: { code: error.code }`
      // rethrow can propagate it — seed the set the catch resolves against.
      if (tryUnion.canThrowPlain) tryCodes.codes.add(PLAIN_ERROR_CODE);
      propagated = collectStepArrayThrows(step.catch, invokeField, tryCodes, ctx, origin);
      // Unbounded in the try block still signals the caller to expect
      // arbitrary codes to flow through the catch (e.g. via passthrough).
      if (tryUnion.unbounded) propagated.unbounded = true;
    } else {
      propagated = cloneUnion(tryUnion);
    }
    if (Array.isArray(step.finally)) {
      unionInto(
        propagated,
        collectStepArrayThrows(step.finally, invokeField, enclosingTryCodes, ctx, origin),
      );
    }
    return propagated;
  }

  if (Array.isArray(step.then)) {
    const result = emptyUnion();
    unionInto(result, collectStepArrayThrows(step.then, invokeField, enclosingTryCodes, ctx, origin));
    if (Array.isArray(step.else)) {
      unionInto(result, collectStepArrayThrows(step.else, invokeField, enclosingTryCodes, ctx, origin));
    }
    if (Array.isArray(step.elseif)) {
      for (const branch of step.elseif) {
        if (Array.isArray(branch?.then)) {
          unionInto(
            result,
            collectStepArrayThrows(branch.then, invokeField, enclosingTryCodes, ctx, origin),
          );
        }
      }
    }
    return result;
  }

  if (Array.isArray(step.do)) {
    return collectStepArrayThrows(step.do, invokeField, enclosingTryCodes, ctx, origin);
  }

  if (step.cases && typeof step.cases === "object") {
    const result = emptyUnion();
    for (const arr of Object.values(step.cases as Record<string, unknown>)) {
      if (Array.isArray(arr)) {
        unionInto(result, collectStepArrayThrows(arr, invokeField, enclosingTryCodes, ctx, origin));
      }
    }
    if (Array.isArray(step.default)) {
      unionInto(result, collectStepArrayThrows(step.default, invokeField, enclosingTryCodes, ctx, origin));
    }
    return result;
  }

  return emptyUnion();
}

function cloneUnion(u: ThrowsUnion): ThrowsUnion {
  const out = emptyUnion();
  for (const [c, m] of u.codes) out.codes.set(c, m);
  if (u.unraised) out.unraised = new Map(u.unraised);
  out.unbounded = u.unbounded;
  if (u.canThrowPlain) out.canThrowPlain = true;
  return out;
}

function resolveStepInvokeThrows(
  step: Record<string, any>,
  invokeField: string,
  enclosingTryCodes: CaughtCodes | undefined,
  ctx: ResolveCtx,
  origin: RefOrigin,
): ThrowsUnion {
  const union = resolveRefTargetThrows(step[invokeField], ctx, origin, () =>
    resolvePassthroughAtCallSite(step, enclosingTryCodes),
  );
  return raisedAtCall(union, stepWritten(step));
}

/**
 * The effective throw union behind a resolved reference value.
 *
 * Shared by both ways a resource drives another: a step's `invoke:` and a
 * reference slot that carries throws. The two used to differ only in where the
 * ref value was read from, and keeping one copy is what stops a router's
 * denominator and a sequence's from disagreeing about what a name resolves to.
 *
 * `onPassthrough` is the one genuine difference: a passthrough kind's union is a
 * property of the CALL SITE (`inputs.code`), which only a step has. A reference
 * slot has no such site, so the union is unbounded there rather than guessed.
 */
function resolveRefTargetThrows(
  refValue: unknown,
  ctx: ResolveCtx,
  origin: RefOrigin,
  onPassthrough?: () => ThrowsUnion,
): ThrowsUnion {
  if (!refValue || typeof refValue !== "object" || Array.isArray(refValue)) return emptyUnion();
  const ref = refValue as Record<string, any>;
  const invokedKind = ref.kind as string | undefined;
  // A reference that still carries its parse-time sentinel — a library-internal
  // `!ref` inside a manifest forwarded into a consumer's flat set, where Phase
  // 2.5 had nothing to resolve it against. The target is in the declaring
  // library's own documents, so it is looked up there; only a name that is not
  // there either is UNKNOWN, which is unbounded rather than empty. Reading it as
  // empty is what made a library's exported entry point present a `{∅}` union to
  // its consumer and get the consumer's `catches:` rejected for the code the
  // entry point documents.
  if (!invokedKind) {
    const sentinel = refSentinelTarget(ref);
    if (!sentinel) return emptyUnion();
    const target = findSentinelTarget(ctx, sentinel, origin);
    if (target) return resolveThrowsUnion(target, ctx);
    return { codes: new Map(), unbounded: true };
  }

  // The invoked kind's alias resolves in the OWNER manifest's lexical scope (the
  // resource that declares the slot), so a library's step referencing its own
  // import resolves against that library, not the consumer.
  const scopeResolver = scopeResolverFor(ctx, origin.module);
  const definition = definitionFor(invokedKind, ctx.defs, ctx.aliases, scopeResolver);
  if (!definition) return { codes: new Map(), unbounded: true };

  const block = governingThrows(definition, ctx);
  if (block?.passthrough) {
    return onPassthrough ? onPassthrough() : { codes: new Map(), unbounded: true };
  }

  // Named manifest: resolve the full chain (covers transitive inherit).
  const target = resolveRefManifest(ref, ctx, origin);
  if (target) return resolveThrowsUnion(target, ctx);

  // Fall back to the definition's own explicit codes. Mark unbounded when the
  // definition depends on call-site or transitive resolution we couldn't
  // perform (no specific target manifest to recurse into).
  const codes = codesFromDefinition(definition, contractsNamedBy(ctx, namedKind(invokedKind, origin)));
  const unbounded = block?.inherit === true || block?.passthrough === true;
  return { codes, unbounded };
}

/** A target named by its kind alone, written in `origin`'s module. */
export function namedKind(kind: string, origin: RefOrigin): ResourceManifest {
  return { kind, metadata: { module: origin.module, importPath: importPathOf(origin.writer) } } as unknown as ResourceManifest;
}

/**
 * The manifest a resolved reference value names, in either shape it arrives in —
 * a `{kind, name}` pair, or a `!ref` still carrying its parse-time sentinel.
 *
 * Exported because the catch-scope enclosure walk asks the same question about
 * the same values; resolving a name twice by two rules is how two passes end up
 * disagreeing about which resource a slot points at.
 */
export function resolveRefManifest(
  refValue: unknown,
  ctx: ResolveCtx,
  origin: RefOrigin,
): ResourceManifest | undefined {
  if (!refValue || typeof refValue !== "object" || Array.isArray(refValue)) return undefined;
  const ref = refValue as Record<string, any>;
  const kind = ref.kind as string | undefined;
  if (!kind) {
    const sentinel = refSentinelTarget(ref);
    return sentinel ? findSentinelTarget(ctx, sentinel, origin) : undefined;
  }
  const name = ref.name as string | undefined;
  if (!name) return undefined;
  const scopeResolver = scopeResolverFor(ctx, origin.module);
  const scopedKind = scopeResolver?.resolveKind(kind);
  return findTarget(
    ctx,
    name,
    origin,
    (m) =>
      m.kind === kind ||
      ctx.aliases.resolveKind(m.kind) === kind ||
      m.kind === ctx.aliases.resolveKind(kind) ||
      (scopedKind !== undefined && m.kind === scopedKind),
  );
}

/** Resolve a passthrough-style invocable at a specific call site. Recognised forms
 *  (see "passthrough: true" in the plan):
 *  - constant literal (no template) → `{ <literal> }`
 *  - `${{ 'FOO' }}` constant expression → `{ FOO }`
 *  - `${{ error.code }}` inside a catch → enclosing try's propagated union
 *  Anything else is unbounded; the analyzer flags it downstream. */
function resolvePassthroughAtCallSite(
  step: Record<string, any>,
  enclosingTryCodes: CaughtCodes | undefined,
): ThrowsUnion {
  return resolveCodeExpression(step.inputs?.code, enclosingTryCodes);
}

/** Resolve the `code:` of a `throw:` step to a throws union. Uses the same
 *  recognised forms as passthrough call sites. */
function resolveThrowStepCode(
  throwSpec: Record<string, any>,
  enclosingTryCodes: CaughtCodes | undefined,
): ThrowsUnion {
  return resolveCodeExpression(throwSpec.code, enclosingTryCodes);
}

function resolveCodeExpression(
  codeInput: unknown,
  enclosingTryCodes: CaughtCodes | undefined,
): ThrowsUnion {
  const reading = readCodeExpression(codeInput);
  if (reading.form === "code") return { codes: new Map([[reading.code, {}]]), unbounded: false };
  if (reading.form === "caught") return caughtCodesUnion(enclosingTryCodes);
  return { codes: new Map(), unbounded: true };
}

/** What a `code:` value names: one literal code, the caught failure's code
 *  (`error.code`), or anything the analyzer cannot enumerate. */
export function readCodeExpression(
  codeInput: unknown,
): { form: "code"; code: string } | { form: "caught" } | { form: "unknown" } {
  // A `!cel`-tagged sentinel and a `${{ … }}` string must resolve identically —
  // normalize both to the inner CEL expression (or a bare literal code).
  let expr: string;
  if (isTaggedSentinel(codeInput)) {
    if (codeInput.engine !== "cel") return { form: "unknown" };
    expr = codeInput.source.trim();
  } else if (typeof codeInput === "string" && codeInput.length > 0) {
    const match = codeInput.match(/^\s*\$\{\{\s*([\s\S]+?)\s*\}\}\s*$/);
    if (!match) return { form: "code", code: codeInput };
    expr = match[1].trim();
  } else {
    return { form: "unknown" };
  }
  const litMatch = expr.match(/^'([^']+)'$|^"([^"]+)"$/);
  if (litMatch) return { form: "code", code: litMatch[1] ?? litMatch[2]! };
  if (expr === "error.code") return { form: "caught" };
  return { form: "unknown" };
}

/** The codes a caught failure may carry: the enclosing try's, or unbounded
 *  outside any catch. */
function caughtCodesUnion(enclosingTryCodes: CaughtCodes | undefined): ThrowsUnion {
  if (!enclosingTryCodes) return { codes: new Map(), unbounded: true };
  const named = (codes: ReadonlySet<string>) => new Map<string, ThrowsCodeMeta>([...codes].map((code) => [code, {}]));
  return { codes: named(enclosingTryCodes.codes), unraised: named(enclosingTryCodes.unraised), unbounded: false };
}

/** The codes of a `try` block's union a `catch:` of it may hand on. */
interface CaughtCodes {
  readonly codes: Set<string>;
  readonly unraised: ReadonlySet<string>;
}
