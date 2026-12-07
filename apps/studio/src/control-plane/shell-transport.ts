import { Channel, invoke } from "@tauri-apps/api/core";

import { controlPlaneAddress } from "./address";
import {
  SOCKET_OPEN,
  TransportError,
  type ControlPlaneTransport,
  type PinnedTransports,
  type TransportSocket,
} from "./control-plane-transport";

/**
 * The desktop shell's byte transport for a control plane pinned to a private
 * CA (`src-tauri/src/control_plane_transport*.rs`). The page builds and signs
 * every request as it would for `fetch`; the shell sends it through a client
 * whose only root is the pinned certificate, with the page's own origin, no
 * credential of its own and no cookie. Bodies cross in chunks the shell holds
 * under a byte budget, and answers and frames under a credit window the page
 * acknowledges as it reads them, so neither side holds an endless stream.
 */

/** The bytes one `control_plane_send` carries; the shell holds four at once. */
export const SEND_CHUNK = 256 * 1024;
/** Read bytes acknowledged at once: a quarter of the shell's 1 MiB window, so
 *  the shell never waits on bytes the page has already read. */
export const ACKNOWLEDGE_BYTES = 256 * 1024;

const BODILESS = new Set([204, 205, 304]);
const CONNECTING = 0;
const CLOSING = 2;
const CLOSED = 3;
const ABNORMAL_CLOSE = 1006;

interface ResponseHead {
  status: number;
  statusText: string;
  headers: [string, string][];
  url: string;
  redirected: boolean;
}

interface SocketClosed {
  code: number;
  reason: string;
  clean: boolean;
  messages: number;
}

/** A shell refusal: an abort as fetch reports one, anything else as the
 *  `TypeError` fetch rejects with, carrying the shell's reason. */
function transportError(err: unknown): Error {
  if (typeof err === "object" && err !== null) {
    const { code, message } = err as { code?: unknown; message?: unknown };
    if (typeof code === "string" && typeof message === "string") {
      return code === "aborted" ? new DOMException(message, "AbortError") : new TransportError(code, message);
    }
  }
  return err instanceof Error ? err : new TransportError("transport_failed", String(err));
}

async function call<T>(command: string, args?: Parameters<typeof invoke>[1], options?: Parameters<typeof invoke>[2]): Promise<T> {
  try {
    return await invoke<T>(command, args, options);
  } catch (err) {
    throw transportError(err);
  }
}

function send(id: string, frame: "body" | "end" | "binary" | "text", bytes: Uint8Array): Promise<boolean> {
  return call<boolean>("control_plane_send", bytes, { headers: { "Telo-Exchange": id, "Telo-Frame": frame } });
}

function closeExchange(id: string): void {
  call("control_plane_exchange_close", { id }).catch((err: unknown) => {
    console.error("telo studio: a request to a pinned control plane could not be given up", err);
  });
}

/** The UTF-8 length of a string, as the shell counts a text frame. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** The read side of acknowledgements: bytes read are told to the shell once a
 *  quarter window has gathered. */
class Acknowledger {
  private unacknowledged = 0;

  constructor(
    private readonly id: string,
    private readonly failed: (err: Error) => void,
  ) {}

  read(bytes: number): void {
    this.unacknowledged += bytes;
    if (this.unacknowledged < ACKNOWLEDGE_BYTES) return;
    const acknowledged = this.unacknowledged;
    this.unacknowledged = 0;
    call("control_plane_acknowledge", { id: this.id, bytes: acknowledged }).catch((err: unknown) =>
      this.failed(err instanceof Error ? err : transportError(err)),
    );
  }
}

/** A response body fed by the shell's chunks, read only as fast as its reader
 *  pulls, each chunk acknowledged once it is handed to the reader. */
class ShellBody {
  readonly stream: ReadableStream<Uint8Array>;
  private readonly queue: Uint8Array[] = [];
  private wake: (() => void) | null = null;
  private received = 0;
  private expected: number | null = null;
  private failure: Error | null = null;
  private readonly acknowledger: Acknowledger;

