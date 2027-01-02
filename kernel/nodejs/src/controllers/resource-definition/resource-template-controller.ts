import type {
  CompiledValue,
  ControllerInstance,
  EvaluationContext,
  InvokeContext,
  ResourceContext,
  ResourceInstance,
} from "@telorun/sdk";
import {
  acceptsRole,
  celEvalModeAt,
  celEvalSites,
  dispatchTargetsOf,
  quotedKindList,
  declaredCelViewAt,
  declaredViewPaths,
  implicitEvalSites,
  mergeCelEvalSites,
  NO_CEL_EVAL_SITES,
  observedEntryReads,
  reportsFromInit,
  resolvedReference,
  schemaDefaults,
  schemaIfJudgement,
  shapeNodeValidator,
  forwardKeys,
  readForwardPath,
  holdsTemplateConstructs,
  isWithinSlot,
  stepValueSlots,
  templateTargetsOf,
  type CelEvalSites,
  type ExpansionSite,
  type ReachSite,
  type NamedShapeLookup,
  type EffectiveKind,
  type ResolvedReference,
  type TemplateDispatchKey,
} from "@telorun/analyzer";
import {
  canonicalTypeSchemaId,
  hostValueOf,
  isCompiledValue,
  RuntimeError,
  type ResourceDefinition,
  type ResourceManifest,
} from "@telorun/sdk";
import { refSentinelTarget } from "@telorun/sdk";
import { expansionBody, expansionTagOf, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { entryPointOfInstance, roleOfInstance } from "../../instance-entry-point.js";
import { celSelfView } from "../../evaluation-context.js";
import {
  provenanceAlong,
  recordTextProvenance,
  TextProvenance,
  textProvenanceOf,
} from "../../text-records.js";
import {
  refuseComputedRefSlots,
  type RefPositionHost,
} from "../../refuse-computed-ref-slots.js";
import { declarationOfInstance } from "../../instance-declaration.js";
import type { EvaluationContext as KernelEvaluationContext } from "../../evaluation-context.js";
import type { ModuleContext } from "../../module-context.js";
import type { ResourceContextImpl } from "../../resource-context.js";
import { declaringContextOf } from "./declaring-context.js";
import { forwardedValue } from "../../reference-crossing.js";
import {
  closedBindingsOf,
  expandTemplateInstance,
  type InstanceExpansionInputs,
} from "./template-instance-expansion.js";
import { TemplateBodyResources, type FamilyPlace } from "../../template-body-resources.js";
import { recordTemplateBody } from "../../template-body-contexts.js";
import { recordForwardedPlaces, type ForwardedPlace, type WrittenPlace } from "../../written-places.js";
import { refuseWrittenStamps } from "../../metadata-stamp-refusals.js";

/**
 * WHICH NODES OF A TEMPLATE BODY SURVIVE init() UNEXPANDED.
 *
 * A `resources:` entry is a DECLARATION of another kind, and that kind decides
 * when each of its fields is evaluated: an `x-telo-eval: runtime` field, or any
 * field under a CEL-bearing region (an `x-telo-context`, an error branch, a step
 * field the step engine evaluates), is evaluated by the child's OWN controller
 * against a scope only it can build. Those nodes must reach the child compiled.
 *
 * Read off the nested kind's schema through the eval-mode question both halves
 * share (`celEvalModeAt`), never off a list of variable names. The name list —
 * `request`, `result`, `steps`, `error` — was the reason a body could not read the call's own arguments (`inputs`) or an
 * iteration's element (`item`): those two names were simply absent from it, so
 * such a node was expanded at init() against a scope where they do not exist and
 * failed with `Unknown variable: inputs`. A list has to be extended for every
 * name any kind ever binds; the annotations already say where evaluation
 * happens.
 */
/** True when a node at `path` inside a body is evaluated by the child's own
 *  controller rather than at the template's init(): per call (`runtime`, a
 *  region, a step engine's field), or never by the kernel (an accessor the
 *  child's creation delivers, a delegated field it hands on as written). The
 *  analyzer's eval-mode question, so a step body's boundary holds here too. */
function isDeferredPath(sites: CelEvalSites, path: string): boolean {
  const mode = celEvalModeAt(sites, path);
  return mode === "runtime" || mode === "accessor" || mode === "delegated";
}

/**
 * True when an expression reads anything other than `self`. A deferred node that
 * names only `self` is still resolved at `init()`: `self` is fixed for the life
 * of the instance, so expanding it there costs nothing and keeps a `self`-built
 * literal (a SQL string, a route path) a literal.
 *
 * Read off the AST-derived roots the compile step stamps, never off the source
 * text. A regex over the source both over- and under-matches — it fires on a
 * word inside a string literal and misses a bare `${{ item }}` with no member
 * access — and there is nothing to fall back FOR: every built-in engine carries
 * `refs` through. An engine that surfaces none is treated as reading nothing but
 * `self`, which resolves it at `init()` and fails loudly there rather than
 * silently deferring a node the child cannot evaluate.
 */
function referencesBeyondSelf(value: CompiledValue): boolean {
  // A volatile call (`uuidv4()`) reads nothing, yet expanding it at init() would
  // freeze one value into every later evaluation. A module call may be just as
  // volatile — its determinism is the callee's, unknown at compile — and the
  // child reaches the same dispatch table, so it is left to the child too.
  return (
    value.volatile === true ||
    (value.calls?.length ?? 0) > 0 ||
    (value.refs ?? []).some((r) => r !== "self")
  );
}

/** True when an expression reads `resources`. */
function readsResources(value: CompiledValue): boolean {
  return (value.refs ?? []).includes("resources");
}

/** The name of every family a body's `resources:` declares — a `!for-each`
 *  at a declaration position, through the `!if` / `!switch` choosing it —
 *  whatever its loop yields, so one that yields nothing is still a family. */
function declaredFamilyNames(resources: unknown): string[] {
  const names: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const tag = expansionTagOf(value);
    if (tag === "for-each") {
      const name = (expansionBody(value as never).metadata as { name?: unknown } | undefined)?.name;
      if (typeof name === "string") names.push(name);
      return;
    }
    if (tag !== undefined) {
      for (const member of Object.values(expansionBody(value as never))) visit(member);
      return;
    }
    // A declaration names no family; a case map holds declarations.
    if (!value || typeof value !== "object" || isCompiledValue(value) || isTaggedSentinel(value) || "kind" in value) {
      return;
    }
    for (const member of Object.values(value)) visit(member);
  };
  visit(resources);
  return names;
}

