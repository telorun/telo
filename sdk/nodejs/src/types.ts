import { ControllerContext } from "./controller-context.js";
import { ResourceContext } from "./resource-context.js";
import { ResourceInstance } from "./resource-instance.js";
import { ResourceManifest } from "./resource-manifest.js";
import { RuntimeDiagnostic, RuntimeErrorCode } from "./runtime-error.js";
import { RuntimeResource } from "./runtime-resource.js";

export interface KernelContext {
  kernel: Kernel;
}

/** Embedder-facing seed for an invocation tree's cancellation scope. Provide an
 *  external `AbortSignal` to cancel on, an absolute epoch-millis `deadlineAt` on
 *  the clock the embedder gave the kernel (`KernelOptions.clock`, the host's real
 *  time without one — never shifted by `TELO_HOST_CLOCK_START`), or both. Omit to
 *  run uncancellable. */
export interface InvokeOptions {
  signal?: AbortSignal;
  deadlineAt?: number;
}

export interface ExecContext {
  execute(urn: string, input: any): Promise<any>;
  [key: string]: any;
}

export interface ThrowCodeSpec {
  description: string;
  data?: Record<string, any>;
}

/**
 * Declared throw contract for a Telo.Invocable or Telo.Runnable definition.
 * Codes-only (explicit contract) in Phase 1; `inherit` and `passthrough` land
 * in Phase 2 together with the analyzer dataflow pass.
 */
export interface ThrowsSpec {
  codes?: Record<string, ThrowCodeSpec>;
  inherit?: boolean;
  passthrough?: boolean;
}

export interface ResourceDefinition {
  kind: string;
  metadata: {
    name: string;
    module: string;
  };
  /** JSON Schema for the resource's compile-time configuration fields. */
  schema?: Record<string, any>;
  /** JSON Schema for the observed state the resource reports while running —
   *  what it learns, not what it was configured with. Surfaces as its own CEL
   *  segment, `resources.<name>.status.<field>`, readable only from fields that
   *  resolve while the application runs. Declaring the block (even empty) opts
   *  the kind into typed `.status` reads. `required:` is rejected: every
   *  declared field is mandatory once the resource has run, and a genuinely
   *  sometimes-absent one is declared with a nullable type instead. */
  status?: Record<string, any>;
  /** The lifecycle role a kernel drives the kind through — one of the closed
   *  capability roster (`Telo.Invocable`, `Telo.Service`, …). A slot naming a role
   *  accepts a kind by this field, its own or inherited along `extends`;
   *  declaring it adds no `extends` edge. */
  capability?: string;
  /** Alias-form reference to the kind this definition specializes, e.g. "Acme.Model" —
   *  an abstract it implements or a concrete kind it inherits. Resolved against the
   *  declaring file's imports, as kind prefixes are (`kind: Acme.Server`). It may name
   *  a role (`Telo.Invocable`), which gives the kind that role. Subtyping is the
   *  `extends` chain alone, so a reference typed `x-telo-ref: <Alias>.<Abstract>`
   *  accepts this definition and its subtypes. */
  extends?: string;
  /** Type reference (named, inline `Type.JsonSchema`, or raw schema) for the
   *  resource's `invoke()` inputs / outputs. Read by the analyzer's CEL typing
   *  and by editor hosts rendering typed input forms. */
  inputType?: string | Record<string, any>;
  outputType?: string | Record<string, any>;
  /** Construction mapping for an inherited (concrete-`extends`) definition — an
   *  object of CEL expressions over `self` that builds the parent kind's config,
   *  passed once to the inherited controller's `create()`. Mirrors the
   *  `inputs:`/`result:` top-level-sibling factoring. */
  base?: Record<string, any>;
  controllers?: Array<{
    runtime: string;
    entry: string;
  }>;
  /** Declared throw contract — only valid on Telo.Invocable / Telo.Runnable. */
  throws?: ThrowsSpec;
}

