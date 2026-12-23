import {
  RuntimeError,
  decodeFrame,
  decodeTypedFrame,
  encodeFrame,
  encodeTypedFrame,
  FrameRefusal,
  type Frame,
} from "@telorun/sdk";
import { isReconcileMessage, ReconcileExchange } from "./reconcile-exchange.js";

/**
 * The link between a kernel and a child process it started (`kernel/specs/runtime-seam.md`):
 * the controller protocol's framed carrier (§3) over one dedicated pipe, its envelope,
 * id parity and session, carrying the subset of the protocol's messages the link names.
 */

/** The controller protocol generation the link speaks — `sdk/controller-protocol/generation.json`'s. */
export const RUNTIME_LINK_GENERATION = 11;

export type LinkEnd = "parent" | "child";

interface LinkMessage {
  /** Who may send it. */
  readonly from: LinkEnd | "either";
  /** Whether a response frame answers it. */
  readonly answered: boolean;
  /** Carried only on a link whose `Runtime.Run` serves the parent's clock. */
  readonly servedClock?: true;
  /** Carried only on a link whose `Runtime.Run` named a watch generation. */
  readonly watched?: true;
}

/** Every message the link carries, who sends it, and whether it is answered. */
export const RUNTIME_LINK_MESSAGES: Readonly<Record<string, LinkMessage>> = {
  "Session.Hello": { from: "child", answered: true },
  "Runtime.Run": { from: "parent", answered: true },
  // A run child sends its own checks up; a checker never does (`RuntimeLink.serves`).
  "Runtime.Check": { from: "either", answered: true },
  "Runtime.Cancel": { from: "parent", answered: true },
  "Runtime.PrepareReconcile": { from: "parent", answered: true },
  "Runtime.ApplyReconcile": { from: "parent", answered: true },
  "Runtime.DiscardReconcile": { from: "parent", answered: true },
  "Runtime.PortsResolved": { from: "child", answered: false },
  "Runtime.Started": { from: "child", answered: false },
  "Runtime.Exited": { from: "child", answered: false },
  "Manifest.Read": { from: "child", answered: true },
  "Listener.Claim": { from: "child", answered: true },
  "Listener.Release": { from: "child", answered: true },
  "Listener.Accept": { from: "parent", answered: false },
  "Channel.Open": { from: "either", answered: false },
  "Channel.Data": { from: "either", answered: false },
  "Channel.Credit": { from: "either", answered: false },
  "Channel.Close": { from: "either", answered: false },
  "Clock.Moved": { from: "parent", answered: false, servedClock: true },
  "Clock.Fired": { from: "parent", answered: false, servedClock: true },
  "Clock.Schedule": { from: "child", answered: false, servedClock: true },
  "Clock.Disarm": { from: "child", answered: false, servedClock: true },
  "Watch.GenerationChanged": { from: "parent", answered: false, watched: true },
};

export interface LinkEnvelope {
  id: number;
  session: string | null;
  type: string;
  payload: Record<string, unknown>;
}

/** What a link reads and writes bytes through. */
export interface LinkTransport {
  send(frame: Uint8Array): void;
  /** Sends a request frame and blocks until the frame answering `id` arrives;
   *  `undefined` when the pipe closed first. Only a child's transport has it. */
  sendSync?(frame: Uint8Array, id: number): Uint8Array | undefined;
  /** Ends the pipe once what was sent is delivered. */
  close(): Promise<void>;
}

/** An error answer a peer sent: its `code`, `message` and `data`. */
export class LinkAnswerError extends RuntimeError {
  constructor(
    code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(code, message);
    this.name = "LinkAnswerError";
  }
}

