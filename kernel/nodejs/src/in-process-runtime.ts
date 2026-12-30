import type { ManifestSource } from "@telorun/analyzer";
import {
  RuntimeError,
  Stream,
  type ResolvedPort,
  type RuntimeCheckOptions,
  type RuntimeCheckResult,
  type RuntimeFailure,
  type RuntimeRunOptions,
} from "@telorun/sdk";
import { PassThrough, Writable } from "stream";
import { StringDecoder } from "string_decoder";
import {
  ChildInputEncoder,
  childKernelInputs,
  childRefusalContext,
  serveChildRun,
  unbuiltChildRun,
  type ChildPort,
  type ChildRun,
  type ChildRunCaller,
  type ChildRunOutcome,
  type ChildRuntime,
} from "./child-runtime.js";
import { childEnvironment } from "./durable-directories.js";
import type { Kernel, KernelOptions } from "./kernel.js";
import type { KernelClock } from "./kernel-clock.js";
import {
  APPLY_RECONCILE,
  DISCARD_RECONCILE,
  PREPARE_RECONCILE,
  ReconcileExchange,
  type ReconcileMessage,
} from "./reconcile-exchange.js";
import { ReconciledChild } from "./reconciled-child.js";
import { checkManifest } from "./runtime-check.js";

/**
 * How many unconsumed chunks a channel holds before it stops acknowledging the
 * child's writes. A courtesy, **not a memory bound**: withholding a `Writable`'s
 * callback only moves later chunks into its own unbounded buffer, and a
 * controller writing to `ctx.stdout` does not await `drain`. `RuntimeRun.cancel()`
 * is what bounds an unread child.
 */
const CHANNEL_HIGH_WATER_MARK = 256;

interface PendingChunk {
  text: string;
  /** The child's `_write` callback, held back once the channel is over its
   *  high-water mark and released when a consumer takes the chunk. */
  release?: () => void;
}

/** One direction of a child's output: a `Writable` the child kernel writes to,
 *  and the {@link Stream} the caller reads. */
class OutputChannel {
  #queue: PendingChunk[] = [];
  #waiters: Array<(result: IteratorResult<string>) => void> = [];
  #ended = false;
  /** A chunk may end inside a character. */
  readonly #decoder = new StringDecoder("utf8");

  readonly writable: Writable = new Writable({
    write: (chunk: Buffer, _encoding, callback) => {
      const text = this.#decoder.write(chunk);
      if (text) this.#push(text, callback);
      else callback();
    },
  });

