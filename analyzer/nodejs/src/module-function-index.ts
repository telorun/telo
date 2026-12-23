/**
 * **What a module call names, once per analysis.**
 *
 * A call written `Billing.format(x)` is a call on a resource: `Self.<name>` and
 * `<ModuleName>.<name>` name one the declaring module declares, `<Alias>.<name>`
 * one its import lists in `exports.resources`, and `Telo.<name>` nothing — no
 * built-in module declares a function resource. The resource must be a callable
 * (its kind's role along `extends` is `Telo.Callable`). These are the
 * kernel's binding rules (`kernel/nodejs/src/kernel.ts` `resolveModuleFunction`),
 * restated as a static question over the flattened manifest set, so `telo check`
 * refuses exactly what boot refuses.
 *
 * A name resolves only among a module's DECLARED resources — never a `with:`
 * scope's — because the kernel binds a call in the module context, where a
 * scope's resources do not live.
 *
 * The flattened set carries a dependency's exported instances and none of its
 * internals, so a call a dependency's own expression makes may name something
 * this analysis cannot see. That is `unknown`, never `unresolved`: the
 * dependency's own `telo check` answers it, and every diagnostic built on this
 * index is scoped to the entry's own modules anyway.
 *
 * **One index per analysis, read the way the named-shape reader reads shapes.**
 * Each callable declaration's distinct contents are its CLASSES, enumerated
 * once by the named-shape reader's enumeration (`classesByContent`) and
 * interned by content, so each has one identity. A name resolves CONDITIONED:
 * its declarations in written order, the i-th under its presence and none of
 * the earlier ones'. What a caller derives is memoised per class: its declared
 * signature (named shapes left as references), its flags — the decision part
 * (non-deterministic, host-backed) as a condition per class, one fixpoint over
 * class nodes whose callee edges carry their resolution conditions — and its
 * body's program. A reader (`at`) selects a class by its condition alone; it
 * projects and indexes nothing. What it inlines — parameter schemas, the
 * result inlined and its CEL type — it reads through its own shape lookup and
 * keeps on itself, never on the shared resolution. The plain driver builds the
 * same index over its one configuration, every condition TRUE.
 *
 * Browser-safe: no Node built-ins.
 */
import type { DeclarationRequests } from "./declaration-requests.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { auditCalls, buildCelEnvironment, CEL_ENGINE, isTaggedSentinel, type ModuleCallDispatch } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import { CallableFlagsIndex, type BodyCall, type CallableFlags } from "./callable-flags.js";
import { catalogCallNeedsRuntimeHost } from "./runtime-host-supply.js";
import {
  claimsDeterministic,
  isCallableKind,
  parameterSchemaOf,
  resolveSignature,
  callableBodyField,
  signatureSchemaOf,
  type CallableSignature,
  type SignatureParam,
} from "./callable-signature.js";
import { moduleNamesEnvironment } from "./cel-environment.js";
import { type DefinitionRegistry, reportVaryingShapeCopyRead } from "./definition-registry.js";
import {
  controllerBearingAncestor,
  type DefResolver,
  hasOwnControllerOrTemplate,
  kindRole,
} from "./extends-resolution.js";
import { isForwardedExport, isForwardedShape } from "./forwarded-declaration.js";
import { compileBodyProgram, FunctionBodyEvaluators, type BodyProgram } from "./function-body-evaluator.js";
import type { ShapeResolver } from "./callable-binding.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { importPathOf, importPathThrough, ofInstance } from "./scoped-name-resolver.js";
import {
  declaringModuleKey,
  moduleCallNamesOf,
  ROOT_MODULE_KEY,
  SELF_ALIAS,
  TELO_MODULE_NAME,
} from "./module-call-names.js";
import { isModuleKind } from "./module-kinds.js";
import { classesByContent, PLAIN_READER, type NamedShapeDeclarationAt } from "./named-shape-reader.js";
import { FALSE, TRUE, ConditionSpace, type Condition } from "./presence-condition.js";
import { inlineNamedShapes, jsonSchemaToCelType } from "./schema-compat.js";
import type { NamedShapeLookup } from "./eval-paths.js";
import { splitByReads, type WorldReader } from "./world-reader.js";

/** One parameter as a caller is checked against it. */
export interface FunctionParameter {
  readonly name: string;
  readonly optional: boolean;
  /** The schema an argument must satisfy, named shapes inlined and `nullable`
   *  folded in. Absent when the parameter declares none. */
  readonly schema?: Record<string, any>;
}

/** A module call that names a callable, as one reader reads it. */
export interface ResolvedFunction {
  readonly status: "resolved";
  readonly manifest: ResourceManifest;
  /** Undefined when the callable declares no parameter list: a call then
   *  passes nothing. */
  readonly params: readonly FunctionParameter[];
  /** The result's schema, named shapes inlined and `nullable` folded in. */
  readonly returns?: Record<string, any>;
  /** The result's schema as declared — `nullable` folded in, named shapes
   *  left as references — which the CEL engine reads a call's result through,
   *  to full depth. */
  readonly declaredReturns?: Record<string, any>;
  /** The CEL type a call yields. */
  readonly celType: string;
}

