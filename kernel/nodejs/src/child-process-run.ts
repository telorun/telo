import {
  FrameReader,
  isCelRecord,
  RuntimeError,
  Stream,
  formatRuntimeFailure,
  type Clock,
  type ResolvedPort,
  type RuntimeFailure,
  type RuntimeRunOptions,
} from "@telorun/sdk";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { openLinkListener, type LinkListener } from "./child-link-listener.js";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { ChildInputEncoder, childRefusalContext, type ChildPort, type ChildRun, type ChildRunCaller } from "./child-runtime.js";
import { childEnvironment } from "./durable-directories.js";
import type { KernelListeners } from "./held-listeners.js";
import { hostEnv } from "./host-env.js";
import { withoutHostValues } from "./host-values.js";
import type { Kernel } from "./kernel.js";
import type { KernelClock } from "./kernel-clock.js";
import { ManifestReadServer } from "./manifest-read.js";
import { APPLY_RECONCILE, DISCARD_RECONCILE, PREPARE_RECONCILE, type ReconcileMessage } from "./reconcile-exchange.js";
import type { ReconcileApplication, ReconcilePreparation } from "./reconciled-child.js";
import type { ManifestChecker } from "./runtime-checkers.js";
import { LinkChannels } from "./runtime-link-channels.js";
import { ClockServer, readingOf, type ChildClock } from "./runtime-link-clock.js";
import { ListenerRelay } from "./runtime-listener-relay.js";
import { LinkAnswerError, RUNTIME_LINK_GENERATION, RuntimeLink } from "./runtime-link.js";
import { CHILD_LINK_ADDRESS_ENV, CHILD_LINK_TOKEN_ENV } from "./runtime-link-address.js";
import { TELO_RUNTIME_VERSION } from "./telo-runtime-version.js";
import { defaultTransportRegistry } from "./transports/transport-registry.js";

/** The command line that restarts the host's own program in child mode. */
export interface ChildCommand {
  command: string;
  args: readonly string[];
}

/** How long a child is given to finish its teardown — after a cancel, or after its parent's process ended. */
export const CHILD_TEARDOWN_GRACE_MS = 30_000;
/** How long a child that reported how it ended and closed its link is given to exit. */
export const CHILD_EXIT_GRACE_MS = 5_000;
/** How long, in time spent reading, the parent waits for a child's output pipe to end once its process exited. */
export const CHILD_OUTPUT_DRAIN_MS = 30_000;

/**
 * How many unread chunks of a child's output the parent holds before it stops
 * reading the pipe, so a child whose output nobody reads blocks on its own
 * writes instead of growing the parent's memory. A cancel lifts it, so a child
 * can always finish its teardown.
 */
const OUTPUT_HIGH_WATER_MARK = 256;

/** What ended a child process. */
export interface ChildProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The process could not be started. */
  error?: Error;
}

/**
 * A child process and the runtime link to it (`kernel/specs/runtime-seam.md`):
 * its link's listener opened first, then the host's own command line spawned
 * with the listener's address and token in its environment and its standard
 * streams as its only descriptors, never detached; answering the child's
 * `Session.Hello`, its `Manifest.Read`s from the kernel's own chain of sources
 * and — given claim sources — its `Listener.Claim`s.
 */
export class ChildProcessLink {
  readonly link: RuntimeLink;
  readonly channels: LinkChannels;
  /** Settles once the child's `Session.Hello` was accepted. */
  readonly ready: Promise<void>;
  /** Settles once the process has ended; never rejects. */
  readonly exited: Promise<ChildProcessExit>;
  /** Settles once the link has closed, every frame the child sent read. */
  readonly linkClosed: Promise<void>;
  /** Settles once the process was spawned, after its link's listener opened: the
   *  process, or undefined when the listener could not be opened. */
  readonly spawned: Promise<ChildProcess | undefined>;
  private readonly relay: ListenerRelay | undefined;
  private child: ChildProcess | undefined;
  private listener: LinkListener | undefined;
  /** The child's verified connection. */
  private control: Socket | undefined;
  /** Frames sent before the child's connection was verified. */
  private readonly queued: Uint8Array[] = [];
  /** This end closed the link before the child's connection was verified. */
  private closing = false;
  private held = true;
  private killed = false;
  /** Why the child could not reach its link, which its exit reports. */
  private linkError: Error | undefined;
  private clockServer: ClockServer | undefined;
  private refusedWith: Error | undefined;

