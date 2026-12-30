import type { ManifestSource } from "@telorun/analyzer";
import {
  RuntimeError,
  type ListenerSupplier,
  type RuntimeCheckResult,
  type RuntimeFailure,
  type RuntimeRunInputs,
  type TraceCarrier,
} from "@telorun/sdk";
import { randomUUID } from "node:crypto";
import { ChildLinkTransport } from "./child-link-worker.js";
import { CHILD_TEARDOWN_GRACE_MS, hostRuntime, type ChildCommand } from "./child-process-run.js";
import type { HeldSocket } from "./held-listeners.js";
import { Kernel } from "./kernel.js";
import { linkedManifestSources } from "./manifest-read.js";
import { checkManifest } from "./runtime-check.js";
import { outliveStreamReaders } from "./stream-readers.js";
import { LinkChannels } from "./runtime-link-channels.js";
import { ServedClock, type ChildClock } from "./runtime-link-clock.js";
import { RemoteListeners } from "./runtime-listener-relay.js";
import { RUNTIME_LINK_GENERATION, RuntimeLink } from "./runtime-link.js";
import { APPLY_RECONCILE, DISCARD_RECONCILE, PREPARE_RECONCILE, type ReconcileMessage } from "./reconcile-exchange.js";
import { CHILD_LINK_ADDRESS_ENV, CHILD_LINK_TOKEN_ENV, linkAddressPath, linkTokenBytes } from "./runtime-link-address.js";
import { ReconciledChild } from "./reconciled-child.js";
import { childKernelInputs, serveChildRun, unbuiltChildRun } from "./child-runtime.js";
import { TELO_RUNTIME_VERSION } from "./telo-runtime-version.js";

/** Whether this process was started by a kernel as a child (`TELO_CHILD_LINK_ADDRESS` is set). */
export function isChildProcess(env: Record<string, string | undefined> = process.env): boolean {
  return env[CHILD_LINK_ADDRESS_ENV] !== undefined;
}

/** What `Runtime.Run`'s `context` carries (`kernel/specs/runtime-seam.md`). */
interface RunContext {
  clock: ChildClock;
  watchGeneration?: string;
  cache: { root?: string; write: boolean };
  suppliedBy?: string;
  child?: { kind: string; name: string; parent?: string; source?: string };
  listeners: HeldSocket[];
}

/** Waits until what was written to `stream` has been handed to the OS. */
function flushed(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve) => stream.write("", () => resolve()));
}

/**
 * The child's side of the runtime link: serves one `Runtime.Run`, or any number
 * of `Runtime.Check`s, then ends with the exit code the host's process exits with.
 */
class ChildService {
  readonly link: RuntimeLink;
  readonly channels: LinkChannels;
  private mode: "run" | "check" | undefined;
  private sources: Promise<ManifestSource[]> | undefined;
  private groups: RemoteListeners[] = [];
  kernel: Kernel | undefined;
  private reconciled: ReconciledChild | undefined;
  /** The watch generation the parent moved the tree to since it wrote the run. */
  private generation: string | undefined;
  /** The parent's clock, when its `Runtime.Run` serves it. */
  private clock: ServedClock | undefined;
  private cancelReason: string | undefined;
  private runFinished: Promise<void> | undefined;
  private linkOpen = true;
  private resolveDone!: (code: number) => void;
  readonly done = new Promise<number>((resolve) => (this.resolveDone = resolve));

  constructor(
    private readonly childCommand: ChildCommand,
    link: { address: string; path: string; token: Uint8Array },
  ) {
    const transport = new ChildLinkTransport(link.address, link.path, link.token, CHILD_TEARDOWN_GRACE_MS, {
      frame: (bytes) => this.link.receive(bytes),
      closed: (cause) => this.link.closed(cause),
      refused: (reason) => this.link.refuse(reason),
    });
    this.link = new RuntimeLink("child", transport, {
      request: (type, payload) => this.request(type, payload),
      notify: (type, payload, data) => this.notify(type, payload, data),
      closed: (cause) => this.linkClosed(cause),
    });
    this.channels = new LinkChannels(this.link, "c");
  }

  async start(): Promise<void> {
    try {
      await this.link.request("Session.Hello", {
        generation: RUNTIME_LINK_GENERATION,
        kernel: { telo: TELO_RUNTIME_VERSION, runtime: hostRuntime() },
      });
    } catch (err) {
      // A link that ended before the answer ends the child through `linkClosed`,
      // which reports a refusal; any other failure is this child's to report.
      if (this.linkOpen) throw err;
    }
  }