/**
 * Controller definition for a resource kind.
 * Maps a fully-qualified resource kind to its controller implementation for a specific runtime.
 */
export interface ControllerDefinition {
  kind: string; // Fully-qualified kind (e.g., "Http.Route")
  runtime: string; // Runtime selector (e.g., "node@>=20")
  entry: string; // Path to controller implementation
  controller?: any; // Lazy-loaded controller code
}

/**
 * Controller instance - runtime representation of a controller that handles resource instances.
 *
 * TResource - the typed shape of the resource manifest (compile-time config)
 * TInput    - the typed shape of invoke() inputs (runtime)
 * TOutput   - the typed shape of invoke() outputs (runtime)
 */
export interface ControllerInstance<
  TResource extends ResourceManifest = ResourceManifest,
  TInput = Record<string, any>,
  TOutput = any,
> {
  execute?(name: string, inputs: any, ctx: ExecContext): Promise<any>;
  compile?(resource: TResource, ctx: ResourceContext): RuntimeResource | Promise<RuntimeResource>;
  register?(ctx: ControllerContext): void | Promise<void>;
  create?(
    resource: TResource,
    ctx: ResourceContext,
  ): ResourceInstance<TInput, TOutput> | null | Promise<ResourceInstance<TInput, TOutput> | null>;
  /** Type reference for invoke() inputs — name string or inline type definition. */
  inputType?: string | Record<string, any>;
  /** Type reference for invoke() outputs — name string or inline type definition. */
  outputType?: string | Record<string, any>;
}

export interface Kernel {
  load(url: string): Promise<void>;
  /**
   * Boot: initialize resources without running targets. Returns when every
   * resource is initialized and the kernel is ready to accept `invoke()`
   * calls. Throws ERR_KERNEL_STATE_INVALID if called twice or after teardown.
   */
  boot(): Promise<void>;
  /**
   * Run the manifest's `targets` (Telo.Service / Telo.Runnable instances).
   * Throws ERR_KERNEL_STATE_INVALID if called before `boot()` completes, after
   * teardown, or a second time.
   */
  runTargets(): Promise<void>;
  /**
   * Tear down every initialized resource. Idempotent — second call is a no-op
   * and does not re-emit Kernel.Stopping / Kernel.Stopped. Tolerates partial
   * state (a boot() that threw mid-init still cleans up).
   */
  teardown(): Promise<void>;
  /**
   * Invoke a Telo.Invocable resource by name. Throws ERR_KERNEL_STATE_INVALID
   * if called before boot() or after teardown.
   */
  invoke<TInputs = any, TOutput = any>(
    ref: string | { kind: string; name: string },
    inputs: TInputs,
    opts?: InvokeOptions,
  ): Promise<TOutput>;
  /**
   * Convenience: boot → runTargets → waitForIdle → teardown, with teardown
   * always running via finally so init-time failures still tear down.
   */
  start(): Promise<void>;
  acquireHold(reason?: string): () => void;
  waitForIdle(): Promise<void>;
  /**
   * Force-resolve a pending `waitForIdle()` — or, when none is pending, the next
   * one — even when holds are still active. Used by external signal handlers (SIGINT/SIGTERM) so graceful exit can
   * proceed past `await kernel.waitForIdle()`. Does not tear down — call
   * `teardown()` for cleanup.
   */
  forceIdle(): void;
  /**
   * Cooperatively cancel the boot `targets` run. Not-yet-started targets are
   * refused; long-lived runnables and in-flight invoke trees observe the
   * cancellation token and stop early. Pairs with `forceIdle()` in signal
   * handlers (cancel the work, then unblock the idle wait).
   */
  cancel(reason?: string): void;
  requestExit(code: number): void;
  readonly exitCode: number;
}

export class RuntimeError extends Error {
  constructor(
    public code: RuntimeErrorCode,
    message: string,
    public diagnostics?: RuntimeDiagnostic[],
  ) {
    super(message);
    this.name = "RuntimeError";
  }
}