export type FunctionResolution =
  | ResolvedFunction
  | { readonly status: "unresolved"; readonly reason: string }
  | { readonly status: "not-exported"; readonly alias: string; readonly name: string }
  | {
      readonly status: "not-callable";
      readonly manifest: ResourceManifest;
      /** The resource's kind, canonical — as the kernel names it. */
      readonly kind: string;
      readonly role: string | undefined;
    }
  /** Not decidable from this manifest set — nothing is claimed. */
  | { readonly status: "unknown" };

const UNKNOWN = { status: "unknown" } as const;

/** One content a callable declaration takes, and where. */
export interface CallableClass {
  /** The declaration as written. */
  readonly declaration: ResourceManifest;
  readonly index: number;
  readonly condition: Condition;
  /** The declaration as the class decides it: the class's identity. */
  readonly manifest: ResourceManifest;
}

/** A class resolved to a callable: only its declared signature. */
interface SharedFunction {
  readonly status: "resolved";
  readonly class: CallableClass;
  readonly manifest: ResourceManifest;
  readonly signature: CallableSignature;
  /** `returns` as declared, `nullable` folded in, named shapes as references. */
  readonly declaredReturns?: Record<string, any>;
}

type SharedResolution = SharedFunction | Exclude<FunctionResolution, ResolvedFunction>;

/** What `qualified` names where `condition` holds. */
interface ConditionedResolution {
  readonly resolution: SharedResolution;
  readonly condition: Condition;
}

/** The decision part of a class's flags: where it is non-deterministic and
 *  where it needs the running host. */
export interface FlagDecision {
  readonly nondeterministic: Condition;
  readonly needsRuntimeHost: Condition;
}

/** The callable declarations an index is built over. */
export interface CallableSource {
  readonly space: ConditionSpace;
  /** The configurations kept. */
  readonly universe: Condition;
  /** Every declaration, in written order. */
  readonly declarations: readonly NamedShapeDeclarationAt[];
  /** A class's content as an analysis reads it, where its declarations are
   *  read as written: its signature's shape references made canonical. */
  readonly normalize?: (projected: ResourceManifest) => ResourceManifest;
}

/** What an index resolves kinds and module names in. */
export interface FunctionIndexScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
}

const NO_CHOICE = new ConditionSpace([]);

/** One configuration's declarations, every condition TRUE: the plain driver's. */
export function plainCallables(requests: DeclarationRequests): CallableSource {
  return {
    space: NO_CHOICE,
    universe: TRUE,
    declarations: requests.callables().map((manifest) => ({ manifest, condition: TRUE, project: () => manifest })),
  };
}

/** Of `declared`, one name's declarations, those of the module instance at `importPath`. */
function declaredAt(declared: readonly NamedShapeDeclarationAt[], importPath: readonly string[] | undefined): NamedShapeDeclarationAt[] {
  const instance = new Set(ofInstance(declared.map((each) => each.manifest), importPath));
  return declared.filter((each) => instance.has(each.manifest));
}

export type CallableDerivation = "signature" | "flags" | "body";

let indexObserver: (() => void) | undefined;
let derivationObserver: ((kind: CallableDerivation, name: string, index: number) => void) | undefined;

/** Observe every function index built until the returned function is called. */
export function observeFunctionIndexes(listener: () => void): () => void {
  indexObserver = listener;
  return () => {
    if (indexObserver === listener) indexObserver = undefined;
  };
}

/** Observe every derivation over a callable class until the returned function
 *  is called. */
export function observeCallableDerivations(
  listener: (kind: CallableDerivation, name: string, index: number) => void,
): () => void {
  derivationObserver = listener;
  return () => {
    if (derivationObserver === listener) derivationObserver = undefined;
  };
}

let parseEnv: ReturnType<typeof buildCelEnvironment> | undefined;

export class ModuleFunctionIndex {
  /** Every declaration by owning module (the entry's own under the root key) and
   *  name. */
  private readonly declared = new Map<string, Map<string, NamedShapeDeclarationAt[]>>();
  /** Exported instances forwarded from a dependency, by module and name — one
   *  per instance of a module imported several times. */
  private readonly exported = new Map<string, Map<string, NamedShapeDeclarationAt[]>>();
  private readonly imports = new Map<string, Map<string, ResourceManifest>>();
  private readonly memo = new Map<string, readonly ConditionedResolution[]>();
  private readonly callableNames = new Map<string, readonly string[]>();
  private readonly classMemo = new Map<NamedShapeDeclarationAt, readonly CallableClass[]>();
  private readonly classByManifest = new WeakMap<ResourceManifest, CallableClass>();
  private readonly shared = new WeakMap<CallableClass, SharedResolution>();
  private readonly calls = new WeakMap<ResourceManifest, readonly BodyCall[] | null>();
  private readonly decisions = new WeakMap<CallableClass, FlagDecision>();
  private readonly programs = new WeakMap<ResourceManifest, BodyProgram | null>();
  private readonly resolveDef: DefResolver;
  private readonly space: ConditionSpace;

