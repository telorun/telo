import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import { errorTypeOf, readPeer, RuntimeError, type Logger } from "@telorun/sdk";
import * as dgram from "node:dgram";
import * as net from "node:net";
import type { HeldConnection, HeldListenerTable } from "./held-listeners.js";

/** Where every socket a kernel assigns is bound, whatever the port's `exposure`:
 *  a server serving a held socket ignores its own `listen.address`, so a wildcard
 *  here would widen what an author wrote. */
export const ASSIGNED_PORT_ADDRESS = "127.0.0.1";

/** A socket bound with an OS-assigned number, and what closes it. It serves one
 *  {@link HeldListenerTable} at a time, so a watch session can move it to the
 *  next generation's without ever releasing the port. */
export interface AssignedSocket {
  readonly port: number;
  readonly transport: "tcp" | "udp";
  /** Whether the socket has closed, by {@link close} or by its own failure; a closed one serves nothing. */
  readonly closed: boolean;
  /** Serves `table`: registers the socket there and delivers what it receives, first
   *  the connections that arrived while no table served it. `log` records the socket's
   *  own failures from then on. */
  attach(table: HeldListenerTable, log: Logger): void;
  /** Stops delivering; connections arriving meanwhile are kept for the next {@link attach}. */
  detach(): void;
  close(): Promise<void>;
}

/** Connections kept while no table serves a socket; past it they are closed. */
const PARKED_CONNECTIONS = 64;

/**
 * Assigned sockets a watch session keeps between the generations of one
 * application: a generation's teardown hands each over instead of closing it,
 * and the next generation's load takes it back by the port's name, so the
 * number never changes. A socket the next generation does not ask for stays open
 * until the session {@link close}s it.
 */
export class AssignedPortCarry {
  private readonly kept = new Map<string, AssignedSocket>();

  private static key(name: string, transport: string): string {
    return `${transport}:${name}`;
  }

  /** The socket kept for the port, which no longer belongs to the carry; one that
   *  closed meanwhile is dropped, so the load assigns the port afresh. */
  take(name: string, transport: "tcp" | "udp"): AssignedSocket | undefined {
    const key = AssignedPortCarry.key(name, transport);
    const socket = this.kept.get(key);
    this.kept.delete(key);
    return socket?.closed ? undefined : socket;
  }

  /** Keeps the socket of the port for the next generation. */
  keep(name: string, socket: AssignedSocket): void {
    socket.detach();
    this.kept.set(AssignedPortCarry.key(name, socket.transport), socket);
  }

  /** Closes every socket kept, at the end of the session. */
  async close(): Promise<void> {
    const sockets = [...this.kept.values()];
    this.kept.clear();
    await Promise.all(sockets.map((socket) => socket.close()));
  }
}

/** Binds a socket to `127.0.0.1:0` and resolves once it listens; injectable so
 *  an OS refusal can be exercised. */
export type LoopbackListen = (socket: net.Server | dgram.Socket) => Promise<void>;

/**
 * Binds the socket of a `ports:` entry supplied `0` on `127.0.0.1`, with the
 * number the OS assigns, and holds it: a `tcp` socket's connections and a `udp`
 * socket's datagrams go to `table`, which hands them to the server claiming the
 * number, and that server's datagrams are sent from the socket. The socket never
 * keeps the process alive by itself. Refused by the OS, it is
 * `ERR_PORT_ASSIGNMENT_FAILED`, naming the entry, its env var and the reason.
 */
