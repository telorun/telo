/**
 * The desktop shell's byte transport, mocked at Tauri's IPC: each request the
 * page hands it is made with `globalThis.fetch` and each socket opened with
 * `globalThis.WebSocket` — whatever a test stubbed there, standing for the
 * network — and the answer goes back over the page's channels under the
 * shell's credit window, its body chunks under the shell's byte budget. A test
 * of a client therefore runs unchanged over the native and the shell transport.
 */

import { setPinnedTransports } from "../control-plane-transport";
import { shellTransport } from "../shell-transport";

const WINDOW = 1024 * 1024;

/** The transports a client's tests run over. */
export const TRANSPORTS = ["native", "shell"] as const;

/** Sends every address through `transport` until the returned undo runs. */
export function overTransport(transport: (typeof TRANSPORTS)[number]): () => void {
  if (transport === "native") return () => undefined;
  const shell = installFakeShell();
  setPinnedTransports(async (address) => shellTransport(address));
  return () => {
    setPinnedTransports(null);
    shell.uninstall();
  };
}

interface Exchange {
  outstanding: number;
  peak: number;
  held: number;
  closed: boolean;
  outgoing: { frame: string; bytes: Uint8Array }[];
  socket?: WebSocket;
  changed(): Promise<void>;
  wake(): void;
}

export interface FakeShell {
  /** The most bytes the shell held unacknowledged at once on each exchange, in the order opened. */
  peaks: number[];
  /** The largest chunk the page sent at once. */
  largestSent: number;
  /** The most bytes of the page's the shell held at once. */
  peakHeld: number;
  uninstall(): void;
}

interface ChannelRef {
  id: number;
}

type InvokeArgs = Record<string, unknown> & {
  id?: string;
  request?: { method: string; url: string; headers: [string, string][]; redirect: RequestRedirect; body: boolean };
  onHead?: ChannelRef;
  onChunk?: ChannelRef;
  onOpen?: ChannelRef;
  onMessage?: ChannelRef;
};

const aborted = { code: "aborted", message: "The editor gave the request up." };