  constructor(
    private readonly source: CallableSource,
    private readonly scope: FunctionIndexScope,
  ) {
    indexObserver?.();
    this.space = source.space;
    const { defs, aliases, aliasesByModule } = scope;
    this.resolveDef = (kind, from) => {
      const moduleScope = moduleAliasScope(from?.metadata, aliases, aliasesByModule as Map<string, AliasResolver>);
      return defs.resolve(kind) ?? defs.resolve(moduleScope.resolveKind(kind) ?? kind);
    };
    for (const declaration of source.declarations) {
      const m = declaration.manifest;
      const name = m.metadata?.name;
      if (typeof name !== "string" || !name || isModuleKind(m.kind as string)) continue;
      if (isForwardedShape(m)) continue;
      const module = this.moduleKeyOf(m);
      if (isForwardedExport(m)) {
        // Keyed by the module that EXPORTS it, which a re-export's copy is
        // stamped with — not by the module that declared it, which is where its
        // own names resolve and which a re-export does not change.
        const exporter = (m.metadata as { module?: unknown } | undefined)?.module;
        const byName = bucket(this.exported, typeof exporter === "string" && exporter ? exporter : module);
        byName.set(name, [...(byName.get(name) ?? []), declaration]);
        // An export is still a declaration of the module that wrote it, so its
        // own `Self.` and module-name calls — a rule condition's above all —
        // reach it in an importer's analysis. A re-export's copy is not: it is
        // no declaration of the re-exporter.
        const declarer = (m.metadata as { declaringModule?: unknown } | undefined)?.declaringModule;
        if (declarer !== undefined && declarer !== exporter) continue;
      }
      if (m.kind === "Telo.Import") bucket(this.imports, module).set(name, m);
      const byName = bucket(this.declared, module);
      byName.set(name, [...(byName.get(name) ?? []), declaration]);
    }
  }

  /** A reader selecting each class where `read` holds, inlining through
   *  `lookup` — the registry's by default. `offers`, where given, is which
   *  names a namespace lists. */
  at(
    read: WorldReader<Condition>,
    options: { readonly lookup?: NamedShapeLookup; readonly offers?: (name: string) => boolean } = {},
  ): FunctionReader {
    return new FunctionReader(this, read, options.lookup ?? this.scope.defs.shapeLookup, options.offers);
  }

  /** The plain driver's reader: every condition holds. */
  plain(lookup?: NamedShapeLookup): FunctionReader {
    return this.at(PLAIN_READER, lookup ? { lookup } : {});
  }

  /** The module a manifest's names are written in, the entry's own collapsed to
   *  one key — they share one alias table. */
  moduleKeyOf(manifest: ResourceManifest): string {
    const key = declaringModuleKey(manifest);
    return key === ROOT_MODULE_KEY || this.scope.rootModules.has(key) ? ROOT_MODULE_KEY : key;
  }

  /** The kind a resource is declared as, resolved in its declaring module. */
  definitionOf(manifest: ResourceManifest): ResourceDefinition | undefined {
    return this.resolveDef(manifest.kind as string, manifest as unknown as ResourceDefinition);
  }

  /** Whether `manifest` is a function — a resource whose kind is callable. A
   *  function publishes no reading, so it is not a name `resources` holds. */
  isFunction(manifest: ResourceManifest): boolean {
    const definition = this.definitionOf(manifest);
    return !!definition && isCallableKind(definition, this.resolveDef);
  }

  /**
   * What a callable computes its result from — the value of the field its kind
   * annotates `x-telo-returns-from`, with its CEL source when it is an
   * expression — or undefined when its kind declares no such field, which is what
   * makes it NATIVE: its result comes from code the analyzer never has. A body
   * written as a literal has no source, calls nothing and is its own result.
   */
  bodyOf(manifest: ResourceManifest): { readonly value: unknown; readonly source?: string } | undefined {
    const field = callableBodyField(this.definitionOf(manifest), this.resolveDef);
    if (field === undefined) return undefined;
    const value = (manifest as unknown as Record<string, unknown>)[field];
    if (isCompiledValue(value) && typeof value.source === "string") {
      return { value, source: value.source };
    }
    if (isTaggedSentinel(value) && value.engine === CEL_ENGINE) {
      return { value, source: value.source };
    }
    return { value };
  }

  /** The signature in force for a callable resource. */
  signatureOf(manifest: ResourceManifest): CallableSignature {
    const known = this.classByManifest.get(manifest);
    const resolution = known && this.classify(known);
    if (resolution?.status === "resolved") return resolution.signature;
    return resolveSignature(manifest, this.definitionOf(manifest), this.resolveDef);
  }