  private manifestSources(): Promise<ManifestSource[]> {
    this.sources ??= linkedManifestSources(this.link);
    return this.sources;
  }

  private async request(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (type) {
      case "Runtime.Run": {
        if (this.mode !== undefined) throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", "a child process runs one manifest");
        this.mode = "run";
        // Before anything else of the run: the parent pushes its moves from this frame on.
        const clock = (payload.context as RunContext).clock;
        if (clock.mode === "served") this.clock = new ServedClock(this.link, clock);
        const run = randomUUID();
        this.runFinished = this.run(run, payload);
        return { run, session: this.link.session, stdin: "stdin", stdout: "stdout", stderr: "stderr" };
      }
      case "Runtime.Check": {
        if (this.mode === "run") throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", "a child process running a manifest checks none");
        this.mode = "check";
        const result = await checkManifest(await this.manifestSources(), String(payload.source), {
          ...(typeof payload.desugarImports === "boolean" ? { desugarImports: payload.desugarImports } : {}),
        });
        return result as unknown as Record<string, unknown>;
      }
      case "Runtime.Cancel": {
        this.cancel(typeof payload.reason === "string" ? payload.reason : "cancelled");
        await this.runFinished;
        return {};
      }
      case PREPARE_RECONCILE:
      case APPLY_RECONCILE:
      case DISCARD_RECONCILE:
        return this.reconcile(type);
    }
    throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `the parent sent '${type}', which a child never answers`);
  }

  /** The link carries these only to a child running a manifest, and in order. */
  private async reconcile(type: ReconcileMessage): Promise<Record<string, unknown>> {
    // A child whose kernel could not be built is ending, and answers nothing.
    if (!this.reconciled) return new Promise(() => undefined);
    if (type === PREPARE_RECONCILE) return plain(await this.reconciled.prepare());
    if (type === APPLY_RECONCILE) return plain(await this.reconciled.apply());
    await this.reconciled.discard();
    return {};
  }

  private notify(type: string, payload: Record<string, unknown>, data: Uint8Array): void {
    if (type.startsWith("Channel.")) {
      this.channels.receive(type, payload, data);
      return;
    }
    // The link carries Clock.* only when the run serves the clock, which made `clock`.
    if (type === "Clock.Moved") return this.clock!.moved(payload);
    if (type === "Clock.Fired") return this.clock!.fired(payload);
    if (type === "Watch.GenerationChanged") {
      this.generation = String(payload.generation);
      this.kernel?.adoptWatchGeneration(this.generation);
      return;
    }
    if (type === "Listener.Accept" && this.groups.some((group) => group.accept(payload))) return;
    this.link.refuse(`'${type}' names nothing this child holds`);
  }

  private cancel(reason: string): void {
    this.cancelReason ??= reason;
    this.kernel?.cancel(reason);
    this.kernel?.forceIdle();
  }

  private linkClosed(cause: Error | undefined): void {
    this.linkOpen = false;
    this.channels.closeAll(cause ?? new Error("the runtime link closed"));
    if (cause) process.stderr.write(`${cause.message}\n`);
    if (this.mode === "run") {
      // The parent is gone: the child tears down, and the link thread's watchdog
      // ends it should that not finish.
      this.cancel("the application that started this one has ended");
      void this.runFinished?.then(() => this.resolveDone(1));
      return;
    }
    // A parent closing the link of a checker, or of a child it never asked to run, is its normal end.
    if (cause) void flushed(process.stderr).then(() => this.resolveDone(1));
    else this.resolveDone(0);
  }

  /** The child manifest, run to its end on a kernel of this process. */
  private async run(run: string, payload: Record<string, unknown>): Promise<void> {
    const context = payload.context as RunContext;
    const inputs = payload.inputs as RuntimeRunInputs | undefined;
    let exitCode = 1;
    let failure: RuntimeFailure | undefined;
    try {
      const sources = await this.manifestSources();
      this.groups = groupedBySupplier(context.listeners).map(
        ([supplier, sockets]) => new RemoteListeners(this.link, this.channels, supplier, sockets),
      );
      const watchGeneration = this.generation ?? context.watchGeneration;
      const kernel = new Kernel({
        env: payload.env as Record<string, string | undefined>,
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
        // Highest priority last: the kernel registers each over the ones before it.
        sources: [...sources].reverse(),
        inputs: childKernelInputs(inputs, {
          ...(context.suppliedBy !== undefined ? { suppliedBy: context.suppliedBy } : {}),
          ...(context.child ? { child: context.child } : {}),
        }),
        inheritedListeners: this.groups,
        ...(context.clock.mode === "host" ? { clockOffsetMs: context.clock.offsetMs } : { clock: this.clock }),
        ...(watchGeneration !== undefined ? { watchGeneration } : {}),
        ...(payload.traceParent ? { traceParent: payload.traceParent as TraceCarrier } : {}),
        childCommand: this.childCommand,
        // Only the root keeps checker processes: this kernel's checks go up the link.
        parentChecker: {
          check: async (source, options, instance) =>
            (await this.link.request("Runtime.Check", {
              instance,
              source,
              isolation: "process",
              ...(options?.desugarImports !== undefined ? { desugarImports: options.desugarImports } : {}),
            })) as unknown as RuntimeCheckResult,
        },
      });
      this.kernel = kernel;
      this.reconciled = new ReconciledChild(kernel);
      kernel.on("Kernel.Started", () => {
        if (this.linkOpen) this.link.notify("Runtime.Started", { session: this.link.session, run });
      });
      if (this.cancelReason !== undefined) this.cancel(this.cancelReason);
      ({ exitCode, failure } = await serveChildRun(
        kernel,
        String(payload.source),
        context.cache,
        (ports) => {
          if (this.linkOpen) this.link.notify("Runtime.PortsResolved", { session: this.link.session, run, ports: plain(ports) });
        },
        process.stderr,
      ));
    } catch (err) {
      ({ exitCode, failure } = unbuiltChildRun(err, process.stderr));
    }
    await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
    if (this.linkOpen) {
      this.link.notify("Runtime.Exited", {
        session: this.link.session,
        run,
        exitCode,
        ...(failure ? { failure: plain(failure) } : {}),
      });
      await this.link.close();
    }
    this.resolveDone(exitCode);
  }
}

