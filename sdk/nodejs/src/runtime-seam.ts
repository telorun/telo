import type { TraceCarrier } from "./cancellation.js";
import type { ListenerSupplier } from "./host-listener.js";
import type { RuntimeFailure } from "./runtime-failure.js";
import type { Stream } from "./stream.js";
import type { TextChannelInput } from "./text-channel.js";

/**
 * The host's own manifest machinery, exposed to a controller as `ctx.runtime`:
 * **run a manifest**, **analyze a manifest**.
 *
 * It lives on the module-author surface because the modules that need it are
 * ordinary modules — `test` runs a child manifest, `assert`'s `Manifest` kind
 * analyzes one — and reaching into a kernel-internal import to do that would make
 * kernel internals an unversioned ABI between a published artifact and whatever
 * kernel loads it. It is deliberately not test-shaped: a workflow engine running
 * sub-manifests, a supervisor, a hub validating a published module and CI tooling
 * all want one half or the other.
 *
 * Every shape crossing this boundary is plain serializable data or a
 * {@link Stream}, so no kernel or analyzer class is part of the contract and a
 * kernel in any language can implement it. **Isolation is the caller's
 * requirement** ({@link RuntimeIsolation}, `kernel/specs/runtime-seam.md`): by
 * default a child, and a check, runs in the caller's process as a kernel of its
 * own; `isolation: "process"` asks for an operating-system process of its own,
 * which a kernel whose host cannot start one refuses.
 */
export interface RuntimeSeam {
  /**
   * Load and start `source` as a child manifest, isolated from the caller's.
   *
   * Resolves once the child has **started** — its own `targets:` dispatched, so
   * a server it declares is listening and holding — not once it has finished,
   * so the caller can consume its output while it runs; completion is
   * {@link RuntimeRun.exitCode}. That is what lets a supervisor order work after
   * a child is reachable without polling it. A child that fails to load, or one
   * that exits before it finishes starting, is not an exception here — it
   * settles `exitCode` with the failure written to `stderr`, so a caller handles
   * both failure modes in one place. That text is {@link formatRuntimeFailure}
   * of {@link RuntimeRun.failure}, each source shown relative to the working
   * directory — the form `kernel/specs/controller-protocol.md` §9.2 fixes for
   * every kernel.
   *
   * **The caller owns the child's lifetime.** Drain both streams, or stop it with
   * {@link RuntimeRun.cancel}; a child nobody reads and nobody stops keeps
   * producing, and its output accumulates in the host's memory.
   *
   * Rejects with `ERR_INVALID_VALUE` for an `isolation` outside
   * {@link RuntimeIsolation}, and with `ERR_CONTROLLER_HOST_INCOMPATIBLE` for
   * `isolation: "process"` on a kernel whose host cannot start a process.
   */
  run(source: string, options?: RuntimeRunOptions): Promise<RuntimeRun>;
  /**
   * Run the static-analysis pass over `source` and its import graph without
   * instantiating anything, answering with the diagnostics `telo check` reports
   * — the same codes, messages and locations. A failed import is one of them:
   * its coded diagnostic (`INVALID_IMPORT_SOURCE`, `IMPORT_UNRESOLVED`,
   * `INVALID_IMPORT_TARGET`, `KIND_PREFIX_RESERVED`) at `imports.<alias>`. Never
   * throws for a manifest that fails to load — a graph that could not be loaded
   * at all is {@link RuntimeCheckResult.loadError}, which is an answer, not an
   * error. It rejects for an `isolation` exactly as {@link run} does.
   */
  check(source: string, options?: RuntimeCheckOptions): Promise<RuntimeCheckResult>;
}

/**
 * Where a child application or a check runs: `none`, the default, in the
 * caller's process as a kernel of its own, sharing its thread; `process`, in an
 * operating-system process of its own, so a child that holds its thread, runs
 * out of memory or crashes ends alone — at the cost of starting a process. Only
 * under `process` does a child that dies settle `failure` as
 * `ERR_CHILD_PROCESS_EXITED`.
 */
export type RuntimeIsolation = "none" | "process";

/** Every {@link RuntimeIsolation}, in the order the wire's enum lists them. */
export const RUNTIME_ISOLATIONS: readonly RuntimeIsolation[] = ["none", "process"];