  /** What a native callable claims: the `deterministic` of the definition whose
   *  controller it runs — its own kind's, or the controller-bearing ancestor it
   *  inherits the controller (and with it the claim) from. Absent is false. */
  claimsDeterministic(manifest: ResourceManifest): boolean {
    const definition = this.definitionOf(manifest);
    const implementer = hasOwnControllerOrTemplate(definition)
      ? definition
      : controllerBearingAncestor(definition, this.resolveDef);
    return claimsDeterministic(implementer);
  }

  /** Whether `manifest` is written in one of the entry's own modules. */
  isOwned(manifest: ResourceManifest): boolean {
    return this.moduleKeyOf(manifest) === ROOT_MODULE_KEY;
  }

  /** The class `manifest` is the identity of, if it is one. */
  classOf(manifest: ResourceManifest): CallableClass | undefined {
    return this.classByManifest.get(manifest);
  }

  /** What `qualified`, written in `caller`'s module, names, and where. */
  resolutions(caller: ResourceManifest, qualified: string): readonly ConditionedResolution[] {
    const module = this.moduleKeyOf(caller);
    // The instance a call is written in decides which instance of a module it
    // imports several times it reaches.
    const key = `${module}\0${(importPathOf(caller) ?? []).join("/")}\0${qualified}`;
    let resolutions = this.memo.get(key);
    if (!resolutions) {
      resolutions = this.resolveUncached(caller, module, qualified);
      this.memo.set(key, resolutions);
    }
    return resolutions;
  }

  /**
   * What a key reading the call `qualified`, written in `caller`, holds of its
   * callee where `read` holds, beyond the callee's signature: the resolution's
   * class and its flags' decision and, where the callee is non-deterministic,
   * the chain a message names — split only where that text differs.
   */
  callClassAt(caller: ResourceManifest, qualified: string, read: WorldReader<Condition>): { text: string; condition: Condition } {
    const { space } = this;
    for (const { resolution, condition } of this.resolutions(caller, qualified)) {
      if (!read.holds(condition)) continue;
      if (resolution.status !== "resolved") return { text: JSON.stringify([qualified, resolution.status]), condition };
      const decision = this.decisionOf(resolution.class);
      const nondeterministic = read.holds(decision.nondeterministic);
      const needsRuntimeHost = read.holds(decision.needsRuntimeHost);
      const cell = space.and(
        condition,
        space.and(
          nondeterministic ? decision.nondeterministic : space.not(decision.nondeterministic),
          needsRuntimeHost ? decision.needsRuntimeHost : space.not(decision.needsRuntimeHost),
        ),
      );
      const head = [qualified, resolution.class.declaration.metadata?.name, resolution.class.index, nondeterministic, needsRuntimeHost];
      if (!nondeterministic) return { text: JSON.stringify(head), condition: cell };
      for (const part of splitByReads(space, cell, (at) => this.at(at).ofCall(caller, qualified)?.nondeterministicVia.join(" → "))) {
        if (read.holds(part.condition)) return { text: JSON.stringify([...head, part.value]), condition: part.condition };
      }
      throw new Error(`internal: no chain of '${qualified}' holds where it is read.`);
    }
    throw new Error(`internal: no resolution of '${qualified}' holds where it is read.`);
  }

  /** The names `<receiver>.` may name from `caller`'s module, in declaration
   *  order: the module's own through `Self` or its own name, an import's
   *  exports through its alias. */
  /** The names of {@link namesThrough} some declaration of which may be a
   *  function — its kind callable, or chosen — in the same order: the only
   *  names a namespace can offer, read off kinds alone. */
  callableNamesThrough(caller: ResourceManifest, receiver: string): readonly string[] {
    const module = this.moduleKeyOf(caller);
    const key = `${module}\0${(importPathOf(caller) ?? []).join("/")}\0${receiver}`;
    let known = this.callableNames.get(key);
    if (!known) {
      const ownNames = module === ROOT_MODULE_KEY ? this.scope.rootModules : new Set<string>([module]);
      const own = receiver === SELF_ALIAS || ownNames.has(receiver);
      const source = own ? module : moduleAliasScope(caller.metadata, this.scope.aliases, this.scope.aliasesByModule as Map<string, AliasResolver>).moduleForAlias(receiver);
      const byName = source === undefined ? undefined : (own ? this.declared : this.exported).get(source);
      const names: string[] = [];
      for (const name of this.namesThrough(caller, receiver)) {
        if ((byName?.get(name) ?? []).some((each) => this.mayBeFunction(each.manifest))) names.push(name);
      }
      this.callableNames.set(key, (known = names));
    }
    return known;
  }

