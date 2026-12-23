import type { InvokeContext, OpenSpan, OpenSpanOptions, TraceCarrier } from "./cancellation.js";
import type { ScopeHandle } from "./ref.js";
import type { ResourceInstance } from "./resource-instance.js";
import type { ResourceManifest } from "./resource-manifest.js";
import type { ResourceDefinition } from "./types.js";

export type EmitEvent = (
  event: string,
  payload?: any,
  metadata?: Record<string, any>,
) => void | Promise<void>;

/**
 * Per-kernel invocation tracer. Mints monotonic invocation ids and carries the
 * gate that turns tracing on (a debug consumer is attached). Owned by the kernel,
 * injected into the context tree; `enabled === false` is the zero-overhead default.
 */
export interface Tracer {
  readonly enabled: boolean;
  /** Mint the next monotonic invocation id (unique within the kernel run). */
  next(): number;
  /** Mint a fresh trace id (OTel-compatible 16-byte hex) for a new root trace.
   *  Children inherit it via {@link InvokeContext.traceId}. */
  newTraceId(): string;
}

/** Four-stage resource lifecycle defined in resource-lifecycle.md */
export type LifecycleState = "Pending" | "Validated" | "Initialized" | "Draining" | "Teardown";

/**
 * Result of the create phase: the instance and its bound ResourceContext.
 * The ctx is typed as any to avoid a circular import with resource-context.ts.
 */
export type CreatedResource = {
  instance: ResourceInstance;
  ctx: any;
  // The resource manifest the controller was actually created with. When the factory
  // expands compile-time CEL fields it hands the controller an expanded clone; returning
  // it here lets initializeResources inject live instances (preInitHook) into THAT object
  // — the one the controller reads — instead of the pre-expansion original.
  resource: ResourceManifest;
};

/**
 * Creates a ResourceInstance for the given manifest, or returns null if not yet
 * ready (e.g. a dependency is still initializing). Injected at construction so
 * every EvaluationContext node owns its full resource lifecycle.
 * Returns a CreatedResource (instance + ctx) so initializeResources can run
 * init() separately in a second phase.
 */
export type InstanceFactory = (
  context: EvaluationContext,
  resource: ResourceManifest,
) => Promise<CreatedResource | null>;

/**
 * Hook called after controller.create() and before controller.init() for each resource.
 * Implementations (e.g. the kernel) use this to inject live instances into reference
 * fields of the resource config before the controller sees them in init().
 *
 * @param resource  The resource manifest whose config fields may be mutated in-place.
 * @param getInstance  Looks up an already-initialized instance by resource name. With a
 *                     non-`Self` `alias`, resolves a cross-module reference into that
 *                     import's published exported instances instead of the local context.
 *                     Returns undefined when the named resource is not yet initialized.
 * @param isPending  Reports whether a local (no-alias) reference names a resource that is
 *                   registered in this context but not yet initialized. Injection uses it
 *                   to defer a resource whose dependency exists but hasn't inited yet —
 *                   rather than leaving the slot unresolved — so the init loop retries it.
 * @param owner  The context that OWNS this resource — the module context for a top-level
 *               resource, the per-run scope child for a `with:`-scoped one. Anything the
 *               hook builds on the resource's behalf (notably a scope handle for an
 *               `x-telo-scope` field) must hang off this, not off the root: the inline
 *               declarations inside a scope name kinds through the import aliases of the
 *               module that DECLARED them, which the root context has never heard of.
 */
export type PreInitHook = (
  resource: ResourceManifest,
  getInstance: (name: string, alias?: string) => ResourceInstance | undefined,
  isPending: ((name: string) => boolean) | undefined,
  owner: EvaluationContext,
) => void;

/** Canonical key for a resource instance: "<module>.<kind>.<name>" */
export function resourceKey(r: ResourceManifest): string {
  return `${r.kind}.${r.metadata.name}`;
}

/** The resource that owns a spawned child context — the parent in the resource
 *  topology. `id` is the owner's full hierarchical id (`<owner.id>/<kind>.<name>`,
 *  or just `<kind>.<name>` at the top level), so a child's own id qualifies under
 *  it and stays unique across instances of the same templated kind. */
export type ResourceOwner = { kind: string; name: string; id: string };

/**
 * Public contract for the base evaluation context.
 *
 * Owns template expansion, secrets redaction, and the generic resource lifecycle tree.
 * The class implementation lives in `@telorun/kernel`.
 */
export interface EvaluationContext {
  readonly id: string;
  readonly source: string;
  readonly emit: EmitEvent;

  parent: EvaluationContext | undefined;
  readonly children: EvaluationContext[];

  /** Where this node sits in its parent's teardown cascade — ascending, default
   *  0, reverse-registration order within a tier. The context-level analogue of
   *  {@link ResourceInstance.teardownPriority}: a node that must outlive its
   *  siblings says so, rather than depending on when it happened to be created.
   *  A `lifecycle: shared` library sets `TEARDOWN_LAST`. */
  teardownPriority?: number;

  state: LifecycleState;

  readonly resourceInstances: Map<
    string,
    { resource: ResourceManifest; instance: ResourceInstance }
  >;

  preInitHook?: PreInitHook;

  /**
   * The manifest a name was DECLARED with, resolved scope-local first and then
   * up the enclosing chain; `alias` routes into that import's exported
   * instances. Undefined when the name resolves to nothing.
   *
   * A DECLARATION, not an instance — nothing here yields one. It is what a
   * contract typed from a referenced declaration reads
   * (`x-telo-schema-projection-from`), which the pending-resource queue cannot
   * answer because it has drained by the time a contract is bound.
   *
   * Optional, like every other kernel-supplied hook on this interface
   * (`getDefinition?`, `preInitHook?`) and for the same reason: a third-party
   * implementation must keep compiling. Absent reads as "no declaration in
   * scope", which leaves a projected slot as its author wrote it.
   */
  resolveDeclaredManifest?(name: string, alias?: string): ResourceManifest | undefined;

