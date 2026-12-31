import type {
  CancellationSource,
  InvokeContext,
  OpenSpan,
  OpenSpanOptions,
  TraceCarrier,
  ZoneEntry,
} from "./cancellation.js";
import type { OpenUnit, OpenUnitOptions } from "./unit-of-work.js";
import type { Stream } from "./stream.js";
import type { EffectBody, EffectChain } from "./effect.js";
import type { ResourceHandle } from "./resource-instance.js";
import { ControllerContext } from "./controller-context.js";
import type { Logger } from "./logger.js";
import type { ErrorValue } from "./log-record.js";
import type { LoggingHost } from "./log-sink.js";
import type { Meter } from "./meter.js";
import { ControllerPolicy } from "./controller-policy.js";
import { EvaluationContext } from "./evaluation-context.js";
import { ModuleContext } from "./module-context.js";
import type { KindRef } from "./ref.js";
import type { NeedObservation, NeedResolution } from "./need-resolution.js";
import type { CoReferrer } from "./co-referrer.js";
import type { DeclarationKind, DeclarationReading, PrepareDeclarationOptions, PreparedDeclarationResult } from "./prepared-declaration.js";
import type { ReferenceContract } from "./reference-contract.js";
import type { ClaimedDatagramListener, ClaimedListener, HandedConnection, HandedDatagram } from "./host-listener.js";
import { ResourceInstance } from "./resource-instance.js";
import { ResourceManifest } from "./resource-manifest.js";
import { RuntimeResource } from "./runtime-resource.js";
import type { RuntimeSeam } from "./runtime-seam.js";
import type { OpenZoneAttributes } from "./zone-attribute.js";
import type { TextRecord } from "./text-record.js";
import type { ApplicationTranslations } from "./application-translations.js";
import type { TimeZoneCandidate } from "./time-zone-resolution.js";
import type { CelTimestamp } from "@telorun/cel";
import type { Clock } from "./clock.js";

export interface LoadOptions {
  /** When true, `${{ }}` templates are replaced with CompiledValue wrappers
   *  so they can be evaluated at runtime. Leave unset for static analysis. */
  compile?: boolean;
  /** When true, each module document's inline `imports:` map is desugared into
   *  synthetic `Telo.Import` manifests before the manifests are returned, so
   *  inline imports resolve and execute identically to authored `Telo.Import`
   *  documents. Mirrors the analyzer loader's option of the same name. */
  desugarImports?: boolean;
  /** When true, legacy manifest spellings are rewritten to the current ones
   *  before the manifests are returned, so a module published years ago loads
   *  against today's vocabulary. On for every runtime load; off only for a
   *  round-trip view that must show the author's own text. Mirrors the analyzer
   *  loader's option of the same name. */
  migrate?: boolean;
}

/** How a value reached `readPlainEncoded`: as parsed JSON, or with every scalar
 *  as text (a query string, path parameters, headers, cookies). */
export type PlainEncodedSource = "json" | "text";

export interface DataValidator {
  validate(data: any): void;
  isValid(data: any): boolean;
}

export interface TypeRule {
  condition: string;
  code: string;
  message?: string;
}

export class NoopValidator implements DataValidator {
  isValid() {
    return true;
  }

  validate() {
    // noop
  }
}

/**
 * Per-call options for a by-name dispatch.
 *
 * A bag rather than a positional context parameter, because `ResourceContext`
 * satisfies `InvokeStepContext` structurally: a positional fourth argument here
 * is reachable from the step leaf's own `invoke` call, so the two surfaces would
 * have to agree on its meaning forever. A named key cannot be filled by accident.
 *
 * `retry` USED to live here and was read by nobody — the step leaf handed it down
 * on one of its four dispatch branches and no kernel path looked at it. It now
 * belongs to the leaf, which is the one place every branch passes through; a key
 * kept here would be a second, inert way to ask for the same thing.
 */
export interface InvokeByNameOptions {
  /** Seeds the invocation context, replacing the ambient. */
  ctx?: InvokeContext;
  /** The arguments the dispatching resource passes the target itself — what its
   *  reference slot declares as `x-telo-ref` `inputType` — merged with the
   *  author's `inputs` before dispatch. A member both write is
   *  `ERR_INPUT_INVALID` with `data.issues`; the merged map is held to the
   *  target's input contract as any call is. Node kernel only. */
  holderInputs?: Readonly<Record<string, unknown>>;
}

/**
 * A browser entry, resolved: the built ES module, the files built beside it,
 * and what its `exports.browser:` entry declares. Every file is a `file://`
 * **URI**, and the siblings keep their place relative to the entry — the entry
 * imports its chunks by relative path, so a host serves them as it finds them.
 */
export interface BrowserEntryFiles {
  /** The import-map key the entry is declared under. */
  specifier: string;
  /** The built ES module. */
  file: string;
  /** Every other file the entry loads: the chunks it shares with other entries
   *  of its module, and its stylesheet when it has one. */
  siblings: string[];
  /** Content digest over the entry and its siblings — changes when any byte a
   *  page would load does. */
  digest: string;
  /** The host contract the entry was written against, `<family>-<version>`. */
  abi?: string;
  /** Bare specifiers the entry leaves for its host to supply. */
  external: string[];
  /** The export names resources may name. */
  exports: string[];
}