  /** Whether a class of `manifest` may resolve to a function: its kind is
   *  callable, or a choice decides it. */
  private mayBeFunction(manifest: ResourceManifest): boolean {
    if (typeof manifest.kind !== "string") return true;
    const definition = this.resolveDef(manifest.kind, manifest as unknown as ResourceDefinition);
    return !!definition && isCallableKind(definition, this.resolveDef);
  }

  namesThrough(caller: ResourceManifest, receiver: string): Iterable<string> {
    const module = this.moduleKeyOf(caller);
    const ownNames = module === ROOT_MODULE_KEY ? this.scope.rootModules : new Set<string>([module]);
    if (receiver === SELF_ALIAS || ownNames.has(receiver)) return this.declared.get(module)?.keys() ?? [];
    const scope = moduleAliasScope(caller.metadata, this.scope.aliases, this.scope.aliasesByModule as Map<string, AliasResolver>);
    const source = scope.moduleForAlias(receiver);
    return source ? (this.exported.get(source)?.keys() ?? []) : [];
  }

  /** The classes of one declaration, enumerated once. */
  private classesOf(declaration: NamedShapeDeclarationAt): readonly CallableClass[] {
    const known = this.classMemo.get(declaration);
    if (known) return known;
    const { space, universe, normalize } = this.source;
    const classes = classesByContent(space, universe, new Map(), (read) => {
      if (!read.holds(declaration.condition)) return undefined;
      const projected = declaration.project(read);
      return projected && normalize ? normalize(projected) : projected;
    }).map((each): CallableClass => ({
      declaration: declaration.manifest,
      index: each.index,
      condition: each.condition,
      manifest: each.value,
    }));
    for (const each of classes) this.classByManifest.set(each.manifest, each);
    this.classMemo.set(declaration, classes);
    return classes;
  }

  /** `candidates` in written order, the i-th under its presence and none of the
   *  earlier ones', each by its classes; `otherwise` where none is present. */
  private conditioned(
    candidates: readonly NamedShapeDeclarationAt[],
    otherwise: SharedResolution,
  ): ConditionedResolution[] {
    const { space } = this;
    const out: ConditionedResolution[] = [];
    let remaining: Condition = TRUE;
    for (const candidate of candidates) {
      if (remaining === FALSE) break;
      for (const each of this.classesOf(candidate)) {
        const condition = space.and(each.condition, remaining);
        if (condition !== FALSE) out.push({ resolution: this.classify(each), condition });
      }
      remaining = space.and(remaining, space.not(candidate.condition));
    }
    if (remaining !== FALSE) out.push({ resolution: otherwise, condition: remaining });
    return out;
  }

  private resolveUncached(caller: ResourceManifest, module: string, qualified: string): ConditionedResolution[] {
    const dot = qualified.indexOf(".");
    const receiver = qualified.slice(0, dot);
    const name = qualified.slice(dot + 1);
    const owned = module === ROOT_MODULE_KEY;

    if (receiver === TELO_MODULE_NAME) {
      return [{ resolution: { status: "unresolved", reason: "no built-in module declares a function resource." }, condition: TRUE }];
    }

    const ownNames = owned ? this.scope.rootModules : new Set<string>([module]);
    if (receiver === SELF_ALIAS || ownNames.has(receiver)) {
      const declared = this.declared.get(module)?.get(name) ?? [];
      const own = declaredAt(declared, importPathOf(caller));
      return this.conditioned(
        own.length > 0 ? own : declared,
        owned ? { status: "unresolved", reason: `this module declares no resource named '${name}'.` } : UNKNOWN,
      );
    }

    const scope = moduleAliasScope(caller.metadata, this.scope.aliases, this.scope.aliasesByModule as Map<string, AliasResolver>);
    const targetModule = scope.moduleForAlias(receiver);
    const importDoc = this.imports.get(module)?.get(receiver);
    if (!targetModule) {
      // The name set a call resolves through is the module's own `imports:`
      // keys, so a receiver that is none of them does not reach here. One whose
      // import did not resolve registered no alias, and that failure is its own
      // diagnostic.
      return [
        {
          resolution: importDoc !== undefined ? UNKNOWN : { status: "unresolved", reason: `'${receiver}' is not an import of this module.` },
          condition: TRUE,
        },
      ];
    }
    const exports = this.exported.get(targetModule)?.get(name) ?? [];
    const declared = (importDoc?.metadata as { declaredResources?: unknown } | undefined)?.declaredResources;
    const otherwise: SharedResolution = !Array.isArray(declared)
      ? UNKNOWN
      : declared.includes(name)
        ? { status: "not-exported", alias: receiver, name }
        : { status: "unresolved", reason: `the library imported as '${receiver}' declares no resource named '${name}'.` };
    return this.conditioned(declaredAt(exports, importPathThrough(caller, receiver)), otherwise);
  }