export interface RuntimeRunOptions {
  /** Where the child runs; absent is `none`. */
  isolation?: RuntimeIsolation;
  /** Host environment the child binds its `variables:` / `secrets:` / `ports:`
   *  from. Omitted means the caller's own — a child never inherits more than it
   *  is handed. */
  env?: Record<string, string | undefined>;
  /**
   * Values for the child's declared inputs, **by the name the child declares**
   * rather than by the environment variable it binds them to.
   *
   * A caller that knows what it is starting supplies this instead of guessing at
   * env-var spellings: the child's `env:` mapping is its own business, and a raw
   * env map lets a caller set keys the child never declared — the bypass the
   * host-env guardrail exists to close. A supplied name that the child does not
   * declare is refused; a declared name not supplied falls back to the
   * environment and then to its default, exactly as it does for a root
   * application. A need supplied here is answered before the environment and
   * the host values. Values are validated against the child's own declarations,
   * so the child remains the authority on what it accepts.
   */
  inputs?: RuntimeRunInputs;
  /**
   * The span the child continues, as a W3C carrier. Omitted, the span current
   * where `run` is called. A `Telo.Service` starting a child from `run()` passes
   * the carrier of the context `run()` received (`ctx.traceCarrier(runCtx)`),
   * since its run has no ambient span.
   */
  traceParent?: TraceCarrier;
}

/** Values for a child manifest's declared inputs, keyed by declaration name. */
export interface RuntimeRunInputs {
  variables?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  ports?: Record<string, number>;
  /**
   * Fulfilments of the child's own root `needs:`, keyed by need name, each the
   * fields of the need's type. A need supplied here is not read from the child's
   * environment nor derived from host values; its fields are validated against
   * the child's need type, so a forwarded fulfilment crosses as its fields.
   */
  needs?: Record<string, Record<string, unknown>>;
}

/**
 * One resolved inbound port of a root application — what a runner is told before
 * boot and what a parent learns of its child. Keyed by the port's declared name
 * wherever it is listed in a map.
 */
export interface ResolvedPort {
  /** The number the port resolved to: 1–65535, never `0`. */
  port: number;
  /** The application protocol the port speaks (`http`, `dns`). */
  protocol: string;
  transport: "tcp" | "udp";
  /** `local`: never reachable from another machine. */
  exposure: "network" | "local";
  /** Set when a socket is held for the port — by the host, or by a kernel that
   *  assigned it for a `0` — the address it is bound to. */
  address?: string;
  suppliedBy?: ListenerSupplier;
  /** Each `Telo.PublicUrl` naming the port, with the host its URL resolved to. */
  publicUrls?: Array<{ need: string; host: string }>;
}

/**
 * A started child manifest.
 *
 * Output is a stream rather than a captured string because the two useful
 * behaviours — forward it live, keep it to print on failure — are the caller's
 * to choose, and only one of them survives a value produced at the end. A caller
 * that just wants the text drains the stream itself.
 *
 * A stream does **not** by itself bound the host's memory: an unread stream still
 * accumulates whatever the child writes. What bounds it is {@link cancel} — stop
 * the child, rather than hoping it stops producing.
 */
