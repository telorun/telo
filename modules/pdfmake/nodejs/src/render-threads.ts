/**
 * The threads every PDF of one application is laid out in. pdfmake lays a document out in one piece
 * and cannot be interrupted, so it runs beside the application's thread, and ending its thread is what
 * cancels it. Threads start at the first PDF and end once idle.
 */
import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import type { CancellationToken, Clock, EffectOutcome, InvokeContext, ResourceContext } from "@telorun/sdk";
import { refusal, RENDERER_MARKER, sdk } from "./application-side.js";
import { ROBOTO_FILES, type EmbeddedFonts } from "./embedded-fonts.js";
import type { RenderedPdf } from "./render-pdf.js";
import { crossing } from "./thread-crossing.js";
import type { DrawJob, Fonts, Furnishing, PageReply, ThreadReply } from "./thread-messages.js";

export interface RenderBounds {
  /** How many PDFs are drawn at once. */
  readonly threads: number;
  readonly waiting: number;
  /** How long one PDF may take in its thread. */
  readonly timeMs: number;
  /** The heap of one thread; Bun may not hold a thread to it. */
  readonly memoryMb: number;
  readonly idleMs: number;
}

const BOUNDS: RenderBounds = {
  threads: Math.min(4, Math.max(1, availableParallelism() - 1)),
  waiting: 100,
  timeMs: 300_000,
  memoryMb: 1024,
  idleMs: 60_000,
};

export interface DrawOptions {
  readonly fonts: EmbeddedFonts;
  /** What a refusal names. */
  readonly owner: string;
  /** Plain `PdfMake.Node` values of one page's header, evaluated in the application's thread. */
  readonly header?: (page: number, pageCount: number) => unknown;
  readonly footer?: (page: number, pageCount: number) => unknown;
}

/** A turn at the threads. */
export interface PdfPlace {
  /** Runs the function `name`, exported by the bundle at `module`, in a thread. */
  run<Result = RenderedPdf>(target: { readonly module: string; readonly name: string }, input: unknown, options: DrawOptions): Promise<Result>;
  /** A pdfmake document definition, laid out in a thread. */
  render(definition: Readonly<Record<string, unknown>>, options: DrawOptions): Promise<RenderedPdf>;
}

export interface PdfRenderer {
  /** Waits for a turn, runs `work`, and gives the turn back however it ends. */
  reserve<Result>(invokeCtx: InvokeContext | undefined, work: (place: PdfPlace) => Promise<Result>): Promise<Result>;
}

/** The body of an effect: `ctx.effect("PDF renderer", () => openPdfRenderer(ctx))`; its inverse gives the renderer back. */
export async function openPdfRenderer(ctx: ResourceContext): Promise<EffectOutcome<PdfRenderer>> {
  let set = sets.get(ctx.kernelInstanceId);
  if (!set) sets.set(ctx.kernelInstanceId, (set = new RenderThreads(ctx.clock)));
  const renderer = set.open();
  return {
    result: renderer,
    inverse: async () => {
      await renderer.close();
      if (set.unused && sets.get(ctx.kernelInstanceId) === set) sets.delete(ctx.kernelInstanceId);
    },
  };
}

const sets = new Map<string, RenderThreads>();

/** One call's standing: ended by its cancellation, or by its resource ending. */
class Call {
  ended: unknown;
  private readonly listeners = new Set<() => void>();

  end(why: unknown): void {
    if (this.ended !== undefined) return;
    this.ended = why;
    for (const listener of this.listeners) listener();
  }

  onEnd(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  throwIfEnded(): void {
    if (this.ended !== undefined) throw this.ended;
  }
}

class Thread {
  /** The font files it has been sent. */
  readonly sent = new Set<string>();
  /** Disarms the timer that ends it for being idle. */
  wake?: () => void;
  private readonly worker: Worker;
  private readonly port: MessagePort;
  private readonly signal = new Int32Array(new SharedArrayBuffer(4));
  private job?: { page: (part: Furnishing, page: number, pageCount: number) => PageReply; resolve: (result: unknown) => void; reject: (error: unknown) => void };
  private failure?: Error;
  private ending?: Promise<unknown>;

  constructor(entry: URL, memoryMb: number, onGone: (thread: Thread) => void) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(entry, {
      workerData: { [RENDERER_MARKER]: true, entry: entry.href, port: port2, signal: this.signal.buffer },
      transferList: [port2],
      resourceLimits: { maxOldGenerationSizeMb: memoryMb },
    });
    this.worker.on("message", (reply: ThreadReply) => this.receive(reply));
    this.worker.on("error", (error) => (this.failure = error));
    this.worker.on("exit", (code) => {
      this.failure ??= new Error(`the thread exited with code ${code}`);
      this.ending ??= Promise.resolve();
      this.job?.reject(this.failure);
      this.job = undefined;
      onGone(this);
    });
  }