export function installFakeShell(): FakeShell {
  const callbacks = new Map<number, (data: unknown) => void>();
  const indices = new Map<number, number>();
  const exchanges = new Map<string, Exchange>();
  const order: Exchange[] = [];
  let nextId = 0;
  const shell: FakeShell = {
    get peaks() {
      return order.map((exchange) => exchange.peak);
    },
    largestSent: 0,
    peakHeld: 0,
    uninstall() {
      delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    },
  };

  // Channel messages land after the command that sent them may have resolved.
  const deliver = (channel: ChannelRef, message: unknown) => {
    const index = indices.get(channel.id) ?? 0;
    indices.set(channel.id, index + 1);
    setTimeout(() => callbacks.get(channel.id)?.({ message, index }), 0);
  };

  const exchange = (id: unknown): Exchange => {
    const found = exchanges.get(String(id));
    if (!found || found.closed) throw aborted;
    return found;
  };

  const untilRoom = async (ex: Exchange) => {
    while (ex.outstanding >= WINDOW && !ex.closed) await ex.changed();
    if (ex.closed) throw aborted;
  };

  const collectBody = async (ex: Exchange): Promise<Uint8Array> => {
    const parts: Uint8Array[] = [];
    for (;;) {
      const next = ex.outgoing.shift();
      if (!next) {
        if (ex.closed) throw aborted;
        await ex.changed();
        continue;
      }
      ex.held -= next.bytes.byteLength;
      ex.wake();
      if (next.frame === "end") break;
      parts.push(next.bytes);
    }
    const body = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
    let at = 0;
    for (const part of parts) {
      body.set(part, at);
      at += part.byteLength;
    }
    return body;
  };

  const fetchThrough = async (args: InvokeArgs) => {
    const ex = exchange(args.id);
    const request = args.request!;
    const headers = Object.fromEntries(request.headers);
    const bytes = request.body ? await collectBody(ex) : undefined;
    const textual = /json|text/.test(headers["content-type"] ?? "");
    const response = await globalThis
      .fetch(request.url, {
        method: request.method,
        headers,
        redirect: request.redirect,
        ...(bytes ? { body: textual ? new TextDecoder().decode(bytes) : (bytes as BodyInit) } : {}),
      })
      .catch((err: unknown) => {
        throw { code: "control_plane_unreachable", message: err instanceof Error ? err.message : String(err) };
      });
    deliver(args.onHead!, {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      url: request.url,
      redirected: false,
    });
    let messages = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        await untilRoom(ex);
        const { value, done } = await reader.read();
        if (done) break;
        ex.outstanding += value.byteLength;
        ex.peak = Math.max(ex.peak, ex.outstanding);
        messages += 1;
        deliver(args.onChunk!, value.slice().buffer);
      }
    }
    exchanges.delete(String(args.id));
    return { messages, bytes: 0 };
  };

  const socketThrough = (args: InvokeArgs) => {
    const ex = exchange(args.id);
    const socket = new globalThis.WebSocket(String(args.url));
    socket.binaryType = "arraybuffer";
    ex.socket = socket;
    let messages = 0;
    return new Promise((resolve) => {
      socket.addEventListener("open", () => deliver(args.onOpen!, null));
      socket.addEventListener("message", (event: MessageEvent) => {
        messages += 1;
        deliver(args.onMessage!, event.data);
      });
      socket.addEventListener("close", (event: CloseEvent) =>
        resolve({ code: event.code, reason: event.reason, clean: event.wasClean, messages }),
      );
    });
  };

  const invoke = async (command: string, args: InvokeArgs, options?: { headers?: Record<string, string> }) => {
    switch (command) {
      case "control_plane_exchange_open": {
        const id = `exchange-${++nextId}`;
        let waiting: (() => void)[] = [];
        const ex: Exchange = {
          outstanding: 0,
          peak: 0,
          held: 0,
          closed: false,
          outgoing: [],
          changed: () => new Promise((resolve) => waiting.push(resolve)),
          wake: () => {
            const woken = waiting;
            waiting = [];
            for (const resolve of woken) resolve();
          },
        };
        exchanges.set(id, ex);
        order.push(ex);
        return id;
      }
      case "control_plane_exchange_close": {
        const ex = exchanges.get(String(args.id));
        exchanges.delete(String(args.id));
        if (ex) {
          ex.closed = true;
          ex.wake();
        }
        return null;
      }
      case "control_plane_acknowledge": {
        const ex = exchanges.get(String(args.id));
        if (!ex) return null;
        const bytes = Number(args.bytes);
        if (bytes > ex.outstanding) throw { code: "invalid_request", message: "acknowledged more than was sent" };
        ex.outstanding -= bytes;
        ex.wake();
        return null;
      }
      case "control_plane_send": {
        const ex = exchanges.get(options?.headers?.["Telo-Exchange"] ?? "");
        if (!ex || ex.closed) return false;
        const bytes = args as unknown as Uint8Array;
        const frame = options?.headers?.["Telo-Frame"] ?? "";
        shell.largestSent = Math.max(shell.largestSent, bytes.byteLength);
        if (ex.socket) {
          ex.socket.send(frame === "text" ? new TextDecoder().decode(bytes) : bytes);
          return true;
        }
        while (ex.held + bytes.byteLength > WINDOW && !ex.closed) await ex.changed();
        if (ex.closed) return false;
        ex.held += bytes.byteLength;
        shell.peakHeld = Math.max(shell.peakHeld, ex.held);
        ex.outgoing.push({ frame, bytes: bytes.slice() });
        ex.wake();
        return true;
      }
      case "control_plane_socket_close": {
        exchanges.get(String(args.id))?.socket?.close(Number(args.code), String(args.reason));
        return true;
      }
      case "control_plane_fetch":
        return fetchThrough(args);
      case "control_plane_socket":
        return socketThrough(args);
      default:
        throw { code: "invalid_request", message: `The fake shell has no command ${command}.` };
    }
  };

  let nextCallback = 1;
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke,
    transformCallback(callback: (data: unknown) => void) {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    runCallback(id: number, data: unknown) {
      callbacks.get(id)?.(data);
    },
  };
  return shell;
}