  /** Looks up a registered resource definition by fully-qualified kind.
   *  Set by the kernel; used for declared-throw-union checks. */
  getDefinition?: (kind: string) => ResourceDefinition | undefined;

  /** Resolve an alias-form kind (`Http.Server`) to its canonical
   *  `<module>.<Kind>` in THIS context's scope. Only a module context carries
   *  the import-alias table, so a template / scope child inherits its parent's.
   *  Optional, like every other kernel-supplied hook here. */
  kindResolver?: (kind: string) => string;

  /** Bind a name into this context's own CEL scope, detached from the parent's.
   *  A template uses it to put `self` in scope for the body it creates, so a
   *  node the nested kind evaluates later can read the enclosing resource's
   *  configuration beside the call-time names that kind binds. */
  bindContextValue?(name: string, value: unknown): void;

  /** Per-kernel invocation tracer. Set by the kernel on the root context and
   *  propagated through `spawnChild`; drives invocation-id minting in `invoke`. */
  tracer?: Tracer;

  /** The resource that spawned this context's resources, if any. A template
   *  controller stamps it on the child context it registers its `resources:`
   *  into, so the lifecycle/dispatch events those children emit carry the owning
   *  resource — letting a debug consumer nest them under their parent and keep
   *  two instances of the same templated kind from colliding by name. `id` is the
   *  owner's full hierarchical id (`<owner.id>/<kind>.<name>`); undefined on a
   *  context whose resources are top-level. */
  owner?: ResourceOwner;

  /** The id prefix to prepend to a resource created in this context:
   *  `owner ? owner.id + "/" : ""`. A controller that spawns sub-resources reads
   *  it (via {@link ResourceContext.ownerPrefix}) to compose their hierarchical ids. */
  readonly ownerPrefix: string;

  readonly createInstance: InstanceFactory;
  readonly context: Record<string, unknown>;
  readonly secretValues: Set<string>;

  setInitOrder(names: string[]): void;
  hasManifest(name: string): boolean;
  registerManifest(resource: ResourceManifest): void;
  spawnChild<T extends EvaluationContext>(child: T): T;
  /** The inverse of {@link spawnChild}, for a child whose owner is being
   *  discarded rather than torn down in place. */
  detachChild(child: EvaluationContext): void;
  /** Spawn a fresh child context attached to this one — the isolated scope a
   *  templated definition registers its `resources:` into. Rooted here so child
   *  kinds/refs resolve against THIS context's imports (the defining library),
   *  not the consumer's. A controller opens one with
   *  `ResourceContext.spawnChildContext`, which records what opened it; one
   *  opened here is the resource's being created or served, else what owns this
   *  context. */
  spawnChildContext(): EvaluationContext;
  initializeResources(): Promise<void>;
  withManifests<T>(manifests: any[], fn: () => T): T;
  /** `holder` is the resource owning the scope; it is the caller its `targets:` runs are framed by.
   *  `openedByDispatch` is what the holder's kind declares (`x-telo-scope`'s
   *  `openedBy: dispatch`): every open then names its opening inputs. */
  createScopeHandle(
    manifests: ResourceManifest[],
    holder?: ResourceManifest,
    field?: string,
    openedByDispatch?: boolean,
  ): ScopeHandle;
  /** Re-read a resource's `snapshot()` and republish it, joined with whatever
   *  observed state the resource has reported. The publication path the
   *  post-init capture, the post-run publication, the post-invoke refresh and
   *  every `setStatus()` all share. */
  publishSnapshot(name: string): Promise<void>;
  /** Record what a resource observed (`ResourceContext.setStatus`) and
   *  republish. Validated against the kind's `status:`; replaces rather than
   *  merges; an error before the resource has started. */
  setResourceStatus(name: string, status: Record<string, unknown>): Promise<void>;
  teardownResources(): Promise<void>;
  transientChild(context: Record<string, any>): EvaluationContext;
  invoke<TInputs>(kind: string, name: string, inputs: TInputs, ctx?: InvokeContext): Promise<any>;
  invokeResolved<TInputs>(
    kind: string,
    name: string,
    instance: ResourceInstance,
    inputs: TInputs,
    ctx?: InvokeContext,
  ): Promise<any>;
  run(name: string, ctx?: InvokeContext): Promise<void>;
  openSpan(base: InvokeContext | undefined, opts: OpenSpanOptions): Promise<OpenSpan>;
  traceCarrier(ctx?: InvokeContext): TraceCarrier | undefined;
  /** Bare scope-detach primitive: run `fn` outside the caller's cancellation/
   *  trace scope. Tracking/draining the task is the owning `ResourceContext`'s
   *  concern (see {@link ResourceContext.runDetached}). */
  runDetached<T>(fn: () => Promise<T>): Promise<T>;
  expand(value: unknown): unknown;
  expandWith(value: unknown, extraContext: Record<string, unknown>): unknown;
  /** Extend a scope with a kind's named CEL bindings, evaluated lazily and
   *  memoised per returned scope. See {@link ControllerContext.bindScope}. */
  bindScope(
    bindings: Record<string, unknown> | undefined,
    scope: Record<string, unknown>,
  ): Record<string, unknown>;
  /** `value` with every place `paths` names expanded; `holes` are left as
   *  written wherever they sit, everything beside one still expanded. */
  expandPaths(
    value: Record<string, unknown>,
    paths: string[],
    holes?: readonly string[],
  ): Record<string, unknown>;
}
