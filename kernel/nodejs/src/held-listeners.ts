import type { PortTransport } from "@telorun/analyzer";
import type {
  ClaimedDatagramListener,
  ClaimedListener,
  HandedConnection,
  HandedDatagram,
  ListenerSupplier,
  Logger,
} from "@telorun/sdk";
import { errorTypeOf, MAX_DATAGRAM_BYTES, readPeer, RuntimeError } from "@telorun/sdk";
import type { Duplex } from "node:stream";

/** One connection admitted on a held socket. */
export interface HeldConnection {
  /** The admitted connection; whoever admitted it keeps its own `error` listener on it. */
  socket: Duplex;
  /** The bytes already read from it while admitting it, replayed first to
   *  whichever server it reaches. */
  head?: Uint8Array;
  /** The connection's remote end, `<address>:<port>`. */
  peer: string;
}

/** What a connection no server can take is given: the host's `503`, or a close. */
export type RefuseConnection = (port: number, connection: HeldConnection, failure: unknown) => void;

/** Sends one datagram from a held `udp` socket to `peer` (`<address>:<port>`);
 *  rejects with the socket's refusal. */
export type SendDatagram = (data: Uint8Array, peer: string) => Promise<void>;

/** The bytes of datagrams one held `udp` socket keeps for a claim; what would
 *  exceed it is dropped, as a full receive buffer drops it. */
export const HELD_DATAGRAM_BYTES = 262144;

/** A held socket's port number and transport. */
export interface HeldPort {
  readonly port: number;
  readonly transport: PortTransport;
}

/** A held socket as a child application is told of it: its number, transport,
 *  the address it is bound to and who holds it. */
export interface HeldSocket extends HeldPort {
  readonly address: string;
  readonly suppliedBy: ListenerSupplier;
}

/** Held sockets a kernel claims from after its own — a table its parent kernel
 *  shares in process, or a parent's claim chain reached over the runtime link. */
export interface InheritedListeners {
  /** Every socket held, for a child application to be told of. */
  held(): HeldSocket[];
  attach(kernelId: string): KernelListeners;
}

interface StreamEntry {
  readonly transport: "tcp";
  readonly port: number;
  readonly address: string;
  claim?: { id: string; accept: (connection: HandedConnection) => void; holder: string; log: Logger };
  /** Set by a release: what arrives is held until the port is claimed anew. */
  released: boolean;
  /** Connections held for a claim, oldest first. */
  readonly held: HeldConnection[];
  /** A claim's delivery of what is held is still to run. */
  flushing: boolean;
}

interface DatagramEntry {
  readonly transport: "udp";
  readonly port: number;
  readonly address: string;
  readonly send: SendDatagram;
  claim?: { id: string; receive: (datagram: HandedDatagram) => void; holder: string; log: Logger };
  released: boolean;
  /** Datagrams held for a claim, oldest first, at most {@link HELD_DATAGRAM_BYTES}. */
  readonly held: HandedDatagram[];
  heldBytes: number;
  flushing: boolean;
}

type PortEntry = StreamEntry | DatagramEntry;

const keyOf = (port: number, transport: PortTransport) => `${transport}:${port}`;

/**
 * Sockets held for port numbers on one side of a kernel — the host's, or the
 * ones a kernel assigned for a `ports:` entry supplied `0` — handed to
 * whichever server claims the number (`kernel/specs/controller-protocol.md`
 * §9.4): a `tcp` socket's connections, a `udp` socket's datagrams. What arrives
 * is held while the owning kernel starts or after a claim was released, until a
 * claim takes it; otherwise a connection is refused and a datagram dropped.
 */
export class HeldListenerTable implements InheritedListeners {
  private readonly ports = new Map<string, PortEntry>();
  private state: "starting" | "started" | "stopped" = "starting";
  private failure: unknown;
  /** The kernel that decides when startup ends; a kernel it starts only claims. */
  private owner: string | undefined;
  private nextId = 1;

  constructor(
    readonly supplier: ListenerSupplier,
    private readonly refuse: RefuseConnection,
  ) {}

  private get label(): string {
    return this.supplier === "host" ? "HostListeners" : "Kernel-held listeners";
  }