/** What a nested kind's schema says about one body entry: where its own
 *  controller evaluates CEL, and the author-facing schema its step bodies are
 *  read through. */
interface NestedKindReading {
  sites: CelEvalSites;
  schema: Record<string, any> | undefined;
}

const UNKNOWN_NESTED_KIND: NestedKindReading = { sites: NO_CEL_EVAL_SITES, schema: undefined };

/** What the kernel's resource context offers a template controller. */
export interface TemplateHost {
  readonly shapeLookup: NamedShapeLookup;
  /** The constructs of a definition's body the position reader accepted. */
  expansionSitesOf(definition: Record<string, unknown>): ReadonlyMap<unknown, ExpansionSite>;
  referenceSitesOf(resource: ResourceManifest): ReachSite[];
  /** The definitions and alias tables the expansion reads kinds through. */
  analysisContext(): InstanceExpansionInputs["analysis"];
  /** A declaration as a read past a reference sees it: a named shape with its
   *  `extends` folded. */
  readAcrossReference(declaration: ResourceManifest): ResourceManifest;
  /** What a registered definition means along `extends`. */
  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined;
}

/** Reports the resources: entries available to dispatch against, by EXPANDED
 *  name and kind — an entry may still be named by a CEL template, so the raw
 *  node is not what a dispatch target is compared against. Used in error
 *  messages to guide the developer back to the template's `resources:` array
 *  when a dispatch target doesn't match. */
function describeAvailableTargets(
  ctx: EvaluationContext,
  resources: any[] | undefined,
  self: Record<string, unknown>,
): string {
  if (!resources || resources.length === 0) return "<none>";
  return resources
    .map((r) => {
      const expanded = ctx.expandWith(r?.metadata?.name ?? "", { self }) as string;
      const kind = typeof r?.kind === "string" ? r.kind : "<unknown-kind>";
      return `'${expanded || "<unnamed>"}' (${kind})`;
    })
    .join(", ");
}

/**
 * THE KERNEL READS BOTH SPELLINGS, AND THAT IS NOT NEGOTIABLE.
 *
 * A dispatch slot is written `!ref <entry>` and a body entry is named by a
 * literal — that is the one spelling `telo check` can decide, since a `!ref` is
 * looked up verbatim and so can never reach a CEL-named sibling. But the older
 * pair (a bare string or `{ kind, name }` naming an entry whose `metadata.name`
 * is itself CEL) is in ARTIFACTS THAT ARE ALREADY PUBLISHED, and the runtime
 * must read artifacts published years ago. Refusing them here made every app
 * pinning such a version fail at boot, with `telo check` silent (a dependency's
 * body is entry-scoped) and the error naming a kind the consumer never wrote.
 *
 * That holds for the dispatch forms and for a name computed from what `self`
 * holds, not for `self.name` read as the resource's own name: `self` holds what
 * the kind declares, so such a definition is refused when it registers
 * (`self-field-guard.ts`), at load rather than mid-run.
 *
 * Migrations are the mechanism for a legacy spelling, and they cannot finish
 * this one: `mount: api` is a `set-tag`, the object form needs a verb the patch
 * vocabulary does not have, and a CEL-computed entry name has no literal a
 * rewrite could compute. So compatibility is the answer and the analyzer carries
 * the push: `DEPRECATED_TEMPLATE_DISPATCH_FORM` /
 * `DEPRECATED_TEMPLATE_ENTRY_NAME`, warnings in the ENTRY module, where the
 * author can act on them.
 */