  /** What one class is, memoised by its identity. */
  private classify(each: CallableClass): SharedResolution {
    const known = this.shared.get(each);
    if (known) return known;
    const target = each.manifest;
    const definition = this.resolveDef(target.kind as string, target as unknown as ResourceDefinition);
    let resolution: SharedResolution;
    if (!definition) resolution = UNKNOWN;
    else if (!isCallableKind(definition, this.resolveDef)) {
      resolution = {
        status: "not-callable",
        manifest: target,
        kind: `${definition.metadata?.module}.${definition.metadata?.name}`,
        role: kindRole(definition, this.resolveDef),
      };
    } else {
      derivationObserver?.("signature", String(each.declaration.metadata?.name), each.index);
      const signature = resolveSignature(target, definition, this.resolveDef);
      const returnsSchema = signature.returns?.schema;
      const declaredReturns =
        returnsSchema && typeof returnsSchema === "object" && !Array.isArray(returnsSchema)
          ? signatureSchemaOf({ ...signature.returns, schema: returnsSchema as Record<string, any> })
          : undefined;
      resolution = { status: "resolved", class: each, manifest: target, signature, ...(declaredReturns ? { declaredReturns } : {}) };
    }
    this.shared.set(each, resolution);
    return resolution;
  }

  /** The calls a callable's body makes, in written order; undefined for a
   *  native callable, empty for a literal body or one that does not parse. */
  bodyCallsOf(manifest: ResourceManifest): readonly BodyCall[] | undefined {
    if (this.calls.has(manifest)) return this.calls.get(manifest) ?? undefined;
    const body = this.bodyOf(manifest);
    let calls: readonly BodyCall[] | null = null;
    if (body) {
      calls = [];
      if (body.source !== undefined) {
        parseEnv ??= buildCelEnvironment();
        // Read against the declaring module's own names: a call whose receiver
        // is one of them reaches another module's function.
        const env = moduleNamesEnvironment(parseEnv, moduleCallNamesOf(this.scope.moduleCallNames, manifest));
        const parsed = env.parse(body.source);
        // A body that does not parse is `CEL_SYNTAX_ERROR`'s to report, and
        // calls nothing anything could evaluate.
        if (parsed.diagnostics.length === 0) calls = auditCalls(body.source, parsed.root, env).calls;
      }
    }
    this.calls.set(manifest, calls);
    return calls ?? undefined;
  }

  /**
   * The decision part of a class's flags, memoised per class: the least
   * fixpoint over the class nodes it reaches, a class non-deterministic where
   * a leaf it calls is or where a callee class reached through an edge is, each
   * edge held where its resolution does.
   */
  decisionOf(each: CallableClass): FlagDecision {
    const known = this.decisions.get(each);
    if (known) return known;
    const { space } = this;
    type Node = { readonly class: CallableClass; n: Condition; h: Condition; readonly edges: { to: CallableClass; condition: Condition }[] };
    const nodes = new Map<CallableClass, Node>();
    const callers = new Map<CallableClass, Node[]>();
    const pending: CallableClass[] = [each];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (nodes.has(current) || this.decisions.has(current)) continue;
      const node: Node = { class: current, n: FALSE, h: FALSE, edges: [] };
      nodes.set(current, node);
      const calls = this.bodyCallsOf(current.manifest);
      if (!calls) {
        node.h = TRUE;
        node.n = this.claimsDeterministic(current.manifest) ? FALSE : TRUE;
        continue;
      }
      for (const call of calls) {
        if (!call.moduleCall) {
          if (call.deterministic === false) node.n = TRUE;
          if (call.hostBacked === true && catalogCallNeedsRuntimeHost(call.name)) node.h = TRUE;
          continue;
        }
        for (const { resolution, condition } of this.resolutions(current.manifest, call.name)) {
          if (resolution.status !== "resolved") {
            // A call reaching no function makes no promise either way.
            node.n = space.or(node.n, condition);
            node.h = space.or(node.h, condition);
            continue;
          }
          node.edges.push({ to: resolution.class, condition });
          if (!this.decisions.has(resolution.class)) pending.push(resolution.class);
        }
      }
    }
    for (const node of nodes.values()) {
      for (const edge of node.edges) {
        const list = callers.get(edge.to) ?? [];
        list.push(node);
        callers.set(edge.to, list);
      }
    }
    const valueOf = (target: CallableClass) => {
      const done = this.decisions.get(target);
      if (done) return { n: done.nondeterministic, h: done.needsRuntimeHost };
      return nodes.get(target)!;
    };
    // Each node's own leaves first, then grown along its edges until nothing
    // grows.
    const queue = [...nodes.values()];
    for (const node of nodes.values()) {
      for (const edge of node.edges) {
        const callee = valueOf(edge.to);
        node.n = space.or(node.n, space.and(edge.condition, callee.n));
        node.h = space.or(node.h, space.and(edge.condition, callee.h));
      }
    }
    while (queue.length > 0) {
      const node = queue.pop()!;
      for (const caller of callers.get(node.class) ?? []) {
        let n = caller.n;
        let h = caller.h;
        for (const edge of caller.edges) {
          if (edge.to !== node.class) continue;
          n = space.or(n, space.and(edge.condition, node.n));
          h = space.or(h, space.and(edge.condition, node.h));
        }
        if (n !== caller.n || h !== caller.h) {
          caller.n = n;
          caller.h = h;
          queue.push(caller);
        }
      }
    }
    for (const node of nodes.values()) {
      derivationObserver?.("flags", String(node.class.declaration.metadata?.name), node.class.index);
      this.decisions.set(node.class, { nondeterministic: node.n, needsRuntimeHost: node.h });
    }
    return this.decisions.get(each)!;
  }

  /** A callable's body program, memoised per class. */
  programOf(manifest: ResourceManifest): BodyProgram | undefined {
    if (this.programs.has(manifest)) return this.programs.get(manifest) ?? undefined;
    const each = this.classByManifest.get(manifest);
    if (each) derivationObserver?.("body", String(each.declaration.metadata?.name), each.index);
    const program = compileBodyProgram(this.bodyOf(manifest), moduleCallNamesOf(this.scope.moduleCallNames, manifest));
    this.programs.set(manifest, program ?? null);
    return program;
  }

  get moduleCallNames(): ReadonlyMap<string, ReadonlySet<string>> {
    return this.scope.moduleCallNames;
  }

  get registry(): DefinitionRegistry {
    return this.scope.defs;
  }
}

