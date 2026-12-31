import { describeModuleSource, locateDiagnostic, type LoadedGraph } from "@telorun/analyzer";
import {
  formatRuntimeFailure,
  type ResolvedPort,
  type RuntimeCheckOptions,
  type RuntimeCheckResult,
  type RuntimeDiagnostic,
  type RuntimeFailure,
  type RuntimeFailureLocation,
  type RuntimeRun,
  type RuntimeRunInputs,
  type RuntimeRunOptions,
  type TraceCarrier,
} from "@telorun/sdk";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Kernel, KernelOptions } from "./kernel.js";
import type { ReconcileApplication, ReconcilePreparation } from "./reconciled-child.js";

/**
 * The port a `ctx.runtime` call executes through (`kernel/specs/runtime-seam.md`):
 * one runtime per isolation, each owning everything that differs between them —
 * where the child kernel lives, how its run settles, how it is cancelled and
 * where its checks are answered. The seam only picks one.
 */
export interface ChildRuntime {
  run(
    source: string,
    options: RuntimeRunOptions | undefined,
    caller: ChildRunCaller,
  ): Promise<ChildRun>;
  check(
    source: string,
    options: RuntimeCheckOptions | undefined,
    instance: string,
  ): Promise<RuntimeCheckResult>;
}

/**
 * What a run's caller writes to the child's stdin, as the UTF-8 of all of it: the first
 * half of a surrogate pair ending one write is held back and starts the next, and any
 * other lone surrogate is U+FFFD. One per run.
 */
export class ChildInputEncoder {
  #held = "";

  encode(text: string): Buffer {
    const whole = this.#held + text;
    const cut = /[\ud800-\udbff]$/.test(whole) ? whole.length - 1 : whole.length;
    this.#held = whole.slice(cut);
    return Buffer.from(whole.slice(0, cut));
  }