export function createTemplateController(definition: {
  metadata?: { name?: string; module?: string };
  schema: Record<string, any>;
  resources?: any[];
  invoke?: unknown;
  inputs?: Record<string, any>;
  run?: unknown;
  targets?: unknown[];
  mount?: unknown;
  provide?: unknown;
  result?: Record<string, any>;
  observed?: unknown;
},
/** Resolves a body entry's reference positions in the DEFINING module's scope —
 *  the kernel's resource context (`ResourceContextImpl`). Optional for the same
 *  reason every other kernel-supplied hook is: a third-party host keeps
 *  compiling, and absent reads as "no positions", which is what a context that
 *  cannot enumerate them already meant. */
refPositions: RefPositionHost & TemplateHost): ControllerInstance {
  // Whether an instance starts anything is known from the definition; WHAT it
  // starts is decided per instance, after its body is expanded.
  const hasTargets = Array.isArray(definition.targets) && definition.targets.length > 0;
  const hasConstructs = holdsTemplateConstructs(definition as never);
  let sitesOfDefinition: ReadonlyMap<unknown, ExpansionSite> | undefined;
  // A resource is validated as a copy, so the schema's `default:` values never
  // reach the instance; a controller written in code fills its own, and a
  // template has none, so `self` fills them here, from the kind's effective
  // schema — read once the kind has registered — by the one default rule.
  return {
    create: async (resource: any, ctx: ResourceContext): Promise<ResourceInstance> => {
      const authorSchema = refPositions.effectiveKindOf(definition as unknown as ResourceDefinition)?.schema;
      const definingContext = declaringContextOf(resource, ctx, definition);
      // A body entry's kind is read through the lookup `telo check` reads it
      // with, for the configuration of the module that declares the template —
      // asked for each time, so the instance keeps no load it outlives.
      const view = () => definingContext.analysisView;
      const shapes = (): NamedShapeLookup => (view() ?? refPositions).shapeLookup;
      const selfScalars = declaredViewPaths(authorSchema, shapes());
      // An `if` is judged by the node validator holding the named shapes this
      // module's configuration reads, applying no default.
      const defaults = authorSchema
        ? schemaDefaults(authorSchema, {
            external: (id) => shapes()(id),
            decide: (part, value, keys) => schemaIfJudgement(shapeNodeValidator(shapes()))(part, value, keys),
          })
        : undefined;
      // `self` is read lazily: Phase 5 injection mutates `resource`'s ref slots
      // (e.g. `connection: !ref Db` → the live instance) AFTER create() but before
      // init(), so capturing self here would freeze the pre-injection refs. Every
      // expansion reads the current resource state instead.
      const getSelf = (): Record<string, unknown> => {
        const self = { ...resource };
        return defaults?.fillsAny ? (defaults.fill(self) as Record<string, unknown>) : self;
      };
      // What CEL reads of `self`: each declared scalar in its declared
      // representation. A bare `self.<path>` forward reads `getSelf()` instead,
      // since a controller receives what the author wrote.
      const declaredSelf = (): Record<string, unknown> =>
        declaredCelViewAt(getSelf(), [], selfScalars) as Record<string, unknown>;

      // A dispatch field names which `resources:` entry receives the call. The
      // spelling to write is `!ref <entry>`, the same one every other reference
      // uses — Phase 2.5 does not descend into a `Telo.Definition`, so the
      // sentinel arrives raw, and `Self.` is the explicit self-qualifier naming
      // the same local entry. The bare string and `{ kind?, name }` forms are
      // READ FOREVER: published artifacts carry them (see the note above), and
      // their `name` is a CEL template expanded against `self`, which is what a
      // CEL-named entry is matched by. Per-call data lives on the top-level
      // `inputs:` sibling (same factoring as Telo.Sequence steps), never in the
      // target's resource body — the body is `self`-only so every child can be
      // created once at init and reused across calls.
      const targetName = (
        field: unknown,
      ): string | null => {
        if (field == null) return null;
        if (isRefSentinel(field)) return refSentinelTarget(field)!.name;
        const nameTemplate =
          typeof field === "object" && !isCompiledValue(field)
            ? (field as { name?: unknown }).name
            : field;
        return nameTemplate
          ? (definingContext.expandWith(nameTemplate, { self: declaredSelf() }) as string)
          : null;
      };

      // The body this instance runs: the definition's, expanded by the instance
      // at its first `init()` — until then the written one.
      let body: Record<string, any> = definition as Record<string, any>;
      let startTargets: string[] = [];
      const invokeTargetName = () => targetName(body.invoke);
      const runTargetName = () => targetName(body.run);
      const mountTargetName = () => targetName(body.mount);
      const provideTargetName = () => targetName(body.provide);
      const requireTarget = (target: string | null, role: string): string => {
        if (target) return target;
        throw new Error(
          `Template '${resource.metadata.name}': '${role}:' names no entry for this instance. ` +
            `Available: ${describeAvailableTargets(definingContext, body.resources, getSelf())}.`,
        );
      };

      // The child scope is rooted on definingContext (so the template's internal
      // kinds/refs resolve against the defining library). Its *ownership*, though,
      // is this instance: stamp the child with the owning resource so the
      // resources it spawns carry a hierarchical id (`<owner.id>/<kind>.<name>`)
      // and an `owner` pointer. That keeps two instances of the same templated
      // kind from colliding by name and lets a debug consumer nest them under
      // their parent. `ctx.ownerPrefix` makes the id robust when templates nest.
      const childContext = definingContext.spawnChildContext();
      // Its entries are part of this instance in what they read and start too.
      (childContext as KernelEvaluationContext).opener = (ctx as ResourceContextImpl).holder;
      childContext.owner = {
        kind: resource.kind,
        name: resource.metadata.name,
        id: `${ctx.ownerPrefix}${resource.kind}.${resource.metadata.name}`,
      };

      // The instance's CEL `resources`: the defining module's readings with the
      // body's own entries over them. Instance-own, so two instances share nothing.
      const bodyResources = new TemplateBodyResources();
      childContext.layerResources?.(bodyResources, () => definingContext.context.resources);

      // `observed:` — the instance's observed state, derived from what its
      // entries report: evaluated over `self` and the body's own entries each
      // time an entry it reads publishes, once every entry it reads has a
      // reading, and reported through the instance's own `setStatus`, so it is
      // validated, held until the instance starts (a Provider's until its
      // `init()` returns, an Invocable's until its first invocation) and sticky
      // as any report is.
      const observedReads = definition.observed != null ? observedEntryReads(definition.observed) : [];
      const observedNames = new Set(observedReads.map((read) => read.name));
      const observesFromInit = reportsFromInit(
        refPositions.effectiveKindOf(definition as unknown as ResourceDefinition)?.role,
      );
      let observing = false;
      const publishObserved = async (): Promise<void> => {
        if (!observing || definition.observed == null) return;
        if (!observedReads.every((read) => bodyResources.hasReading(read.name, read.status))) return;
        const status = childContext.expandWith(definition.observed, {
          self: celSelfView(declaredSelf()),
          resources: bodyResources.ownRecord(),
        });
        // A CEL result crosses to a host reader here.
        await ctx.setStatus(hostValueOf(status) as Record<string, unknown>);
      };
      if (definition.observed != null) {
        bodyResources.observe((name) => (observedNames.has(name) ? publishObserved() : undefined));
      }
      // The instance has started: the kernel dispatched it. Published once; each
      // later publication follows an entry's.
      const startObserving = async (): Promise<void> => {
        if (observing) return;
        observing = true;
        await publishObserved();
      };

      // Resolves the live instance of a dispatch target from the child context.
      // Every `resources:` entry is a persistent child created once at init(),
      // so the target is looked up — never re-created — per call.
      const dispatchEntry = (target: string, role: string) => {
        const entry = childContext.resourceInstances.get(target);
        if (!entry) {
          throw new Error(
            `Template '${resource.metadata.name}': '${role}:' targets '${target}' ` +
              `but no entry in 'resources:' has that metadata.name. Available: ${describeAvailableTargets(definingContext, body.resources, getSelf())}.`,
          );
        }
        return entry;
      };

      // A body key accepts its target by kind — the kinds the definition's role
      // lists for the key — whatever entry point the target is entered through.
      const definingRole = refPositions.effectiveKindOf(definition as unknown as ResourceDefinition)?.role;
      const refuseTargetKind = (entry: any, target: string, slot: Exclude<TemplateDispatchKey, "targets">): void => {
        const targetKind = (entry?.resource?.kind ?? "<unknown-kind>") as string;
        const targetRole = entry?.instance ? roleOfInstance(entry.instance) : undefined;
        const accepted = dispatchTargetsOf(definingRole, slot) ?? [];
        if (targetRole !== undefined && acceptsRole(accepted, targetRole)) return;
        const expected = quotedKindList(accepted);
        throw new RuntimeError(
          "ERR_REFERENCE_KIND_MISMATCH",
          `Template '${resource.metadata.name}': '${slot}:' target '${targetKind}/${target}' ` +
            `extends '${targetRole ?? "<no role>"}', not ${expected}. Update '${slot}:' to name a ` +
            `${expected} kind, or change the target's kind in 'resources:'.`,
        );
      };

      const expand = (value: any, extra: Record<string, unknown>) =>
        definingContext.expandWith(definingContext.expandWith(value, extra), extra);

      /** What a loop's binding forwarded into the expanded body, and where the
       *  consumer wrote each. */
      let emittedForwards: ReadonlyMap<unknown, WrittenPlace> | undefined;

      /** `definition` with its body expanded for this instance. */
      const expandBody = (): Record<string, any> => {
        const needsExpansion = hasConstructs || (Array.isArray(definition.targets) && definition.targets.length > 0);
        if (!needsExpansion) return definition as Record<string, any>;
        sitesOfDefinition ??= refPositions.expansionSitesOf(definition as Record<string, unknown>);
        const expansion = expandTemplateInstance({
          resource: resource as ResourceManifest,
          definition: definition as unknown as ResourceDefinition,
          sites: sitesOfDefinition,
          analysis: refPositions.analysisContext(),
          definingContext,
          consumerContext: ctx.moduleContext as unknown as ModuleContext,
          instanceScope: ctx,
          referenceSitesOf: (entry) => refPositions.referenceSitesOf(entry),
          stampDeclaringModule,
        });
        emittedForwards = expansion.forwarded;
        const places = new Map<string, FamilyPlace>();
        for (const family of expansion.families.values()) {
          for (const member of family.members) places.set(member.name, { family: family.name, keys: member.keys });
        }
        bodyResources.declareFamilies(
          [...declaredFamilyNames(definition.resources), ...[...expansion.families.values()].map((f) => f.name)],
          places,
        );
        return expansion.definition as unknown as Record<string, any>;
      };

      // A local `!ref` inside a template body names a sibling `resources:` entry.
      // The entry carries the kind, so map each sibling's name to its kind —
      // used to stamp the ref's `{kind, name}` injection shape (an empty kind is
      // rejected downstream as a malformed inline resource).
      const siblingKinds = new Map<string, string>();
      const readSiblingKinds = () => {
        siblingKinds.clear();
        for (const template of body.resources ?? []) {
          const expandedName = definingContext.expandWith(template?.metadata?.name ?? "", {
            self: declaredSelf(),
          }) as string;
          if (expandedName && typeof template?.kind === "string") {
            siblingKinds.set(expandedName, template.kind);
          }
        }
      };

      // A child is DECLARED by the defining library, so its kind and every
      // alias-qualified name in its body are written in that library's alias
      // scope. Phase-5 injection resolves a resource's reference sites through its
      // `metadata.module`, and a child registered without one was resolved
      // against the ROOT application's imports instead — which found its reference
      // reach only when the consumer happened to import the same alias, and otherwise
      // silently injected nothing, leaving every ref slot a raw `{kind, name}`.
      // A stamp an author wrote on an entry is refused here, for a definition no
      // load analysed; an entry an extraction made, or one stamped here, is
      // its holder's.
      const definingModule = definition.metadata?.module;
      const stampedEntries = new WeakSet<object>();
      const stampDeclaringModule = (child: any): any => {
        if (!child || typeof child !== "object" || stampedEntries.has(child)) return child;
        if (child.metadata?.xTeloOrigin === undefined) {
          refuseWrittenStamps(child, `Template '${resource.kind}/${resource.metadata.name}': the 'resources:' entry`);
        }
        if (!definingModule) return child;
        const stamped = { ...child, metadata: { ...(child.metadata ?? {}), module: definingModule } };
        stampedEntries.add(stamped);
        return stamped;
      };

      /**
       * The kind a body's `!ref` resolves to: a sibling entry's, else the
       * declaration the name reaches in the enclosing scope.
       *
       * The fallback is what makes a body's two reference sites agree. Both are
       * stamped `{kind, name}` here, but they are read by different machinery:
       * Phase-5 injection dispatches a REFERENCE SLOT by name and recovers the
       * kind from whatever it finds, so an empty one was harmless there and a
       * module-level `client: !ref apiClient` worked — while a STEP's `invoke:`
       * goes through `ensureKindRef`, where an empty kind is not a reference at
       * all but a malformed inline declaration, failing at boot with `Resource
       * must have 'kind' property. Got: {"kind":"","name":"…"}`. So the same
       * name resolved at one site and died at the other, with nothing static
       * reporting either. Naming the kind here fixes the site that was wrong
       * rather than teaching a second reader to tolerate the gap.
       *
       * Still empty when the name reaches nothing — that is a genuinely
       * unresolved reference, and the errors that own it report it.
       */
      /** A reference to a named shape carries its declaring module's canonical
       *  id beside it, as normalization stamps one at a top-level slot. */
      const withShapeId = (reference: ResolvedReference, declaration: ResourceManifest | undefined): ResolvedReference => {
        const module = declaration?.metadata?.module;
        const kind = declaration?.kind;
        if (typeof module !== "string" || typeof kind !== "string") return reference;
        const def =
          definingContext.getDefinition?.(definingContext.kindResolver?.(kind) ?? kind) ??
          definingContext.getDefinition?.(kind);
        if (!def || refPositions.effectiveKindOf(def)?.role !== "Telo.Type") return reference;
        return { ...reference, $ref: canonicalTypeSchemaId(module, reference.name) } as ResolvedReference;
      };

      const refKind = (name: string, alias?: string): string =>
        siblingKinds.get(name) ??
        ((definingContext.resolveDeclaredManifest?.(name, alias)?.kind as string | undefined) ??
          "");

      // Expand a persistent child's body against `self`. Self-only CEL resolves
      // to literals now; a node the NESTED KIND evaluates later (see
      // `nestedKindReading`) passes through compiled for the child's own controller. `!ref` sentinels are
      // rewritten to the `{kind, name, alias?}` injection shape here — Phase 2.5
      // (`resolveRefSentinels`) does not descend into template bodies, so the
      // child context's Phase 5 injection would otherwise see an unrecognized
      // sentinel and leave the slot unresolved.
      // Who wrote each value an entry holds: the defining library, except what a
      // bare `self.<path>` forwards, which is whoever wrote it in `self`, and what
      // a `self` expression computes. Recorded for the entry's creation.
      const selfProvenance = (): TextProvenance =>
        textProvenanceOf(resource) ?? TextProvenance.of({ computed: false });
      const expandSelf = (
        value: any,
        path: string,
        deferred: CelEvalSites,
        valueSlots: readonly string[],
        segments: (string | number)[],
        provenance: TextProvenance,
        /** Filled with what the entry is forwarded. */
        places: ForwardedPlace[],
      ): any => {
        const emitted = emittedForwards?.get(value);
        if (emitted) places.push({ at: segments, ...emitted });
        if (isCompiledValue(value)) {
          // A pure step's `value:` stays an expression whatever it reads: the
          // step engine reads a NUMBER it finds there as one the author wrote,
          // so a result resolved here would be converted as a literal.
          if (isWithinSlot(valueSlots, path)) return value;
          // A bare `self.<path>` (e.g. a `connection: !ref` passed down) is
          // resolved by navigating the resource directly, each index read off
          // the loop binding the expression was closed over. Going through CEL
          // would re-emit the value through CEL's output type-checker, which
          // rejects live resource instances (unrecognized class constructors) —
          // so the connection a consumer wired in could never reach a child's
          // slot. Complex self expressions (string building) still evaluate via
          // CEL, where they yield CEL-safe scalars.
          const forward =
            typeof value.source === "string" ? readForwardPath(value.source) : undefined;
          const keys =
            forward?.root === "self"
              ? forwardKeys(forward, (name) => {
                  const bound = closedBindingsOf(value)?.[name] as
                    | { key?: string; index: bigint }
                    | undefined;
                  return bound && { ...(bound.key !== undefined ? { key: bound.key } : {}), index: bound.index };
                })
              : undefined;
          if (keys) {
            const self = getSelf();
            places.push({ at: segments, holder: resource as ResourceManifest, keys });
            provenance.graft(segments, provenanceAlong(self, selfProvenance(), keys));
            return forwardedValue(
              self,
              keys,
              ctx,
              (declaration) => refPositions.readAcrossReference(declaration),
              resource,
            );
          }
          if (isDeferredPath(deferred, path) && referencesBeyondSelf(value)) return value;
          // A read of `resources` may name a sibling entry, which exists only once
          // the entries are created: the child's own creation evaluates it, in
          // the context holding the body's record.
          if (readsResources(value)) return value;
          provenance.markComputed(segments);
          // CEL cannot read a member off a live instance, and a ref slot holds
          // one after Phase-5 injection. `celSelfView` replaces each with its
          // published reading, so `self.<ref>.<field>` answers exactly as
          // `resources.<name>.<field>` does. The pure-`self.<path>` form above
          // is navigated directly and still yields the instance itself, which is
          // what a ref slot passed straight through (`connection:`) needs.
          return definingContext.expandWith(value, {
            self: celSelfView(declaredSelf()),
            ...closedBindingsOf(value),
          });
        }
        if (isRefSentinel(value)) {
          const { name, alias } = refSentinelTarget(value)!;
          const reference =
            alias !== undefined
              ? resolvedReference(refKind(name, alias), name, alias)
              : resolvedReference(refKind(name), name);
          return withShapeId(reference, definingContext.resolveDeclaredManifest?.(name, alias));
        }
        if (Array.isArray(value)) {
          return value.map((item, i) =>
            expandSelf(item, `${path}[${i}]`, deferred, valueSlots, [...segments, i], provenance, places),
          );
        }
        if (value !== null && typeof value === "object") {
          // A live instance a forward handed in is a value, not a body to walk.
          if (declarationOfInstance(value) !== undefined) return value;
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(value)) {
            out[k] = expandSelf(
              v,
              path ? `${path}.${k}` : k,
              deferred,
              valueSlots,
              [...segments, k],
              provenance,
              places,
            );
          }
          return out;
        }
        return value;
      };

      /**
       * The nested kind's own CEL evaluation sites, resolved once per body. The
       * kind is written in the DEFINING library's alias scope, so it is
       * resolved there — the consumer has never heard of the alias.
       *
       * The kind's EFFECTIVE schema, merged with its role's,
       * exactly as the analyzer half reads it (`effectiveSchemaOf` in
       * `cel-scope.ts`). A nested kind that inherits a CEL region from an
       * `extends` parent — or gets one implicitly from `Telo.Provider` — would
       * otherwise be covered on the static side and not here, which is the two
       * halves disagreeing about when a node is evaluated.
       */
      const nestedKindReading = (kind: unknown): NestedKindReading => {
        if (typeof kind !== "string") return UNKNOWN_NESTED_KIND;
        const cached = readingByKind.get(kind);
        if (cached) return cached;
        const resolveDef = (k: string): ResourceDefinition | undefined =>
          definingContext.getDefinition?.(definingContext.kindResolver?.(k) ?? k) ??
          definingContext.getDefinition?.(k);
        const def = resolveDef(kind);
        if (!def) {
          readingByKind.set(kind, UNKNOWN_NESTED_KIND);
          return UNKNOWN_NESTED_KIND;
        }
        const effective = refPositions.effectiveKindOf(def);
        const role = effective?.role;
        const schema = effective?.schema as Record<string, any>;
        const reading: NestedKindReading = {
          schema,
          sites: mergeCelEvalSites(
              celEvalSites(schema, shapes()),
              celEvalSites(
                (role ? resolveDef(role)?.schema : undefined) as
                  | Record<string, any>
                  | undefined,
                shapes(),
              ),
              implicitEvalSites(def),
            ),
        };
        readingByKind.set(kind, reading);
        return reading;
      };

      // init() may run more than once: when a child's local ref names a sibling
      // not yet initialized, child init defers with ERR_LOCAL_REF_PENDING and the
      // outer multi-pass loop retries this resource. Registration must happen
      // once; each retry only resumes the child init loop (already-initialized
      // children are skipped, still-pending ones advance).
      let registered = false;

      /** Memo per nested kind — a body is expanded once, but a template kind is
       *  instantiated many times across an application. */
      const readingByKind = new Map<string, NestedKindReading>();

      const instance: ResourceInstance = {
        // The template's own resources are its allocation, and tearing the child
        // context down is the inverse. `init()` still resumes rather than
        // restarting, because a deferral (a child ref naming a sibling that has
        // not initialized) keeps the instance: only a real failure discards it.
        init: (templateCtx) =>
          templateCtx.effect("template resources", async () => {
            if (!registered) {
              // `self` is in scope for the whole body, not only for what init()
              // resolves: a node the nested kind evaluates later (a step's
              // `inputs`, a route's `returns`) may read `self` beside the
              // call-time names its own controller binds. Bound as the
              // published-reading view, so `self.<ref>.<field>` answers exactly
              // as `resources.<name>.<field>` does.
              childContext.bindContextValue?.("self", celSelfView(declaredSelf()));
              body = expandBody();
              startTargets = templateTargetsOf(body).map((t) => t.name);
              readSiblingKinds();
              for (const template of body.resources ?? []) {
                const entry = stampDeclaringModule(template);
                // An expression at or above one of the ENTRY's reference slots
                // is refused before `expandSelf` evaluates it: CEL values are
                // data, so the reference cannot survive it, and a body is
                // expanded whole here — the one exemption is a bare
                // `self.<path>`, which `expandSelf` NAVIGATES. Same reader as
                // `REF_SLOT_COMPUTED`, so the refused positions are the ones
                // `telo check` reports at the declaring library.
                refuseComputedRefSlots(
                  `Template '${resource.kind}/${resource.metadata.name}': the ` +
                    `${entry?.kind} entry '${entry?.metadata?.name}'`,
                  (view() ?? refPositions).referencePositionsOf(entry as ResourceManifest),
                  { forwardable: true },
                );
                const nested = nestedKindReading(template?.kind);
                // Where a step body keeps its pure values is the step-body
                // declaration of the kind owning it — the entry's, or a `with:`
                // member's own.
                const valueSlots = nested.schema
                  ? stepValueSlots(
                      entry as Record<string, unknown>,
                      nested.schema,
                      (kind) => nestedKindReading(kind).schema,
                    )
                  : [];
                const provenance = TextProvenance.of({ computed: false });
                const forwarded: ForwardedPlace[] = [];
                const expanded = expandSelf(entry, "", nested.sites, valueSlots, [], provenance, forwarded);
                recordTextProvenance(expanded, provenance);
                recordForwardedPlaces(expanded, forwarded);
                childContext.registerManifest(expanded);
              }
              registered = true;
            }
            // A Provider reports from `init()`: what an entry publishes while
            // the body initializes is held by the kernel until `init()` returns.
            if (observesFromInit) observing = true;
            await childContext.initializeResources();
            if (observesFromInit) await publishObserved();
            return { result: undefined, inverse: () => childContext.teardownResources() };
          }),

        ...(definition.invoke != null && {
          // Through the child context's invoke chokepoint, as `run:` goes through
          // its run path, so the entry is traced, counts as started (it may report
          // `ctx.setStatus` from the call) and is marked completed when it returns.
          invoke: async (inputs: any, invokeCtx?: InvokeContext) => {
            const invokeTarget = requireTarget(invokeTargetName(), "invoke");
            const entry = dispatchEntry(invokeTarget, "invoke");
            refuseTargetKind(entry, invokeTarget, "invoke");
            await startObserving();
            const invokeInputs =
              body.inputs != null ? expand(body.inputs, { self: celSelfView(declaredSelf()), inputs }) : inputs;
            const raw = await childContext.invoke(entry.resource.kind as string, invokeTarget, invokeInputs, invokeCtx);
            if (body.result == null) return raw;
            return expand(body.result, { self: celSelfView(declaredSelf()), result: raw });
          },
        }),

        ...(definition.run != null && {
          // Through the child context's run path, as `targets:` are, so the entry
          // is traced, counts as started (it may report `ctx.setStatus`), and
          // keeps what its `run()` returns on its own effect frame.
          run: async (invokeCtx?: InvokeContext) => {
            const runTarget = requireTarget(runTargetName(), "run");
            const entry = dispatchEntry(runTarget, "run");
            refuseTargetKind(entry, runTarget, "run");
            await startObserving();
            await childContext.run(runTarget, invokeCtx);
          },
        }),

        // Each target is started through the child context's run path, not by
        // calling its `run()` here: that path traces it, marks it started, and
        // keeps what its `run()` returns — a listening socket, a kernel hold — on
        // the ENTRY's own effect frame, which the child context's teardown
        // unwinds. So every target stays up for as long as the instance does,
        // exactly as an Application's `targets:` do.
        ...(hasTargets && {
          run: async (invokeCtx?: InvokeContext) => {
            await startObserving();
            for (const name of startTargets) {
              dispatchEntry(name, "targets");
              await childContext.run(name, invokeCtx);
            }
          },
        }),

        ...(definition.provide != null && {
          provide: async () => {
            const provideTarget = requireTarget(provideTargetName(), "provide");
            const entry = dispatchEntry(provideTarget, "provide");
            refuseTargetKind(entry, provideTarget, "provide");
            // The entry point chooses how an accepted target is entered.
            const entryPoint = entryPointOfInstance(entry.instance);
            let raw: unknown;
            if (entryPoint === "invoke") {
              const provideInputs: any =
                body.inputs != null ? expand(body.inputs, { self: celSelfView(declaredSelf()) }) : {};
              raw = await childContext.invoke(entry.resource.kind as string, provideTarget, provideInputs);
            } else if (entryPoint === "provide") {
              // `provide()` is parameterless, so there is nowhere for `inputs:` to go.
              if (body.inputs != null) {
                throw new RuntimeError(
                  "ERR_REFERENCE_KIND_MISMATCH",
                  `Template '${resource.metadata.name}': 'provide:' target ` +
                    `'${entry?.resource?.kind ?? "<unknown-kind>"}/${provideTarget}' is a ` +
                    `Telo.Provider, not a Telo.Operation, and 'inputs:' is passed to a ` +
                    `Telo.Operation target only. Remove 'inputs:', or change the target's kind ` +
                    `in 'resources:' to an operation.`,
                );
              }
              raw = await (entry.instance as { provide: () => Promise<unknown> }).provide();
            } else {
              throw new RuntimeError(
                "ERR_REFERENCE_KIND_MISMATCH",
                `Template '${resource.metadata.name}': 'provide:' target ` +
                  `'${entry?.resource?.kind ?? "<unknown-kind>"}/${provideTarget}' is entered through ` +
                  `${entryPoint ?? "nothing"}, and 'provide:' enters a target through invoke() or provide().`,
              );
            }
            if (body.result == null) return raw;
            return expand(body.result, { self: celSelfView(declaredSelf()), result: raw });
          },
        }),

        ...(definition.mount != null && {
          // `register(...)` is the Telo.Mount contract a consuming transport
          // calls (a server kind: `app, prefix, requestScope`). It is not on the
          // base ResourceInstance type, so the persistent mount child is accessed
          // structurally, and every argument is forwarded as the transport gave it.
          register: (...args: unknown[]) => {
            const mountTarget = requireTarget(mountTargetName(), "mount");
            const entry = dispatchEntry(mountTarget, "mount");
            refuseTargetKind(entry, mountTarget, "mount");
            const mountable = entry.instance as { register?: (...args: unknown[]) => unknown };
            if (typeof mountable.register !== "function") {
              throw new RuntimeError(
                "ERR_REFERENCE_KIND_MISMATCH",
                `Template '${resource.metadata.name}': 'mount:' target ` +
                  `'${entry?.resource?.kind ?? "<unknown-kind>"}/${mountTarget}' has no register(), which the ` +
                  `transport holding '${resource.metadata.name}' calls to mount it. Implement register() in the ` +
                  `target's controller, or change the target's kind in 'resources:'.`,
              );
            }
            return mountable.register(...args);
          },
        }),

      };
      recordTemplateBody(instance, childContext);
      return instance;
    },
  };
}