/**
 * One reading of the shared index: each name's class selected where `read`
 * holds — never projected, never indexed — its signature inlined through
 * `lookup` and kept here.
 */
export class FunctionReader {
  private readonly views = new WeakMap<SharedFunction, InlinedView>();
  private flagsMemo: CallableFlagsIndex | undefined;
  private evaluatorsMemo: FunctionBodyEvaluators | undefined;

  constructor(
    private readonly index: ModuleFunctionIndex,
    private readonly read: WorldReader<Condition>,
    private readonly lookup: NamedShapeLookup,
    private readonly offers?: (name: string) => boolean,
  ) {}

  moduleKeyOf(manifest: ResourceManifest): string {
    return this.index.moduleKeyOf(manifest);
  }

  isFunction(manifest: ResourceManifest): boolean {
    return this.index.isFunction(manifest);
  }

  definitionOf(manifest: ResourceManifest): ResourceDefinition | undefined {
    return this.index.definitionOf(manifest);
  }

  bodyOf(manifest: ResourceManifest): { readonly value: unknown; readonly source?: string } | undefined {
    return this.index.bodyOf(manifest);
  }

  bodyCallsOf(manifest: ResourceManifest): readonly BodyCall[] | undefined {
    return this.index.bodyCallsOf(manifest);
  }

  signatureOf(manifest: ResourceManifest): CallableSignature {
    return this.index.signatureOf(manifest);
  }

  claimsDeterministic(manifest: ResourceManifest): boolean {
    return this.index.claimsDeterministic(manifest);
  }

  isOwned(manifest: ResourceManifest): boolean {
    return this.index.isOwned(manifest);
  }

  programOf(manifest: ResourceManifest): BodyProgram | undefined {
    return this.index.programOf(manifest);
  }

  /** What `qualified`, written in `caller`'s module, names here. */
  resolve(caller: ResourceManifest, qualified: string): FunctionResolution {
    const resolution = this.selected(caller, qualified);
    return resolution.status === "resolved" ? this.viewOf(resolution) : resolution;
  }

  private selected(caller: ResourceManifest, qualified: string): SharedResolution {
    for (const each of this.index.resolutions(caller, qualified)) {
      if (this.read.holds(each.condition)) return each.resolution;
    }
    throw new Error(`internal: no resolution of '${qualified}' holds where it is read.`);
  }

  /**
   * The functions `<receiver>.` may name from `caller`'s module, in declaration
   * order: the module's own callables through `Self` or its own name, an
   * import's exported callables through its alias. Each is resolved through
   * {@link resolve}, so what is offered is exactly what a call resolves to.
   */
  callablesThrough(caller: ResourceManifest, receiver: string): Array<{ name: string; function: ResolvedFunction }> {
    const out: Array<{ name: string; function: ResolvedFunction }> = [];
    for (const name of this.index.callableNamesThrough(caller, receiver)) {
      if (this.offers && !this.offers(name)) continue;
      const resolution = this.resolve(caller, `${receiver}.${name}`);
      if (resolution.status === "resolved") out.push({ name, function: resolution });
    }
    return out;
  }

