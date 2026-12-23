import {
  RUNTIME_ISOLATIONS,
  RuntimeError,
  type RuntimeCheckOptions,
  type RuntimeCheckResult,
  type RuntimeIsolation,
  type RuntimeRun,
  type RuntimeRunOptions,
  type RuntimeSeam,
  type TraceCarrier,
} from "@telorun/sdk";
import type { ChildHolder } from "./child-applications.js";
import type { ChildRuntime } from "./child-runtime.js";
import type { Kernel } from "./kernel.js";

/**
 * The kernel's implementation of the SDK's {@link RuntimeSeam} — run a manifest,
 * analyze a manifest (`kernel/specs/runtime-seam.md`).
 *
 * Isolation is the caller's requirement: the seam serves each call through the
 * kernel's {@link ChildRuntime} for the isolation it asks, `none` when it asks
 * none, and owns nothing that differs between them.
 */
export class KernelRuntimeSeam implements RuntimeSeam {
  /** `caller` names the resource asking, for a child's refusal naming who
   *  supplied a value by name. */
  constructor(
    private readonly kernel: Kernel,
    private readonly caller?: string,
    /** The resource asking, as a child application: its kind, name and path
     *  (the module instance's path and the name), which places its state. */
    private readonly child?: {
      kind: string;
      name: string;
      path: readonly string[];
      source?: string;
    },
    /** The span the asking resource is in when it asks, which the child's boot run continues. */
    private readonly traceCarrier?: () => TraceCarrier | undefined,
    /** The resource asking, where its kind runs a child application a reconcile
     *  reaches (`child-applications.ts`). */
    private readonly holder?: () => ChildHolder | undefined,
  ) {}

  async run(source: string, options?: RuntimeRunOptions): Promise<RuntimeRun> {
    const runtime = this.runtimeFor(options?.isolation, "run");
    const traceParent = options?.traceParent ?? this.traceCarrier?.();
    const child = await runtime.run(source, options, {
      ...(this.caller !== undefined ? { caller: this.caller } : {}),
      ...(this.child ? { child: this.child } : {}),
      ...(traceParent ? { traceParent } : {}),
    });
    // A kernel's teardown ends the children it started that are still running,
    // and a reconcile reaches each through the resource that runs it.
    this.kernel.adoptChildRun(child, source, this.holder?.());
    return child.run;
  }

  async check(source: string, options?: RuntimeCheckOptions): Promise<RuntimeCheckResult> {
    return this.runtimeFor(options?.isolation, "check").check(
      source,
      options,
      this.caller ?? "kernel",
    );
  }

  private runtimeFor(isolation: unknown, operation: "run" | "check"): ChildRuntime {
    const asked = isolation ?? "none";
    if (!RUNTIME_ISOLATIONS.includes(asked as RuntimeIsolation)) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `ctx.runtime.${operation} was asked for isolation ${JSON.stringify(asked)}; it is one of ${RUNTIME_ISOLATIONS.join(", ")}.`,
      );
    }
    const runtime = this.kernel.childRuntimes.get(asked as RuntimeIsolation);
    if (!runtime) {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `ctx.runtime.${operation} with isolation: ${String(asked)} runs the manifest in a process of its own, and this host ` +
          `embedded the kernel without KernelOptions.childCommand — the command line that restarts the host's own ` +
          `program in child mode. Pass isolation: none to run it in this process.`,
      );
    }
    return runtime;
  }
}
