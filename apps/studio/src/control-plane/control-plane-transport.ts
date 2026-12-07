/**
 * How Studio's requests reach one control plane and its session fronts: a
 * fetch and a WebSocket factory. Every request is signed by the page itself;
 * the transport only carries bytes. A control plane the desktop shell pins to
 * a private CA (`ca`) is reached through the shell's byte transport, which
 * verifies TLS against that CA alone (`shell-transport.ts`); every other
 * address — and everything on the browser build — directly.
 */

/** What Studio uses of a WebSocket, which the shell's socket provides too. */
export interface TransportSocket {
  readonly readyState: number;
  binaryType: BinaryType;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener<K extends keyof WebSocketEventMap>(type: K, listener: (event: WebSocketEventMap[K]) => void): void;
}

/** `WebSocket.OPEN`, which a transport socket shares. */
export const SOCKET_OPEN = 1;

export interface ControlPlaneTransport {
  fetch: typeof fetch;
  socket(url: string): TransportSocket;
}

/** A request the transport could not carry, with the shell's reason. A
 *  `TypeError`, as `fetch` rejects with, so a reader retries it the same way. */
export class TransportError extends TypeError {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export const nativeTransport: ControlPlaneTransport = {
  fetch: (input, init) => globalThis.fetch(input, init),
  socket: (url) => new WebSocket(url),
};

/** The transport a configured address takes, or null for the native one. */
export type PinnedTransports = (address: string) => Promise<ControlPlaneTransport | null>;

let pinned: PinnedTransports | null = null;

/** Names where pinned transports come from: the desktop shell's list. */
export function setPinnedTransports(source: PinnedTransports | null): void {
  pinned = source;
}

/** The transport for a configured runner or control plane address. */
export async function transportFor(address: string): Promise<ControlPlaneTransport> {
  return (pinned ? await pinned(address) : null) ?? nativeTransport;
}