  constructor(
    childCommand: ChildCommand,
    kernel: Kernel,
    session: string,
    options: {
      claimSources?: KernelListeners[];
      /** Answers the `Runtime.Check`s a run child sends up; a checker sends none. */
      checks?: ManifestChecker;
      notify(type: string, payload: Record<string, unknown>): void;
    },
  ) {
    let linkEnded!: () => void;
    this.linkClosed = new Promise<void>((resolve) => (linkEnded = resolve));
    let accept!: () => void;
    let refuse!: (error: Error) => void;
    this.ready = new Promise<void>((resolve, reject) => {
      accept = resolve;
      refuse = reject;
    });
    // Observed even when nobody awaits it: the run reports the exit instead.
    this.ready.catch(() => undefined);

    const manifests = new ManifestReadServer([
      ...[...kernel.injectedSources].reverse(),
      ...defaultTransportRegistry().sources(),
    ]);
    const log = kernel.logging.kernelLogger();
    this.link = new RuntimeLink(
      "parent",
      {
        send: (frame) => {
          if (this.control) this.control.write(frame);
          else this.queued.push(frame);
        },
        close: () =>
          new Promise<void>((resolve) => {
            const control = this.control;
            if (!control) {
              this.closing = true;
              return resolve();
            }
            if (control.destroyed) return resolve();
            control.end(() => resolve());
          }),
      },
      {
        request: async (type, payload) => {
          switch (type) {
            case "Session.Hello": {
              if (payload.generation !== RUNTIME_LINK_GENERATION) {
                const refusal = new LinkAnswerError(
                  "ERR_CONTROLLER_HOST_INCOMPATIBLE",
                  `The child process speaks controller protocol generation ${String(payload.generation)}, ` +
                    `and this kernel speaks ${RUNTIME_LINK_GENERATION}.`,
                );
                refuse(refusal);
                throw refusal;
              }
              setImmediate(accept);
              return {
                generation: RUNTIME_LINK_GENERATION,
                controller: { telo: TELO_RUNTIME_VERSION, runtime: hostRuntime() },
              };
            }
            case "Manifest.Read":
              return manifests.answer(payload);
            case "Listener.Claim":
              if (!this.relay) return { listener: null };
              return this.relay.claim(payload);
            case "Listener.Release":
              return this.relay ? this.relay.release(payload) : {};
            case "Runtime.Check":
              // A run child's own check, a process check this kernel answers as it answers its own.
              if (!options.checks) break;
              return (await options.checks.check(
                String(payload.source),
                {
                  isolation: "process",
                  ...(typeof payload.desugarImports === "boolean" ? { desugarImports: payload.desugarImports } : {}),
                },
                String(payload.instance),
              )) as unknown as Record<string, unknown>;
          }
          throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `the child sent '${type}', which the parent never answers`);
        },
        notify: (type, payload, data) => {
          if (type.startsWith("Channel.")) this.channels.receive(type, payload, data);
          else if (type === "Clock.Schedule" || type === "Clock.Disarm") this.clockServer!.receive(type, payload);
          else options.notify(type, payload);
        },
        closed: (cause, refused) => {
          if (refused) this.refusedWith = cause;
          this.clockServer?.close();
          linkEnded();
          this.channels.closeAll(cause ?? new RuntimeError("ERR_CHILD_PROCESS_EXITED", "the child process ended"));
          this.relay?.closeAll().catch((error: unknown) =>
            log.error(
              `Releasing the sockets a child process claimed failed: ${error instanceof Error ? error.message : String(error)}.`,
              {},
              { eventName: "telo.listener.release_failed", error },
            ),
          );
          refuse(
            refused && cause ? cause : new RuntimeError("ERR_CHILD_PROCESS_EXITED", "The child process ended before it said hello."),
          );
          // A refused frame ends the child: its carrier is never resynchronised.
          if (refused) this.kill();
        },
      },
    );
    this.link.session = session;
    this.channels = new LinkChannels(this.link, "p");
    this.relay = options.claimSources && new ListenerRelay(this.link, this.channels, options.claimSources, log);

