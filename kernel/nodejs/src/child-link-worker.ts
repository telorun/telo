import { MAX_FRAME_LENGTH } from "@telorun/sdk";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import type { LinkTransport } from "./runtime-link.js";

/**
 * The thread a child process keeps its runtime link on (`kernel/specs/runtime-seam.md`).
 *
 * It opens the link — one `node:net` connection to the parent's address, the
 * token written first — so a request the child must answer synchronously
 * (`Manifest.Read`'s `supports`, `resolveRelative`, `locate`) is answered while
 * the child's own thread waits on it; it splits the stream into frames and hands
 * them over. It is also the watchdog: once the link ends, whatever ended it, it
 * kills the process after the grace, whether or not the child's own thread ever
 * runs again (a child stuck in a synchronous loop never would). Evaluated from
 * text, so a packaged host has no file to load.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const net = require("node:net");
const { path, token, flag, syncPort, graceMs, maxFrame } = workerData;
const signal = new Int32Array(flag);
let pending = null;
let buffer = Buffer.alloc(0);
let opened = false;
let closed = false;
let doomed = false;
function doom() {
  if (doomed) return;
  doomed = true;
  // Real time: the watchdog must not depend on anything the child's own thread runs (runtime-seam §8).
  setTimeout(() => process.kill(process.pid, "SIGKILL"), graceMs);
}
function settleSync(frame) {
  pending = null;
  syncPort.postMessage(frame);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
}
function answers(frame, id) {
  if (frame[4] !== 1) return false;
  const metaLength = frame.readUInt32BE(5);
  try {
    return JSON.parse(frame.toString("utf8", 9, 9 + metaLength)).id === id;
  } catch {
    return false;
  }
}
function reason(error) {
  return error.code ? (error.syscall ? error.syscall + " " : "") + error.code : error.message;
}
function onEnded(error) {
  if (closed) return;
  closed = true;
  doom();
  if (pending !== null) settleSync(null);
  if (!opened && error) parentPort.postMessage({ t: "unreachable", reason: reason(error) });
  else parentPort.postMessage({ t: "closed", ...(error ? { reason: reason(error) } : {}) });
}
function onData(chunk) {
  buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
  let at = 0;
  while (buffer.length - at >= 4) {
    const declared = buffer.readUInt32BE(at);
    if (declared > maxFrame || declared < 5) {
      parentPort.postMessage({ t: "refused", reason: "a frame of length " + declared + " is outside 5.." + maxFrame });
      socket.destroy();
      return;
    }
    if (buffer.length - at < 4 + declared) break;
    const copy = Uint8Array.prototype.slice.call(buffer, at, at + 4 + declared);
    const frame = Buffer.from(copy.buffer, copy.byteOffset, copy.byteLength);
    at += 4 + declared;
    if (pending !== null && answers(frame, pending)) settleSync(frame);
    else parentPort.postMessage({ t: "frame", frame }, [frame.buffer]);
  }
  buffer = buffer.subarray(at);
}
const socket = net.connect({ path });
// Queued before the connection opens, so the token precedes every frame.
socket.write(Buffer.from(token));
socket.on("connect", () => (opened = true));
socket.on("data", onData);
socket.on("end", () => onEnded());
socket.on("close", () => onEnded());
socket.on("error", onEnded);
parentPort.on("message", (message) => {
  if (message.t === "write") {
    if (!closed) socket.write(message.frame);
  } else if (message.t === "sync") {
    if (closed) settleSync(null);
    else {
      pending = message.id;
      socket.write(message.frame);
    }
  } else if (message.t === "end") {
    if (closed) parentPort.postMessage({ t: "ended" });
    else socket.end(() => parentPort.postMessage({ t: "ended" }));
  }
});
`;

type WorkerMessage =
  | { t: "frame"; frame: Uint8Array }
  | { t: "closed"; reason?: string }
  | { t: "unreachable"; reason: string }
  | { t: "ended" }
  | { t: "refused"; reason: string };

/** The child's end of the runtime link, through the link thread. */
export class ChildLinkTransport implements LinkTransport {
  private readonly worker: Worker;
  private readonly flag = new SharedArrayBuffer(4);
  private readonly replies = new MessageChannel();
  private ended: Promise<void> | undefined;
  private resolveEnded: (() => void) | undefined;

  /**
   * `address` is `TELO_CHILD_LINK_ADDRESS` as written, `path` the `node:net` path it
   * names. `closed` is the link's end: with a cause when an error ended it — the
   * connection never opened, failed, or the link thread failed — never as a clean close.
   */
  constructor(
    address: string,
    path: string,
    token: Uint8Array,
    graceMs: number,
    handlers: { frame(bytes: Uint8Array): void; closed(cause?: Error): void; refused(reason: string): void },
  ) {
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        path,
        token,
        flag: this.flag,
        syncPort: this.replies.port2,
        graceMs,
        maxFrame: MAX_FRAME_LENGTH,
      },
      transferList: [this.replies.port2],
    });
    // The host's own exit ends the process; the link thread never holds it open.
    this.worker.unref();
    this.worker.on("message", (message: WorkerMessage) => {
      if (message.t === "frame") handlers.frame(new Uint8Array(message.frame.buffer, message.frame.byteOffset, message.frame.byteLength));
      else if (message.t === "closed") {
        handlers.closed(message.reason === undefined ? undefined : new Error(`The runtime link to the parent failed: ${message.reason}.`));
      } else if (message.t === "unreachable") {
        handlers.closed(new Error(`The runtime link at ${address} could not be opened: ${message.reason}.`));
      } else if (message.t === "refused") handlers.refused(message.reason);
      else this.resolveEnded?.();
    });
    this.worker.on("error", (error) => handlers.closed(new Error(`The runtime link's thread failed: ${error.message}`)));
  }

  send(frame: Uint8Array): void {
    this.worker.postMessage({ t: "write", frame }, [frame.buffer as ArrayBuffer]);
  }

  sendSync(frame: Uint8Array, id: number): Uint8Array | undefined {
    const signal = new Int32Array(this.flag);
    Atomics.store(signal, 0, 0);
    this.worker.postMessage({ t: "sync", frame, id }, [frame.buffer as ArrayBuffer]);
    // The mark is the answer, never the wake: the one for the answer before may arrive only now.
    while (Atomics.load(signal, 0) === 0) Atomics.wait(signal, 0, 0);
    const reply = receiveMessageOnPort(this.replies.port1);
    const frameBytes = reply?.message as Uint8Array | null | undefined;
    return frameBytes ? new Uint8Array(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength) : undefined;
  }

  close(): Promise<void> {
    this.ended ??= new Promise<void>((resolve) => {
      this.resolveEnded = resolve;
      this.worker.postMessage({ t: "end" });
    });
    return this.ended;
  }
}