  held(): HeldSocket[] {
    return [...this.ports.values()].map(({ port, transport, address }) => ({
      port,
      transport,
      address,
      suppliedBy: this.supplier,
    }));
  }

  /** Holds a `tcp` socket bound to `address` for `port`. */
  add(port: number, address: string): void {
    this.put({ transport: "tcp", port, address, released: false, held: [], flushing: false });
  }

  /** Holds a `udp` socket bound to `address` for `port`, sending through `send`. */
  addDatagram(port: number, address: string, send: SendDatagram): void {
    this.put({ transport: "udp", port, address, send, released: false, held: [], heldBytes: 0, flushing: false });
  }

  private put(entry: PortEntry): void {
    const key = keyOf(entry.port, entry.transport);
    if (this.ports.has(key)) {
      const what = entry.transport === "tcp" ? "port" : "udp port";
      throw new Error(`${this.label}: ${what} ${entry.port} is listed twice`);
    }
    this.ports.set(key, entry);
  }

  private entryOf<T extends PortTransport>(port: number, transport: T): Extract<PortEntry, { transport: T }> {
    const entry = this.ports.get(keyOf(port, transport));
    if (!entry) {
      const held = [...this.ports.values()].filter((e) => e.transport === transport).map((e) => e.port);
      const what = transport === "tcp" ? "" : "udp ";
      throw new Error(
        `${this.label}: no ${what}socket is held for port ${port}; the ${what}ports held are ${held.join(", ")}`,
      );
    }
    return entry as Extract<PortEntry, { transport: T }>;
  }

  /** Whether what arrives without a claim is held rather than refused. */
  private holds(entry: PortEntry): boolean {
    return this.state !== "stopped" && (this.state === "starting" || entry.released);
  }

  /** Hands an admitted connection to the port's server, holds it, or refuses it. */
  admit(port: number, connection: HeldConnection): void {
    const entry = this.entryOf(port, "tcp");
    if (entry.claim && !entry.flushing) {
      this.handOver(entry, entry.claim, connection);
    } else if (entry.claim || this.holds(entry)) {
      holdConnection(entry, connection);
    } else {
      this.refuse(entry.port, connection, this.failure);
    }
  }

  /** Hands a received datagram to the port's server, holds it, or drops it. */
  admitDatagram(port: number, datagram: HandedDatagram): void {
    const entry = this.entryOf(port, "udp");
    if (entry.claim && !entry.flushing) {
      this.receive(entry, entry.claim, datagram);
    } else if ((entry.claim || this.holds(entry)) && entry.heldBytes + datagram.data.length <= HELD_DATAGRAM_BYTES) {
      entry.held.push(datagram);
      entry.heldBytes += datagram.data.length;
    }
  }

  /** Hands one connection to a claim's server; one the server throws on is destroyed
   *  and logged, never rethrown into the socket's event. */
  private handOver(
    entry: StreamEntry,
    { accept, holder, log }: NonNullable<StreamEntry["claim"]>,
    connection: HeldConnection,
  ): void {
    try {
      accept(handOver(connection));
    } catch (error) {
      connection.socket.destroy();
      log.error(
        `${holder} failed to take a connection from ${connection.peer} on port ${entry.port}: ${reasonOf(error)}. ` +
          `The connection is destroyed.`,
        { "server.port": entry.port, "server.socket.supplied_by": this.supplier, "network.peer.address": connection.peer },
        { eventName: "telo.listener.accept_failed", error },
      );
    }
  }

  /** Hands one datagram to a claim's server; one the server throws on is dropped and logged. */
  private receive(
    entry: DatagramEntry,
    { receive, holder, log }: NonNullable<DatagramEntry["claim"]>,
    datagram: HandedDatagram,
  ): void {
    try {
      receive(datagram);
    } catch (error) {
      log.error(
        `${holder} failed to take a datagram from ${datagram.peer} on udp port ${entry.port}: ${reasonOf(error)}. ` +
          `The datagram is dropped.`,
        { "server.port": entry.port, "server.socket.supplied_by": this.supplier, "network.peer.address": datagram.peer },
        { eventName: "telo.listener.receive_failed", error },
      );
    }
  }