  constructor(id: string) {
    this.acknowledger = new Acknowledger(id, (err) => this.fail(err));
    this.stream = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => this.pull(controller),
        cancel: () => closeExchange(id),
      },
      { highWaterMark: 0 },
    );
  }

  push(chunk: Uint8Array): void {
    this.received += 1;
    this.queue.push(chunk);
    this.notify();
  }

  /** The shell handed on `messages` chunks in all; some may still be on their way. */
  end(messages: number): void {
    this.expected = messages;
    this.notify();
  }

  fail(err: Error): void {
    this.failure ??= err;
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private async pull(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
    for (;;) {
      const chunk = this.queue.shift();
      if (chunk) {
        controller.enqueue(chunk);
        this.acknowledger.read(chunk.byteLength);
        return;
      }
      if (this.failure) return controller.error(this.failure);
      if (this.expected !== null && this.received >= this.expected) return controller.close();
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The request was aborted.", "AbortError");
}

/** A request body sent to the shell in chunks, each once the shell holds the one before. */
async function sendBody(id: string, body: ReadableStream<Uint8Array>): Promise<void> {
  const reader = body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let at = 0; at < value.byteLength; at += SEND_CHUNK) {
      // False: the request was answered, or given up; the rest is not wanted.
      if (!(await send(id, "body", value.subarray(at, at + SEND_CHUNK)))) {
        await reader.cancel();
        return;
      }
    }
  }
  await send(id, "end", new Uint8Array(0));
}

function shellFetch(address: string): typeof fetch {
  return async (input, init) => {
    // The signal is followed here, so a signal of another realm than `Request`'s is taken too.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
    const request = new Request(input, { ...init, signal: null });
    if (signal?.aborted) throw abortReason(signal);
    const id = await call<string>("control_plane_exchange_open");
    return new Promise<Response>((resolve, reject) => {
      let answered = false;
      const body = new ShellBody(id);
      const giveUp = (err: unknown) => {
        if (!answered) reject(err);
        else body.fail(err instanceof Error ? err : transportError(err));
      };
      const onAbort = () => {
        closeExchange(id);
        giveUp(abortReason(signal!));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });

      const onHead = new Channel<ResponseHead>();
      onHead.onmessage = (head) => {
        if (signal?.aborted) return;
        if (head.status < 200 || head.status > 599) {
          closeExchange(id);
          return giveUp(new TransportError("control_plane_unreachable", `${request.url} answered ${head.status}, which fetch does not hand on.`));
        }
        answered = true;
        const response = new Response(BODILESS.has(head.status) ? null : body.stream, {
          status: head.status,
          statusText: head.statusText,
          headers: head.headers,
        });
        Object.defineProperties(response, { url: { value: head.url }, redirected: { value: head.redirected } });
        resolve(response);
      };
      const onChunk = new Channel<ArrayBuffer>();
      onChunk.onmessage = (chunk) => body.push(new Uint8Array(chunk));

      call<{ messages: number }>("control_plane_fetch", {
        id,
        address,
        request: {
          method: request.method,
          url: request.url,
          headers: [...request.headers],
          redirect: request.redirect,
          body: request.body !== null,
        },
        onHead,
        onChunk,
      }).then(
        (delivered) => body.end(delivered.messages),
        (err: unknown) => giveUp(signal?.aborted ? abortReason(signal) : err),
      ).finally(() => signal?.removeEventListener("abort", onAbort));

      if (request.body) {
        sendBody(id, request.body).catch((err: unknown) => {
          closeExchange(id);
          giveUp(err);
        });
      }
    });
  };
}

function closeEvent(code: number, reason: string, wasClean: boolean): CloseEvent {
  return new CloseEvent("close", { code, reason, wasClean });
}

/** A WebSocket the shell opens: frames read only while acknowledged, sent in order. */
class ShellSocket extends EventTarget implements TransportSocket {
  readyState = CONNECTING;
  binaryType: BinaryType = "blob";
  private readonly id: Promise<string>;
  private sending: Promise<unknown> = Promise.resolve();