export async function assignPortSocket(
  declaration: ApplicationPortDeclaration,
  table: HeldListenerTable,
  log: Logger,
  listen: LoopbackListen = listenOnLoopback,
): Promise<AssignedSocket> {
  let logger = log;
  let closed = false;
  /** A failure of the socket once it listens (`EMFILE` on accept, a datagram refused): logged
   *  naming the port, and the socket closed, since nothing more can be served on it. */
  const failed = (close: () => void) => (error: Error) => {
    logger.error(
      `the ${declaration.transport} socket the kernel assigned for ports.${declaration.name} failed: ` +
        `${error.message}. It is closed.`,
      { "error.type": errorTypeOf(error), "telo.port.key": declaration.name },
      { eventName: "telo.listener.socket_failed", error },
    );
    close();
  };
  if (declaration.transport === "udp") {
    let port = 0;
    let current: HeldListenerTable | null = null;
    const socket = dgram.createSocket("udp4", (data, from) => {
      current?.admitDatagram(port, { data, peer: `${from.address}:${from.port}` });
    });
    await listen(socket).catch((error: unknown) => {
      socket.close();
      throw assignmentFailure(declaration, error);
    });
    socket.unref();
    socket.on(
      "error",
      failed(() => {
        closed = true;
        try {
          socket.close();
        } catch (error) {
          // Already closed by the failure itself.
          if ((error as NodeJS.ErrnoException).code !== "ERR_SOCKET_DGRAM_NOT_RUNNING") throw error;
        }
      }),
    );
    port = socket.address().port;
    const assigned: AssignedSocket = {
      port,
      transport: "udp",
      get closed() {
        return closed;
      },
      attach(next, nextLog) {
        logger = nextLog;
        next.addDatagram(port, ASSIGNED_PORT_ADDRESS, (data, peer) => {
          const to = readPeer(peer);
          return new Promise<void>((resolve, reject) => {
            socket.send(data, to.port, to.address, (error) => (error ? reject(error) : resolve()));
          });
        });
        current = next;
      },
      detach() {
        current = null;
      },
      close: () =>
        new Promise<void>((resolve) => {
          closed = true;
          try {
            socket.close(() => resolve());
          } catch (error) {
            // Closed already, by a failure of the socket.
            if ((error as NodeJS.ErrnoException).code !== "ERR_SOCKET_DGRAM_NOT_RUNNING") throw error;
            resolve();
          }
        }),
    };
    assigned.attach(table, log);
    return assigned;
  }
  const open = new Set<net.Socket>();
  const parked: HeldConnection[] = [];
  let current: HeldListenerTable | null = null;
  let port = 0;
  const server = net.createServer((socket) => {
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    // Kept for the connection's whole life, as a host keeps its own. The socket is already
    // destroyed with the error, which ends the handed connection's `inbound` with it.
    socket.on("error", () => socket.destroy());
    const connection = { socket, peer: `${socket.remoteAddress}:${socket.remotePort}` };
    if (current) current.admit(port, connection);
    else if (parked.length < PARKED_CONNECTIONS) parked.push(connection);
    else socket.destroy();
  });
  await listen(server).catch((error: unknown) => {
    throw assignmentFailure(declaration, error);
  });
  server.unref();
  // What a server still holds is torn down with it; nothing waits on a peer.
  const destroyHeld = () => {
    for (const socket of open) socket.destroy();
    for (const { socket } of parked.splice(0)) socket.destroy();
  };
  server.on(
    "error",
    failed(() => {
      closed = true;
      server.close();
      destroyHeld();
    }),
  );
  port = (server.address() as net.AddressInfo).port;
  const assigned: AssignedSocket = {
    port,
    transport: "tcp",
    get closed() {
      return closed;
    },
    attach(next, nextLog) {
      logger = nextLog;
      next.add(port, ASSIGNED_PORT_ADDRESS);
      current = next;
      for (const connection of parked.splice(0)) next.admit(port, connection);
    },
    detach() {
      current = null;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        closed = true;
        server.close((error) => {
          // Closed already, by a failure of the socket.
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
          else resolve();
        });
        destroyHeld();
      }),
  };
  assigned.attach(table, log);
  return assigned;
}

/** A free number of the entry's transport from the OS, with the socket that found it still open. */
export interface ReservedPortNumber {
  readonly port: number;
  /** Closes the probe socket; the number is the caller's to bind once it has. */
  release(): Promise<void>;
}

/**
 * A free number of the entry's transport from the OS, its probe socket kept open
 * until `release()`, so the OS hands the same number to no other port asked for
 * meanwhile: nothing serves it, and the program reading `ports.<name>` binds it
 * itself once released. Refused by the OS, it is `ERR_PORT_ASSIGNMENT_FAILED`.
 */
export async function reserveFreePortNumber(
  declaration: ApplicationPortDeclaration,
  listen: LoopbackListen = listenOnLoopback,
): Promise<ReservedPortNumber> {
  if (declaration.transport === "udp") {
    const socket = dgram.createSocket("udp4");
    await listen(socket).catch((error: unknown) => {
      socket.close();
      throw assignmentFailure(declaration, error);
    });
    const { port } = socket.address();
    return { port, release: () => new Promise<void>((resolve) => socket.close(() => resolve())) };
  }
  const server = net.createServer();
  await listen(server).catch((error: unknown) => {
    throw assignmentFailure(declaration, error);
  });
  const { port } = server.address() as net.AddressInfo;
  return { port, release: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))) };
}

function listenOnLoopback(socket: net.Server | dgram.Socket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    const listening = () => {
      socket.off("error", reject);
      resolve();
    };
    if (socket instanceof net.Server) socket.listen({ host: ASSIGNED_PORT_ADDRESS, port: 0 }, listening);
    else socket.bind({ address: ASSIGNED_PORT_ADDRESS, port: 0 }, listening);
  });
}

function assignmentFailure(declaration: ApplicationPortDeclaration, error: unknown): RuntimeError {
  const reason = error instanceof Error ? error.message : String(error);
  const via = declaration.env ? ` through ${declaration.env}` : "";
  return new RuntimeError(
    "ERR_PORT_ASSIGNMENT_FAILED",
    `ports.${declaration.name}${declaration.env ? ` (${declaration.env})` : ""} is supplied 0, and the OS refused ` +
      `to assign it a ${declaration.transport} port on ${ASSIGNED_PORT_ADDRESS}: ${reason}. ` +
      `Supply a concrete port number${via} instead.`,
  );
}