  /** Attaches a kernel; the first attached while none owns the table owns it. */
  attach(kernelId: string): KernelListeners {
    const owns = this.owner === undefined;
    if (owns) {
      this.owner = kernelId;
      this.state = "starting";
      this.failure = undefined;
    }
    const settle = (phase: "started" | "stopped"): void => {
      this.state = phase;
      for (const entry of this.ports.values()) {
        if (entry.claim || (phase === "started" && entry.released)) continue;
        if (entry.transport === "udp") {
          entry.held.splice(0);
          entry.heldBytes = 0;
          continue;
        }
        for (const connection of entry.held.splice(0)) this.refuse(entry.port, connection, this.failure);
      }
    };
    return {
      supplier: this.supplier,
      addressOf: (port, transport) => this.ports.get(keyOf(port, transport))?.address,
      claim: (port, accept, holder, log) => this.claim(port, accept, holder, log),
      claimDatagrams: (port, receive, holder, log) => this.claimDatagrams(port, receive, holder, log),
      startupEnded: () => {
        if (!owns || this.state !== "starting") return [];
        const unclaimed = [...this.ports.values()].filter((entry) => !entry.claim && !entry.released);
        settle("started");
        return unclaimed.map(({ port, transport }) => ({ port, transport }));
      },
      startupFailed: (failure) => {
        if (!owns || this.state !== "starting") return;
        this.failure = failure;
        settle("started");
      },
      stopped: () => {
        if (!owns) return;
        settle("stopped");
        this.owner = undefined;
      },
    };
  }

  private refuseClaimed(port: number, transport: PortTransport, holder: string): never {
    const socket = transport === "tcp" ? "socket" : "udp socket";
    throw new RuntimeError(
      "ERR_LISTENER_CLAIMED",
      `${holder}: the ${this.supplier === "host" ? `host's ${socket}` : `${socket} the kernel holds`} for port ${port} ` +
        `is already claimed by another server`,
    );
  }

  private claim(
    port: number,
    accept: (connection: HandedConnection) => void,
    holder: string,
    log: Logger,
  ): ClaimedListener | null {
    const entry = this.ports.get(keyOf(port, "tcp")) as StreamEntry | undefined;
    if (!entry) return null;
    if (entry.claim) this.refuseClaimed(port, "tcp", holder);
    const id = `l${this.nextId++}`;
    entry.claim = { id, accept, holder, log };
    entry.released = false;
    // Delivered after the claim returns, so the holder has its handle first.
    entry.flushing = entry.held.length > 0;
    if (entry.flushing) {
      setImmediate(() => {
        entry.flushing = false;
        while (entry.claim?.id === id && entry.held.length > 0) this.handOver(entry, entry.claim, entry.held.shift()!);
      });
    }
    return { address: entry.address, suppliedBy: this.supplier, release: releaseOf(entry, id) };
  }

  private claimDatagrams(
    port: number,
    receive: (datagram: HandedDatagram) => void,
    holder: string,
    log: Logger,
  ): ClaimedDatagramListener | null {
    const entry = this.ports.get(keyOf(port, "udp")) as DatagramEntry | undefined;
    if (!entry) return null;
    if (entry.claim) this.refuseClaimed(port, "udp", holder);
    const id = `l${this.nextId++}`;
    entry.claim = { id, receive, holder, log };
    entry.released = false;
    entry.flushing = entry.held.length > 0;
    if (entry.flushing) {
      setImmediate(() => {
        entry.flushing = false;
        while (entry.claim?.id === id && entry.held.length > 0) {
          const datagram = entry.held.shift()!;
          entry.heldBytes -= datagram.data.length;
          this.receive(entry, entry.claim, datagram);
        }
      });
    }
    const release = releaseOf(entry, id);
    let released = false;
    // The socket's refusals are dropped, each OS error code logged once per claim.
    const refusalsLogged = new Set<string>();
    const supplier = this.supplier;
    return {
      address: entry.address,
      suppliedBy: supplier,
      send: async (data, peer) => {
        if (released) throw new Error(`${holder}: sent on the udp socket held for port ${port} after releasing it`);
        let to: { address: string; port: number };
        try {
          to = readPeer(peer);
        } catch (error) {
          throw new TypeError(`${holder}: ${(error as Error).message}`);
        }
        if (data.length > MAX_DATAGRAM_BYTES) {
          throw new RangeError(
            `${holder}: a datagram of ${data.length} bytes exceeds the ${MAX_DATAGRAM_BYTES} a udp socket sends`,
          );
        }
        try {
          await entry.send(data, peer);
        } catch (error) {
          const code = errorTypeOf(error);
          if (refusalsLogged.has(code)) return;
          refusalsLogged.add(code);
          const reason = error instanceof Error ? error.message : String(error);
          log.warn(
            `the udp socket held for port ${port} refused to send a datagram to ${peer}: ${reason}. ` +
              `The datagram is dropped, and further ${code} refusals under this claim are dropped without a record.`,
            {
              "server.port": port,
              "server.socket.supplied_by": supplier,
              "error.type": code,
              "network.peer.address": to.address,
              "network.peer.port": to.port,
            },
            { eventName: "telo.listener.send_refused" },
          );
        }
      },
      release: async () => {
        released = true;
        await release();
      },
    };
  }
}

