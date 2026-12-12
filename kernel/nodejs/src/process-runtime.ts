import type {
  RuntimeCheckOptions,
  RuntimeCheckResult,
  RuntimeRun,
  RuntimeRunOptions,
} from "@telorun/sdk";
import type { ChildRunCaller, ChildRuntime } from "./child-runtime.js";
import { startChildRun, type ChildCommand } from "./child-process-run.js";
import type { Kernel } from "./kernel.js";
import { RuntimeCheckers, type ManifestChecker } from "./runtime-checkers.js";

/**
 * `isolation: process` (`kernel/specs/runtime-seam.md`): a child in an
 * operating-system process of its own, restarted from the host's program
 * (`KernelOptions.childCommand`) over a runtime link, and a check in a checker
 * process. Checker processes are kept only by the root kernel: a kernel given a
 * `parent` — started over a link, or built in another kernel's process — hands
 * its checks to it.
 */
export class ProcessRuntime implements ChildRuntime, ManifestChecker {
  private checkers: RuntimeCheckers | undefined;

  constructor(
    private readonly kernel: Kernel,
    private readonly childCommand: ChildCommand,
    private readonly parent: ManifestChecker | undefined,
  ) {}

  async run(
    source: string,
    options: RuntimeRunOptions | undefined,
    caller: ChildRunCaller,
  ): Promise<RuntimeRun> {
    return startChildRun(this.kernel, this.childCommand, this, source, options, caller);
  }

  /** A process check: this kernel's own, a run child's sent up its link, or an
   *  in-process child's — passed to the parent, else answered by the checkers. */
  check(
    source: string,
    options: RuntimeCheckOptions | undefined,
    instance: string,
  ): Promise<RuntimeCheckResult> {
    if (this.parent) return this.parent.check(source, options, instance);
    this.checkers ??= new RuntimeCheckers(this.childCommand, this.kernel);
    return this.checkers.check(source, options, instance);
  }

  /** Ends this kernel's checker processes, and refuses its own checks afterwards; a kernel given a parent keeps none. */
  async close(): Promise<void> {
    if (this.parent) return;
    this.checkers ??= new RuntimeCheckers(this.childCommand, this.kernel);
    await this.checkers.close();
  }
}