  constructor(address: string, url: string) {
    super();
    this.id = call<string>("control_plane_exchange_open");
    this.id.then(
      (id) => this.run(id, address, url),
      (err: unknown) => this.failed(err),
    );
  }

  private run(id: string, address: string, url: string): void {
    if (this.readyState !== CONNECTING) {
      closeExchange(id);
      return this.failed(new DOMException("The WebSocket was closed before it opened.", "AbortError"));
    }
    const acknowledger = new Acknowledger(id, (err) => {
      closeExchange(id);
      this.failed(err);
    });
    let received = 0;
    let closed: SocketClosed | null = null;
    const finish = () => {
      if (!closed || received < closed.messages || this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      this.dispatchEvent(closeEvent(closed.code, closed.reason, closed.clean));
    };
    const onOpen = new Channel<null>();
    onOpen.onmessage = () => {
      if (this.readyState !== CONNECTING) return;
      this.readyState = SOCKET_OPEN;
      this.dispatchEvent(new Event("open"));
    };
    const onMessage = new Channel<string | ArrayBuffer>();
    onMessage.onmessage = (data) => {
      received += 1;
      if (this.readyState !== CLOSED) {
        const delivered = typeof data === "string" || this.binaryType === "arraybuffer" ? data : new Blob([data]);
        this.dispatchEvent(new MessageEvent("message", { data: delivered }));
      }
      acknowledger.read(typeof data === "string" ? utf8Length(data) : data.byteLength);
      finish();
    };
    call<SocketClosed>("control_plane_socket", { id, address, url, onOpen, onMessage }).then(
      (ended) => {
        closed = ended;
        finish();
      },
      (err: unknown) => this.failed(err),
    );
  }

  override addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void): void {
    super.addEventListener(type, listener as EventListener);
  }

  send(data: string | Uint8Array): void {
    if (this.readyState === CONNECTING) throw new DOMException("The WebSocket is not open yet.", "InvalidStateError");
    // As a WebSocket does, a closing or closed one discards what it is given.
    if (this.readyState !== SOCKET_OPEN) return;
    const [frame, bytes] = typeof data === "string" ? (["text", new TextEncoder().encode(data)] as const) : (["binary", data] as const);
    this.queue((id) => send(id, frame, bytes));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= CLOSING) return;
    const connecting = this.readyState === CONNECTING;
    this.readyState = CLOSING;
    if (connecting) {
      void this.id.then(closeExchange, () => undefined);
      return;
    }
    this.queue((id) => call("control_plane_socket_close", { id, code, reason }));
  }

  private queue(step: (id: string) => Promise<unknown>): void {
    this.sending = this.sending.then(() => this.id).then(step).catch((err: unknown) => this.failed(err));
  }

  private failed(err: unknown): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    const error = Object.assign(new Event("error"), { error: transportError(err) });
    this.dispatchEvent(error);
    this.dispatchEvent(closeEvent(ABNORMAL_CLOSE, "", false));
  }
}

const transports = new Map<string, ControlPlaneTransport>();

/** The shell's transport for one listed, pinned control plane. */
export function shellTransport(address: string): ControlPlaneTransport {
  let transport = transports.get(address);
  if (!transport) {
    transport = { fetch: shellFetch(address), socket: (url) => new ShellSocket(address, url) };
    transports.set(address, transport);
  }
  return transport;
}

/** The desktop build's pinned transports: an address the shell lists with a
 *  `ca` takes the shell's transport, read from the list each time asked. */
export function desktopPinnedTransports(list: () => Promise<readonly { address: string; ca: string | null }[]>): PinnedTransports {
  return async (configured) => {
    const address = controlPlaneAddress(configured);
    if (!address) return null;
    const entry = (await list()).find((known) => known.address === address);
    return entry?.ca ? shellTransport(address) : null;
  };
}