  /** What was held back, now that nothing follows it. */
  end(): Buffer {
    const rest = Buffer.from(this.#held);
    this.#held = "";
    return rest;
  }
}

/** A child a {@link ChildRuntime} started: what its caller holds, and what the
 *  kernel that started it alone asks of it. */
export interface ChildRun {
  readonly run: RuntimeRun;
  readonly port: ChildPort;
}

/**
 * What a kernel asks of a child application it started when a watch cycle
 * reconciles the tree (`kernel/specs/runtime-seam.md` §4). An answer of
 * `undefined` is a run that ended before it answered. A message out of order is
 * `ERR_CONTROLLER_PROTOCOL_VIOLATION`, whichever isolation the child runs in.
 */
export interface ChildPort {
  prepareReconcile(): Promise<ReconcilePreparation | undefined>;
  applyReconcile(): Promise<ReconcileApplication | undefined>;
  /** Settles once everything held is unwound. */
  discardReconcile(): Promise<void>;
  /** The watch generation the tree moved to; nothing for the one it already names. */
  moveWatchGeneration(generation: string): void;
}

/** Who asks for a child, and as which resource. */
export interface ChildRunCaller {
  /** Names the resource for a child's refusal naming who supplied a value by name. */
  caller?: string;
  /** The resource asking, as a child application: its kind, name, path and the `source:` it wrote. */
  child?: { kind: string; name: string; path: readonly string[]; source?: string };
  /** The span the child's boot run continues. */
  traceParent?: TraceCarrier;
}

/** Who supplies a child's inputs and which resource runs it, as `Runtime.Run`'s
 *  `context` carries them: what a child's refusal names. */
export interface ChildRefusalContext {
  suppliedBy?: string;
  child?: { kind: string; name: string; parent?: string; source?: string };
}

/** The refusal context of a child `kernel` starts for `caller`. */
export function childRefusalContext(
  kernel: Kernel,
  { caller, child }: ChildRunCaller,
): ChildRefusalContext {
  return {
    ...(caller !== undefined ? { suppliedBy: caller } : {}),
    ...(child
      ? {
          child: {
            kind: child.kind,
            name: child.name,
            ...(kernel.applicationName !== undefined ? { parent: kernel.applicationName } : {}),
            ...(child.source !== undefined ? { source: child.source } : {}),
          },
        }
      : {}),
  };
}

/** A child kernel's `inputs`: the values supplied by name, with who supplied them. */
export function childKernelInputs(
  inputs: RuntimeRunInputs | undefined,
  context: ChildRefusalContext,
): KernelOptions["inputs"] {
  return inputs && { ...inputs, ...context };
}

/** How a child kernel's run ended: its exit code and the failure that ended it. */
export interface ChildRunOutcome {
  exitCode: number;
  failure?: RuntimeFailure;
}

/**
 * Loads and starts `source` on a child kernel to its end. A child that fails is
 * no exception here: its failure is rendered on `stderr` and settles the
 * outcome, so both failure modes reach the caller on one path. `ports` is told
 * the child's ports once its load succeeded.
 */
export async function serveChildRun(
  kernel: Kernel,
  source: string,
  cache: { root?: string; write: boolean },
  ports: (resolved: Record<string, ResolvedPort | null>) => void,
  stderr: NodeJS.WritableStream,
): Promise<ChildRunOutcome> {
  // Captured after load: `start()`'s teardown drops the child's own.
  let graph: LoadedGraph | undefined;
  try {
    // The child runs in its parent's workspace, so it shares the root the parent resolved.
    await kernel.load(source, { cacheDir: cache.root, writeCache: cache.write });
    graph = kernel.getLoadedGraph();
    ports(kernel.portsByName());
    await kernel.start();
    return { exitCode: kernel.exitCode };
  } catch (err) {
    const loaded = graph ?? kernel.getLoadedGraph();
    const failure = runtimeFailureOf(
      err,
      kernel.failureDiagnostics(err),
      loaded ? (d) => writtenLocation(loaded, d) : undefined,
    );
    stderr.write(formatRuntimeFailure(failure, sourceDisplay(loaded)));
    return { exitCode: kernel.exitCode === 0 ? 1 : kernel.exitCode, failure };
  }
}

/** The outcome of a child whose kernel could not even be built: its refusal,
 *  rendered on `stderr`, ends the run as a failed load does. */
export function unbuiltChildRun(err: unknown, stderr: NodeJS.WritableStream): ChildRunOutcome {
  const failure = runtimeFailureOf(err);
  stderr.write(formatRuntimeFailure(failure, sourceDisplay(undefined)));
  return { exitCode: 1, failure };
}

/**
 * The failure a refused child exits with (`RuntimeRun.failure`), built from the
 * diagnostics the kernel classified: the failure's own message, then each
 * diagnostic it carries — a nested context's `children` beneath their entry, a
 * `derived` entry left out with its nested entries in its place.
 *
 * A failure that left a dispatch is given the place it was caused when `located`
 * (the kernel's `failureDiagnostics`) placed it and `position` resolves the
 * place; a static diagnostic's location stays `check()`'s, unless `every` entry
 * is to be placed — what a child's refused reconcile answers, whose text nothing
 * wrote.
 */
export function runtimeFailureOf(
  err: unknown,
  located?: readonly RuntimeDiagnostic[],
  position?: (d: RuntimeDiagnostic) => RuntimeFailureLocation | undefined,
  every = false,
): RuntimeFailure {
  const carried = (err as { diagnostics?: RuntimeDiagnostic[] } | null)?.diagnostics;
  const code = (err as { code?: unknown } | null)?.code;
  const at = (d: RuntimeDiagnostic | undefined) =>
    d?.origin && (every || d.location) ? position?.(d) : undefined;
  const own = (location: RuntimeFailureLocation | undefined) => ({
    ...(typeof code === "string" && code ? { code } : {}),
    message: err instanceof Error ? err.message : String(err),
    ...(location ? { location } : {}),
  });
  if (!Array.isArray(carried)) return own(at(located?.[0]));
  const entries = (diagnostics: readonly RuntimeDiagnostic[]): RuntimeFailure[] =>
    diagnostics.flatMap((d): RuntimeFailure[] => {
      const nested = entries(d.children ?? []);
      if (d.derived) return nested;
      const location = at(d);
      // A refused reconcile's failure of a named resource has no file to point at: the message names its holder.
      const holder = every && !d.origin && d.resource ? `${d.kind ? `${d.kind}/` : ""}${d.resource}: ` : "";
      return [
        {
          ...(d.code ? { code: d.code } : {}),
          message: `${holder}${d.message}`,
          ...(d.details ? { details: d.details } : {}),
          ...(location ? { location } : {}),
          ...(nested.length ? { diagnostics: nested } : {}),
        },
      ];
    });
  const diagnostics = entries(located ?? carried);
  return { ...own(undefined), ...(diagnostics.length ? { diagnostics } : {}) };
}

/** The written place of a located diagnostic, against the graph it was loaded in. */
export function writtenLocation(
  graph: LoadedGraph,
  d: RuntimeDiagnostic,
): RuntimeFailureLocation | undefined {
  const located = locateDiagnostic(graph, { message: d.message, data: d.origin, ...(d.origin?.range ? { range: d.origin.range } : {}) });
  if (!located) return undefined;
  const source = located.file ?? d.origin?.filePath;
  if (source === undefined) return undefined;
  return { source, line: located.range.start.line + 1, column: located.range.start.character + 1 };
}

/** A source shown as `telo run` shows it: relative to the working directory, a
 *  module nested in an artifact by its parent as written. */
function sourceDisplay(graph: LoadedGraph | undefined): (source: string) => string {
  return (source) => {
    const described = graph ? describeModuleSource(graph, source) : source;
    return described !== source ? described : displayedSource(source);
  };
}

function displayedSource(source: string): string {
  if (!source.startsWith("file://")) return source;
  // A file URL naming no path on this host is shown as the URL, as `telo run`
  // shows it, rather than replacing the failure with the conversion's.
  try {
    return path.relative(process.cwd(), fileURLToPath(source));
  } catch {
    return source;
  }
}