/** A claim's inverse: nothing more is handed over under it, and the port holds
 *  what arrives until it is claimed anew. Idempotent. */
function releaseOf(entry: PortEntry, id: string): () => Promise<void> {
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    if (entry.claim?.id !== id) return;
    entry.claim = undefined;
    entry.flushing = false;
    entry.released = true;
  };
}

/** A kernel's side of a {@link HeldListenerTable}. */
export interface KernelListeners {
  readonly supplier: ListenerSupplier;
  /** The address of the socket held for `port` on `transport`, if one is. */
  addressOf(port: number, transport: PortTransport): string | undefined;
  /** `log` records a connection the server throws on (`telo.listener.accept_failed`).
   *  A claim reached over the runtime link is answered asynchronously. */
  claim(
    port: number,
    accept: (connection: HandedConnection) => void,
    holder: string,
    log: Logger,
  ): ClaimedListener | null | Promise<ClaimedListener | null>;
  /** `log` records the socket's refusals to send (`telo.listener.send_refused`)
   *  and a datagram the server throws on (`telo.listener.receive_failed`). */
  claimDatagrams(
    port: number,
    receive: (datagram: HandedDatagram) => void,
    holder: string,
    log: Logger,
  ): ClaimedDatagramListener | null | Promise<ClaimedDatagramListener | null>;
  /** Startup has ended: refuses what no claim can take, and returns the ports
   *  no server claimed. Nothing for a kernel that does not own the table. */
  startupEnded(): HeldPort[];
  /** Startup failed: what arrives without a claim is refused with `failure`.
   *  Nothing once startup has ended. */
  startupFailed(failure: unknown): void;
  /** The kernel has stopped: everything held is refused, and so is what arrives. */
  stopped(): void;
}

function holdConnection(entry: StreamEntry, connection: HeldConnection): void {
  entry.held.push(connection);
  connection.socket.once("close", () => {
    const at = entry.held.indexOf(connection);
    if (at !== -1) entry.held.splice(at, 1);
  });
}

/** The connection as the protocol hands it over: an inbound channel opening
 *  with the replayed bytes, and an outbound one. */
function handOver({ socket, head, peer }: HeldConnection): HandedConnection {
  return {
    peer,
    inbound: inboundOf(socket, head),
    write: (chunk) =>
      new Promise<void>((resolve, reject) => {
        socket.write(chunk, (error) => (error ? reject(error) : resolve()));
      }),
    close: (error) =>
      new Promise<void>((resolve) => {
        if (error) {
          socket.destroy();
          resolve();
          return;
        }
        socket.end(() => resolve());
      }),
  };
}

async function* inboundOf(socket: Duplex, head: Uint8Array | undefined): AsyncIterable<Uint8Array> {
  let ended = false;
  try {
    if (head && head.length > 0) yield head;
    // Kept open at the peer's end, which a stream's own iterator destroys: a half-closed peer still reads the answer.
    for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
      yield typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Uint8Array);
    }
    ended = true;
  } finally {
    // A reader that stopped before the end abandons the connection.
    if (!ended) socket.destroy();
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