/** Reads one frame's envelope (controller protocol §3.2), refusing anything else. */
export function readLinkEnvelope(meta: string): LinkEnvelope {
  let value: unknown;
  try {
    value = decodeTypedFrame(meta);
  } catch (err) {
    throw new FrameRefusal(`a frame's meta is not a typed frame: ${(err as Error).message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FrameRefusal("a frame's meta is not an envelope object");
  }
  const members = Object.keys(value).sort();
  if (members.join(",") !== "id,payload,session,type") {
    throw new FrameRefusal(`an envelope carries exactly id, session, type and payload, not ${members.join(", ")}`);
  }
  const { id, session, type, payload } = value as Record<string, unknown>;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 0) {
    throw new FrameRefusal("an envelope's id is an unsigned integer");
  }
  if (session !== null && typeof session !== "string") throw new FrameRefusal("an envelope's session is text or null");
  if (typeof type !== "string") throw new FrameRefusal("an envelope's type is the message's name");
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new FrameRefusal("an envelope's payload is an object");
  }
  return { id, session, type, payload: payload as Record<string, unknown> };
}

/** One frame of the link, as bytes. */
export function encodeLinkFrame(envelope: LinkEnvelope, data?: Uint8Array): Uint8Array {
  return encodeFrame(data ? "data" : "message", encodeTypedFrame(envelope), data);
}

export interface LinkHandlers {
  /** A request the peer sent; what it resolves with is the `ok` answer, what it throws the `error` one. */
  request(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** A notification the peer sent, with a data frame's bytes. */
  notify(type: string, payload: Record<string, unknown>, data: Uint8Array): void;
  /** The link ended: cleanly, with no `cause`; with the error that ended it; or because
   *  this end refused a frame (`refused`, the refusal its `cause`). Called once. */
  closed(cause: Error | undefined, refused: boolean): void;
}

const isMine = (end: LinkEnd, id: number) => (end === "child" ? id % 2 === 0 : id % 2 === 1);

/**
 * One end of the link. The child mints even ids and the parent odd ones, so a
 * frame's id says whether it answers this end's request. Every frame but
 * `Session.Hello` names the link's one session, which the parent names on its
 * first request. A frame the link refuses ends it (controller protocol §3.5).
 */
export class RuntimeLink {
  private nextId: number;
  private readonly pending = new Map<number, { type: string; resolve(ok: Record<string, unknown>): void; reject(err: Error): void }>();
  private ended: Error | undefined;
  private isClosed = false;
  /** What the parent's first `Runtime.Run` or `Runtime.Check` made the child: a run child or a checker. */
  private serves: "run" | "check" | undefined;
  /** Whether the `Runtime.Run` serves the parent's clock (`context.clock.mode` `served`). */
  private servesClock = false;
  /** Whether the `Runtime.Run` named a watch generation (`context.watchGeneration`). */
  private watched = false;
  private readonly reconcile = new ReconcileExchange();
  session: string | null = null;

  constructor(
    readonly end: LinkEnd,
    private readonly transport: LinkTransport,
    private readonly handlers: LinkHandlers,
  ) {
    this.nextId = end === "child" ? 0 : 1;
  }

  /** A frame the transport read, whole. */
  receive(bytes: Uint8Array): void {
    let frame: Frame;
    try {
      frame = decodeFrame(bytes);
    } catch (err) {
      this.refuse((err as Error).message);
      return;
    }
    this.receiveFrame(frame);
  }

  /** A frame a reader decoded. */
  receiveFrame(frame: Frame): void {
    if (this.isClosed) return;
    try {
      const envelope = readLinkEnvelope(frame.meta);
      this.dispatch(envelope, frame.class === "data" ? frame.data : undefined);
    } catch (err) {
      this.refuse((err as Error).message);
    }
  }

  /** The link refuses what the peer sent; terminal (controller protocol §3.5). */
  refuse(reason: string): void {
    this.fail(
      new RuntimeError(
        "ERR_CONTROLLER_PROTOCOL_VIOLATION",
        `The runtime link refused a frame from the ${this.end === "parent" ? "child" : "parent"}: ${reason}`,
      ),
    );
  }

  /** The connection ended; `cause` is the error that ended it, never a refusal. */
  closed(cause?: Error): void {
    this.terminate(cause, false);
  }

  /** What ended the link — the refusal, else its closing — which every request
   *  still waiting, and every one sent after, is rejected with; undefined while open. */
  get endedWith(): Error | undefined {
    return this.ended;
  }

  private dispatch(envelope: LinkEnvelope, data: Uint8Array | undefined): void {
    const message = RUNTIME_LINK_MESSAGES[envelope.type];
    if (!message) throw new FrameRefusal(`'${envelope.type}' is no message of the runtime link`);
    if (data !== undefined) {
      if (envelope.type !== "Channel.Data") throw new FrameRefusal("Channel.Data is the only data frame");
      if (envelope.payload.byteLength !== data.length) {
        throw new FrameRefusal(`a chunk declared ${String(envelope.payload.byteLength)} bytes and ${data.length} follow the meta`);
      }
    }
    this.checkSession(envelope);
    if (isMine(this.end, envelope.id)) {
      const waiting = this.pending.get(envelope.id);
      if (!waiting || waiting.type !== envelope.type) {
        throw new FrameRefusal(`frame ${envelope.id} (${envelope.type}) answers no outstanding request`);
      }
      this.pending.delete(envelope.id);
      const answer = envelope.payload;
      this.reconcile.answered(envelope.type, answer.ok);
      const keys = Object.keys(answer);
      if (keys.length === 1 && keys[0] === "ok") waiting.resolve(answer.ok as Record<string, unknown>);
      else if (keys.length === 1 && keys[0] === "error") waiting.reject(answerError(answer.error));
      else throw new FrameRefusal("a response's payload carries exactly one of ok or error");
      return;
    }
    if (message.from === this.end) throw new FrameRefusal(`the ${this.end} sends '${envelope.type}', it never receives one`);
    if (message.servedClock && !this.servesClock) {
      throw new FrameRefusal(`'${envelope.type}' crosses only a link whose Runtime.Run serves the parent's clock`);
    }
    if (message.watched && !this.watched) {
      throw new FrameRefusal(`'${envelope.type}' crosses only a link whose Runtime.Run named a watch generation`);
    }
    if (this.end === "child") this.markServes(envelope.type, envelope.payload);
    else if (envelope.type === "Runtime.Check" && this.serves !== "run") {
      throw new FrameRefusal("only a child running a manifest sends Runtime.Check; a checker never does");
    }
    // The link is the child's process of its own: a run on it states no isolation,
    // and a check on it is a process check.
    if (envelope.type === "Runtime.Run" && "isolation" in envelope.payload) {
      throw new FrameRefusal("a Runtime.Run on the runtime link states no isolation: the link is the child's own process");
    }
    if (envelope.type === "Runtime.Check" && envelope.payload.isolation !== "process") {
      throw new FrameRefusal("a Runtime.Check on the runtime link is a process check, stating isolation: process");
    }
    const reconcileRefusal = this.reconcileRefusal(envelope.type);
    if (reconcileRefusal) throw new FrameRefusal(reconcileRefusal);
    if (!message.answered) {
      this.handlers.notify(envelope.type, envelope.payload, data ?? new Uint8Array(0));
      return;
    }
    void this.handlers.request(envelope.type, envelope.payload).then(
      (ok) => this.answer(envelope, { ok }),
      (err) => this.answer(envelope, { error: errorAnswer(err) }),
    );
  }

  /** Why a reconcile message cannot cross now; one that can is taken as asked. */
  private reconcileRefusal(type: string): string | undefined {
    if (!isReconcileMessage(type)) return undefined;
    if (this.serves !== "run") return `'${type}' reconciles a child running a manifest, and this link's runs none`;
    return this.reconcile.ask(type);
  }

  private checkSession(envelope: LinkEnvelope): void {
    if (envelope.type === "Session.Hello") {
      if (envelope.session !== null) throw new FrameRefusal("Session.Hello names no session");
      return;
    }
    if (envelope.session === null) throw new FrameRefusal(`${envelope.type} names no session`);
    if (this.session === null && this.end === "child") {
      this.session = envelope.session;
      return;
    }
    if (envelope.session !== this.session) throw new FrameRefusal(`session '${envelope.session}' is not the link's`);
  }

  private answer(envelope: LinkEnvelope, payload: Record<string, unknown>): void {
    if (this.isClosed) return;
    this.reconcile.answered(envelope.type, payload.ok);
    this.write({ id: envelope.id, session: envelope.session, type: envelope.type, payload });
  }

  private write(envelope: LinkEnvelope, data?: Uint8Array): void {
    let frame: Uint8Array;
    try {
      frame = encodeLinkFrame(envelope, data);
    } catch (err) {
      // A payload outside the typed frame's domain is a defect of this end, not the peer's.
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `The runtime link cannot send ${envelope.type}: ${(err as Error).message}`);
    }
    this.transport.send(frame);
  }

  private envelopeOf(type: string, payload: Record<string, unknown>): LinkEnvelope {
    const id = this.nextId;
    this.nextId += 2;
    return { id, session: type === "Session.Hello" ? null : this.session, type, payload };
  }

  private refuseSend(type: string): void {
    if (this.ended) throw this.ended;
    const message = RUNTIME_LINK_MESSAGES[type];
    if (!message || (message.from !== "either" && message.from !== this.end)) {
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `The ${this.end} never sends '${type}' on the runtime link`);
    }
    if (type === "Runtime.Check" && this.end === "child" && this.serves !== "run") {
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", "Only a child running a manifest sends Runtime.Check; a checker never does.");
    }
    if (message.servedClock && !this.servesClock) {
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `'${type}' crosses only a link whose Runtime.Run serves the parent's clock.`);
    }
    if (message.watched && !this.watched) {
      throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `'${type}' crosses only a link whose Runtime.Run named a watch generation.`);
    }
    const reconcileRefusal = this.reconcileRefusal(type);
    if (reconcileRefusal) throw new RuntimeError("ERR_CONTROLLER_PROTOCOL_VIOLATION", `${reconcileRefusal}.`);
  }

  private markServes(type: string, payload: Record<string, unknown>): void {
    if (type === "Runtime.Run" && this.serves === undefined) {
      this.serves = "run";
      const context = payload.context as { clock?: { mode?: unknown }; watchGeneration?: unknown } | undefined;
      this.servesClock = context?.clock?.mode === "served";
      this.watched = context?.watchGeneration !== undefined;
    } else if (type === "Runtime.Check") this.serves ??= "check";
  }

  /** Sends a request and resolves with its `ok` answer. */
  request(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      this.refuseSend(type);
    } catch (err) {
      return Promise.reject(err);
    }
    if (this.end === "parent") this.markServes(type, payload);
    const envelope = this.envelopeOf(type, payload);
    return new Promise((resolve, reject) => {
      this.pending.set(envelope.id, { type, resolve, reject });
      try {
        this.write(envelope);
      } catch (err) {
        this.pending.delete(envelope.id);
        reject(err);
      }
    });
  }

  /** Sends a request and blocks until it is answered — a child's `Manifest.Read` of an answer a caller needs synchronously. */
  requestSync(type: string, payload: Record<string, unknown>): Record<string, unknown> {
    this.refuseSend(type);
    const sendSync = this.transport.sendSync;
    if (!sendSync) throw new Error("this end of the runtime link cannot block on an answer");
    const envelope = this.envelopeOf(type, payload);
    const answer = sendSync.call(this.transport, encodeLinkFrame(envelope), envelope.id);
    if (answer === undefined) {
      this.terminate(undefined, false);
      throw this.ended ?? closedError(this.end);
    }
    const frame = decodeFrame(answer);
    const response = readLinkEnvelope(frame.meta);
    if (response.id !== envelope.id || response.type !== type) throw new FrameRefusal(`frame ${response.id} does not answer ${type}`);
    const keys = Object.keys(response.payload);
    if (keys.length === 1 && keys[0] === "ok") return response.payload.ok as Record<string, unknown>;
    if (keys.length === 1 && keys[0] === "error") throw answerError(response.payload.error);
    throw new FrameRefusal("a response's payload carries exactly one of ok or error");
  }

  /** Sends a notification; `data` makes it a data frame. */
  notify(type: string, payload: Record<string, unknown>, data?: Uint8Array): void {
    this.refuseSend(type);
    this.write(this.envelopeOf(type, payload), data);
  }

  /** Ends the link from this side once what was sent is delivered. */
  async close(): Promise<void> {
    if (this.isClosed) return;
    await this.transport.close();
    this.terminate(undefined, false);
  }

  private fail(cause: Error): void {
    if (this.isClosed) return;
    this.terminate(cause, true);
    void this.transport.close();
  }

  private terminate(cause: Error | undefined, refused: boolean): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.ended = cause ?? closedError(this.end);
    for (const waiting of this.pending.values()) waiting.reject(this.ended);
    this.pending.clear();
    this.handlers.closed(cause, refused);
  }
}

function closedError(end: LinkEnd): RuntimeError {
  return end === "parent"
    ? new RuntimeError("ERR_CHILD_PROCESS_EXITED", "The child application's process closed its runtime link.")
    : new RuntimeError("ERR_CHILD_PROCESS_EXITED", "The application that started this one closed its runtime link.");
}

function answerError(error: unknown): LinkAnswerError {
  const { code, message, data } = (error ?? {}) as { code?: unknown; message?: unknown; data?: unknown };
  if (typeof code !== "string" || typeof message !== "string") {
    throw new FrameRefusal("an error answer carries a code and a message");
  }
  return new LinkAnswerError(code, message, data);
}

/** The error answer for what a request handler threw. */
function errorAnswer(err: unknown): Record<string, unknown> {
  if (err instanceof LinkAnswerError) {
    return { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) };
  }
  const code = (err as { code?: unknown } | null)?.code;
  return {
    code: typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_EXECUTION_FAILED",
    message: err instanceof Error ? err.message : String(err),
  };
}
