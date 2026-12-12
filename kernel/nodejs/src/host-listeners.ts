import type { HandedDatagram } from "@telorun/sdk";
import {
  HeldListenerTable,
  type HeldConnection,
  type HeldSocket,
  type KernelListeners,
  type SendDatagram,
} from "./held-listeners.js";

/** One connection a host admitted. */
export type HostConnection = HeldConnection;

/** One datagram a host received: its sender, `<address>:<port>`, and its bytes. */
export type HostDatagram = HandedDatagram;

/** A `tcp` socket the host holds. */
export interface HostStreamPort {
  port: number;
  /** The address the socket is bound to. */
  address: string;
  transport?: "tcp";
}

/** A `udp` socket the host holds. */
export interface HostDatagramPort {
  port: number;
  /** The address the socket is bound to. */
  address: string;
  transport: "udp";
  /** Sends one datagram from the socket to `peer` (numeric `<address>:<port>`,
   *  an IPv6 address in brackets) for the server that claimed it; a rejection is
   *  the socket's refusal, which the kernel drops and logs as
   *  `telo.listener.send_refused`. */
  send: SendDatagram;
}

/** What a connection no server can take is answered with, under `503`. */
export interface UnavailableResponse {
  contentType: string;
  body: string | Uint8Array;
}

export interface UnavailableContext {
  port: number;
  /** Why the application never started, when it did not. */
  failure?: unknown;
}

export interface HostListenersOptions {
  /** Each port the host holds a socket for: its number, the address it is bound
   *  to and, for a `udp` socket, how the server's datagrams are sent from it. */
  ports: ReadonlyArray<HostStreamPort | HostDatagramPort>;
  /** The body of the `503` a `tcp` connection is answered with when no server can take it. */
  unavailable(context: UnavailableContext): UnavailableResponse;
}

const tables = new WeakMap<HostListeners, HeldListenerTable>();

/**
 * The sockets a process embedding the kernel owns itself and supplies, per port
 * number, to whichever server is configured with that number
 * (`kernel/specs/controller-protocol.md` §9.4). The host admits each `tcp`
 * connection and hands it to {@link admit}: it reaches the server holding the
 * port's claim, is held while none does during startup or after a claim was
 * released, and is otherwise answered `503` with the host's
 * {@link HostListenersOptions.unavailable} body. Each datagram a `udp` socket
 * receives goes to {@link admitDatagram}, and is held or dropped by the same
 * rule. Passed to `new Kernel({ listeners })`; a child application the kernel
 * starts claims through the same set. One kernel at a time.
 */
export class HostListeners {
  constructor(options: HostListenersOptions) {
    const table = new HeldListenerTable("host", (port, { socket }, failure) => {
      const { contentType, body } = options.unavailable({ port, ...(failure === undefined ? {} : { failure }) });
      const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
      socket.end(
        Buffer.concat([
          Buffer.from(
            "HTTP/1.1 503 Service Unavailable\r\n" +
              `Content-Type: ${contentType}\r\n` +
              `Content-Length: ${bytes.length}\r\n` +
              "Cache-Control: no-store\r\n" +
              "Connection: close\r\n\r\n",
          ),
          bytes,
        ]),
      );
    });
    for (const entry of options.ports) {
      if (entry.transport === "udp") table.addDatagram(entry.port, entry.address, entry.send);
      else table.add(entry.port, entry.address);
    }
    tables.set(this, table);
  }

  /** Hands an admitted connection to the port's server, holds it, or answers it. */
  admit(port: number, connection: HostConnection): void {
    tableOf(this).admit(port, connection);
  }

  /** Hands a datagram received on a held `udp` socket to the port's server,
   *  holds it, or drops it. */
  admitDatagram(port: number, datagram: HostDatagram): void {
    tableOf(this).admitDatagram(port, datagram);
  }
}

/** Attaches a kernel; the first attached while none owns the set owns it. */
export function attachListeners(listeners: HostListeners, kernelId: string): KernelListeners {
  return tableOf(listeners).attach(kernelId);
}

/** The host's held sockets, as a child application is told of them. */
export function heldHostSockets(listeners: HostListeners): HeldSocket[] {
  return tableOf(listeners).held();
}

function tableOf(listeners: HostListeners): HeldListenerTable {
  const table = tables.get(listeners);
  if (!table) throw new Error("HostListeners: not constructed through its constructor");
  return table;
}