  readonly stream: Stream<string> = new Stream<string>({
    [Symbol.asyncIterator]: () => ({ next: () => this.#next() }),
  });

  /** No more output is coming: every waiter wakes with a terminal result. */
  end(): void {
    if (this.#ended) return;
    const rest = this.#decoder.end();
    if (rest) this.#push(rest, () => undefined);
    this.#ended = true;
    while (this.#waiters.length > 0) this.#waiters.shift()!({ value: undefined, done: true });
  }

  #push(text: string, callback: () => void): void {
    const waiter = this.#waiters.shift();
    if (waiter) {
      waiter({ value: text, done: false });
      callback();
      return;
    }
    if (this.#queue.length >= CHANNEL_HIGH_WATER_MARK) {
      this.#queue.push({ text, release: callback });
      return;
    }
    this.#queue.push({ text });
    callback();
  }

  async #next(): Promise<IteratorResult<string>> {
    const pending = this.#queue.shift();
    if (pending) {
      pending.release?.();
      return { value: pending.text, done: false };
    }
    if (this.#ended) return { value: undefined, done: true };
    return new Promise<IteratorResult<string>>((resolve) => this.#waiters.push(resolve));
  }
}

/** The write end of a child's input: a `Readable` of bytes the child kernel reads, as a
 *  process's stdin is, driven over time by the caller, so it can answer a prompt the
 *  child has just printed. */
class InputChannel {
  readonly readable = new PassThrough();
  readonly #encoder = new ChildInputEncoder();
  #ended = false;

  async write(text: string): Promise<void> {
    if (this.#ended) {
      throw new Error(
        "Cannot write to a child application's input after it has been ended — " +
          "the child has already been told no more input is coming.",
      );
    }
    await new Promise<void>((resolve, reject) => {
      this.readable.write(this.#encoder.encode(text), (err) => (err ? reject(err) : resolve()));
    });
  }

  async end(): Promise<void> {
    if (this.#ended) return;
    this.#ended = true;
    await new Promise<void>((resolve) => this.readable.end(this.#encoder.end(), resolve));
  }
}

/** The clock a child kernel in this process reads: its parent's own — a clock the
 *  parent was given handed over as it is, the host's real time as its offset — so
 *  one tree reads one clock unless the child's environment names a start. */
function inheritedClock(clock: KernelClock): Pick<KernelOptions, "clock" | "clockOffsetMs"> {
  return clock.served ? { clock: clock.served } : { clockOffsetMs: clock.offsetMs };
}

/** What the asking kernel asks of a child in its own process: the runtime link's
 *  exchange, held to the same order, called instead of sent. */
function inProcessPort(child: Kernel | undefined, exitCode: Promise<number>): ChildPort {
  const reconciled = child && new ReconciledChild(child);
  const exchange = new ReconcileExchange();
  const ended = exitCode.then(
    () => undefined,
    () => undefined,
  );
  const ask = async <T>(type: ReconcileMessage, answer: (reconciled: ReconciledChild) => Promise<T>): Promise<T | undefined> => {
    if (!reconciled) return undefined;
    const refusal = exchange.ask(type);
    if (refusal) throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `${refusal}.`);
    let answered: T | undefined;
    try {
      answered = await Promise.race([answer(reconciled), ended]);
      return answered;
    } finally {
      exchange.answered(type, answered);
    }
  };
  return {
    prepareReconcile: () => ask(PREPARE_RECONCILE, (each) => each.prepare()),
    applyReconcile: () => ask(APPLY_RECONCILE, (each) => each.apply()),
    discardReconcile: () => ask(DISCARD_RECONCILE, (each) => each.discard()),
    moveWatchGeneration: (generation) => child?.adoptWatchGeneration(generation),
  };
}

/**
 * `isolation: none` (`kernel/specs/runtime-seam.md`): a child is a second
 * `Kernel` in the asking kernel's process, sharing its thread, and a check runs
 * on that thread over the asking kernel's own chain of sources.
 */
export class InProcessRuntime implements ChildRuntime {
  constructor(private readonly kernel: Kernel) {}

  async run(
    source: string,
    options: RuntimeRunOptions | undefined,
    caller: ChildRunCaller,
  ): Promise<ChildRun> {
    // `kernel.ts` imports this file, so a top-level import of `Kernel` here would close the cycle.
    const { Kernel: ChildKernel } = await import("./kernel.js");
    const parent = this.kernel;
    const stdout = new OutputChannel();
    const stderr = new OutputChannel();
    const stdin = new InputChannel();

    let child: Kernel | undefined;
    let unbuilt: ChildRunOutcome | undefined;
    try {
      child = new ChildKernel({
        // The parent's host values answer the parent's needs, never the child's;
        // its state directory is replaced by the child's own.
        env: options?.env ?? childEnvironment(parent.env, caller.child?.path),
        stdout: stdout.writable,
        stderr: stderr.writable,
        // A child reads what the caller writes it, never the host's own input.
        stdin: stdin.readable,
        sources: [...parent.injectedSources],
        inputs: childKernelInputs(options?.inputs, childRefusalContext(parent, caller)),
        // A port number the host, this kernel or an ancestor holds a socket for reaches the child's server.
        ...(parent.hostListeners ? { listeners: parent.hostListeners } : {}),
        inheritedListeners: parent.listenersForChild,
        ...inheritedClock(parent.clock),
        // One application tree serves one generation; each later one reaches the child as the tree moves.
        ...(parent.watchGeneration !== undefined
          ? { watchGeneration: parent.watchGeneration }
          : {}),
        ...(caller.traceParent ? { traceParent: caller.traceParent } : {}),
        ...(parent.childCommand ? { childCommand: parent.childCommand } : {}),
        // Only the root keeps checker processes: the child's process checks are its parent's.
        ...(parent.processChecker ? { parentChecker: parent.processChecker } : {}),
      });
    } catch (err) {
      unbuilt = unbuiltChildRun(err, stderr.writable);
    }

    // Subscribed before the child starts, or a child starting within the same
    // turn would emit into no listener.
    const started = new Promise<void>((resolve) => child?.on("Kernel.Started", () => resolve()));
    let settlePorts!: (ports: Record<string, ResolvedPort | null> | undefined) => void;
    const ports = new Promise<Record<string, ResolvedPort | null> | undefined>(
      (resolve) => (settlePorts = resolve),
    );
    let failure: RuntimeFailure | undefined;
    const exitCode = (async () => {
      let outcome: ChildRunOutcome;
      try {
        const root = parent.getCacheRoot();
        outcome =
          unbuilt ??
          (await serveChildRun(
            child!,
            source,
            { ...(root !== undefined ? { root } : {}), write: parent.writesCache },
            settlePorts,
            stderr.writable,
          ));
      } finally {
        settlePorts(undefined);
        stdout.end();
        stderr.end();
      }
      failure = outcome.failure;
      return outcome.exitCode;
    })();

    let cancelled: Promise<void> | undefined;
    const cancel = (reason = "cancelled"): Promise<void> => {
      cancelled ??= (async () => {
        // Input first: a child parked on a read has no other reason to wake.
        await stdin.end();
        // The boot run first, so an in-flight target observes it, then `waitForIdle`,
        // so `start()` performs the teardown — the path a SIGINT takes. A child stuck
        // on the shared thread ends only once it yields.
        child?.cancel(reason);
        child?.forceIdle();
        await exitCode;
      })();
      return cancelled;
    };

    const run = {
      // A child that fails to load, or finishes before it finishes starting, never emits `Kernel.Started`.
      started: Promise.race([started, exitCode.then(() => undefined)]),
      ports,
      stdout: stdout.stream,
      stderr: stderr.stream,
      stdin: { write: (text: string) => stdin.write(text), end: () => stdin.end() },
      exitCode,
      failure: exitCode.then(() => failure),
      cancel,
    };
    return { run, port: inProcessPort(child, exitCode) };
  }

  check(source: string, options: RuntimeCheckOptions | undefined): Promise<RuntimeCheckResult> {
    // The asking kernel's own chain, highest priority first: inside a process
    // child that chain is its parent's, mirrored, so a check resolves an import
    // exactly as a run of the same manifest would.
    return checkManifest(
      [...this.kernel.injectedSources].reverse() as ManifestSource[],
      source,
      options,
    );
  }
}