  /** The decision part of `manifest`'s flags here: its class's, or — for a
   *  declaration that is no class (a key's own copy) — its own calls'. */
  decisionOf(manifest: ResourceManifest): { readonly deterministic: boolean; readonly needsRuntimeHost: boolean } {
    const each = this.index.classOf(manifest);
    if (each) {
      const decision = this.index.decisionOf(each);
      return { deterministic: !this.read.holds(decision.nondeterministic), needsRuntimeHost: this.read.holds(decision.needsRuntimeHost) };
    }
    const calls = this.index.bodyCallsOf(manifest);
    if (!calls) return { deterministic: this.index.claimsDeterministic(manifest), needsRuntimeHost: true };
    let deterministic = true;
    let needsRuntimeHost = false;
    for (const call of calls) {
      if (!call.moduleCall) {
        if (call.deterministic === false) deterministic = false;
        if (call.hostBacked === true && catalogCallNeedsRuntimeHost(call.name)) needsRuntimeHost = true;
        continue;
      }
      const resolution = this.selected(manifest, call.name);
      const callee =
        resolution.status === "resolved" ? this.decisionOf(resolution.manifest) : { deterministic: false, needsRuntimeHost: true };
      if (!callee.deterministic) deterministic = false;
      if (callee.needsRuntimeHost) needsRuntimeHost = true;
    }
    return { deterministic, needsRuntimeHost };
  }

  /** Each function's determinism and host-backedness here, with the chain to
   *  the leaf deciding each. */
  get flags(): CallableFlagsIndex {
    return (this.flagsMemo ??= new CallableFlagsIndex(this, this.index.moduleCallNames));
  }

  /** The flags of what `qualified`, written in `caller`'s module, reaches. */
  ofCall(caller: ResourceManifest, qualified: string): CallableFlags | undefined {
    return this.flags.ofCall(caller, qualified);
  }

  /** The table an expression written in `caller`'s module dispatches its
   *  module calls through, when the analyzer evaluates it. */
  dispatchFor(caller: ResourceManifest, resolveRef?: ShapeResolver): ModuleCallDispatch {
    this.evaluatorsMemo ??= new FunctionBodyEvaluators(this, this.flags, resolveRef ?? ((ref) => this.index.registry.schemaForId(ref)));
    return this.evaluatorsMemo.dispatchFor(caller);
  }

  private viewOf(shared: SharedFunction): ResolvedFunction {
    const registry = this.index.registry;
    const known = this.views.get(shared);
    if (known) {
      // A varying shape inlined by one reader, or while one layer was open,
      // answers there alone: served anywhere else, it is a read the
      // named-shape reader did not answer.
      if (known.reader !== this || (known.layer !== undefined && known.layer !== registry.shapeLayerIdentity)) {
        for (const id of known.varying) reportVaryingShapeCopyRead(id);
      }
      return known.view;
    }
    const { signature, declaredReturns } = shared;
    const lookup = this.lookup;
    const inlined: InlinedView = { view: undefined as unknown as ResolvedFunction, reader: this, varying: new Set() };
    const inline = (schema: Record<string, any>) => {
      inlined.layer = registry.shapeLayerIdentity;
      return inlineNamedShapes(schema, (id) => {
        if (registry.isWithheldShape(id)) inlined.varying.add(id);
        return lookup(id);
      });
    };
    const served = <T>(value: T): T => {
      if (inlined.layer !== undefined && inlined.layer !== registry.shapeLayerIdentity) {
        for (const id of inlined.varying) reportVaryingShapeCopyRead(id);
      }
      return value;
    };
    let params: readonly FunctionParameter[] | undefined;
    let returns: { readonly schema?: Record<string, any> } | undefined;
    const inlinedReturns = () =>
      (returns ??= declaredReturns
        ? { schema: signatureSchemaOf({ ...signature.returns, schema: inline(signature.returns!.schema as Record<string, any>) }) }
        : {}).schema;
    // The named shapes a signature names are read only when a reader asks.
    const view: ResolvedFunction = {
      status: "resolved",
      manifest: shared.manifest,
      get params() {
        return served((params ??= (signature.params ?? []).map((param: SignatureParam, index): FunctionParameter => {
          const schema = parameterSchemaOf({ ...param, optional: false }, inline);
          return {
            name: typeof param.name === "string" ? param.name : `#${index}`,
            optional: param.optional === true,
            ...(schema ? { schema } : {}),
          };
        })));
      },
      get returns() {
        return served(inlinedReturns());
      },
      ...(declaredReturns ? { declaredReturns } : {}),
      get celType() {
        const inlined = served(inlinedReturns());
        return inlined ? jsonSchemaToCelType(inlined) : "dyn";
      },
    };
    inlined.view = view;
    this.views.set(shared, inlined);
    return view;
  }
}

/** A reader's view of one function, with what inlining it read: the reader and
 *  the layer it was inlined in, and the varying shapes it inlined. */
interface InlinedView {
  view: ResolvedFunction;
  readonly reader: FunctionReader;
  layer?: object;
  readonly varying: Set<string>;
}

function bucket<V>(map: Map<string, Map<string, V>>, key: string): Map<string, V> {
  let inner = map.get(key);
  if (!inner) map.set(key, (inner = new Map()));
  return inner;
}
