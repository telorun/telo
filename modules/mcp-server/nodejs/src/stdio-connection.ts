import type { Readable, Writable } from "node:stream";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { SEVERITY, type ResourceContext } from "@telorun/sdk";

import { cancelledRequestOf, requestIdOf, responseOf } from "./operation.js";
import type { Ending, StdioOperations } from "./stdio-operations.js";

/** How long the requests in flight when stdin ends may still take to be answered. */
const DRAIN_MS = 1000;

/** What a write fails with once nobody reads the other end. */
const READER_GONE = new Set(["EPIPE", "ERR_STREAM_DESTROYED"]);

const CLIENT_LEFT: Ending = { reason: "client-disconnect", severity: SEVERITY.info };
const SERVER_STOPPED: Ending = { reason: "mcp transport closed", severity: SEVERITY.debug };

/**
 * The stdio server's one connection. The SDK reads stdin; every message passes the
 * server's units of work on its way in and out, one at a time and in order.
 *
 * It closes, once: when stdin has ended and every request read from it is answered or
 * {@link DRAIN_MS} later, as soon as stdout or stdin fails, and as soon as the server
 * stops. What is unanswered then is cancelled, a request still being opened included, and
 * `onclose` follows the last of those.
 */
export class StdioConnection implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: Transport["onmessage"];

  private readonly reader: StdioServerTransport;
  /** Messages read and not yet handed to the server. */
  private queued = 0;
  private inbox: Promise<void> = Promise.resolve();
  /** Requests handed to the server, neither cancelled nor answered on stdout. */
  private readonly serving = new Map<RequestId, object>();
  private unwritten = 0;
  private outputBroken = false;
  private readonly reported = new WeakSet<Error>();
  private clientLeft = false;
  private disarm?: () => void;
  private ending?: Ending;
  private closing?: Promise<void>;

  constructor(
    private readonly stdin: Readable,
    private readonly stdout: Writable,
    private readonly operations: StdioOperations,
    private readonly ctx: ResourceContext,
  ) {
    this.reader = new StdioServerTransport(stdin, stdout);
  }

  async start(): Promise<void> {
    let readError: Error | undefined;
    this.reader.onmessage = (message) => this.enqueue(message);
    this.reader.onerror = (error) => {
      readError = error;
      this.onerror?.(error);
    };
    // The reader closes itself on a message larger than it takes.
    this.reader.onclose = () => {
      if (!this.ending) this.inputFailed(readError ?? new Error("The reader of stdin closed"));
    };
    this.stdin.on("end", this.inputEnded).on("close", this.inputEnded).on("error", this.inputFailed);
    this.stdout.on("error", this.outputFailed);
    await this.reader.start();
    if (this.stdin.readableEnded || this.stdin.destroyed) this.inputEnded();
  }

  send(message: JSONRPCMessage): Promise<void> {
    // The answer of a request that was cancelled as the connection closed.
    if (this.ending) return Promise.resolve();
    const id = responseOf(message)?.id;
    const answered = id === undefined ? undefined : this.serving.get(id);
    // The SDK never aborts a cancelled request whose id is 0.
    if (id !== undefined && !answered) return Promise.resolve();
    this.operations.sent(message);
    this.unwritten += 1;
    return new Promise((resolve) => {
      this.stdout.write(serializeMessage(message), (error) => {
        this.unwritten -= 1;
        if (error) this.outputFailed(error);
        else if (id !== undefined && this.serving.get(id) === answered) this.serving.delete(id);
        this.closeOnceAnswered();
        this.unwatchOutput();
        resolve();
      });
    });
  }

  close(): Promise<void> {
    return (this.closing ??= this.shut());
  }

  private enqueue(message: JSONRPCMessage): void {
    this.queued += 1;
    this.inbox = this.inbox
      .then(() => this.deliver(message))
      .catch((error: unknown) => this.onerror?.(error as Error))
      .then(() => {
        this.queued -= 1;
        this.closeOnceAnswered();
      });
  }

  private async deliver(message: JSONRPCMessage): Promise<void> {
    const first = await this.operations.receive(message);
    if (first && !this.ending) {
      this.onmessage?.(first);
      // The server handles a notification a microtask later, and it names this request's id.
      await undefined;
    }
    if (this.ending) return;
    const cancelled = cancelledRequestOf(message);
    if (cancelled !== undefined) this.serving.delete(cancelled);
    const id = requestIdOf(message);
    if (id !== undefined) this.serving.set(id, {});
    this.onmessage?.(message);
  }

  private readonly inputEnded = (): void => {
    if (this.clientLeft || this.ending) return;
    this.clientLeft = true;
    this.disarm = this.ctx.clock.schedule(DRAIN_MS, () => void this.close());
    this.closeOnceAnswered();
  };

  private closeOnceAnswered(): void {
    if (this.clientLeft && !this.ending && this.queued === 0 && this.serving.size === 0) void this.close();
  }

  private readonly inputFailed = (error: Error): void => this.fail(error);

  private readonly outputFailed = (error: Error & { code?: string }): void => {
    this.outputBroken = true;
    this.fail(error, READER_GONE.has(error.code ?? ""));
  };

  private fail(error: Error, expected = false): void {
    // A failed write is reported by its callback and by the stream.
    if (!expected && !this.reported.has(error)) {
      this.reported.add(error);
      this.ctx.log.error("The connection to the MCP client failed", undefined, { error });
    }
    this.clientLeft = true;
    void this.close();
  }

  private async shut(): Promise<void> {
    this.ending = this.clientLeft ? CLIENT_LEFT : SERVER_STOPPED;
    this.disarm?.();
    this.operations.closed(this.ending);
    this.stdin.off("end", this.inputEnded).off("close", this.inputEnded).off("error", this.inputFailed);
    await this.reader.close();
    await this.inbox;
    this.unwatchOutput();
    this.onclose?.();
  }

  /** A stream emits a failed write's error after the write's callback, so a broken stdout
   *  stays watched. */
  private unwatchOutput(): void {
    if (this.ending && this.unwritten === 0 && !this.outputBroken) this.stdout.off("error", this.outputFailed);
  }
}