    let settleExit!: (exit: ChildProcessExit) => void;
    this.exited = new Promise<ChildProcessExit>((resolve) => (settleExit = resolve));
    this.spawned = this.start(childCommand, log, settleExit);
  }

  /** Opens the link's listener, then spawns the child with its address and token. */
  private async start(
    childCommand: ChildCommand,
    log: ReturnType<Kernel["logging"]["kernelLogger"]>,
    settleExit: (exit: ChildProcessExit) => void,
  ): Promise<ChildProcess | undefined> {
    let listener: LinkListener;
    try {
      listener = await openLinkListener({
        verified: (socket, rest) => this.attach(socket, rest),
        refused: (reason) =>
          log.warn(
            `A connection to a child process's runtime link was refused, having been written nothing: ${reason}.`,
            {},
            { eventName: "telo.runtime.link_refused" },
          ),
        failed: (error) => {
          if (this.control) {
            log.warn(`Removing a child process's runtime link socket failed: ${error.message}.`, {}, {
              eventName: "telo.runtime.link_cleanup_failed",
              error,
            });
            return;
          }
          this.linkError = new Error(`its runtime link's listener failed: ${error.message}`);
          this.kill();
        },
      });
    } catch (error) {
      this.link.closed();
      settleExit({ code: null, signal: null, error: new Error(`its runtime link could not be opened: ${(error as Error).message}`) });
      return undefined;
    }
    this.listener = listener;
    const child = spawn(childCommand.command, [...childCommand.args], {
      cwd: process.cwd(),
      env: {
        ...withoutHostValues(hostEnv()),
        [CHILD_LINK_ADDRESS_ENV]: listener.address,
        [CHILD_LINK_TOKEN_ENV]: listener.token,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.applyHold();
    if (this.killed) this.kill();
    child.once("error", (error) => {
      listener.close();
      this.link.closed();
      settleExit({ code: null, signal: null, error });
    });
    child.once("exit", (code, signal) => {
      // A child that never opened its link leaves the listener waiting.
      listener.close();
      if (!this.control) this.link.closed();
      settleExit({ code, signal, ...(this.linkError ? { error: this.linkError } : {}) });
    });
    return child;
  }

  /** The child's verified connection becomes the link. */
  private attach(socket: Socket, rest: Buffer): void {
    this.control = socket;
    const reader = new FrameReader();
    const read = (chunk: Buffer) => {
      let frames;
      try {
        frames = reader.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } catch (err) {
        this.link.refuse((err as Error).message);
        return;
      }
      for (const frame of frames) this.link.receiveFrame(frame);
    };
    socket.on("close", () => this.link.closed());
    socket.on("error", (error) =>
      this.link.closed(new RuntimeError("ERR_CHILD_PROCESS_EXITED", `The runtime link to the child process failed: ${error.message}.`)),
    );
    if (this.closing) {
      socket.end();
      return;
    }
    for (const frame of this.queued.splice(0)) socket.write(frame);
    if (rest.length > 0) read(rest);
    socket.on("data", read);
    this.applyHold();
    socket.resume();
  }

  /** Why this end refused a frame of the child, ending the link; undefined while it has not. */
  get refusal(): Error | undefined {
    return this.refusedWith;
  }

  /** What `Runtime.Run`'s `context.clock` hands the child to read `clock`: the host's real
   *  time shifted, or — for a clock the kernel was given — the clock served from now on,
   *  so the caller writes the run in the same synchronous step. */
  childClock(clock: KernelClock): ChildClock {
    if (!clock.served) return { mode: "host", offsetMs: clock.offsetMs };
    this.clockServer = new ClockServer(this.link, clock.served);
    return { mode: "served", ...readingOf(clock.served) };
  }

  /** Ends the process at once, or as soon as it is spawned. */
  kill(): void {
    this.killed = true;
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }

  /** Whether the process holds the host's event loop open. */
  hold(held: boolean): void {
    this.held = held;
    this.applyHold();
  }

  private applyHold(): void {
    const handles = [this.child, this.listener, this.control, this.child?.stdout, this.child?.stderr] as Array<
      { ref?(): void; unref?(): void } | null | undefined
    >;
    for (const handle of handles) {
      if (this.held) handle?.ref?.();
      else handle?.unref?.();
    }
  }
}

/** The runtime the parent end runs on, as `Session.Hello` names it. */
export function hostRuntime(): { name: string; version: string } {
  const bun = (process.versions as Record<string, string | undefined>).bun;
  return bun ? { name: "bun", version: bun } : { name: "node", version: process.versions.node };
}

/** One direction of a child's output: its pipe, read as a {@link Stream}, held at a
 *  bound while nobody reads it, and cut once it has been read for the drain
 *  bound after the process exited, timed on the kernel's time source. */
class OutputPipe {
  private readonly queue: string[] = [];
  private readonly waiters: Array<(result: IteratorResult<string>) => void> = [];
  private readonly decoder = new StringDecoder("utf8");
  private finished = false;
  private unbounded = false;
  /** Reading stopped at the bound for a reader that is behind. */
  private holding = false;
  private ended = false;
  private settle!: () => void;
  /** Reading time left before the pipe is cut, once the process exited. */
  private drainLeft: number | undefined;
  private drainFrom = 0;
  private disarmDrain: (() => void) | undefined;
  /** The pipe was still open when the drain bound passed, and was closed. */
  cut = false;
  readonly drained: Promise<void>;

  readonly stream: Stream<string> = new Stream<string>({
    [Symbol.asyncIterator]: () => ({ next: () => this.next() }),
  });

  private readable: Readable | null = null;

  constructor(private readonly time: Clock) {
    this.drained = new Promise<void>((resolve) => (this.settle = resolve));
  }

  /** The pipe, once the process was spawned; none when it never was. */
  attach(readable: Readable | null): void {
    if (!readable) {
      this.close();
      return;
    }
    this.readable = readable;
    readable.on("data", (chunk: Buffer) => this.push(this.decoder.write(chunk)));
    readable.on("end", () => {
      this.push(this.decoder.end());
      this.close();
    });
    // Node resumes a child's stdio when the process exits; the bound is this pipe's to lift.
    readable.on("resume", () => {
      if (this.holding && !this.unbounded && !this.ended) readable.pause();
    });
    readable.on("close", () => this.close());
    readable.on("error", () => this.close());
  }

  private close(): void {
    if (this.ended) return;
    this.ended = true;
    this.stopClock();
    this.settle();
  }

  private push(text: string): void {
    if (text.length === 0) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: text, done: false });
      return;
    }
    this.queue.push(text);
    if (!this.unbounded && this.queue.length >= OUTPUT_HIGH_WATER_MARK && !this.holding) {
      this.holding = true;
      this.readable?.pause();
      this.stopClock();
    }
  }

  private async next(): Promise<IteratorResult<string>> {
    const text = this.queue.shift();
    if (text !== undefined) {
      if (this.queue.length < OUTPUT_HIGH_WATER_MARK) this.release();
      return { value: text, done: false };
    }
    if (this.finished) return { value: undefined, done: true };
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    if (!this.holding) return;
    this.holding = false;
    this.readable?.resume();
    this.runClock();
  }

  /** Reads the pipe to its end whether or not anyone reads the stream. */
  unbound(): void {
    this.unbounded = true;
    this.readable?.resume();
    this.holding = false;
    this.runClock();
  }

  /** The process exited: the pipe is cut once it has been read for `ms` without ending. */
  drainWithin(ms: number): void {
    if (this.ended || this.drainLeft !== undefined) return;
    this.drainLeft = ms;
    this.runClock();
  }

  private runClock(): void {
    if (this.drainLeft === undefined || this.disarmDrain || this.holding || this.ended) return;
    this.drainFrom = this.time.monotonicNow();
    // The open pipe holds the host's event loop, never this timer.
    this.disarmDrain = this.time.schedule(this.drainLeft, () => this.cutOff());
  }

  private stopClock(): void {
    if (!this.disarmDrain) return;
    this.disarmDrain();
    this.disarmDrain = undefined;
    this.drainLeft = Math.max(0, this.drainLeft! - (this.time.monotonicNow() - this.drainFrom));
  }

  private cutOff(): void {
    this.disarmDrain = undefined;
    this.cut = true;
    this.push(this.decoder.end());
    this.readable?.destroy();
    this.close();
  }

  /** Text the parent adds after the child's own, before the end. */
  append(text: string): void {
    this.push(text);
  }

  end(): void {
    this.finished = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }
}