  get gone(): boolean {
    return this.ending !== undefined || this.failure !== undefined;
  }

  draw(job: DrawJob, page: (part: Furnishing, page: number, pageCount: number) => PageReply): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    this.worker.ref();
    return new Promise((resolve, reject) => {
      this.job = { page, resolve, reject };
      this.worker.postMessage(job);
    });
  }

  rest(): void {
    this.worker.unref();
  }

  end(): Promise<unknown> {
    return (this.ending ??= this.worker.terminate());
  }

  private receive(reply: ThreadReply): void {
    const job = this.job;
    if (!job) return;
    if (reply.type === "page") {
      this.port.postMessage(job.page(reply.part, reply.page, reply.pageCount));
      Atomics.store(this.signal, 0, 1);
      Atomics.notify(this.signal, 0);
      return;
    }
    this.job = undefined;
    if (reply.type === "done") job.resolve(reply.result);
    else job.reject(Object.assign(new Error(reply.message), { refused: reply.code ?? "ERR_RENDER_FAILED" }));
  }
}

/** One application's threads. */
export class RenderThreads {
  private readonly bounds: RenderBounds;
  private readonly threads = new Set<Thread>();
  private readonly idle: Thread[] = [];
  private readonly queue: (() => void)[] = [];
  private readonly renderers = new Set<Map<Call, unknown>>();
  private readonly sentAs = new WeakMap<EmbeddedFonts, { fonts: Fonts; files: Readonly<Record<string, string>> }>();
  private turns = 0;

  constructor(
    private readonly clock: Clock,
    bounds: Partial<RenderBounds> = {},
  ) {
    this.bounds = { ...BOUNDS, ...bounds };
  }

  get unused(): boolean {
    return this.renderers.size === 0;
  }

  /** The threads that have not ended. */
  get live(): number {
    return this.threads.size;
  }

  open(): PdfRenderer & { close(): Promise<void> } {
    /** The calls in hand, each with the drawing it has in a thread. */
    const calls = new Map<Call, unknown>();
    this.renderers.add(calls);
    let closed = false;
    const ended = () => new sdk.InvokeError("ERR_INVOKE_CANCELLED", "The resource drawing the PDF ended.");
    return {
      reserve: async <Result>(invokeCtx: InvokeContext | undefined, work: (place: PdfPlace) => Promise<Result>): Promise<Result> => {
        if (closed) throw ended();
        const token = invokeCtx?.cancellation ?? sdk.NEVER_CANCELLED;
        token.throwIfCancelled();
        const call = new Call();
        const unsubscribe = token.onCancelled(() => call.end(cancellationOf(token)));
        calls.set(call, undefined);
        try {
          return await this.turn(call, calls, work);
        } finally {
          calls.delete(call);
          unsubscribe();
        }
      },
      close: async () => {
        closed = true;
        this.renderers.delete(calls);
        const drawing = [...calls.values()];
        for (const call of calls.keys()) call.end(ended());
        await Promise.allSettled(drawing);
        if (!this.unused) return;
        // A renderer may open while these end, and is given none of them.
        for (const thread of this.idle.splice(0)) thread.wake?.();
        await Promise.all([...this.threads].map((thread) => thread.end()));
      },
    };
  }

  private async turn<Result>(call: Call, calls: Map<Call, unknown>, work: (place: PdfPlace) => Promise<Result>): Promise<Result> {
    await this.admitted(call);
    let thread: Thread | undefined;
    let last: Promise<unknown> = Promise.resolve();
    let over = false;
    const run = <Drawn>(target: { module?: string; name?: string }, input: unknown, options: DrawOptions): Promise<Drawn> => {
      const drawing = last.then(async () => {
        if (over) throw new Error("A turn that ended draws nothing.");
        call.throwIfEnded();
        if (!thread || thread.gone) thread = this.take();
        return (await this.draw(thread, call, target, input, options)) as Drawn;
      });
      last = drawing.catch(() => undefined);
      calls.set(call, last);
      return drawing;
    };
    try {
      return await work({
        run: (target, input, options) => run(target, input, options),
        render: (definition, options) => run<RenderedPdf>({}, definition, options),
      });
    } finally {
      over = true;
      await last;
      if (thread) this.give(thread);
      const next = this.queue.shift();
      if (next) next();
      else this.turns--;
    }
  }