export interface RuntimeRun {
  readonly stdout: Stream<string>;
  /** The child's standard error; for a refused child, the text
   *  {@link RuntimeSeam.run} describes. */
  readonly stderr: Stream<string>;
  /**
   * The child's input, written to over time.
   *
   * A handle rather than a value handed over at the start, because the useful
   * case is a CONVERSATION: answer the prompt the child just printed, read what
   * it says next, answer that. A caller that knows the whole script up front
   * writes it in one call and ends; a caller driving an interactive child writes
   * as it reads {@link stdout}. A fixed value could only ever express the first.
   *
   * A child is never handed the caller's own input — two children would race for
   * the same lines — so a child nobody writes to reads nothing, and reads
   * end-of-input once {@link TextChannelInput.end} is called or the run is
   * cancelled.
   */
  readonly stdin: TextChannelInput;
  /**
   * Settles once every one of the child's `targets:` has been dispatched — so a
   * server it declares is listening — or as soon as it exits, whichever comes
   * first. Never rejects.
   *
   * Separate from `run()` returning, because the two questions have different
   * answers for different children. A caller about to reach a child over a port
   * awaits this and needs no retry. A caller holding a CONVERSATION must not:
   * an interactive child blocks on its first prompt, so its targets are never
   * all dispatched, and awaiting this would wait for something that only happens
   * when the child is finished.
   */
  readonly started: Promise<void>;
  /**
   * The child's ports, once its load has succeeded — its inputs read, every
   * port supplied `0` assigned and held — and before any of its targets is
   * dispatched. One key per port the child declares, `null` for one it left
   * unresolved; `{}` for a child declaring none. `undefined` when the child
   * exits before its load succeeds (refused, failed or cancelled). Never
   * rejects, so a caller awaits it whether or not it awaits {@link started}.
   */
  readonly ports: Promise<Record<string, ResolvedPort | null> | undefined>;
  /** Settles when the child has finished — including after {@link cancel}. Both
   *  streams have ended by then. */
  readonly exitCode: Promise<number>;
  /**
   * Settles with {@link exitCode}: the failure that ended the child, whose
   * {@link formatRuntimeFailure} rendering it wrote to {@link stderr} before
   * `exitCode` settled; `undefined` when it exited without one — a clean exit,
   * or a bare non-zero exit request. Rejects only when {@link exitCode} does.
   */
  readonly failure: Promise<RuntimeFailure | undefined>;
  /**
   * Stop the child and tear it down.
   *
   * On the contract from the start rather than added later: termination is the
   * first thing a supervisor or a workflow engine running an open-ended
   * sub-manifest needs, and it is also the only bound on an unread child's
   * output. Idempotent, and safe after the child has already finished.
   *
   * Resolves when teardown has completed, so a caller that must know the child
   * released its resources — ports, connections, files — can await it.
   */
  cancel(reason?: string): Promise<void>;
}

export interface RuntimeCheckOptions {
  /** Where the check runs; absent is `none`. */
  isolation?: RuntimeIsolation;
  /** Expand each module document's inline `imports:` map into synthetic
   *  `Telo.Import` manifests before analysis, so a manifest using inline imports
   *  analyzes the way it runs. */
  desugarImports?: boolean;
}

/** Severity as a name rather than the LSP integer: the integer is a protocol
 *  detail of one editor transport, and this contract is read by a Rust or Go
 *  kernel too. */
export type CheckDiagnosticSeverity = "error" | "warning" | "info" | "hint";

/** A mechanically applicable repair for a finding: `replacement` is the whole
 *  corrected value at `path` — never a fragment — so a consumer applies it
 *  without parsing the language inside.
 *
 *  That is why `path` travels with it. `source` / `line` / `column` locate a
 *  finding for a human reading text; a module applying a repair works on the
 *  parsed manifest, where a line number is not an address. A repair without its
 *  anchor is one nothing can apply.
 *
 *  `tag`, when present, makes the repair a tagged scalar — `!ref <replacement>`,
 *  `!cel "<replacement>"`, `!path "<replacement>"` or `!module-path <replacement>` —
 *  written over a value that is wrong because it is untagged, or wrongly tagged: the
 *  tag a value is written behind is replaced with it. */
export interface CheckDiagnosticFix {
  replacement: string;
  tag?: "ref" | "cel" | "module-path" | "path";
}

/** One analyzer finding, flattened to data. Positions are zero-based, matching
 *  the analyzer's own range model. */
export interface CheckDiagnostic {
  code: string;
  /** The `code` of the kind's own rule the finding is about, where it is about one. */
  rule?: string;
  message: string;
  severity: CheckDiagnosticSeverity;
  /** URL of the manifest the finding is in, when the analyzer located one. */
  source?: string;
  line?: number;
  column?: number;
  /** `<kind>/<name>` of the resource the finding is pinned to. */
  resource?: string;
  /** Dotted path of the offending value within that resource
   *  (`steps[0].inputs.flag`) — the address `fix` applies at. */
  path?: string;
  /** Present only when the repair is decidable — a fix that might not be
   *  correct is worse than none, since the point of the field is that it can be
   *  applied without review. */
  fix?: CheckDiagnosticFix;
}

export interface RuntimeCheckResult {
  diagnostics: CheckDiagnostic[];
  /** Set when the import graph could not be loaded at all — the entry is
   *  unreadable, or a partial it includes is refused — in which case
   *  `diagnostics` is empty: there was nothing to analyze. A failed import is
   *  not this case; it is a coded entry of `diagnostics`. */
  loadError?: string;
}