/** The plain data a payload carries: no undefined member in any record. A CEL
 *  value — a branded one, a map, bytes — is carried as it is. */
function plainPayload<T>(value: T): T {
  if (Array.isArray(value)) return value.map(plainPayload) as T;
  if (!isCelRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) if (member !== undefined) out[key] = plainPayload(member);
  return out as T;
}

/** The failure of a child whose process ended without reporting how it ended. */
function processExitFailure(exit: ChildProcessExit, killedAfterGrace: boolean): RuntimeFailure {
  if (killedAfterGrace) {
    return {
      code: "ERR_CHILD_PROCESS_EXITED",
      message: `The child application did not finish its teardown within ${CHILD_TEARDOWN_GRACE_MS / 1000} s of being cancelled, and its process was killed.`,
    };
  }
  if (exit.error) {
    return {
      code: "ERR_CHILD_PROCESS_EXITED",
      message: `The child application's process could not be started: ${exit.error.message}`,
    };
  }
  const how = exit.signal ? `was ended by ${exit.signal}` : `exited with code ${exit.code}`;
  return {
    code: "ERR_CHILD_PROCESS_EXITED",
    message: `The child application's process ${how} before reporting how it ended.`,
  };
}

/** A rejection as the failure a run reports. */
function failureOf(error: unknown): RuntimeFailure {
  const code = (error as { code?: unknown } | null)?.code;
  return {
    ...(typeof code === "string" ? { code } : {}),
    message: error instanceof Error ? error.message : String(error),
  };
}

