import type { ValidateFunction } from "ajv";
import {
  ERR_INPUT_INVALID,
  InvokeError,
  NoopValidator,
  ResourceContext,
  ResourceInstance,
  ResourceManifest,
  RuntimeError,
  RuntimeResource,
  UNCANCELLABLE_CONTEXT,
  createCancellationSource,
  deriveContext,
  getRefIdentity,
  plainSchemaWithShapes,
  resolveRefInstance,
  type RefResolveContext,
  type CancellationSource,
  type Clock,
  type ControllerPolicy,
  type EvaluationContext as IEvaluationContext,
  type InvokeByNameOptions,
  type BootTarget,
  type InvokeContext,
  type LoadOptions,
  type ModuleContext,
  type Logger,
  type OpenSpan,
  type OpenSpanOptions,
  type OpenUnit,
  type OpenUnitOptions,
  type ResourceRef,
  Stream,
  type TraceCarrier,
  type Meter,
  type ResourceDefinition,
  type ResourceHandle,
  type RuntimeSeam,
  type TypeRule,
  type OpenZoneAttributes,
  type ZoneEntry,
  type EffectBody,
  type EffectChain,
  type BrowserEntryFiles,
  type NeedObservation,
  type NeedResolution,
  type CoReferrer,
  type PrepareDeclarationOptions,
  type DeclarationKind,
  type DeclarationReading,
  type PreparedDeclarationResult,
  type ReferenceContract,
  refSentinelTarget,
  parseCanonicalTypeSchemaId,
  parseTeloTypeRef,
  canonicalTypeSchemaId,
  type CelTimestamp,
  type PlainEncodedSource,
} from "@telorun/sdk";
import type { RegisteredDefinitions } from "./controllers/resource-definition/registered-definitions.js";
import type {
  ApplicationTranslations,
  ClaimedDatagramListener,
  ClaimedListener,
  ErrorValue,
  HandedConnection,
  HandedDatagram,
  TextRecord,
  TimeZoneCandidate,
} from "@telorun/sdk";
import { EffectScope } from "./effect-scope.js";
import { declarationOfInstance, outermostDeclarationOf } from "./instance-declaration.js";
import { requireDeclarationHandle } from "./declaration-handle.js";
import { authoredDeclarationOf, declarationScopeOf } from "./declaration-scope.js";
import type { DispatchCaller, DispatchingContext } from "./failure-location.js";
import { startBootEntries } from "./boot-entries.js";
import {
  decodePlainLiterals,
  declaredScalarPaths,
  normalizeDeclaredScalars,
  reachesMembersSlot,
  createAjv,
  type DeclaredScalarPath,
  type NamedContractShape,
  type NamedShapeLookup,
  type ReachPosition,
  type ReachSite,
  type ExpansionSite,
  readExpansionSites,
  isAddressNeedType,
  needTypeOf,
  outermostNeedEntry,
  type NeedConstraint,
  type NeedTableEntry,
  isInlineDeclaration,
  isDispatchOnlySite,
  isResolvedReference,
  resolvedReference,
  judgeSchemaFindings,
  registeredDocument,
  SchemaNodeValidator,
  type ResolvedReference,
  type AnalysisRegistry,
  type EffectiveKind,
  readApplicationSourceSlot,
  pointerSegments,
  quoteKind,
  type KindSpelling,
} from "@telorun/analyzer";
import { isRefSentinel } from "@telorun/templating";
import { ZoneContext } from "./zone-context.js";
import type { InstanceExpansionInputs } from "./controllers/resource-definition/template-instance-expansion.js";
import { heldAt } from "./dependency-injection.js";
import { readStoredDeclaration } from "./prepared-declarations.js";
import { isNeedFulfilment, type NeedFulfilment } from "./need-fulfilment.js";
import type { NeedObservations } from "./need-observation.js";
import {
  checkObservation,
  compareObservation,
  constraintsOf,
  observedAt,
  referenceSiteAt,
} from "./need-resolution.js";
import { handleOfInstance, mintResourceHandle } from "./resource-handle.js";
import { declarationNamedBy } from "./co-referrer-index.js";
import * as path from "path";
import { pathToFileURL } from "url";
import { bigIntView } from "./bigint-schema-view.js";
import type { ControllerSources } from "./controllers/resource-definition/controller-resolution.js";
import { hostEnv } from "./host-env.js";
import type { LoggingHost } from "./logging/logging-host.js";
import type { ScopeConfig } from "./logging/scope-config.js";
import type { LibraryAnalysisHost } from "./internal-context.js";
import type { EvaluationContext } from "./evaluation-context.js";
import type { Holder } from "./holder.js";
import { builtFor } from "./runtime-reads.js";
import type { KernelClock } from "./kernel-clock.js";
import type { ModuleContext as KernelModuleContextImpl } from "./module-context.js";

/** The kernel's `ModuleContext` as far as logging is concerned. Declared
 *  structurally rather than imported to avoid a module cycle. */
interface KernelModuleContext {
  getLoggingConfig?(): ScopeConfig | undefined;
  callNames(): ReadonlySet<string>;
  readonly analysisView?: AnalysisRegistry;
}
import { stripCompiledValues } from "./schema-compiled-values.js";
import { resolveTypeFieldSchema, typeReferenceKey } from "./type-field-schema.js";
import { Kernel } from "./kernel.js";
import { formatAjvErrors } from "./manifest-schemas.js";
import { stampRuleCallNames } from "./type-rule-condition.js";
import { policyFingerprint } from "./runtime-registry.js";
import { runsChildApplication, type ChildHolder } from "./child-applications.js";
import { KernelRuntimeSeam } from "./runtime-seam.js";
import { describeValue, orNestingExceeded, SchemaValidator } from "./schema-validator.js";
import { inboundRefusalData } from "./schema-value-issues.js";
import { readTextEncoded } from "./text-encoded-values.js";
import { withHolderInputs } from "./holder-inputs.js";
import { acceptsBy, buildMembersValues, membersEntryText, membersIssues } from "./members-values.js";
import type { LateTexts } from "./text-records.js";
import { boundIterable } from "./bound-iterable.js";
import type { RunRedaction } from "./scope-run-redaction.js";
import { INBOUND_ABANDONED, INBOUND_COMPLETED, rootOwner } from "./held-streams.js";
import { refuseWrittenStamps } from "./metadata-stamp-refusals.js";
import { boundScopeOf } from "./declaration-scope.js";
import { isPlainMapping, referenceScopeOf, resolveInScope, type ReferenceScope, type WrittenScope } from "./reference-crossing.js";


/** How long a resource's teardown waits for its in-flight detached tasks before
 *  abandoning them (with a logged event). */
const DETACHED_DRAIN_TIMEOUT_MS = 5000;

const PUBLISHED_ARGS_SURFACE = Object.freeze({ _: Object.freeze([] as string[]) });

/** What `ctx.validateSchema` compiled for a schema object: its own instance (a
 *  schema's `$id` is registered once on it), held while the schema is. */
const validateSchemaCompiles = new WeakMap<
  object,
  { ajv: ReturnType<typeof createAjv>; effective: any; validate: ValidateFunction }
>();

function compiledValidateSchema(schema: any) {
  const known = validateSchemaCompiles.get(schema);
  if (known) return known;
  const ajv = createAjv("schema-validate");
  const effective =
    "type" in schema && typeof schema.type === "string"
      ? schema
      : {
          type: "object",
          properties: schema,
          required: Object.keys(schema),
          additionalProperties: false,
        };
  const compiled = { ajv, effective, validate: ajv.compile(effective) as ValidateFunction };
  validateSchemaCompiles.set(schema, compiled);
  return compiled;
}

export class ResourceContextImpl implements ResourceContext {
  readonly env: Record<string, string | undefined>;
  /**
   * Always empty. A controller no longer reads the command line — the root
   * Application declares its arguments with `arg:` bindings — and the SDK no
   * longer types this. It stays for controllers ALREADY PUBLISHED against the
   * old surface (`test@0.10.3` reads `ctx.args.filter` in `create()`), which
   * would otherwise throw on a property of `undefined` rather than see no
   * arguments.
   */
  readonly args: Readonly<{ _: readonly string[] }> = PUBLISHED_ARGS_SURFACE;
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  /** Id prefix of the context this resource was created in. A controller that
   *  spawns sub-resources composes their ids as `ownerPrefix + kind + "." + name`
   *  and stamps the owner on the child context it registers them into. */
  readonly ownerPrefix: string;

  get kernelInstanceId(): string {
    return this.kernel.kernelInstanceId;
  }

  /** Built lazily: most resources never log, and constructing the scoped logger
   *  eagerly for every context would allocate per resource for nothing. */
  #log: Logger | undefined;

  /** The resolved kind. It cannot come from `metadata`, which is the resource's
   *  metadata BLOCK — `kind` is its sibling, not its member, so reading
   *  `metadata.kind` yielded `undefined` and every controller record went out
   *  with no resource identity at all (§7.3). */
  #resolvedKind: string | undefined;

  /**
   * The resource's structured logger, stamped with its identity, module, and
   * import-alias scope so a record identifies *which instance* emitted it — the
   * distinction `module` alone cannot make when the same library is imported
   * twice (§7.3).
   */
  get log(): Logger {
    return (this.#log ??= this.kernel.logging.createLogger(this.#recordScope(), this.#recordIdentity()));
  }

  #scope: ScopeConfig | undefined;

  /** The one scope this resource's records are judged by, its log lines and the completion
   *  records of its units alike, so both count in one sampling window. */
  #recordScope(): ScopeConfig {
    return (this.#scope ??= this.#loggingScope() ?? this.kernel.logging.rootScope);
  }

  /** This resource as its records name it. */
  #recordIdentity(): ResourceRef | undefined {
    const kind = this.#resolvedKind;
    const name = this.metadata?.name as string | undefined;
    return kind && name ? { kind, name, id: `${this.ownerPrefix}${kind}.${name}` } : undefined;
  }