/** The held sockets of a parent's claim chain, one group per run of one supplier, in order. */
function groupedBySupplier(sockets: readonly HeldSocket[]): Array<[ListenerSupplier, HeldSocket[]]> {
  const groups: Array<[ListenerSupplier, HeldSocket[]]> = [];
  for (const socket of sockets) {
    const last = groups[groups.length - 1];
    if (last && last[0] === socket.suppliedBy) last[1].push(socket);
    else groups.push([socket.suppliedBy, [socket]]);
  }
  return groups;
}

/** A value as plain payload data: no undefined member anywhere. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * The child mode of a host's program (`kernel/specs/runtime-seam.md`). A host
 * calls it — after its own process-wide setup — when {@link isChildProcess} is
 * true, and passes what it resolves with to `process.exit`. It serves the
 * runtime link until the child is done: one child manifest (`ctx.runtime.run`)
 * or a checker's checks (`ctx.runtime.check`). `childCommand` is the host's own,
 * handed to the child kernel so its children run too.
 *
 * The process ignores SIGINT, SIGTERM and SIGHUP — the parent decides when it
 * stops — and ends when its link does: the link's end starts a graceful
 * teardown, and the link thread's watchdog kills it 30 s later. A link address or
 * token it cannot use, or a link it cannot open, is written to stderr and ends it with 1.
 */
export async function runChildProcess(options: { childCommand: ChildCommand }): Promise<number> {
  let service: ChildService | undefined;
  outliveStreamReaders({
    kernel: () => service?.kernel,
    writeLine: (text) => void process.stderr.write(`${text}\n`),
  });
  const address = process.env[CHILD_LINK_ADDRESS_ENV];
  const token = process.env[CHILD_LINK_TOKEN_ENV];
  // Never handed on: a program a controller spawns is no child of this kernel.
  delete process.env[CHILD_LINK_ADDRESS_ENV];
  delete process.env[CHILD_LINK_TOKEN_ENV];
  let link: { address: string; path: string; token: Uint8Array };
  try {
    link = { address: address!, path: linkAddressPath(address), token: linkTokenBytes(token) };
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    await flushed(process.stderr);
    return 1;
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => undefined);
  service = new ChildService(options.childCommand, link);
  await service.start();
  return service.done;
}