export interface ResourceContext extends ControllerContext {
  /** The id prefix of the context this resource was created in (the creating
   *  {@link EvaluationContext}'s `ownerPrefix`). A controller that spawns
   *  sub-resources composes their hierarchical ids as
   *  `ownerPrefix + <kind>.<name>` and stamps the owner on the child context it
   *  registers them into, so two instances of the same templated kind don't
   *  collide and the children nest under their parent in a debug view. */
  readonly ownerPrefix: string;
  /**
   * The kernel instance that owns this resource: an opaque string, unique in
   * the process, fixed for the kernel's whole life (a reconcile keeps it) and
   * never reused. One process may run several kernels — an embedding host may
   * build more than one, and a child manifest started through `ctx.runtime.run`
   * is a kernel of its own in the same process unless it asks for
   * `isolation: "process"` — so in-process state every resource of one
   * application must share is keyed by this, never held module-global. A
   * kernel released before this member reads `undefined`.
   */
  readonly kernelInstanceId: string;
  /**
   * Describe a revertible action: `body` does the work and yields the inverse
   * that undoes it. Returns a LAZY chain — `.effect(...)` extends it, threading
   * each step's result into the next.
   *
   * Return the chain from `init()` / `run()`: the runtime executes it and keeps
   * the inverses on that lifecycle entry's frame, unwinding them newest-first
   * when the resource is torn down or when a later step fails. That is the whole
   * of a controller's cleanup — there is no `teardown()`.
   *
   * Call `.perform()` instead when the allocation belongs to an *operation*
   * rather than to the resource (a hold taken per durable run, released when the
   * run settles or parks): it executes against the resource's current frame and
   * hands back a {@link EffectResult} whose `dispose()` ends that one allocation.
   * Such an effect MUST be disposed when its operation ends, or it accumulates
   * for the resource's lifetime.
   *
   * `reason` names the effect in recovery diagnostics.
   */
  effect<T>(reason: string, body: EffectBody<void, T>): EffectChain<T>;
  /**
   * Hold the kernel open (a listening server, a run in flight); the returned
   * closure releases it.
   *
   * The closure is a bare inverse and is NOT registered for you — which frame
   * owns a hold is a fact only the caller has. Place it in a chain:
   *
   * ```ts
   * ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold() }))
   * ```
   *
   * A hold whose lifetime is one *operation* rather than the resource (one per
   * durable run, taken inside `invoke()`) is performed instead and disposed when
   * that operation ends. A hold that is neither placed nor released keeps the
   * application from finishing.
   */
  acquireHold(reason?: string): () => void;
  /**
   * Report this resource's **observed state** — what it has learned while
   * running — publishing it at `resources.<name>.status.<field>`.
   *
   * Pushed rather than pulled because nothing but the controller knows when the
   * value was learned. Configured state stays on `snapshot()`, which the kernel
   * pulls whenever it needs it; the two never share a payload, so neither shape
   * is described twice.
   *
   * - **Replaces**, never merges: this is the resource's observed state now. A
   *   field the kind declares but this call omits reads as missing, which is the
   *   truth — declare a sometimes-absent field with a nullable type and report
   *   it as `null`.
   * - **Validated** against the kind's `status:` on every call.
   * - **Illegal before the resource has started** (`ERR_OBSERVED_STATE_BEFORE_START`) —
   *   it starts when the kernel first dispatches its `run()` or `invoke()` —
   *   except from a `Telo.Provider`, which reports from `init()` onward. A kind
   *   declaring no `status:` is refused whenever it reports.
   * - **Sticky**: the last value reported stays published until the resource is
   *   torn down. A dispatch that reports nothing leaves the previous reading in
   *   place — a listener's bound address does not stop being true between calls.
   */
  setStatus(status: Record<string, unknown>): Promise<void>;
  emitEvent(event: string, payload?: any): Promise<void>;
  /** Mint a writable cancellation source for a trigger to own (HTTP request,
   *  lambda budget). Pass `source.context` into `invokeResolved` to scope an
   *  invocation tree to it. Its `cancelAt` and `cancelAfter` run on the kernel's
   *  clock, the one {@link now} reads.
   *
   *  Its context is also a ROOT OWNER: a stream from a `with:` scope that a
   *  dispatch under it leaves behind is held until the source is `dispose()`d
   *  (the work completed) or `cancel()`led (abandoned), and cancelled then.
   *  Mint one source per unit of inbound work (a request, a delivery, a turn):
   *  a long-lived source owns what every unit dispatched under it leaves
   *  behind. An inbound transport mints its source here, never with the free
   *  `createCancellationSource(clock)`, whose context owns nothing. */
  createCancellationSource(): CancellationSource;
  /** This resource's own handle. Its `ref` is how a controller names itself in a
   *  diagnostic; its id is what the kernel stamps as a zone's `provider`. */
  readonly self: ResourceHandle;
  /**
   * Open the zone declared by this resource's `slot` (`x-telo-provides-zone`)
   * around `fn`. Kind = the declaring kind; correlation key = the annotation's
   * pointer, resolved against this resource's own manifest. Throws if `slot`
   * carries no such annotation — a controller and its schema disagreeing is a
   * defect, not a fallback.
   *
   * A scope function rather than a push/pop pair: push/pop cannot be honest
   * across async boundaries. `fn` receives the derived context to thread into
   * `invokeResolved` for the body — the discipline cancellation already has —
   * and the minted entry, which a provider with private state (an open
   * transaction, a journal) keys its own map on.
   *
   * `base` is the context the new zone is layered onto. Pass the
   * {@link InvokeContext} the controller was handed, exactly as
   * {@link requireZone} takes one: a runtime with no ambient store (the Rust
   * kernel passes its context explicitly and has none) can only implement the
   * provider half through this parameter, so omitting it would make the surface
   * unportable. Defaults to the ambient context.
   */
  withZone<T>(
    slot: string,
    fn: (ctx: InvokeContext, entry: ZoneEntry) => Promise<T>,
    base?: InvokeContext,
  ): Promise<T>;
  /** The zone required at this resource's kind's schema root
   *  (`x-telo-requires-zone` there — unconditional for every instance), or throw
   *  ERR_ZONE_REQUIRED. Reads the ambient stack unless `ctx` is given. */
  requireZone(ctx?: InvokeContext): ZoneEntry;
  /** The zone required by this resource's `field` (`x-telo-requires-zone`), or
   *  throw ERR_ZONE_REQUIRED. Reads the ambient stack unless `ctx` is given. */
  requireZone(field: string, ctx?: InvokeContext): ZoneEntry;
  /** Like {@link requireZone} but absence is a valid answer, not an error. */
  findZone(ctx?: InvokeContext): ZoneEntry | undefined;
  findZone(field: string, ctx?: InvokeContext): ZoneEntry | undefined;
  /** Ambient zones keyed on an instance the caller holds (its handle is among
   *  the entry's `keys`), innermost first — the undeclared case (a statement with
   *  no `transaction:` still joins an open one). No kind parameter: the
   *  provider's own per-instance map already discriminates — a zone this
   *  instance's owner did not open simply misses. */
  zonesFor(instance: ResourceInstance, ctx?: InvokeContext): readonly ZoneEntry[];
  /**
   * Every open zone with what it DECLARES about its contents, innermost first —
   * the runtime half of `x-telo-provides-zone`'s attributes.
   *
   * Read off the declaring kind's schema, never off the entry: a
   * {@link ZoneEntry} is identities only *because* that keeps it
   * ABI-serializable and stops any module reading another's private state off
   * the stack, and hanging attributes on it would trade that away for every
   * zone. The kernel resolves the schema instead — the one place that lookup is
   * already available — and hands the attributes over WITHOUT branching on a
   * name, exactly as `readRefSlot` returns `use` without acting on it.
   *
   * The vocabulary is closed (`sdk/zone-attributes/`), which is what lets this
   * be a typed record rather than a string-keyed bag. That is a readability
   * gain and not a semantic one: interpreting an attribute is entirely the
   * caller's — the step engine reads `atomic` to decide collapse, a parking kind
   * reads `noSuspend` to refuse, and the kernel reads neither.
   *
   * Each value is the author's REASON, so a controller refusing on an attribute
   * quotes the manifest's own sentence instead of inventing a generic message.
   */
  zoneAttributes(ctx?: InvokeContext): readonly OpenZoneAttributes[];
  /**
   * The display message for `code` as this resource's kind declares it —
   * `throws.codes.<code>.displayMessage`, the nearest along `extends` — or, for
   * a built-in ambient code, the built-in one; undefined when neither has one.
   * For a refusal a controller renders outside a dispatch (a request a server
   * answers before any route runs), where the kernel attaches nothing.
   *
   * `data` is the error's data, held to the code's declared `data` schema as
   * the kernel holds an error leaving a dispatch: a mismatch is
   * `ERR_OUTPUT_INVALID` naming the code, so the display message always formats.
   */
  declaredDisplayMessage(code: string, data?: unknown): TextRecord | undefined;
  /** The application's translations: its served languages, the negotiation that
   *  chooses one, and every text shown in one (see {@link ApplicationTranslations}). */
  readonly translations: ApplicationTranslations;
  /**
   * The zone a viewer is in: the first candidate naming an IANA time zone, spelled
   * as given, else the root Application's `timeZone:`, else `UTC`. A candidate
   * naming no zone is skipped and logged as `telo.time_zone.candidate_rejected` —
   * `warn` when the application supplied it, `debug` when the client did — and
   * never refused. The protocol's `TimeZone.Resolve`.
   */
  resolveTimeZone(candidates: readonly TimeZoneCandidate[]): string;
  /**
   * The current instant on the kernel's clock — the one `clock.now` and every expansion
   * reads, which `TELO_HOST_CLOCK_START` shifts — read fresh on each call. A controller
   * reads the current instant here and nowhere else; logs and spans keep the host's time.
   */
  now(): CelTimestamp;
  /**
   * The kernel's clock as {@link now} reads it: what a controller arms its timers on and
   * hands the free `createCancellationSource(clock)`. An armed timer is pending work until
   * it fires; housekeeping nothing awaits passes `{ background: true }`.
   */
  readonly clock: Clock;
  /** The root context for runtime-driven inbound work (request, timer, queue
   *  message): inherits nothing from whatever ambient happens to be live at the
   *  registration site — no zones, no unit of work, no trace parent, no caller token. An inbound
   *  registrant dispatches with this (or a cancellation source's context, which
   *  is one), never `undefined`.
   *
   *  With a source from {@link createCancellationSource} the context owns until
   *  that source is disposed or cancelled; without one it is the bare root,
   *  which owns nothing, so a scoped stream a dispatch under it returns is
   *  cancelled at once. */
  rootContext(opts?: { cancellation?: CancellationSource }): InvokeContext;
  /** Run `fn` detached from the caller's cancellation/trace scope: the ambient
   *  request token + span are replaced with the uncancellable root, so request
   *  teardown cannot abort the work and it does not nest under the request's
   *  trace or belong to its unit of work. Whatever outlives the call that starts it (a loop,
   *  a server, a child process) starts here, or its later log lines name that call's unit.
   *  Fire-and-forget — the call returns nothing; the task is tracked
   *  against this resource and drained (bounded) when the resource tears down,
   *  and a failure (no caller to throw to) is routed to the EventBus. */
  runDetached(fn: () => Promise<unknown>): void;
  /**
   * Open a unit of work: one piece of work this transport received and is about to hand to a
   * handler — a request, a message, a tick. Opened before anything runs for that piece, and
   * never when the piece is already in a unit. Dispatch everything the unit drives on its
   * `context`: a fresh root over `cancellation`, whatever is ambient here.
   *
   * Its start, identity and cancellation are taken at the call, before any wait. The context
   * carries a span as well while tracing is on.
   */
  openUnit(opts: OpenUnitOptions): Promise<OpenUnit>;
  /**
   * Add attributes to the completion record and the span of the unit of work `context` is
   * in, over the ones already there, each value redacted as a log line of this resource is.
   * Does nothing when the context is in no open unit. `error.type` and every `telo.*` name
   * are the runtime's: giving one is `ERR_INVALID_VALUE`.
   */
  setUnitAttributes(context: InvokeContext, attributes: Record<string, unknown>): void;
  /**
   * `stream` with every pull, and its early end, run with `context` ambient. A stream's body
   * runs under whoever pulls it, so a transport draining the stream of a unit binds it: what
   * the body logs then names the unit, and what it dispatches inherits its cancellation and
   * trace. The result can be ended early, never thrown into.
   */
  bindStream<T>(context: InvokeContext, stream: AsyncIterable<T>): Stream<T>;
  /** Open a trace span a controller owns: work inside a dispatch (a model call), or work that
   *  is no unit (a browser session). A transport opens a unit instead ({@link openUnit}).
   *  Returns a child {@link InvokeContext} to thread into `invokeResolved` so the
   *  handler nests under this span, plus `settle` to close it with an outcome.
   *  The span roots a fresh trace unless `inbound` continues an upstream one
   *  (e.g. a W3C `traceparent`). A no-op (returns `base` unchanged) when tracing
   *  is off. */
  openSpan(base: InvokeContext | undefined, opts: OpenSpanOptions): Promise<OpenSpan>;
  /** The span `ctx` carries — else the ambient one — as a W3C carrier, for work
   *  recorded now and continued later or elsewhere (a stored message, an outbound
   *  request): `openSpan(…, { inbound: carrier })` continues it as a child of that
   *  span. `undefined` when tracing is off or no span is current. */
  traceCarrier(ctx?: InvokeContext): TraceCarrier | undefined;
  /** Instruments recorded under the scope of the module declaring this resource
   *  — what the resource's author declared it to measure — exported through the
   *  root Application's `metrics.sinks`. A measurement made inside a span carries
   *  it as an exemplar while tracing is on. */
  readonly meter: Meter;
  /** As {@link meter}, under the scope of the module declaring this resource's
   *  kind: what a controller records about its own behaviour. */
  readonly controllerMeter: Meter;
  /** Dispatch by name through the traced chokepoint. See
   *  {@link InvokeByNameOptions} for `ctx` — an inbound registrant passes
   *  {@link rootContext} there so the handler inherits nothing ambient
   *  (execution-zones spec §7). */
  invoke<TInputs>(
    kind: string,
    name: string,
    inputs: TInputs,
    options?: InvokeByNameOptions,
  ): Promise<any>;
  invokeResolved<TInputs>(
    kind: string,
    name: string,
    instance: ResourceInstance,
    inputs: TInputs,
    ctx?: InvokeContext,
  ): Promise<any>;
  run(kind: string, name: string): Promise<void>;
  getResourcesByName(kind: string, name: string): RuntimeResource | null;
  registerManifest(resource: any): void;
  spawnChildContext(): EvaluationContext;
  transientChild(context: Record<string, any>): EvaluationContext;
  withManifests<T>(manifests: any[], fn: () => T): T;
  /**
   * Normalize a nested slot value to a {@link KindRef}. The value is an inline
   * definition (`{ kind, …config }` — any object without the resolved-reference
   * marker, a `name` field included), a resolved reference
   * (`{ __ref: true, kind, name, alias? }`), or a `!ref` sentinel. An inline
   * definition is *registered* into this module's scope first — minting
   * `resourceName` (or a generated one) as its name — so the returned ref always
   * points at a resource the kernel knows.
   *
   * The inverse of {@link resolveRef}: this goes slot value → ref, that goes
   * ref → live instance. Controllers that dispatch through
   * `invokeResolved(kind, name, …)` want the ref, so the invocation keeps its
   * identity for tracing and error wrapping.
   */
  ensureKindRef(value: any, resourceName?: string): KindRef;
  /** @deprecated Renamed to {@link ensureKindRef} — it produces a reference
   *  (registering an inline definition on the way), it does not resolve one. */
  resolveChildren(resource: any, resourceName?: string): { kind: string; name: string };
  /**
   * Resolve a `!ref` config field to a live instance of `T` — at a slot that
   * only dispatches, to a handle whose dispatches reach it, any other read being
   * logged once as `telo.ref.use_undeclared`. See
   * {@link resolveRefInstance} — this is the same resolution, reached through
   * the context a controller already holds. `expects` names the contract the
   * slot wants — its `x-telo-ref` string (`Cache.Store`) — so a mis-wire
   * says what was missing.
   */
  resolveRef<T>(
    value: unknown,
    guard: (candidate: unknown) => candidate is T,
    describe: () => string,
    expects?: string,
  ): T;
  /**
   * The need fulfilment held at a reference slot of this resource's own kind,
   * named by a JSON Pointer into this resource's manifest (`/access`). A
   * fulfilment is never handed over as an instance: this is how a kind opens
   * the whole thing. Any pointer that is not such a slot is `ERR_REF_UNRESOLVED`.
   */
  resolveNeed(pointer: string): NeedResolution;
  /**
   * Report what this resource observed on the fulfilment at `pointer` — one
   * member per constraint its slot `observes`. The kernel compares it with the
   * outermost need and rejects a mismatch with `ERR_NEED_UNMET`; a malformed
   * report, or one at a slot that does not observe, is
   * `ERR_NEED_OBSERVATION_INVALID`. Every observing slot must be reported by
   * the end of startup.
   */
  verifyNeed(pointer: string, observation: NeedObservation): void;
  /**
   * The live co-referrers of the target at `slot` — a JSON Pointer into this
   * resource's manifest naming a reference slot of its own kind that declares
   * `callsCoReferrers` — in application load order: the root, then its imports
   * depth-first in `imports:` order (a shared library at its first reach), each
   * module instance's declarations in the order its documents are read, a
   * template instance's body entries after them. Read at the call, so a
   * reconcile adding one reaches the next call. Any other pointer is
   * `ERR_REF_UNRESOLVED`; asked before the application has initialized,
   * `ERR_LOCAL_REF_PENDING`; asked while a reconcile rebuilds the set,
   * `ERR_INVOKE_CANCELLED`.
   */
  resolveCoReferrers(slot: string): CoReferrer[];
  /**
   * The JSON Schema the value at `pointer` — a JSON Pointer into this
   * resource's own declaration — stands for under its kind's
   * `x-telo-synthesized-schema` (`/expr`: what a query's result holds), read
   * as `telo check` reads it; `undefined` where no node synthesizes. A pointer
   * that is not one is `ERR_INVALID_VALUE`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller that needs it refuses to start without it.
   */
  resolveSynthesizedSchema?(pointer: string): Record<string, unknown> | undefined;
  /**
   * Judge `text` — one stored YAML document an untrusted author wrote — as a
   * declaration of this resource's module, and hand it back compiled
   * (`Declaration.Prepare`). Its kind is spelled as the module declaring this
   * resource's kind spells it; each key of `references` is a JSON Pointer into
   * the document, filled with what the self-relative pointer it maps to reaches
   * in this resource's own declaration. Every finding about the document comes
   * back as a diagnostic; only a malformed call is `ERR_INVALID_VALUE`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller that needs it refuses to start without it.
   */
  prepareDeclaration?(text: string, options?: PrepareDeclarationOptions): Promise<PreparedDeclarationResult>;
  /**
   * What `text` — one stored YAML document an untrusted author wrote — holds,
   * nothing of it judged (`Declaration.Read`): how a controller finds the name,
   * the places or the references a document writes itself before it asks for
   * {@link prepareDeclaration}, which reads the same text the same way. Within
   * the limits of a stored document whatever the text is; only a `text` that is
   * no string is `ERR_INVALID_VALUE`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller that needs it refuses to start without it.
   */
  readDeclaration?(text: string): DeclarationReading;
  /**
   * The kinds a stored document of `kind` may declare inline, at any depth
   * (`Declaration.Kinds`): at each slot that only reads what it holds, every
   * kind satisfying it that the document can name — the kinds
   * {@link prepareDeclaration} takes there. Sorted by `kind`. `kind` is spelled
   * as a document's is; one no document can be of is `ERR_INVALID_VALUE`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller that needs it refuses to start without it.
   */
  resolveDeclarationKinds?(kind: string): readonly DeclarationKind[];
  /**
   * The kind, role and contract of the target at `pointer` — a self-relative
   * JSON Pointer to one of this resource's own reference sites, or through one
   * (`/evaluator/sources/metrics`) — as `telo check` reads them (`Ref.Contract`):
   * plain JSON, each schema self-contained. A pointer reaching no declaration
   * is `ERR_REF_UNRESOLVED`; one that is no JSON Pointer, or ends where no
   * reference slot is, `ERR_INVALID_VALUE`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller that needs it refuses to start without it.
   */
  resolveContract?(pointer: string): ReferenceContract;
  /**
   * Claim the socket held for a `tcp` port number (`Listener.Claim`) — the
   * host's, or one a kernel bound for a port supplied `0` — so a server serves
   * the connections admitted on it rather than binding the port itself; the
   * claim says which supplied it. Resolves to `null` when no socket is held for
   * the port — bind as usual then — and refuses with `ERR_LISTENER_CLAIMED` when
   * another holder has it. Every connection admitted for the port while the
   * claim is held reaches `accept`, those held before the claim included, none
   * before this resolves. A kind typing an endpoint as a bind endpoint MUST
   * claim before it binds. Claim in `run()`, and place the release in its chain.
   */
  claimListener(port: number, accept: (connection: HandedConnection) => void): Promise<ClaimedListener | null>;
  /**
   * Claim the socket held for a `udp` port number (`Listener.Claim`, datagram
   * form) — the host's, or one a kernel bound for a port supplied `0` — so a
   * server receives the datagrams arriving on it and sends from it rather than
   * binding the port itself. Resolves to `null` when no socket is held for the
   * port — bind as usual then — and refuses with `ERR_LISTENER_CLAIMED` when
   * another holder has it. Every datagram arriving while the claim is held
   * reaches `receive`, those held before the claim included, none before this
   * resolves. The claim's `send` rejects only for a refusal decided before the
   * socket; one by the socket is dropped and logged as
   * `telo.listener.send_refused`. Claim in `run()`, and place the release in
   * its chain.
   */
  claimDatagramListener(
    port: number,
    receive: (datagram: HandedDatagram) => void,
  ): Promise<ClaimedDatagramListener | null>;
  /**
   * The manifest a name was DECLARED with, resolved in the context that OWNS
   * this resource — the same order {@link resolveRef} uses, so a declaration
   * lookup cannot disagree with an instance lookup about what a name means.
   *
   * The counterpart to {@link resolveRef} for a slot that wants a FACT about its
   * target rather than the target itself. A declaration is readable whether or
   * not the resource has been constructed, which is what lets such a slot avoid
   * an ordering edge — and what lets a resource read a slot pointing at itself.
   *
   * A name read off another declaration — a reference a declaration this
   * method returned holds — means what it means where it was WRITTEN: pass that
   * declaration as `holder`, and the name is resolved in the scope of the module
   * that declared it (its own names and its own imports' aliases). A `holder`
   * this method did not return is refused with `ERR_REF_UNRESOLVED`.
   *
   * Optional because a third-party context implementation must keep compiling;
   * a controller whose checks need it refuses to start without it.
   */
  resolveDeclaredManifest?(name: string, alias?: string, holder?: ResourceManifest): ResourceManifest | undefined;
  /**
   * An opaque text identifying a DECLARATION: `target` is a declaration
   * {@link resolveDeclaredManifest} returned, or a live resource instance (the
   * answer is then the declaration it was created from — an inheriting resource's
   * own, never its parent's configuration). Two handles are equal exactly when
   * the declaration is the same, before and after its resource is created; two
   * template instances, isolated imports or scope runs hold different
   * declarations. Compared for equality only, minted per process, never served or
   * stored. A target created from no declaration, or no declaration at all, is
   * `ERR_REF_UNRESOLVED`. Optional like {@link resolveDeclaredManifest}.
   */
  declarationHandle?(target: object): string;
  validateSchema(value: any, schema: any): void;
  /**
   * A value that arrived from outside Telo — a transport body, query or header
   * map — as the schema it was promised says it holds: every slot declaring an
   * instance value type with a plain encoding (`Telo.Timestamp`, `Telo.Duration`,
   * `Telo.Bytes`) has its text decoded into the instance, through the same walk
   * the runtime reads a YAML literal with. A value of a type declaring `members`
   * (`Telo.Url`) is built — its text, or an object of its members — and held to
   * its slot's arguments; a built one joins no redaction set: every log, trace and
   * span writer censors a value holding a sensitive member by value.
   *
   * `from` says how the value arrived. `"json"` (the default): as the parsed
   * JSON it is, so text at a typed slot is refused, never converted. `"text"`:
   * every scalar is text by transport (a query string, path parameters, headers,
   * cookies), so each string is first read as the type its slot declares in the
   * plain schema — `integer` / `number` from its numeric text, `boolean` from
   * `true` / `false`, `null` from the empty string, the first declared type that
   * reads it winning — and a single value at a list slot becomes a one-item list;
   * nothing else is converted. Any other `from` is `ERR_INVALID_VALUE`.
   *
   * A refusal is `ERR_INPUT_INVALID`, its `data.issues` one finding per refusal
   * in the issue vocabulary (`valueIssue`): `{ pointer, keyword, params }`, the
   * pointer into the value — naming the property a `required` or
   * `additionalProperties` finding is about — a value type that does not read
   * `format` with its type name, a keyword outside the vocabulary `invalid`; a
   * `members` value that does not build also carries the type's `code`
   * (`ERR_URL_INVALID`). The value is never quoted.
   *
   * Every slot the schema declares `integer` (or another CEL scalar form) comes
   * back in that form — a JSON `12` at an `integer` slot is an int64 — so CEL
   * reading the value types it as its declaration says.
   *
   * A named shape the schema references (`telo://<Alias>/<Type>`) is read as
   * the resource's module names it, and followed like any other node.
   *
   * `validated: false` says the caller has not judged the value: it is then
   * validated against the schema whatever the schema holds, every declared
   * `default:` the value leaves out is filled into what is returned, and every
   * union in a refusal is judged as `telo check` judges it. Omitted, the caller
   * has validated it already, as a transport with its own validator has: a
   * schema with no plain-encoded slot, the shapes it references included, is
   * only normalized, not validated a second time. A JSON value is decoded in
   * place; a text one is read into a copy.
   */
  readPlainEncoded(
    value: unknown,
    schema: Record<string, any>,
    options?: { validated?: boolean; from?: PlainEncodedSource },
  ): unknown;
  /** Compile an author-written JSON Schema from a resource field into a
   *  reusable validator, through the runtime's own engine — so its formats and
   *  `x-telo-*` keywords apply and one process never holds two disagreeing
   *  validators. Compile once in `create()` and validate per invocation; the
   *  result is memoized in-process but never written to the on-disk validator
   *  cache, which only warms kind schemas and invocation contracts. */
  createSchemaValidator(schema: any): DataValidator;
  registerSchema(name: string, schema: object): void;
  /** A named shape's schema: by canonical id (`telo:<Module>/<Type>`), by a
   *  `telo://<Self|Alias>/<Type>` reference read in the resource's module scope,
   *  or by a bare name this resource's module declares. */
  lookupSchema(name: string): object | undefined;
  registerTypeRules(name: string, rules: TypeRule[]): void;
  lookupTypeRules(name: string): TypeRule[] | undefined;
  /** Resolve a type reference (name string or inline schema) to a DataValidator. */
  createTypeValidator(typeRef: string | Record<string, any> | undefined): DataValidator;
  registerController(moduleName: string, kindName: string, controllerInstance: any): Promise<void>;
  registerDefinition(definition: any): void;
  /** `kinds` is the target's `exports.kinds` gate; `undefined` only when the target
   *  declares none (the legacy permissive default). */
  registerModuleImport(alias: string, targetModule: string, kinds?: readonly string[]): void;
  /**
   * Resolved controller-selection policy for the module declaring this resource.
   * `undefined` when no policy was stamped (root module, or import without
   * `runtime:`). Consumers should treat undefined as "auto."
   */
  getControllerPolicy(): ControllerPolicy | undefined;
  /**
   * URL of the entry manifest the kernel is running, or `undefined` if the
   * kernel hasn't loaded a manifest yet. Stable for the lifetime of the
   * kernel process once set; identical across every resource regardless of
   * which imported library defined it. Controllers (and the controller-loader)
   * anchor per-manifest install roots here so a single `node_modules` tree
   * and one realpath for `@telorun/sdk` are shared by every controller in
   * the process. The `undefined` case shows up only for callers that bypass
   * `Kernel.load()` (e.g. early in test setup); resource controllers always
   * see a defined value because their `init()` runs after `load()` has
   * recorded it.
   */
  getEntryUrl(): string | undefined;
  /** The npm install root threaded from the kernel's single cache-root
   *  resolution (`<cache-root>/npm`). Controllers pass it to the
   *  controller-loader so a relocated `TELO_CACHE_DIR` is honoured without the
   *  loader re-deriving the root from the entry URL. `undefined` mirrors
   *  `getEntryUrl()` (callers that bypass `Kernel.load()`). */
  getInstallRoot(): string | undefined;
  /**
   * Resolve a module-relative reference — an `Http.Static` root, a template
   * directory, a seed-data file — against the directory of the module that
   * declared this resource, and return it as a **URI**. A file a `sources:` entry
   * stages is verified as {@link resolveControllerFile} describes.
   *
   * This is the sanctioned way to reach a file that ships with a module. Never
   * derive one from `moduleContext.source` by hand: for a published module the
   * manifest's own URL is not where its payload lives, and a `dirname` of it
   * silently resolves against the process working directory instead — serving
   * the wrong files rather than failing.
   *
   * A URI rather than a filesystem path because the SDK is cross-runtime: a path
   * is only what a Node kernel happens to return for a module whose files are
   * local. Callers that need a path convert with `fileURLToPath` after checking
   * the scheme. A reference that already names its own location is not rebased: a
   * URI with a scheme is returned unchanged, and a bare absolute filesystem path
   * comes back as a `file://` URI.
   *
   * Asynchronous because a published module's assets are fetched on first
   * access — a module whose files are never read never downloads them.
   */
  resolveModuleFile(relative: string): Promise<string>;
  /**
   * Resolve a module-relative reference against the module that declares the
   * controller this resource runs, and return it as a **URI** — the file ships
   * with the code asking for it, never with the module that declared the
   * resource. The module is found as {@link resolveNativeFile} finds it.
   *
   * This is how a controller reaches its own module's assets (a browser bundle
   * it serves, a font directory a library reads). {@link resolveModuleFile} is
   * for references the resource's author wrote, which resolve against the
   * author's module.
   *
   * In a source checkout, every module file (one an `assets:` pattern selects,
   * or a notice) a `sources:` entry stages at or beneath the reference is
   * brought to its pin first: a missing or stale one is fetched from its source. Rejects with `ERR_MODULE_FILES_UNAVAILABLE` when one is
   * unpinned or cannot be staged, or when the module's `sources:` block does
   * not read.
   *
   * Asynchronous because a published module's assets are fetched on first
   * access.
   */
  resolveControllerFile(relative: string): Promise<string>;
  /**
   * Resolve a platform-specific file by the logical `name` a `native:` entry
   * declares, and return it as a `file://` **URI** — convert with
   * `fileURLToPath` for an API that takes a path.
   *
   * Resolved against the module that declares the controller this resource runs
   * — the module declaring its kind, or the ancestor a concrete-`extends` kind
   * inherits its controller from — never the module that declared the resource:
   * the file ships with the code asking for it. The first entry of that name, in
   * declaration order, whose platform tuple matches the host wins.
   *
   * Rejects with `ERR_NATIVE_FILE_UNAVAILABLE` when the module declares no such
   * name, when no entry matches the host (naming the host tuple and every tuple
   * shipped), or when a source checkout's staged file is unpinned or cannot be
   * staged. A missing or stale staged file is fetched from its source first.
   *
   * Asynchronous because a published module's native layer is fetched on first
   * use.
   */
  resolveNativeFile(name: string): Promise<string>;
  /**
   * Resolve a browser entry — an ES module a `exports.browser:` entry names —
   * by its `specifier`, against the module that declared THIS RESOURCE: the
   * entry a resource's author named ships with the author's module.
   *
   * From a published module the entry's `browser` layer is fetched on first
   * use; from a source checkout the entry is built from its `source`, together
   * with every entry of the module declaring the same `external` set.
   *
   * Rejects with `ERR_BROWSER_ENTRY_UNKNOWN` when the module declares no such
   * specifier, `ERR_BROWSER_BUILD_FAILED` when a checkout's entry does not
   * build, and `ERR_BROWSER_ENTRY_UNAVAILABLE` when a published module ships no
   * layer for it, or when the list of files the entry loads — the
   * `<path>.siblings.json` its build wrote beside it, `{ files: [{ path }] }` —
   * is missing, malformed or names a file outside the directory it is in.
   *
   * Polyglot debt: served by the Node kernel only. The Rust SDK has no
   * counterpart, and the Rust kernel skips `browser` layers.
   */
  resolveBrowserEntry(specifier: string): Promise<BrowserEntryFiles>;
  /**
   * As {@link resolveBrowserEntry}, against the module that declares the
   * controller this resource runs — found as {@link resolveNativeFile} finds
   * it. This is how a controller reaches the browser code its own module ships.
   *
   * When that module declares no such specifier, the one module it imports
   * directly that does is resolved against instead, so a controller can serve
   * an entry a library it imports ships. Rejects with
   * `ERR_BROWSER_ENTRY_AMBIGUOUS`, naming both, when two direct imports declare
   * it, and with `ERR_BROWSER_ENTRY_UNKNOWN` when none does.
   *
   * Polyglot debt: served by the Node kernel only, as above.
   */
  resolveControllerBrowserEntry(specifier: string): Promise<BrowserEntryFiles>;
  /**
   * A browser entry the running telo release itself ships, by the specifier its
   * `Telo.Builtins` archive lists under `browserEntries` (`telo builtins`) —
   * today `@telorun/cel`, the engine the kernel evaluates with, so a page
   * evaluates with the same engine as the telo serving it. The answer has the
   * shape of {@link resolveBrowserEntry}'s; `abi` is the entry's host contract,
   * for the controller to hold against what it accepts, and `digest` addresses
   * the files by content.
   *
   * The file is the one the telo distribution carries (the CLI package, its
   * single-file executable, the images) and, from a source checkout, one built
   * into the cache from the sources. Rejects with `ERR_BROWSER_ENTRY_UNKNOWN`,
   * listing the specifiers shipped, for a specifier the release does not ship,
   * and with `ERR_BROWSER_ENTRY_UNAVAILABLE` when this kernel was embedded
   * without the file.
   *
   * Polyglot debt: served by the Node kernel only; the Rust SDK has no
   * counterpart and the Rust kernel serves no browser code.
   */
  resolveBuiltinBrowserEntry(specifier: string): Promise<BrowserEntryFiles>;
  /** Load a single module (its own file + `include`d partials). Use this when
   *  you need just the declaring file's manifests. */
  loadModule(url: string, options?: LoadOptions): Promise<ResourceManifest[]>;
  /** Load a module and follow its Telo.Import chain, returning the union of
   *  the module's manifests plus all transitively-imported Telo.Definition
   *  manifests. Use this when you need the full kind surface area visible from
   *  the module. */
  loadManifests(url: string): Promise<ResourceManifest[]>;
  /**
   * The structured logger for this resource — `kernel/specs/logging.md` §13.2.
   *
   * Ambient rather than a resource (D3), because it must work before any
   * resource initializes. Records are automatically stamped with this
   * resource's identity, its module, its import-alias scope, and the active
   * dispatch span's trace and span ids — a controller never passes those.
   *
   * A controller emits diagnostics **only** through this. Writing to
   * stdout/stderr for diagnostic purposes is forbidden; writing to stdout as
   * *data* (as the `Console` module does) is a separate, legitimate concern and
   * is unaffected.
   */
  readonly log: Logger;
  /**
   * A thrown value as a log record writes its `error`: type, message, Telo frames
   * and their `stack` text with files relative to the entry module's directory,
   * `hostStack` only for a bug. A controller putting an error into an event payload
   * uses this, so the payload and the log line agree.
   */
  errorValueOf(thrown: unknown): ErrorValue;
  /**
   * Level resolution and drop accounting — what a `Telo.Sink` controller needs
   * and nothing else. A sink never attaches itself: the kernel attaches the
   * instances the root Application's `logging.sinks` / `tracing.sinks` list.
   * Ordinary controllers use {@link log}.
   */
  readonly logging: LoggingHost;
  /**
   * The host's own manifest machinery — run a manifest, analyze a manifest.
   * See {@link RuntimeSeam}. A controller that needs either reaches it here
   * rather than importing the kernel or the analyzer, so a published module
   * binds to a versioned contract instead of to whatever kernel loads it.
   */
  readonly runtime: RuntimeSeam;
  /**
   * Names the watch cycle the kernel serves in a `telo run --watch` session: an
   * opaque string compared only for equality, different for each cycle that
   * built a new kernel or rebuilt a resource, and absent (`undefined`) in every
   * other run. Every read answers the current value. A child started through
   * {@link runtime} inherits its parent's value.
   */
  readonly watchGeneration?: string;
  /**
   * Calls `listener` with the new generation each time a watch cycle moves the
   * kernel to one, and returns the function that stops it; wrap it in
   * {@link effect} so the resource's unwinding unsubscribes. Never called outside
   * a watch run. A listener that throws is logged and does not stop the others.
   * A kernel older than this member lacks it: guard on its absence.
   */
  onWatchGenerationChanged(listener: (generation: string) => void): () => void;
  readonly moduleContext: ModuleContext;
  readonly env: Record<string, string | undefined>;
  /** The application's standard input. It yields bytes (`Uint8Array` chunks), whichever
   *  isolation the application runs under; a chunk may end inside a character. */
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
}