  /** The module's logging scope, with the redaction set of the scope run this
   *  resource was created in when it was created in one. */
  #loggingScope(): ScopeConfig | undefined {
    // The runtime value is always the kernel's `ModuleContext`, which carries
    // the resolved per-scope config; the field is typed as the SDK's narrower
    // interface, which deliberately does not expose kernel-internal state.
    const scope = (this.moduleContext as unknown as KernelModuleContext).getLoggingConfig?.();
    const runRedaction = (this.owningContext as unknown as { runRedaction?: RunRedaction }).runRedaction;
    if (!runRedaction) return scope;
    return { ...(scope ?? this.kernel.logging.rootScope), runRedaction };
  }

  /** A thrown value as a log record writes its error — Telo frames relative to the
   *  entry module's directory, redaction applied. */
  errorValueOf(thrown: unknown): ErrorValue {
    return this.kernel.logging.errorValueOf(thrown, this.#loggingScope());
  }

  /** The sink-facing half of the pipeline (level resolution, drop accounting).
   *  Only sink controllers reach for it; every other controller uses {@link log}. */
  get logging(): LoggingHost {
    return this.kernel.logging.host;
  }

  /** Built lazily and shared per resource: the seam holds no per-call state, and
   *  most controllers never run or analyze a manifest. */
  #runtime: RuntimeSeam | undefined;

  /** The host's own manifest machinery — see {@link RuntimeSeam}. Reached
   *  through the context so a module that needs it (`test` runs a child
   *  manifest, `assert` analyzes one) binds to a versioned contract instead of
   *  importing the kernel. */
  get runtime(): RuntimeSeam {
    if (!this.#runtime) {
      const name = this.metadata?.name as string | undefined;
      const caller = name ? `${this.#resolvedKind ?? "resource"} '${name}'` : undefined;
      const needPath = (this.moduleContext as unknown as { needPath?: readonly string[] }).needPath ?? [];
      // A scope member sits beneath its holders, as a scoped import's needs do.
      const holders = this.scopeRunContext()?.scopeHolders ?? [];
      this.#runtime = new KernelRuntimeSeam(
        this.kernel,
        caller,
        name
          ? {
              kind: this.#resolvedKind ?? "resource",
              name,
              path: [...needPath, ...holders, name],
              source: this.#writtenApplicationSource(),
            }
          : undefined,
        () => this.traceCarrier(),
        () => (name ? this.#childHolder([...needPath, ...holders, name]) : undefined),
      );
    }
    return this.#runtime;
  }

  /** This resource as the one running a child application, when its kind does. */
  #childHolder(path: readonly string[]): ChildHolder | undefined {
    const holder = this.holder;
    if (!holder || !runsChildApplication(this.kernel.getAnalysisRegistry(), this.#resolvedKind)) return undefined;
    return { holder, kind: String(this.#manifest?.kind ?? this.#resolvedKind), path };
  }

  /** The watch generation this kernel serves now, when it is a watch run. */
  get watchGeneration(): string | undefined {
    return this.kernel.watchGeneration;
  }

  /** Calls `listener` with each later watch generation; the caller wraps the returned
   *  unsubscribe in `ctx.effect`. */
  onWatchGenerationChanged(listener: (generation: string) => void): () => void {
    return this.kernel.watchGenerations.subscribe(listener, () => this.log);
  }

  /** The host's open-url hook, when it gave one (`KernelOptions.openUrl`). */
  get openUrlHook(): ((url: string) => void | Promise<void>) | undefined {
    return this.kernel.openUrl;
  }

  /** The child application's `source:` as the resource writes it, read off the
   *  field its kind annotates `x-telo-application-source`. */
  #writtenApplicationSource(): string | undefined {
    const kind = this.#resolvedKind;
    if (!kind || !this.#manifest) return undefined;
    const effective = this.kernel.getAnalysisRegistry().effectiveKind(kind);
    if (!effective) return undefined;
    const slot = readApplicationSourceSlot(effective.schema);
    const written = slot ? this.#manifest[slot.field] : undefined;
    return typeof written === "string" ? written : undefined;
  }

  kernelLoggingRootScope(): ScopeConfig {
    return this.kernel.logging.rootScope;
  }

  constructor(
    readonly kernel: Kernel,
    readonly moduleContext: ModuleContext,
    private readonly metadata: Record<string, any>,
    private readonly validator: SchemaValidator = new SchemaValidator(),
    env?: Record<string, string | undefined>,
    stdin?: NodeJS.ReadableStream,
    stdout?: NodeJS.WritableStream,
    stderr?: NodeJS.WritableStream,
    ownerPrefix = "",
    /**
     * The context that OWNS this instance — the module context for a top-level
     * resource, the per-run scope child for a `with:`-scoped one.
     *
     * Everything resource-scoped goes through here: registering a manifest,
     * resolving a sibling by name, expanding CEL, spawning a child context,
     * dispatching, publishing. `moduleContext` is reserved for what genuinely
     * belongs to the MODULE rather than to this resource's context — imports
     * (`registerImport` / `resolveImported*`), the controller policy, and the
     * logging scope, all of which a scope child inherits rather than owns.
     *
     * Getting this wrong is not cosmetic: a scoped resource that registers an
     * inline definition into the module lands it in a pending queue the module's
     * init loop has already drained, so the resource is never created and the
     * dispatch fails.
     */
    private readonly owningContext: IEvaluationContext = moduleContext,
    /**
     * The resolved kind, known long before `create()` runs. Passed here rather
     * than waited for at `bindResourceIdentity` so `ctx.log` carries resource
     * identity from the moment the context exists: a controller that captures
     * `ctx.log` in its constructor — the natural thing to do when the logger is
     * handed to a helper — would otherwise hold an identity-less logger for the
     * resource's whole life, and nothing would report that it had.
     */
    resolvedKind?: string,
  ) {
    this.#resolvedKind = resolvedKind;
    // `ctx.env` is the sanctioned host-env channel for controllers — always the
    // real environment (kernel passes its snapshot), never the locked Proxy.
    this.env = env ?? hostEnv();
    this.stdin = stdin ?? process.stdin;
    this.stdout = stdout ?? process.stdout;
    this.stderr = stderr ?? process.stderr;
    this.ownerPrefix = ownerPrefix;
    this.holder = (owningContext as Partial<EvaluationContext>).holderNamed?.(metadata?.name);
  }

  /** Whom what this resource reads and starts is recorded under; every resource
   *  the kernel creates has one. */
  readonly holder: Holder | undefined;

  /** {@link holder}, for a record of the kernel's. */
  private recordedHolder(): Holder {
    if (!this.holder) {
      throw new RuntimeError("ERR_FATAL", `[${this.metadata.name}] no module declaration this resource runs for is known`);
    }
    return this.holder;
  }

  /**
   * Where a NAME resolves from: the owning context first, then the enclosing
   * module. Same order as `ScopeContext.getInstance` and the CEL `resources`
   * layering — scope-local wins, outer is the fallback — so a `with:`-scoped
   * resource can still dispatch a module-level one by name (a server
   * whose `notFoundHandler` targets a module-level invocable).
   *
   * Registration deliberately does NOT use this: a new manifest belongs to the
   * context that owns the resource creating it, never to the module.
   */
  private contextForName(name: string): IEvaluationContext {
    return this.owningContext.resourceInstances.has(name)
      ? this.owningContext
      : this.moduleContext;
  }

  createSchemaValidator(schema: any) {
    if (!schema) {
      return new NoopValidator();
    }
    // Never persisted: the schema is author data in a RESOURCE field, which the
    // build-time warm does not walk, so a disk entry could only ever miss and
    // be rewritten on every boot. Compiling through the kernel's validator is
    // still what keeps one engine in the process — its formats, its `x-telo-*`
    // keywords, its non-strict mode.
    const validator = this.judging(() => this.validator.compile(schema, { persist: false }));
    return {
      validate: (data: any) => this.judging(() => validator.validate(data)),
      isValid: (data: any) => this.judging(() => validator.isValid(data)),
    };
  }

  /** `run`, judging a value against a schema a controller handed over. */
  private judging<T>(run: () => T): T {
    return orNestingExceeded(() => `[${this.metadata.name}]`, "the value", run);
  }

  readPlainEncoded(
    value: unknown,
    written: Record<string, any>,
    options?: { validated?: boolean; from?: PlainEncodedSource },
  ): unknown {
    const schemaForRef = (ref: string) =>
      (this.validator.getSchema(ref) as Record<string, any> | undefined) ??
      this.kernel.getAnalysisRegistry().schemaForId(ref);
    let reading = this.plainReadings.get(written);
    if (!reading) {
      // A named shape is referenced as its writer wrote it, so it is read in
      // this resource's module scope — a template body's in its defining module's.
      const canonical = this.analysisView.canonicalSchemaIn(written, this.metadata);
      const plain = plainSchemaWithShapes(canonical, schemaForRef);
      reading = {
        schema: canonical,
        plain: plain.schema,
        plainShapes: plain.shapes,
        decodes: plain.decodes,
        members: reachesMembersSlot(canonical, schemaForRef),
        scalars: declaredScalarPaths(canonical, schemaForRef),
      };
      this.plainReadings.set(written, reading);
    }
    const { schema } = reading;
    if (options?.from !== undefined && options.from !== "json" && options.from !== "text") {
      throw new RuntimeError("ERR_INVALID_VALUE", `readPlainEncoded: 'from' must be "json" or "text", not ${JSON.stringify(options.from)}.`);
    }
    // Text is read as the plain schema says the client wrote it — the schema a
    // reader outside Telo is given — before anything is decoded or judged.
    if (options?.from === "text") {
      const shapes = reading.plainShapes;
      value = readTextEncoded(value, reading.plain, (id) => shapes[id] ?? schemaForRef(id));
    }
    // Nothing to decode: the text already IS the value, and the transport has
    // validated it against this schema, so only the declared scalars move.
    if (!reading.decodes && options?.validated !== false) return normalizeDeclaredScalars(value, reading.scalars);
    const decoded = reading.decodes ? decodePlainLiterals(value, schema, schemaForRef) : value;
    // A value of a type with members (a URL) is built and held to its slot's arguments
    // as at a contract boundary: one that does not build is `ERR_INPUT_INVALID` carrying
    // the type's entry. A built one joins no redaction set — one per request would grow
    // without bound — and every observability writer censors it by the value rule.
    if (reading.members) {
      const build = buildMembersValues(decoded, schema, acceptsBy(this.validator), schemaForRef);
      if (build.refusals.length > 0) {
        throw new InvokeError(
          ERR_INPUT_INVALID,
          build.refusals.map((entry) => `${entry.pointer}: ${membersEntryText(entry)}`).join("; "),
          { issues: membersIssues(build.refusals) },
        );
      }
    }
    try {
      this.validator.compile(schema, { persist: false }).validate(decoded);
    } catch (error) {
      if (!(error instanceof RuntimeError)) throw error;
      // Where in the value each refusal is and what it violated, in the issue
      // vocabulary, so a transport can point its caller at the field rather than
      // at the whole payload. The prose stays in the message.
      throw new InvokeError(ERR_INPUT_INVALID, error.message, inboundRefusalData(error), { cause: error });
    }
    return normalizeDeclaredScalars(decoded, reading.scalars);
  }

  private readonly plainReadings = new WeakMap<
    object,
    {
      schema: Record<string, any>;
      plain: Record<string, any>;
      plainShapes: Readonly<Record<string, Record<string, unknown>>>;
      decodes: boolean;
      members: boolean;
      scalars: readonly DeclaredScalarPath[];
    }
  >();

  registerSchema(name: string, schema: object): void {
    this.kernel.registerNamedSchema(name, schema, this.validator);
  }

  /**
   * A named type's schema, `extends` folded: this module instance's own for a
   * shape some configuration varies, else the one its `Telo.JsonSchema`
   * registered, else the one the analysis registered for its declaration — the
   * same fold — so a resource reading a shape through a declaration-read
   * reference is answered whatever the creation order. A canonical
   * `telo:<module>/<Type>` id names that module's shape and a bare name this
   * resource's module's — asked by that id before the registry's bare-name entry,
   * which another module's shape of the same name may hold; any other key, and a
   * bare name this module declares no shape for, answers only from the registry.
   */
  lookupSchema(name: string): object | undefined {
    const id = this.shapeIdOf(name);
    // A shape some configuration varies is this module instance's own: the
    // validator's copy under its id is whichever instance registered first.
    const own =
      id === undefined
        ? undefined
        : (this.analysisView.varyingShape(id) ?? this.validator.getSchema(id) ?? this.analysisView.shapeLookup(id));
    return own ?? this.validator.getSchema(name);
  }

  /** The canonical id of the shape `name` names in this resource's module. */
  private shapeIdOf(name: string): string | undefined {
    const module = this.metadata.module;
    return parseCanonicalTypeSchemaId(name)
      ? name
      : parseTeloTypeRef(name)
        ? this.writtenShapeId(name)
        : !name.includes(".") && typeof module === "string"
          ? canonicalTypeSchemaId(module, name)
          : undefined;
  }

  /** Whether some configuration varies the named shape at `name`. */
  shapeVaries(name: string): boolean {
    const id = this.shapeIdOf(name);
    return id !== undefined && this.analysisView.varyingShape(id) !== undefined;
  }

  /** The canonical id of a `telo://<Self|Alias>/<Type>` reference this
   *  resource's module writes, or undefined when its scope names no module. */
  private writtenShapeId(ref: string): string | undefined {
    const canonical = this.analysisView.canonicalSchemaIn({ $ref: ref }, this.metadata).$ref;
    return parseCanonicalTypeSchemaId(canonical) ? canonical : undefined;
  }

  registerTypeRules(name: string, rules: TypeRule[]): void {
    this.validator.addTypeRules(
      name,
      rules,
      (this.moduleContext as unknown as KernelModuleContext).callNames(),
    );
  }

  lookupTypeRules(name: string): TypeRule[] | undefined {
    return this.validator.getTypeRules(name);
  }

  /** The JSON Schema behind a type field, resolved the same four ways
   *  {@link createTypeValidator} resolves it (named ref, `{kind, name}` ref
   *  object, inline `{kind, schema}`, raw schema), and then followed through a
   *  bare `telo://<module>/<Type>` `$ref` to the schema that type registered.
   *
   *  Following the `$ref` matters because AJV resolves cross-schema references
   *  against its own registry at compile time, while the kernel's registry is
   *  what actually holds these — a `Telo.JsonSchema` registers under the
   *  canonical URI as a *key*, which AJV does not treat as a resolvable id. A
   *  definition whose whole contract is `{ $ref: "telo://Self/TokenSet" }` (the
   *  sanctioned way to declare a shape once and reference it from several kinds)
   *  would otherwise be uncompilable at dispatch. Resolving here means AJV is
   *  handed the real schema and never has to resolve the reference at all.
   *
   *  Contract binding needs the schema rather than just a compiled validator
   *  anyway, for the decisions a validator cannot answer: which properties carry
   *  `x-telo-stream` and must be exempt from the walk, and which paths a
   *  `default:` can be written to. Returns undefined when the reference resolves
   *  to nothing.
   *
   *  Shared with the build-time validator warm through
   *  {@link resolveTypeFieldSchema} — the warm must land on the same schema
   *  object the runtime compiles, or its baked entry is one nothing asks for. */
  resolveTypeSchema(typeRef: unknown): Record<string, any> | undefined {
    return resolveTypeFieldSchema(typeRef, (name) => this.lookupSchema(name));
  }

  /** Compile `schema` but compose the CEL `rules:` registered under `name`.
   *
   *  A named type's rules are its business invariants, and they are reachable
   *  only through the name. {@link createTypeValidator} composes them when it is
   *  handed a bare name, but a caller that must adjust the schema first — the
   *  contract binding, which strips `x-telo-stream` properties before validating
   *  — would otherwise have to choose between the adjustment and the rules. */
  createTypeValidatorWithRules(name: string | undefined, schema: Record<string, any>) {
    const base = this.validator.compile(schema);
    const rules = name ? this.validator.getTypeRules(name) : undefined;
    return rules && rules.length > 0 ? this.validator.composeWithRules(base, name!, rules) : base;
  }

  createTypeValidator(typeRef: string | Record<string, any> | undefined) {
    if (!typeRef) return new NoopValidator();

    // String ref, or {kind, name} ref object produced by inline-resource
    // normalization (before Phase 5 injection substitutes the live instance).
    // Both resolve by looking up the registered schema — under the canonical id
    // stamped beside a resolved reference where there is one, so the shape is
    // the declaring module's rather than any module's of that name.
    const hasInlineSchema =
      typeof typeRef !== "string" && typeRef.schema && typeof typeRef.schema === "object";
    const refName = typeReferenceKey(typeRef);

    if (refName !== undefined) {
      const schema = this.validator.getSchema(refName);
      if (!schema) {
        throw new RuntimeError(
          "ERR_TYPE_NOT_FOUND",
          `Type "${refName}" not found in schema registry`,
        );
      }
      const base = this.validator.compile(schema);
      const rules = this.validator.getTypeRules(refName);
      if (rules && rules.length > 0) {
        return this.validator.composeWithRules(base, refName, rules);
      }
      return base;
    }

    // Strings were handled above. TS can't follow the narrowing through the
    // compound `refName` expression, so restate it here.
    if (typeof typeRef === "string") return this.validator.compile(typeRef);

    // Inline schema object: if it has a `schema` property, it's a type resource shape
    if (hasInlineSchema) {
      const base = this.validator.compile(typeRef.schema);
      const rules = Array.isArray(typeRef.rules) ? typeRef.rules : [];
      if (rules.length > 0) {
        stampRuleCallNames(rules, (this.moduleContext as unknown as KernelModuleContext).callNames());
        return this.validator.composeWithRules(base, "inline", rules);
      }
      return base;
    }

    // Raw JSON Schema object (direct schema, not wrapped in type resource)
    return this.validator.compile(typeRef);
  }

  validateSchema(value: any, schema: any) {
    this.judging(() => this.judgeAgainst(value, schema));
  }

  private judgeAgainst(value: any, schema: any): void {
    const { ajv, effective, validate } = compiledValidateSchema(schema);
    // A BigInt-normalized view: AJV reads `integer` as `typeof == "number"`, so a
    // CEL integer (int64) would be rejected at a slot it satisfies. This validator
    // runs without `useDefaults` and already checks a derived value, so there is
    // nothing to merge back. See `bigint-schema-view.ts`.
    const { view, context } = bigIntView(stripCompiledValues(value, effective));
    const isValid = validate(view, context);
    if (!isValid) {
      // The verbose twin the refusal's unions are decided on.
      let nodes: SchemaNodeValidator | undefined;
      const nodesOf = (): SchemaNodeValidator => {
        if (!nodes) {
          nodes = new SchemaNodeValidator(createAjv("locating"), {
            resolveReference: (id) => registeredDocument(ajv, id),
            run: (check, value) => {
              const normalized = bigIntView(value);
              return check(normalized.view, normalized.context);
            },
          });
        }
        return nodes;
      };
      const judged = judgeSchemaFindings(validate.errors, {
        value: view,
        schema: effective,
        validate: (node, at) => nodesOf().findingsFor(effective)(node, at),
        reference: (node, ref) => nodesOf().reference(node, ref),
      });
      // Refused either way; where judging its unions could not finish, the
      // validator's own findings are phrased.
      const findings = judged.finished ? judged.issues : (validate.errors ?? []);
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `[${this.metadata.name}] Invalid value. Error: ${formatAjvErrors(findings, view)}`,
      );
    }
  }

  /** A source whose context is a root owner: what a dispatch under it leaves
   *  behind is held until the source is disposed (completed) or cancelled
   *  (abandoned). */
  createCancellationSource(): CancellationSource {
    const source = createCancellationSource(this.clock);
    const owner = rootOwner();
    source.token.onCancelled(() => owner.close(INBOUND_ABANDONED));
    return {
      token: source.token,
      context: deriveContext(source.context, { owner }),
      cancel: (reason?: string) => source.cancel(reason),
      cancelAt: (at: CelTimestamp) => source.cancelAt(at),
      cancelAfter: (ms: number) => source.cancelAfter(ms),
      dispose: () => {
        source.dispose();
        owner.close(INBOUND_COMPLETED);
      },
    };
  }

  // ── Execution zones (kernel/specs/execution-zones.md) ─────────────────────
  //
  // Identity is held here (it is the resource's, not the zone subsystem's);
  // everything else delegates to `ZoneContext`, which owns the annotation
  // resolution, correlation walk and stack matching — and memoizes them, since
  // this sits on the dispatch path.

  #self: ResourceHandle | undefined;
  #zones: ZoneContext | undefined;
  /** The manifest the instance was created from — the object Phase-5 injection
   *  mutates, which a need's pointer is read against. */
  #manifest: Record<string, unknown> | undefined;

  /** Kernel-internal: stamped at `create()`, the moment the instance exists. */
  bindResourceIdentity(
    handle: ResourceHandle,
    resolvedKind: string,
    manifest: Record<string, unknown>,
  ): void {
    this.#self = handle;
    this.#manifest = manifest;
    // The kind is NOT restated here. It is set at construction — the single
    // production site always has it — and `#log` is memoized on first access, so
    // a late assignment could not reach a logger a controller already holds. A
    // fallback here would read as a guarantee it cannot provide.
    this.#zones = new ZoneContext({
      resourceName: (this.metadata?.name as string) ?? "<unnamed>",
      resolvedKind,
      self: handle,
      // The SAME object Phase-5 injection later mutates, so a correlation
      // pointer read at invoke time sees live instances in ref slots.
      manifest,
      resolveDefinition: (kind) => this.kernel.getAnalysisRegistry().resolveDefinition(kind),
      effectiveKind: (kind) => this.kernel.getAnalysisRegistry().effectiveKind(kind),
      isAssignable: (candidate, constraint) =>
        this.kernel.getAnalysisRegistry().isAssignable(candidate, constraint),
      scope: this.owningContext as unknown as WrittenScope,
      readDeclaration: (declaration) => {
        this.kernel.recordReached(this.recordedHolder(), declaration);
        return this.readAcrossReference(declaration);
      },
      keyedOn: (instance) => {
        const declaration = outermostDeclarationOf(instance);
        if (declaration) this.kernel.recordReached(this.recordedHolder(), declaration);
      },
      kindScope: this.moduleContext as unknown as KernelModuleContextImpl,
    });
  }

  get self(): ResourceHandle {
    if (!this.#self) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `[${this.metadata.name}] ctx.self is unavailable inside create() — the handle is minted when create() returns`,
      );
    }
    return this.#self;
  }

  /** The zone subsystem, available once `create()` has returned. */
  private zoneContext(): ZoneContext {
    if (!this.#zones) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `[${this.metadata.name}] zones are unavailable inside create() — the handle is minted when create() returns`,
      );
    }
    return this.#zones;
  }

  withZone<T>(
    slot: string,
    fn: (ctx: InvokeContext, entry: ZoneEntry) => Promise<T>,
    base?: InvokeContext,
  ): Promise<T> {
    return this.zoneContext().withZone(slot, fn, base);
  }

  /** The outermost open `atomic` zone this resource's requirement is met by, or
   *  no answer for one requiring none. */
  guardRecordedIn(ctx: InvokeContext): { readonly zone?: ZoneEntry } | undefined {
    return this.zoneContext().guardRecordedIn(ctx);
  }

  requireZone(ctx?: InvokeContext): ZoneEntry;
  requireZone(field: string, ctx?: InvokeContext): ZoneEntry;
  requireZone(fieldOrCtx?: string | InvokeContext, ctx?: InvokeContext): ZoneEntry {
    return typeof fieldOrCtx === "string"
      ? this.zoneContext().requireZone(fieldOrCtx, ctx)
      : this.zoneContext().requireZone(undefined, fieldOrCtx);
  }

  findZone(ctx?: InvokeContext): ZoneEntry | undefined;
  findZone(field: string, ctx?: InvokeContext): ZoneEntry | undefined;
  findZone(fieldOrCtx?: string | InvokeContext, ctx?: InvokeContext): ZoneEntry | undefined {
    return typeof fieldOrCtx === "string"
      ? this.zoneContext().findZone(fieldOrCtx, ctx)
      : this.zoneContext().findZone(undefined, fieldOrCtx);
  }

  zonesFor(instance: ResourceInstance, ctx?: InvokeContext): readonly ZoneEntry[] {
    return this.zoneContext().zonesFor(instance, ctx);
  }

  zoneAttributes(ctx?: InvokeContext): readonly OpenZoneAttributes[] {
    return this.zoneContext().zoneAttributes(ctx);
  }

  declaredDisplayMessage(code: string, data?: unknown): TextRecord | undefined {
    return this.kernel.declaredDisplayMessage(this.#resolvedKind, code, data, this.#describeSelf());
  }

  get translations(): ApplicationTranslations {
    return this.kernel.translationsFor(this.#resolvedKind);
  }

  now(): CelTimestamp {
    return this.kernelClock().now();
  }

  /** The kernel's clock as `now()` reads it, with the timers it arms. */
  get clock(): Clock {
    return this.kernelClock().shifted;
  }

  /** The clock the owning context's expansions read. */
  private kernelClock(): KernelClock {
    return (this.owningContext as unknown as EvaluationContext).clock;
  }

  resolveTimeZone(candidates: readonly TimeZoneCandidate[]): string {
    return this.kernel.resolveTimeZone(candidates, this.log);
  }

  /** The root context for runtime-driven inbound work — inherits nothing from
   *  whatever ambient happens to be live at the registration site. */
  rootContext(opts?: { cancellation?: CancellationSource }): InvokeContext {
    return opts?.cancellation?.context ?? UNCANCELLABLE_CONTEXT;
  }

  /** In-flight fire-and-forget tasks this resource spawned. Owned here, not by
   *  the kernel: the resource drains them in its own teardown (see
   *  `drainDetached`), so background work is bounded by the resource's lifetime. */
  private readonly pendingDetached = new Set<Promise<unknown>>();

  runDetached(fn: () => Promise<unknown>): void {
    // Fire-and-forget: a detached task has no caller to throw to, so route a
    // failure to the EventBus rather than letting it go unhandled. We track the
    // error-handled chain (not the raw promise) so teardown drains a task whose
    // settlement is already observed here.
    const tracked = this.owningContext
      .runDetached(fn) // bare scope-detach primitive
      .catch((err: unknown) => {
        // A detached task has no caller to throw to, so this record is the only
        // report. It replaces the bus event rather than joining it: `eventName`
        // IS the bridge to the event bus (§4), and a record already reaches every
        // sink including the debug wire, so emitting both would ship two copies
        // of one fact with two payload shapes to keep in step.
        this.log.error("Detached task failed", undefined, {
          error: err,
          eventName: "background.task.error",
        });
      })
      .finally(() => {
        this.pendingDetached.delete(tracked);
      });
    this.pendingDetached.add(tracked);
  }

  /**
   * Await this resource's in-flight detached tasks, bounded by
   * `DETACHED_DRAIN_TIMEOUT_MS`. Folded into the resource's teardown by the
   * kernel, so tearing the resource down drains its background work (and its
   * dependencies, torn down later in reverse order, are still alive meanwhile).
   * Past the bound, remaining tasks are abandoned with a logged event rather
   * than blocking shutdown.
   */
  async drainDetached(): Promise<void> {
    if (this.pendingDetached.size === 0) return;
    let disarm: (() => void) | undefined;
    const timeout = new Promise<void>((resolve) => {
      disarm = this.clock.schedule(DETACHED_DRAIN_TIMEOUT_MS, resolve);
    });
    await Promise.race([Promise.allSettled([...this.pendingDetached]), timeout]);
    disarm?.();
    if (this.pendingDetached.size > 0) {
      this.log.warn(
        `Abandoned ${this.pendingDetached.size} background task(s) after waiting ` +
          `${DETACHED_DRAIN_TIMEOUT_MS}ms for them to drain`,
        { "telo.detached.abandoned": this.pendingDetached.size },
        { eventName: "background.task.abandoned" },
      );
    }
  }

  openUnit(opts: OpenUnitOptions): Promise<OpenUnit> {
    return this.kernel.units.open(
      {
        scope: this.#recordScope(),
        resource: this.#recordIdentity(),
        context: this.owningContext as unknown as EvaluationContext,
      },
      this.rootContext({ cancellation: opts.cancellation }),
      opts,
    );
  }

  setUnitAttributes(context: InvokeContext, attributes: Record<string, unknown>): void {
    this.kernel.units.setAttributes(this.#recordScope(), context, attributes);
  }

  bindStream<T>(context: InvokeContext, stream: AsyncIterable<T>): Stream<T> {
    return new Stream(boundIterable(context, stream));
  }

  openSpan(base: InvokeContext | undefined, opts: OpenSpanOptions): Promise<OpenSpan> {
    return this.owningContext.openSpan(base, opts);
  }

  traceCarrier(ctx?: InvokeContext): TraceCarrier | undefined {
    return this.owningContext.traceCarrier(ctx);
  }

  #meter: Meter | undefined;
  #controllerMeter: Meter | undefined;

  /** Instruments under the scope of the module declaring this resource. */
  get meter(): Meter {
    const module = this.metadata?.module;
    return (this.#meter ??= this.kernel.meterForModule(
      typeof module === "string" ? module : this.kernel.moduleIdentityDeclaringKind(this.#resolvedKind),
    ));
  }

  /** Instruments under the scope of the module declaring this resource's kind. */
  get controllerMeter(): Meter {
    return (this.#controllerMeter ??= this.kernel.meterForModule(this.kernel.moduleIdentityDeclaringKind(this.#resolvedKind)));
  }

  invoke<TInputs>(
    kind: string,
    name: string,
    inputs: TInputs,
    options?: InvokeByNameOptions,
  ): Promise<any> {
    return (this.contextForName(name) as unknown as DispatchingContext).invoke(
      kind,
      name,
      options?.holderInputs ? withHolderInputs(inputs, options.holderInputs, kind, name) : inputs,
      options?.ctx,
      this.dispatchCaller(),
    );
  }

  invokeResolved<TInputs>(
    kind: string,
    name: string,
    instance: ResourceInstance,
    inputs: TInputs,
    ctx?: InvokeContext,
  ): Promise<any> {
    return (this.owningContext as unknown as DispatchingContext).invokeResolved(
      kind,
      name,
      instance,
      inputs,
      ctx,
      this.dispatchCaller(),
    );
  }

  #caller: DispatchCaller | undefined;

  /** This resource as the issuer of a dispatch — what a failure leaving it is
   *  located in. Kept once the declaration it was created from is bound. */
  private dispatchCaller(): DispatchCaller | undefined {
    if (this.#caller) return this.#caller;
    const name = this.metadata?.name;
    const kind = this.#resolvedKind;
    if (typeof name !== "string" || kind === undefined) return undefined;
    const module = (this.moduleContext as { source?: unknown }).source;
    const declaration = this.#manifest
      ? (authoredDeclarationOf(this.#manifest) ?? (this.#manifest as unknown as ResourceManifest))
      : undefined;
    const caller: DispatchCaller = {
      kind,
      name,
      ...(typeof module === "string" ? { module } : {}),
      ...(declaration ? { declaration } : {}),
    };
    if (declaration) this.#caller = caller;
    return caller;
  }

  resolveImportedInstance(alias: string, name: string): ResourceInstance | undefined {
    // Through the owning context, so a scope run's own `Telo.Import`s answer
    // first; at module level it is the module context itself.
    return (this.owningContext as EvaluationContext).resolveImportedInstance(alias, name);
  }

  indexScopedLibrary(library: KernelModuleContextImpl, scope: { alias: string; holder: string; field: string }): () => void {
    return this.kernel.indexScopedLibrary(library, scope);
  }

  reindexCoReferrers(): void {
    this.kernel.reindexCoReferrers();
  }

  /** The scope run owning this resource, when it is declared in one. */
  scopeRunContext(): EvaluationContext | undefined {
    const owning = this.owningContext as EvaluationContext;
    return owning !== (this.moduleContext as unknown) && owning.scopeHolders?.length > 0 ? owning : undefined;
  }

  /**
   * The manifest a name was DECLARED with, resolved in the context that OWNS
   * this resource — scope-local first, enclosing module as the fallback, an
   * alias routing into that import's exports. The same order `resolveRef` and
   * the CEL `resources` layering use, so a declaration lookup cannot disagree
   * with them about what a name means.
   *
   * Used to resolve a DECLARATION-derived contract slot at bind time. With
   * `holder` — a declaration a lookup returned — the name is resolved in the
   * scope that declared the holder, where the reference was written.
   */
  resolveDeclaredManifest(name: string, alias?: string, holder?: ResourceManifest): ResourceManifest | undefined {
    const found = this.declaredManifest(name, alias, holder);
    if (found && this.holder) this.kernel.recordDeclarationRead(this.holder, found);
    return found;
  }

  declarationHandle(target: object): string {
    return requireDeclarationHandle(target);
  }

  /** Kernel-internal: {@link resolveDeclaredManifest} for a read of the kernel's
   *  own, which no controller is handed. */
  declaredManifest(name: string, alias?: string, holder?: ResourceManifest): ResourceManifest | undefined {
    if (holder === undefined) {
      const own = this.owningContext.resolveDeclaredManifest?.(name, alias);
      const handedOn = this.handedOnDeclaration(name, alias);
      if (handedOn === undefined) return own;
      if (own !== undefined && own !== handedOn) {
        throw new RuntimeError(
          "ERR_REF_UNRESOLVED",
          `[${this.metadata.name}] '${alias ? `${alias}.` : ""}${name}' names one resource where this resource wrote it and another where the value forwarded into it was written. Read the reference with the declaration holding it, ctx.resolveDeclaredManifest(name, alias, holder).`,
        );
      }
      return handedOn;
    }
    const scope = declarationScopeOf(holder);
    if (!scope) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `'${alias ? `${alias}.` : ""}${name}' was read from a declaration the runtime did not hand out, so the scope it was written in is unknown. Pass a declaration a lookup returned, or none for a name this resource wrote.`,
      );
    }
    return scope.resolveDeclaredManifest?.(name, alias);
  }

  /** The context references this resource wrote are resolved in. */
  referenceScope(): ReferenceScope | undefined {
    return referenceScopeOf(this.owningContext);
  }

  /** The manifest this context's resource is created from. */
  #creationManifest: ResourceManifest | undefined;

  /** Kernel-internal: the manifest the resource is created from, so a reference
   *  a template forward handed into it is found where it was bound. */
  bindCreationManifest(manifest: ResourceManifest): void {
    this.#creationManifest = manifest;
    this.#ownReferenceSites = undefined;
  }

  /**
   * The declaration a reference this resource holds by `(name, alias)` names
   * where it was WRITTEN, for one a template forward handed on bound to the
   * scope that wrote it; undefined when the resource holds no such reference.
   */
  private handedOnDeclaration(name: string, alias: string | undefined): ResourceManifest | undefined {
    const manifest = this.#creationManifest;
    if (!manifest) return undefined;
    let found: ResourceManifest | undefined;
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (isResolvedReference(value)) {
        const scope = boundScopeOf(value) as WrittenScope | undefined;
        if (!scope || value.name !== name || (value.alias ?? undefined) !== alias) return;
        const declaration = scope.resolveDeclaredManifest?.(name, alias);
        if (found !== undefined && declaration !== found) {
          throw new RuntimeError(
            "ERR_REF_UNRESOLVED",
            `[${this.metadata.name}] '${alias ? `${alias}.` : ""}${name}' was handed into this resource from two places it names different resources in. Read the reference with the declaration holding it, ctx.resolveDeclaredManifest(name, alias, holder).`,
          );
        }
        found = declaration;
        return;
      }
      if (!isPlainMapping(value)) return;
      for (const item of Object.values(value)) visit(item);
    };
    visit(manifest);
    return found;
  }

  /** The named shape a contract field of `holder` names, read from the
   *  declarations the load holds. */
  resolveNamedContractShape(
    typeField: unknown,
    holder: Record<string, any>,
  ): NamedContractShape | undefined {
    return this.kernel.resolveNamedContractShape(typeField, holder);
  }

  resolveRef<T>(
    value: unknown,
    guard: (candidate: unknown) => candidate is T,
    describe: () => string,
    expects?: string,
  ): T {
    // Two things the raw resolver cannot do from a `{ moduleContext }` slice:
    //
    //  - A `!ref` can reach a controller as the raw SENTINEL. Phase-5 injection
    //    substitutes at the concrete sites of the kind's reach, which stops at an
    //    `x-telo-scope` array, so a ref slot on a scoped resource is not an
    //    injection site. (Phase 2.5 does rewrite such a
    //    sentinel to `{kind, name}` when it can name a target, so the shape that
    //    arrives varies — both are accepted.) `ensureKindRef` is the same rescue
    //    the sentinel path already performs for hidden slots.
    //  - A scope-local name lives in the OWNING context, not the module, so a
    //    `with:`-scoped resource referencing a scoped sibling has to resolve in
    //    the same order `contextForName` and `ScopeContext.getInstance` use —
    //    scope-local first, module as the fallback — or CEL and `!ref` disagree
    //    about what a name means inside a scope.
    //
    // A need's fulfilment is never an instance a controller holds: it is read by
    // field (`needs.<need>.<field>`), so a reference reaching one is refused
    // here, whichever shape it arrives in.
    const normalized = isRefSentinel(value) ? this.ensureKindRef(value) : value;
    // An inline declaration is no reference, whatever fields it holds — a
    // `name` among them names nothing (`resolved-reference.ts`).
    if (isInlineDeclaration(normalized) && !guard(normalized)) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${describe()} must be a \`!ref\` to a ${expects ? `resource satisfying \`${expects}\`` : "resource"}.`,
      );
    }
    const refusingNeeds = (candidate: unknown): candidate is T => {
      if (isNeedFulfilment(candidate)) {
        throw new RuntimeError(
          "ERR_REF_UNRESOLVED",
          `${describe()} references a need's fulfilment (need type ${quoteKind(candidate.type, this.moduleContext as unknown as KindSpelling)}), which is ` +
            `never handed to a controller as an instance. Read its fields through CEL — ` +
            `\`needs.<need>.<field>\`, or \`resources.<name>.<field>\` for a fulfilment the module ` +
            `writes — instead.`,
        );
      }
      return guard(candidate);
    };
    // A reference handed on past the declaration that wrote it (a template
    // forward) resolves where it was written, never in this resource's scope.
    const bound = referenceScopeOf(boundScopeOf(normalized));
    const scope = bound ? boundRefContext(bound) : this;
    // A reference still in its slot — resolved from `create()`, ahead of
    // injection — is held as injection would hold it.
    const site = this.ownSiteHolding(value);
    if (!site || !isDispatchOnlySite(site)) {
      return resolveRefInstance(normalized, scope, refusingNeeds, describe, expects);
    }
    const held = (candidate: unknown): unknown =>
      typeof candidate === "object" && candidate !== null && handleOfInstance(candidate) && !isNeedFulfilment(candidate)
        ? heldAt(site, this.kernel.slotHolderOf(this.#creationManifest!), candidate as ResourceInstance)
        : candidate;
    const guardHeld = (candidate: unknown): candidate is T => refusingNeeds(held(candidate));
    return held(resolveRefInstance(normalized, scope, guardHeld, describe, expects)) as T;
  }

  /** This resource's own reference sites by the reference each holds, read once:
   *  a controller may resolve a reference on every dispatch. */
  #ownReferenceSites: ReadonlyMap<unknown, ReachSite> | undefined;

  /** The reference site of this resource's own declaration still holding the
   *  reference `value`; undefined for a value no slot of it holds. */
  private ownSiteHolding(value: unknown): ReachSite | undefined {
    if (!this.#creationManifest || !(isResolvedReference(value) || isRefSentinel(value))) return undefined;
    this.#ownReferenceSites ??= new Map(
      this.analysisView
        .referenceSitesOf(this.#creationManifest)
        .filter((site) => site.refs.length > 0)
        .map((site) => [site.data, site]),
    );
    return this.#ownReferenceSites.get(value);
  }

  /** The observations this resource owes, set by the kernel at `create()`. */
  #needObservations: NeedObservations | undefined;

  /** Kernel-internal: the observing slots this resource must report on. */
  bindNeedObservations(tracker: NeedObservations): void {
    this.#needObservations = tracker;
  }

  /** The fulfilment at a reference slot of this resource's own kind, named by
   *  JSON Pointer, and the need it fulfils when the slot names one. */
  private needAt(pointer: string): {
    label: string;
    fulfilment: NeedFulfilment;
    observes: NeedConstraint[];
    needPath?: string[];
  } {
    const label = `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`;
    const manifest = this.#manifest;
    if (!manifest) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `[${this.metadata.name}] needs are unavailable inside create() — they are opened from init() on`,
      );
    }
    const site = referenceSiteAt(
      this.analysisView.referenceSitesOf(manifest as unknown as ResourceManifest),
      pointer,
    );
    if (!site) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${label}: '${pointer}' is not a reference slot of its kind, so it holds no need to resolve.`,
      );
    }
    const value = isRefSentinel(site.data) ? this.ensureKindRef(site.data) : site.data;
    const fulfilment = resolveRefInstance(
      value,
      this,
      isNeedFulfilment,
      () => `${label}: '${pointer}'`,
      "a need's fulfilment",
    );
    const ref = value as { name: string; alias?: string };
    let needPath: string[] | undefined;
    const module = this.moduleContext as unknown as {
      needPath?: readonly string[];
      isNeed?(name: string): boolean;
    };
    if ((!ref.alias || ref.alias === "Self") && module.isNeed?.(ref.name)) {
      needPath = [...(module.needPath ?? []), ref.name];
    }
    return { label, fulfilment, observes: observedAt(site), ...(needPath ? { needPath } : {}) };
  }

  private outermostNeed(needPath: string[] | undefined): NeedTableEntry | undefined {
    const table = this.kernel.needTable;
    return needPath && table ? outermostNeedEntry(table, needPath) : undefined;
  }

  resolveNeed(pointer: string): NeedResolution {
    const { fulfilment, needPath } = this.needAt(pointer);
    const target =
      handleOfInstance(fulfilment) ??
      mintResourceHandle(fulfilment, fulfilment.type, needPath?.at(-1) ?? pointer);
    const outermost = this.outermostNeed(needPath);
    const parameters = outermost?.need.parameters;
    const portKey =
      isAddressNeedType(outermost?.need.type) &&
      parameters &&
      typeof parameters === "object" &&
      typeof (parameters as { port?: unknown }).port === "string"
        ? (parameters as { port: string }).port
        : undefined;
    const port =
      portKey === undefined
        ? undefined
        : this.kernel.getResolvedPorts().find((resolved) => resolved.name === portKey)?.port;
    return {
      target,
      fields: { ...fulfilment.fields },
      sensitive: [...fulfilment.sensitiveFields],
      constraints: constraintsOf(outermost),
      ...(parameters && typeof parameters === "object" && !Array.isArray(parameters)
        ? { parameters: { ...(parameters as Record<string, unknown>) } }
        : {}),
      ...(port !== undefined ? { port } : {}),
    };
  }

  verifyNeed(pointer: string, observation: NeedObservation): void {
    const { label, fulfilment, observes, needPath } = this.needAt(pointer);
    const checked = checkObservation(label, pointer, observes, observation);
    this.#needObservations?.record(pointer);
    const shape = needTypeOf(this.kernel.getAnalysisRegistry().resolveDefinition(fulfilment.type));
    compareObservation(
      this.outermostNeed(needPath),
      fulfilment.type,
      shape?.features ?? [],
      checked,
      this.moduleContext as unknown as KindSpelling,
    );
  }

  #synthesizedSchemaAt: ((place: readonly string[]) => Record<string, unknown> | undefined) | undefined;
  readonly #synthesizedSchemas = new Map<string, Record<string, unknown> | undefined>();

  /** Kernel-internal: how the schema a value of this resource synthesizes is
   *  read, bound before `create()`. */
  bindSynthesizedSchemas(reader: (place: readonly string[]) => Record<string, unknown> | undefined): void {
    this.#synthesizedSchemaAt = reader;
  }

  resolveSynthesizedSchema(pointer: string): Record<string, unknown> | undefined {
    const label = `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`;
    const place = pointer === "" ? [] : pointerSegments(pointer);
    if (place === undefined) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: '${pointer}' is not a JSON Pointer into this resource's declaration.`,
      );
    }
    const reader = this.#synthesizedSchemaAt;
    if (!reader) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `${label}: synthesized schemas are unavailable before the resource is created`,
      );
    }
    if (!this.#synthesizedSchemas.has(pointer)) this.#synthesizedSchemas.set(pointer, reader(place));
    return this.#synthesizedSchemas.get(pointer);
  }

  prepareDeclaration(text: string, options?: PrepareDeclarationOptions): Promise<PreparedDeclarationResult> {
    return this.kernel.prepareDeclaration(
      {
        label: `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`,
        kind: this.#resolvedKind ?? "",
        context: this.owningContext,
        holder: this.recordedHolder(),
        declaration: this.#manifest as unknown as ResourceManifest | undefined,
        effects: this.effects,
      },
      text,
      options,
    );
  }

  readDeclaration(text: string): DeclarationReading {
    return readStoredDeclaration(`${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`, text);
  }

  resolveDeclarationKinds(kind: string): readonly DeclarationKind[] {
    return this.kernel.resolveDeclarationKinds(
      {
        label: `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`,
        kind: this.#resolvedKind ?? "",
        holder: this.recordedHolder(),
      },
      kind,
    );
  }

  resolveContract(pointer: string): ReferenceContract {
    const label = `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`;
    const manifest = this.#manifest;
    if (!manifest) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `[${this.metadata.name}] reference contracts are unavailable inside create() — they are read from init() on`,
      );
    }
    return this.kernel.resolveReferenceContract(
      { label, context: this.owningContext, holder: this.recordedHolder(), declaration: manifest as unknown as ResourceManifest },
      pointer,
    );
  }

  resolveCoReferrers(slot: string): CoReferrer[] {
    const label = `${this.#resolvedKind ?? "resource"} '${(this.metadata?.name as string) ?? "<unnamed>"}'`;
    const manifest = this.#manifest;
    if (!manifest) {
      throw new RuntimeError(
        "ERR_RESOURCE_IDENTITY_UNBOUND",
        `[${this.metadata.name}] co-referrers are unavailable inside create() — they are asked for at dispatch`,
      );
    }
    const site = referenceSiteAt(
      this.analysisView.referenceSitesOf(manifest as unknown as ResourceManifest),
      slot,
    );
    const written = site?.refs.find((ref) => ref.slot.callsCoReferrers)?.slot.callsCoReferrers;
    if (!site || !written) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${label}: '${slot}' is not a reference slot of its kind declaring 'callsCoReferrers', ` +
          `so it has no co-referrers to resolve.`,
      );
    }
    const target = declarationNamedBy(site.data, this.owningContext);
    if (!target) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${label}: '${slot}' names no declaration this resource can reach, so it has no co-referrers.`,
      );
    }
    // The sites are read off the registry's copies, which hold the kind
    // canonical in the module that wrote the slot, as the index compares it.
    const named = this.kernel.getAnalysisRegistry().resolveDefinition(written.kind);
    const coKind = named ? `${named.metadata.module}.${named.metadata.name}` : undefined;
    if (!coKind) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${label}: '${slot}' calls the co-referrers of kind '${written.kind}', which resolves to no registered kind.`,
      );
    }
    const call = { kind: coKind, slot: written.slot };
    const self = authoredDeclarationOf(manifest) ?? manifest;
    return this.kernel
      .coReferrerIndexFor(target, `${label}: '${slot}'`)
      .coReferrersOf(call, target)
      .filter((declaration) => declaration.manifest !== self)
      .map(({ context, name }) => {
        const instance = context.resourceInstances.get(name)?.instance;
        if (!instance) {
          throw new RuntimeError(
            context.state === "Initialized" ? "ERR_RESOURCE_NOT_FOUND" : "ERR_LOCAL_REF_PENDING",
            `${label}: co-referrer '${name}' at '${slot}' is declared but not initialized.`,
          );
        }
        const handle = handleOfInstance(instance);
        if (!handle) {
          throw new RuntimeError("ERR_FATAL", `${label}: co-referrer '${name}' has no resource handle.`);
        }
        return { target: handle, instance };
      });
  }

  /** Name lookup with scope-local precedence, for {@link resolveRefInstance}. */
  resolveLocalInstance(name: string): ResourceInstance | undefined {
    const context = this.contextForName(name) as EvaluationContext;
    const instance = context.resourceInstances.get(name)?.instance;
    // What is being rebuilt beside it is waited for; anyone else is told it went away.
    const withdrawal =
      instance || builtFor(context)?.context === context ? undefined : context.withdrawalOf?.(name, `Resolving '${name}'`);
    if (withdrawal) throw withdrawal;
    return instance;
  }

  async run(name: string) {
    const context = this.contextForName(name) as EvaluationContext;
    await context.run(name, undefined, undefined, undefined, { starter: this.holder });
  }

  /** Starts boot entries in order through the owning context's run path, this
   *  resource the caller a failure is located in — a `Telo.Target`'s run. */
  async startBootEntries(entries: readonly BootTarget[], ctx: InvokeContext): Promise<void> {
    const caller = this.dispatchCaller();
    if (!caller) {
      throw new RuntimeError("ERR_FATAL", "boot entries started before the resource's kind was resolved");
    }
    await startBootEntries(
      this.owningContext as EvaluationContext,
      entries,
      caller,
      ctx,
      this.log,
      this.recordedHolder(),
    );
  }

  /** Report what this resource has observed. Configured state stays on
   *  `snapshot()`, which the kernel pulls; only what the resource LEARNS is
   *  pushed, because nothing but the controller knows when it learned it. */
  async setStatus(status: Record<string, unknown>): Promise<void> {
    // `metadata` is the resource's `metadata` block, not the resource — every
    // other member here reads `this.metadata.name`.
    const name = this.metadata?.name as string | undefined;
    if (!name) return;
    await (this.owningContext as EvaluationContext).setResourceStatus(name, status, this.#self);
  }

  registerManifest(resource: any): void {
    this.owningContext.registerManifest(resource);
  }

  loadModule(url: string, options?: LoadOptions): Promise<ResourceManifest[]> {
    return this.kernel.loadModule(url, options);
  }

  loadManifests(url: string): Promise<ResourceManifest[]> {
    return this.kernel.loadManifests(url);
  }

  isImportValidatedAtLoad(url: string): boolean {
    return this.kernel.isImportValidatedAtLoad(url);
  }

  registeredDefinitions(): RegisteredDefinitions {
    return this.kernel.registeredDefinitions;
  }

  libraryAnalysisHost(): LibraryAnalysisHost {
    return this.kernel.libraryAnalysisHost();
  }

  loadControllersEarly(
    declarations: readonly ResourceManifest[],
    registry: AnalysisRegistry,
    context: EvaluationContext,
  ): void {
    this.kernel.loadControllersEarly(declarations, registry, context);
  }

  registeredSchemas(): Pick<SchemaValidator, "getSchema" | "addSchema" | "compile"> {
    return this.validator;
  }

  langOfModuleFile(source: string | undefined): string | null {
    return this.kernel.moduleLang(source);
  }

  resolveImportUrl(fromSource: string, importSource: string): Promise<string> {
    return this.kernel.resolveImportUrl(fromSource, importSource);
  }

  /** @deprecated Renamed to {@link ensureKindRef}. */
  resolveChildren(
    resource: any,
    resourceName?: string,
  ): { kind: string; name: string; alias?: string } {
    return this.ensureKindRef(resource, resourceName);
  }

  /**
   * Normalizes a nested slot value into a {kind, name, alias?} reference.
   * An inline definition (kind + properties) is registered as a manifest first,
   * under `resourceName` or a generated name; a value that is already a
   * reference is normalized and returned as-is.
   *
   * @param resource Inline definition, resolved reference, or `!ref` sentinel
   * @param resourceName Name to assign when the value is an unnamed inline definition
   * @returns The resolved reference (`resolved-reference.ts`)
   * @throws RuntimeError if 'kind' is missing
   */
  ensureKindRef(resource: any, resourceName?: string): ResolvedReference {
    if (!resource || typeof resource !== "object") {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `[${this.metadata.name}] Resource must be an object. Got: ${typeof resource}`,
      );
    }

    // A `!ref <name>` sentinel reaches the controller directly wherever no
    // concrete reference site holds it — a step body's `invoke:` (the reach
    // stops at a step body, which is what keeps `<name>.Invoked` emitted) or a
    // slot inside an `x-telo-scope` array — and Phase 2.5 left it unresolved.
    // The Node kernel resolves the sentinel here. Polyglot controllers don't get
    // this rescue.
    if (isRefSentinel(resource)) {
      // The `!ref` engine's verdict the loader attached; a text outside the
      // grammar, or a family member's reference, is ERR_REF_UNRESOLVED there.
      const target = refSentinelTarget(resource)!;
      const alias = target.alias;
      // Cross-module exported instance (`!ref Alias.name`) — resolve the {kind, name} ref
      // from the import's exported scope and reattach the alias so downstream scope
      // resolution (executeInvokeStep → ScopeContext.getInstance) routes into the import's
      // child context rather than scope-local resources.
      if (alias) {
        const ref = this.moduleContext.resolveImportedRef(alias, target.name);
        if (!ref) {
          throw new RuntimeError(
            "ERR_RESOURCE_NOT_FOUND",
            `[${this.metadata.name}] !ref '${resource.source}' is not an exported instance of import '${alias}'.`,
          );
        }
        return resolvedReference(ref.kind, ref.name, alias);
      }
      const refName = target.name;
      // Mirror the legacy `{kind, name}` path: return a `{kind, name}` ref and let
      // the downstream resolution (module-global `invoke`, or scope-local
      // `executeInvokeStep → ScopeContext.getInstance`) find it by name at invoke
      // time. The kind is carried for invocation-event naming. Prefer an
      // already-initialized instance's kind, else the authored kind from the
      // static manifest (init-order-independent — the target may not be
      // initialized yet when this resolves, and scope-local resources never enter
      // `resourceInstances`).
      const kind =
        (this.contextForName(refName).resourceInstances.get(refName)?.resource.kind as string | undefined) ??
        this.kernel.resourceKindByName(refName) ??
        "";
      return resolvedReference(kind, refName);
    }

    // A slot already holding a live instance — a reference a template forwarded
    // with `!cel "self.<path>"`, injected in the scope that wrote it. It names
    // its declaration; dispatch still goes through the instance itself.
    const declared = declarationOfInstance(resource);
    if (declared) {
      return resolvedReference(declared.kind, declared.metadata?.name ?? "");
    }

    // A resolved reference — told from an inline declaration by its marker
    // alone, so a kind declaring a `name` field is declared inline like any
    // other (`resolved-reference.ts`, the analyzer's one reader).
    if (isResolvedReference(resource)) {
      return resolvedReference(resource.kind, resource.name, resource.alias);
    }

    if (!resource.kind) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `[${this.metadata.name}] Resource must have 'kind' property. Got: ${describeValue(resource)}`,
      );
    }

    // Anything else with a `kind` is an inline declaration, named by its own
    // `metadata.name`, else the name the caller supplies, else a generated one.
    const kind = resource.kind;
    const name =
      resource.metadata?.name ?? resourceName ?? `Unnamed${Math.random().toString(16).slice(2, 8)}`;

    // Register the inline manifest when:
    //  - it carries configuration (clearly a declaration), or
    //  - it is a bare `{kind}` with no `metadata.name` and the caller supplied
    //    a `resourceName` (the slot is known-inline — e.g. a Telo.Sequence step
    //    with `invoke: {kind: SomeInvocable}` — and wants a fresh stateless
    //    instance registered under the generated name).
    // A bare `{kind, metadata: {name}}` names a resource registered elsewhere
    // and skips registration. registerManifest itself throws
    // ERR_DUPLICATE_RESOURCE on collision — surfacing collisions loudly is
    // the contract here; previous silent-skip-on-duplicate hid real bugs
    // (e.g. inline auto-names colliding across sibling Telo.Sequence steps).
    const hasInlineProperties = Object.keys(resource).some((k) => k !== "kind" && k !== "metadata");
    const hasExplicitName = resource.metadata?.name !== undefined;
    const shouldRegister =
      hasInlineProperties || (!hasExplicitName && resourceName !== undefined);

    if (shouldRegister) {
      // The declaration is this resource's module's: every stamp is written here.
      refuseWrittenStamps(resource, `[${this.metadata.name}] the inline ${kind} '${name}'`);
      this.registerManifest({
        ...resource,
        metadata: {
          ...resource.metadata,
          name,
          module: this.metadata.module,
        },
      });
    }

    return resolvedReference(kind, name);
  }

  getResourcesByName(_kind: string, name: string): RuntimeResource | null {
    const entry = this.contextForName(name).resourceInstances.get(name);
    return (entry?.resource ?? null) as RuntimeResource | null;
  }

  async registerController(
    moduleName: string,
    kindName: string,
    controllerInstance: any,
  ): Promise<void> {
    const fingerprint = policyFingerprint(this.moduleContext.getControllerPolicy());
    await this.kernel.registerController(moduleName, kindName, controllerInstance, fingerprint);
  }

  /**
   * Register a deferred controller under the declaring module's policy
   * fingerprint (same keying as `registerController`). Internal to the kernel's
   * lazy controller loading — not part of the public SDK `ResourceContext`
   * surface; the only caller is the `Telo.Definition` controller.
   */
  registerLazyController(
    moduleName: string,
    kindName: string,
    load: () => Promise<void>,
  ): void {
    const fingerprint = policyFingerprint(this.moduleContext.getControllerPolicy());
    this.kernel.registerLazyController(moduleName, kindName, fingerprint, load);
  }

  /**
   * Register, deferred, the controller an inheriting kind delegates to — its
   * nearest ancestor's — under the inheriting kind, with the declaring module's
   * policy. A typed internal seam for the definition meta-controller, off the
   * public SDK `ResourceContext` surface, like `registerLazyController`.
   */
  registerDelegatedController(moduleName: string, kindName: string, ancestorKind: string): void {
    const fingerprint = policyFingerprint(this.moduleContext.getControllerPolicy());
    this.kernel.registerLazyController(moduleName, kindName, fingerprint, () =>
      this.kernel.delegateController(moduleName, kindName, ancestorKind, fingerprint),
    );
  }

  /**
   * A kind resolved in the module that declared the definition it was read off —
   * `extends` aliases are lexical, so a chain crossing modules re-scopes at every
   * hop. A typed internal seam for the definition meta-controllers, off the
   * public SDK surface.
   */
  resolveDefinitionIn(kind: string, module: string | undefined): ResourceDefinition | undefined {
    return this.kernel.getAnalysisRegistry().resolveDefinitionIn(kind, module);
  }

  /** The canonical kinds of every registered definition assignable to `kind`,
   *  abstracts included. An internal seam of the definition meta-controllers. */
  assignableKinds(kind: string): string[] {
    return this.kernel.getAnalysisRegistry().assignableKinds(kind);
  }

  /** Every position of a declaration at or above one of its reference slots,
   *  resolved in the module its `metadata.module` names — the same enumeration
   *  Phase-5 injection reads. A template controller asks it about each body
   *  entry before it expands one (`refuseComputedRefSlots`); the host shape is
   *  `DefinitionScopeHost`'s. */
  referencePositionsOf(resource: ResourceManifest, data: unknown = resource): ReachPosition[] {
    return this.analysisView.referencePositionsOf(resource, data);
  }

  /** The expansion constructs a template definition's body holds that the
   *  position reader accepted, by the tag's mapping — what a template
   *  controller decides each instance's expansion by. */
  expansionSitesOf(definition: Record<string, unknown>): ReadonlyMap<unknown, ExpansionSite> {
    const context = this.kernel.getAnalysisRegistry()._context();
    const reading = readExpansionSites(
      [definition as unknown as ResourceManifest],
      [],
      context.definitions!,
      context.aliases,
      context.aliasesByModule,
      true,
    );
    return new Map(reading.sites.filter((site) => site.refusal === undefined).map((site) => [site.value, site]));
  }

  /** The definitions and alias tables a template instance's expansion reads
   *  kinds through — the analysis registry's, shared with `telo check`. */
  analysisContext(): InstanceExpansionInputs["analysis"] {
    const context = this.kernel.getAnalysisRegistry()._context();
    return {
      definitions: context.definitions!,
      aliases: context.aliases!,
      aliasesByModule: context.aliasesByModule ?? new Map(),
      readDeclaration: (declaration) => this.readAcrossReference(declaration),
    };
  }

  /** A declaration as a read past a reference sees it — a named shape with its
   *  `extends` folded — by the reading `telo check` takes. */
  readAcrossReference(declaration: ResourceManifest): ResourceManifest {
    return this.kernel.readAcrossReference(declaration);
  }

  /** The concrete reference sites of a declaration, as Phase-5 injection reads
   *  them: through the analysis view of this resource's module. */
  referenceSitesOf(resource: ResourceManifest, data: unknown = resource): ReachSite[] {
    return this.analysisView.referenceSitesOf(resource, data);
  }

  /** The named-shape lookup the eval-site walk takes, the analysis registry's —
   *  what a template controller reads a body entry's kind through. */
  get shapeLookup(): NamedShapeLookup {
    return this.analysisView.shapeLookup;
  }

  /** What a registered definition means along `extends`. */
  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined {
    return this.analysisView.effectiveKindOf(definition);
  }

  /** The analysis registry as the running configuration of this resource's
   *  module holds it. */
  private get analysisView(): AnalysisRegistry {
    return (this.moduleContext as unknown as KernelModuleContext).analysisView ?? this.kernel.getAnalysisRegistry();
  }

  registerDefinition(def: any, canonicalExtends?: string) {
    this.kernel.registerResourceDefinition(def, canonicalExtends, this.analysisView);
  }

  /** The copy the analysis registry would register for `def` — what a guard
   *  judging the definition before it is admitted reads. */
  registeredFormOf(def: ResourceDefinition, canonicalExtends?: string): ResourceDefinition {
    return this.kernel.getAnalysisRegistry().registeredFormOf(def, canonicalExtends);
  }

  getControllerPolicy(): ControllerPolicy | undefined {
    return this.moduleContext.getControllerPolicy();
  }

  getEntryUrl(): string | undefined {
    return this.kernel.getEntryUrl();
  }

  getInstallRoot(): string | undefined {
    return this.kernel.getInstallRoot();
  }

  /** Where the controllers of the load's modules are found. Kernel-only — the SDK
   *  surface has no business naming a cache directory — reached by the
   *  resource-definition controller. */
  controllerSources(): ControllerSources {
    return this.kernel.controllerSources();
  }

  /**
   * Resolve a module-relative reference against the declaring module's own
   * directory, materializing the layers that could carry it on first use.
   *
   * A URI, not a filesystem path: the SDK is cross-runtime, and a path is only
   * what *this* kernel happens to return for a module whose files are local.
   * An already-absolute URI (one with a scheme) passes through untouched; a bare
   * absolute filesystem path is returned as a `file://` URI rather than being
   * rebased onto the module directory.
   */
  async resolveModuleFile(relative: string): Promise<string> {
    return this.kernel.resolveModuleFile(this.moduleContext.source, relative, this.holder);
  }

  /** Resolve a module-relative reference against the module that declared this
   *  resource's kind — never the module that declared the resource. */
  resolveControllerFile(relative: string): Promise<string> {
    return this.kernel.resolveControllerFile(this.#resolvedKind, relative, this.holder);
  }

  /** Resolve a native file by name against the module that declared this
   *  resource's kind — never the module that declared the resource. */
  resolveNativeFile(name: string): Promise<string> {
    return this.kernel.resolveNativeFile(this.#resolvedKind, name, {
      owner: this.owningContext,
      resource: (this.metadata?.name as string) ?? "",
      holder: this.holder,
    });
  }

  /** Resolve a browser entry against the module that declared this resource. */
  resolveBrowserEntry(specifier: string): Promise<BrowserEntryFiles> {
    return this.#embedded(() => this.kernel.resolveBrowserEntry(this.moduleContext.source, specifier, this.#describeSelf()));
  }

  /** Resolve a browser entry against the module that declared this resource's kind. */
  resolveControllerBrowserEntry(specifier: string): Promise<BrowserEntryFiles> {
    return this.#embedded(() => this.kernel.resolveControllerBrowserEntry(this.#resolvedKind, specifier, this.#describeSelf()));
  }

  /** What `resolve` answers, which a reload asks again. */
  async #embedded(resolve: () => Promise<BrowserEntryFiles>): Promise<BrowserEntryFiles> {
    const files = await resolve();
    this.holder?.embeds((embedded) => embedded.browserEntry(files, resolve));
    return files;
  }

  /** Resolve a browser entry the running telo release ships. */
  resolveBuiltinBrowserEntry(specifier: string): Promise<BrowserEntryFiles> {
    return this.kernel.resolveBuiltinBrowserEntry(specifier, this.#describeSelf());
  }

  #describeSelf(): string {
    return `${this.#resolvedKind ?? "<unknown-kind>"}/${(this.metadata?.name as string | undefined) ?? "<unnamed>"}`;
  }

  on(event: string, handler: (payload?: any) => void | Promise<void>): void {
    this.kernel.on(event, handler);
  }

  async emit(event: string, payload?: any) {
    await this.kernel.emitRuntimeEvent(`${this.metadata.name}.${event}`, payload);
  }

  /**
   * This resource's inverse accumulator. Opened with the context — `create()`
   * is where template controllers and imports allocate, so an effect performed
   * there is on the chain alongside `init()` and `run()`.
   */
  #effects: EffectScope | undefined;

  get effects(): EffectScope {
    return (this.#effects ??= new EffectScope(String(this.metadata?.name ?? "<unnamed>")));
  }

  effect<T>(reason: string, body: EffectBody<void, T>): EffectChain<T> {
    return this.effects.chain(reason, body);
  }

  /**
   * Hold the kernel open; the returned closure releases it.
   *
   * Deliberately NOT registered as an effect here. A hold IS an effect — it is
   * an action with an inverse — but which FRAME owns it is a fact only the
   * caller has: `run()`'s hold belongs to the run frame, a hold taken per
   * durable run inside `invoke()` belongs to that operation and is disposed when
   * the run settles. Registering here would put every hold on whichever frame
   * happened to be open, and the four call sites that already wrap it in an
   * effect would register the same release twice.
   *
   * So this returns the raw inverse, and a caller places it:
   * `ctx.effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold() }))`.
   */
  acquireHold(reason?: string): () => void {
    return this.kernel.acquireHold(reason);
  }

  async claimListener(
    port: number,
    accept: (connection: HandedConnection) => void,
  ): Promise<ClaimedListener | null> {
    return this.kernel.claimListener(port, accept, this.#describeSelf());
  }

  async claimDatagramListener(
    port: number,
    receive: (datagram: HandedDatagram) => void,
  ): Promise<ClaimedDatagramListener | null> {
    return this.kernel.claimDatagramListener(port, receive, this.#describeSelf(), this.log);
  }

  requestExit(code: number): void {
    this.kernel.requestExit(code);
  }

  expandValue(value: any, context: Record<string, any>) {
    const expanded = this.owningContext.expandWith(value, this.withTypedInputs(context));
    return this.lateTexts ? this.lateTexts.settle(value, expanded) : expanded;
  }

  /** Kernel-internal: the texts this resource's own evaluations produce, settled
   *  as creation settles them — recorded at creation. */
  bindLateTexts(late: LateTexts): void {
    this.lateTexts = late;
  }

  private lateTexts?: LateTexts;

  bindScope(
    bindings: Record<string, unknown> | undefined,
    scope: Record<string, unknown>,
  ): Record<string, unknown> {
    return this.owningContext.bindScope(bindings, this.withTypedInputs(scope));
  }

  /** Kernel-internal: the declared scalar paths of this resource's bound input
   *  contract, recorded when the contract is bound. */
  setInputScalarPaths(paths: () => readonly DeclaredScalarPath[]): void {
    this.inputScalarPaths = paths;
  }

  /**
   * The resource's own `inputs`, as CEL reads them: every leaf its input
   * contract declares `integer` (or another scalar form) in that form.
   *
   * A controller receives its arguments as the call site produced them — a
   * declared integer that arrived as a JSON number stays a number, since the
   * reader there is host-language code. Only where the resource evaluates CEL
   * over those arguments is the declaration made true, because CEL types it as
   * `int` and a double at an `int` slot fails at the first arithmetic on it.
   */
  private withTypedInputs<T extends Record<string, any>>(context: T): T {
    const inputs = context?.inputs;
    if (!inputs || typeof inputs !== "object") return context;
    const paths = this.inputScalarPaths?.();
    if (!paths || paths.length === 0) return context;
    // Not memoized by identity: a controller may mutate its inputs between two
    // evaluations. The walk is bounded by the declared paths, and copies only
    // along a leaf that actually changes.
    const typed = normalizeDeclaredScalars(inputs, paths);
    if (typed === inputs) return context;
    // Descriptors, not a spread: a scope context carries a `resources` getter
    // layered at read time, which a spread would freeze.
    const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(context)) as T;
    Object.defineProperty(copy, "inputs", {
      value: typed,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return copy;
  }

  private inputScalarPaths?: () => readonly DeclaredScalarPath[];

  async emitEvent(event: string, payload?: any) {
    await this.kernel.emitRuntimeEvent(event, payload);
  }

  /** `kinds` is the target's `exports.kinds` gate; omit it for an unrestricted alias
   *  (one crossing no import boundary). See `ModuleContext.registerImport`. */
  registerModuleImport(alias: string, targetModule: string, kinds?: readonly string[]): void {
    this.moduleContext.registerImport(alias, targetModule, kinds);
  }

  /**
   * Create a child EvaluationContext attached to the current module context.
   * Register resources on the returned context with registerManifest(), then
   * call initializeResources() to initialize them in isolation.
   */
  spawnChildContext(): IEvaluationContext {
    // One construction path: defer to the module context's own
    // spawnChildContext(). Rooted on this resource's module context (the
    // consumer scope); a templated definition that needs library-scoped
    // resolution calls the defining library's context directly instead.
    const child = this.owningContext.spawnChildContext();
    (child as EvaluationContext).opener = this.holder;
    return child;
  }

  transientChild(context: Record<string, any>): IEvaluationContext {
    const child = this.owningContext.transientChild(context);
    (child as EvaluationContext).opener = this.holder;
    return child;
  }

  /**
   * Create a temporary child context, queue manifests on it, run a function,
   * then tear down the child context and its resources.
   * Note: This always returns a Promise even though the interface signature
   * suggests T. The callback can be sync or async (passed as async function).
   */
  withManifests<T>(manifests: any[], fn: () => T): T {
    const child = this.spawnChildContext();
    // Return a Promise cast as T - callers will use await
    return (async () => {
      try {
        for (const manifest of manifests || []) {
          if (manifest) {
            child.registerManifest(manifest);
          }
        }
        await child.initializeResources();
        return await Promise.resolve(fn() as any);
      } finally {
        await child.teardownResources();
      }
    })() as unknown as T;
  }
}

/** The reference lookup of `scope`, for a reference bound to it. */
function boundRefContext(scope: ReferenceScope): RefResolveContext {
  const lookup = (name: string, alias?: string) =>
    resolveInScope(alias === undefined ? { name } : { name, alias }, scope);
  return {
    moduleContext: {
      resolveImportedInstance: (alias: string, name: string) => lookup(name, alias),
      getInstance: (name: string) => lookup(name),
    } as unknown as RefResolveContext["moduleContext"],
    resolveLocalInstance: (name) => lookup(name),
  };
}