/** A child's output stream, as the parent names it. */
export type ChildOutput = "stdout" | "stderr";

/** How a child's run settled: its exit code, its failure, and the text the
 *  parent appends to its stderr after the child's own. */
export interface ChildRunSettlement {
  exitCode: number;
  failure?: RuntimeFailure;
  appended: string;
}

/**
 * Settles a child's run once its process exited, its link closed and each output
 * stream ended or was `cut` (`kernel/specs/runtime-seam.md` §4): the exit code and
 * failure it reported, with the rendering of a frame the parent refused after it
 * appended — else that refusal, `linkRefusal` — else the refusal that kept it from
 * running, `refused` (its `Session.Hello` or its `Runtime.Run` refused), unless that
 * only says the process went away — else the process exit's — and the parent's own lines.
 */
export function settleChildRun(
  exit: ChildProcessExit,
  reported: { exitCode: number; failure?: RuntimeFailure } | undefined,
  killedAfterGrace: boolean,
  cut: readonly ChildOutput[],
  refused?: RuntimeFailure,
  linkRefusal?: RuntimeFailure,
): ChildRunSettlement {
  let appended = "";
  if (cut.length > 0) {
    appended +=
      `The child application's process ended, but a program it started still held its ${cut.join(" and ")} open ` +
      `${CHILD_OUTPUT_DRAIN_MS / 1000} s later, so the parent stopped reading ${cut.length > 1 ? "them" : "it"}.\n`;
  }
  if (reported && !killedAfterGrace) {
    if (linkRefusal) appended += formatRuntimeFailure(linkRefusal, (shown) => shown);
    return { exitCode: reported.exitCode, ...(reported.failure ? { failure: reported.failure } : {}), appended };
  }
  const failure =
    linkRefusal ??
    (refused && refused.code !== "ERR_CHILD_PROCESS_EXITED" ? refused : processExitFailure(exit, killedAfterGrace));
  return {
    exitCode: exit.code !== null && exit.code !== 0 ? exit.code : 1,
    failure,
    appended: appended + formatRuntimeFailure(failure, (shown) => shown),
  };
}

/** `ctx.runtime.run` under `isolation: process`: the child manifest in a fresh
 *  process of its own, its checks answered by `checks`. */