  private admitted(call: Call): Promise<void> {
    call.throwIfEnded();
    if (this.turns < this.bounds.threads) {
      this.turns++;
      return Promise.resolve();
    }
    const { waiting } = this.bounds;
    if (this.queue.length >= waiting) {
      const error = new sdk.InvokeError("ERR_RENDER_OVERLOADED", `${waiting} calls already wait to draw a PDF; try again later.`, { maximum: waiting });
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const enter = () => {
        unsubscribe();
        resolve();
      };
      const unsubscribe = call.onEnd(() => {
        this.queue.splice(this.queue.indexOf(enter), 1);
        unsubscribe();
        reject(call.ended);
      });
      this.queue.push(enter);
    });
  }

  private take(): Thread {
    const rested = this.idle.pop();
    if (rested) {
      rested.wake?.();
      return rested;
    }
    const thread = new Thread(new URL(import.meta.url), this.bounds.memoryMb, (gone) => {
      this.threads.delete(gone);
      const at = this.idle.indexOf(gone);
      if (at >= 0) this.idle.splice(at, 1);
      gone.wake?.();
    });
    this.threads.add(thread);
    return thread;
  }

  private give(thread: Thread): void {
    if (thread.gone) return;
    if (this.unused) {
      void thread.end();
      return;
    }
    thread.rest();
    thread.wake = this.clock.schedule(
      this.bounds.idleMs,
      () => {
        this.idle.splice(this.idle.indexOf(thread), 1);
        void thread.end();
      },
      { background: true },
    );
    this.idle.push(thread);
  }

  private async draw(thread: Thread, call: Call, target: { module?: string; name?: string }, input: unknown, options: DrawOptions): Promise<unknown> {
    const { owner, header, footer } = options;
    const { fonts, files } = this.fontsOf(options.fonts);
    const job: DrawJob = {
      ...target,
      input: crossing(input, target.module === undefined ? "" : "input", owner),
      owner,
      fonts,
      files: Object.fromEntries(Object.entries(files).filter(([file]) => !thread.sent.has(file))),
      header: header !== undefined,
      footer: footer !== undefined,
    };
    let stopped: unknown;
    const stop = (why: unknown) => {
      stopped ??= why;
      void thread.end();
    };
    const overdue = () =>
      stop(
        new sdk.InvokeError("ERR_RENDER_LIMIT_EXCEEDED", `${owner}: the PDF took longer than ${this.bounds.timeMs / 1000} s to draw.`, {
          limit: "time",
          maximum: this.bounds.timeMs / 1000,
        }),
      );
    const unsubscribe = call.onEnd(() => stop(call.ended));
    const disarm = this.clock.schedule(this.bounds.timeMs, overdue);
    let failed: { readonly error: unknown } | undefined;
    const page = (part: Furnishing, number: number, pageCount: number): PageReply => {
      try {
        return { nodes: crossing(options[part]!(number, pageCount), part, owner) };
      } catch (error) {
        failed ??= { error };
        return { failed: true };
      }
    };
    try {
      const result = await thread.draw(job, page);
      for (const file of Object.keys(job.files)) thread.sent.add(file);
      if (stopped === undefined) return result;
    } catch (error) {
      if (stopped === undefined) throw failed ? failed.error : this.failureOf(error, owner);
    } finally {
      disarm();
      unsubscribe();
    }
    await thread.end();
    throw stopped;
  }

  /** A refusal of the thread's, or what ended it. */
  private failureOf(error: unknown, owner: string): unknown {
    const { refused, code, message } = error as { refused?: string; code?: string; message: string };
    if (refused !== undefined) return refusal(refused, message);
    if (code === "ERR_WORKER_OUT_OF_MEMORY") {
      const { memoryMb } = this.bounds;
      return new sdk.InvokeError("ERR_RENDER_LIMIT_EXCEEDED", `${owner}: the PDF needed more than ${memoryMb} MiB to draw.`, { limit: "memory", maximum: memoryMb });
    }
    return refusal("ERR_RENDER_FAILED", `${owner}: the thread drawing the PDF failed: ${message}`, error);
  }

  /** The fonts under names that follow their bytes, so a thread keeps each file once and never a stale one. */
  private fontsOf(embedded: EmbeddedFonts): { fonts: Fonts; files: Readonly<Record<string, string>> } {
    let known = this.sentAs.get(embedded);
    if (known) return known;
    const files: Record<string, string> = {};
    const named = (file: string) => {
      if (file in ROBOTO_FILES) return file;
      const bytes = embedded.vfs[file]!;
      const name = `${createHash("sha256").update(bytes).digest("hex")}.ttf`;
      files[name] = bytes;
      return name;
    };
    const fonts = Object.fromEntries(
      Object.entries(embedded.fonts).map(([family, faces]) => [family, Object.fromEntries(Object.entries(faces).map(([face, file]) => [face, named(file)]))]),
    );
    this.sentAs.set(embedded, (known = { fonts, files }));
    return known;
  }
}

/** The error a cancellation itself carries. */
function cancellationOf(token: CancellationToken): unknown {
  try {
    token.throwIfCancelled();
  } catch (error) {
    return error;
  }
  return new sdk.InvokeError("ERR_INVOKE_CANCELLED", token.reason ?? "Invoke cancelled");
}