export function startChildRun(
  kernel: Kernel,
  childCommand: ChildCommand,
  checks: ManifestChecker,
  source: string,
  options: RuntimeRunOptions | undefined,
  runCaller: ChildRunCaller,
): ChildRun {
  const { caller, child, traceParent } = runCaller;
  const session = randomUUID();
  let settlePorts!: (ports: Record<string, ResolvedPort | null> | undefined) => void;
  const ports = new Promise<Record<string, ResolvedPort | null> | undefined>((resolve) => (settlePorts = resolve));
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  let reported: { exitCode: number; failure?: RuntimeFailure } | undefined;
  const time = kernel.clock.source;
  const log = kernel.logging.kernelLogger();

  const processLink = new ChildProcessLink(childCommand, kernel, session, {
    claimSources: kernel.claimSourcesForChild(session),
    checks,
    notify: (type, payload) => {
      if (type === "Runtime.PortsResolved") settlePorts(payload.ports as Record<string, ResolvedPort | null>);
      else if (type === "Runtime.Started") markStarted();
      else if (type === "Runtime.Exited") {
        reported = {
          exitCode: Number(payload.exitCode),
          ...(payload.failure !== undefined ? { failure: payload.failure as RuntimeFailure } : {}),
        };
      } else processLink.link.refuse(`the child sent '${type}', which a run never carries`);
    },
  });
  const stdout = new OutputPipe(time);
  const stderr = new OutputPipe(time);
  const input = processLink.spawned.then((child) => {
    stdout.attach(child?.stdout ?? null);
    stderr.attach(child?.stderr ?? null);
    // A child that has gone refuses what is still written to it; the write reports it.
    child?.stdin?.on("error", () => undefined);
    return child?.stdin ?? null;
  });
  let inputEnded = false;
  const inputEncoder = new ChildInputEncoder();
  /** The watch generation the child was last told; none before its run is written. */
  let generation: string | undefined;

  const runId = (async () => {
    await processLink.ready;
    generation = kernel.watchGeneration;
    const answer = await processLink.link.request(
      "Runtime.Run",
      plainPayload({
        instance: caller ?? "kernel",
        source,
        // The parent's host values answer the parent's needs, never the child's;
        // its state directory is replaced by the child's own.
        env: options?.env ?? childEnvironment(kernel.env, child?.path),
        ...(options?.inputs ? { inputs: options.inputs } : {}),
        ...(traceParent ? { traceParent } : {}),
        context: {
          // One application tree reads one clock.
          clock: processLink.childClock(kernel.clock),
          // One application tree serves one generation; each later one is sent as the tree moves.
          ...(generation !== undefined ? { watchGeneration: generation } : {}),
          // The child runs in the same workspace, so it shares the root the parent resolved.
          cache: { ...(kernel.getCacheRoot() !== undefined ? { root: kernel.getCacheRoot() } : {}), write: kernel.writesCache },
          ...childRefusalContext(kernel, runCaller),
          listeners: kernel.heldSocketsForChild(),
        },
      }),
    );
    return String(answer.run);
  })();
  // A refused hello or run is the run's failure, settled with its exit.
  const runAnswer: Promise<{ run: string } | { refused: unknown }> = runId.then(
    (run) => ({ run }),
    (refused: unknown) => ({ refused }),
  );

  // `process.exit` ends the child's link thread, its watchdog, before the process is gone, and can
  // itself never return: once the child has reported and closed its link, its exit is the parent's to bound.
  void processLink.linkClosed.then(() => {
    if (!reported) return;
    const disarm = time.schedule(CHILD_EXIT_GRACE_MS, () => {
      log.warn(
        `The process of the child application ${source} had not exited ${CHILD_EXIT_GRACE_MS / 1000} s after it ` +
          `finished, and was killed. The result it reported stands.`,
        {},
        { eventName: "telo.runtime.exit_overdue" },
      );
      processLink.kill();
    });
    void processLink.exited.then(disarm);
  });

  let killedAfterGrace = false;
  let failure: RuntimeFailure | undefined;
  const exitCode = (async () => {
    const exit = await processLink.exited;
    // A program the child started may hold its output open after it is gone.
    stdout.drainWithin(CHILD_OUTPUT_DRAIN_MS);
    stderr.drainWithin(CHILD_OUTPUT_DRAIN_MS);
    await Promise.all([processLink.linkClosed, stdout.drained, stderr.drained]);
    settlePorts(undefined);
    const cut = ([["stdout", stdout], ["stderr", stderr]] as const).filter(([, pipe]) => pipe.cut).map(([name]) => name);
    const answer = await runAnswer;
    const settled = settleChildRun(
      exit,
      reported,
      killedAfterGrace,
      cut,
      "refused" in answer ? failureOf(answer.refused) : undefined,
      processLink.refusal && failureOf(processLink.refusal),
    );
    failure = settled.failure;
    stderr.append(settled.appended);
    stdout.end();
    stderr.end();
    return settled.exitCode;
  })();

  let cancelled: Promise<void> | undefined;
  const cancel = (reason = "cancelled"): Promise<void> => {
    cancelled ??= (async () => {
      // A cancelled child finishes its teardown whether or not anyone reads it.
      stdout.unbound();
      stderr.unbound();
      // Input first: a child parked on a read has no other reason to wake.
      if (!inputEnded) {
        inputEnded = true;
        void input.then((stdin) => stdin?.end(inputEncoder.end()));
      }
      const disarmGrace = time.schedule(CHILD_TEARDOWN_GRACE_MS, () => {
        if (reported) return processLink.kill();
        killedAfterGrace = true;
        processLink.kill();
      });
      // The grace bounds the process; output a program it started still holds is the drain's.
      void processLink.exited.then(disarmGrace);
      // A child whose hello or run was refused runs nothing to cancel; its exit settles the run.
      const answer = await runAnswer;
      if ("run" in answer) {
        try {
          await processLink.link.request("Runtime.Cancel", { instance: caller ?? "kernel", run: answer.run, reason });
        } catch (error) {
          // A link that ended first is the child going away, which its exit settles.
          if (error !== processLink.link.endedWith) {
            log.error(
              `The child application ${source} refused to be cancelled: ${error instanceof Error ? error.message : String(error)}. ` +
                `Its process is killed if it has not ended ${CHILD_TEARDOWN_GRACE_MS / 1000} s after the cancel.`,
              {},
              { eventName: "telo.runtime.cancel_refused", error },
            );
          }
        }
      }
      await exitCode;
    })();
    return cancelled;
  };

  /** Asks the child one of the reconcile's messages; undefined when it ended before it answered. */
  const ask = async <T>(type: ReconcileMessage): Promise<T | undefined> => {
    const answer = await runAnswer;
    if ("refused" in answer) return undefined;
    try {
      return (await processLink.link.request(type, { instance: caller ?? "kernel", run: answer.run })) as T;
    } catch (error) {
      if (error === processLink.link.endedWith) return undefined;
      throw error;
    }
  };
  const port: ChildPort = {
    prepareReconcile: () => ask<ReconcilePreparation>(PREPARE_RECONCILE),
    applyReconcile: () => ask<ReconcileApplication>(APPLY_RECONCILE),
    discardReconcile: async () => void (await ask(DISCARD_RECONCILE)),
    moveWatchGeneration: (moved) => {
      // A run not written yet names the generation the kernel then serves.
      if (generation === undefined || generation === moved || processLink.link.endedWith) return;
      generation = moved;
      processLink.link.notify("Watch.GenerationChanged", { generation: moved });
    },
  };

  const run = {
    started: Promise.race([started, exitCode.then(() => undefined)]),
    ports,
    stdout: stdout.stream,
    stderr: stderr.stream,
    stdin: {
      write: async (text: string) => {
        if (inputEnded) {
          throw new Error(
            "Cannot write to a child application's input after it has been ended — " +
              "the child has already been told no more input is coming.",
          );
        }
        const stdin = await input;
        await new Promise<void>((resolve, reject) => {
          if (!stdin) return reject(new Error("the child application's input is closed"));
          stdin.write(inputEncoder.encode(text), (err) => (err ? reject(err) : resolve()));
        });
      },
      end: async () => {
        if (inputEnded) return;
        inputEnded = true;
        const stdin = await input;
        if (stdin) await new Promise<void>((resolve) => stdin.end(inputEncoder.end(), resolve));
      },
    },
    exitCode,
    failure: exitCode.then(() => failure),
    cancel,
  };
  return { run, port };
}
