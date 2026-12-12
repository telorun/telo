import type { PortTransport } from "@telorun/analyzer";
import {
  errorTypeOf,
  listenerClaimAnswerForm,
  MAX_DATAGRAM_BYTES,
  readPeer,
  type ClaimedDatagramListener,
  type ClaimedListener,
  type HandedConnection,
  type HandedDatagram,
  type ListenerSupplier,
  type Logger,
} from "@telorun/sdk";
import type { ChannelSender, LinkChannels } from "./runtime-link-channels.js";
import type { HeldSocket, InheritedListeners, KernelListeners } from "./held-listeners.js";
import type { RuntimeLink } from "./runtime-link.js";

/** The bytes of datagrams the relay keeps for a claim whose channel has no credit yet. */
const RELAYED_DATAGRAM_BYTES = 262144;

/**
 * The parent's half of the held sockets a child claims over the runtime link
 * (`kernel/specs/runtime-seam.md`): each `Listener.Claim` goes to the same
 * sources a server of the parent claims from — the parent's assigned sockets,
 * its ancestors', the host's — and every connection or datagram is relayed as
 * bytes on `connection` / `datagram` channels.
 */
export class ListenerRelay {
  private readonly claims = new Map<string, ClaimedListener & { close(): void }>();
  private readonly connections = new Set<HandedConnection>();
  private nextListener = 1;

  constructor(
    private readonly link: RuntimeLink,
    private readonly channels: LinkChannels,
    private readonly sources: readonly KernelListeners[],
    private readonly log: Logger,
  ) {}

  /** Answers a `Listener.Claim`. */
  async claim(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const port = Number(payload.port);
    const transport = (payload.transport ?? "tcp") as PortTransport;
    const holder = String(payload.instance);
    const listener = `l${this.nextListener++}`;
    if (transport === "udp") return this.claimDatagrams(listener, port, holder);
    for (const source of this.sources) {
      const claim = await source.claim(port, (connection) => this.handOver(listener, connection), holder, this.log);
      if (!claim) continue;
      this.claims.set(listener, { ...claim, release: () => claim.release(), close: () => undefined });
      return { listener, address: claim.address, suppliedBy: claim.suppliedBy };
    }
    return { listener: null };
  }

  private async claimDatagrams(listener: string, port: number, holder: string): Promise<Record<string, unknown>> {
    const inbound = this.channels.mint();
    const outbound = this.channels.mint();
    const pending: HandedDatagram[] = [];
    let pendingBytes = 0;
    let sender: ChannelSender | undefined;
    let pumping = false;
    const refusalsLogged = new Set<string>();
    const pump = async (): Promise<void> => {
      if (pumping || !sender) return;
      const channel = sender;
      pumping = true;
      try {
        while (pending.length > 0) {
          const datagram = pending[0]!;
          await channel.send(datagram.data, datagram.peer);
          pending.shift();
          pendingBytes -= datagram.data.length;
        }
      } catch (error) {
        // A channel that ended with the link or the claim's release drops what is held with it.
        if (!channel.finished) {
          this.log.error(
            `relaying a datagram to ${holder} on udp port ${port} failed: ${error instanceof Error ? error.message : String(error)}. ` +
              `The datagrams held for it are dropped.`,
            { "server.port": port, "error.type": errorTypeOf(error) },
            { eventName: "telo.listener.relay_failed", error },
          );
        }
        pending.splice(0);
        pendingBytes = 0;
      } finally {
        pumping = false;
      }
    };
    const receive = (datagram: HandedDatagram): void => {
      if (pendingBytes + datagram.data.length > RELAYED_DATAGRAM_BYTES) return;
      pending.push(datagram);
      pendingBytes += datagram.data.length;
      void pump();
    };
    for (const source of this.sources) {
      const claim = await source.claimDatagrams(port, receive, holder, this.log);
      if (!claim) continue;
      this.channels.expect(outbound, "datagram", {
        chunk: (data, peer) => claim.send(data, peer!),
        end: () => undefined,
        failed: (error) => {
          const code = errorTypeOf(error);
          if (refusalsLogged.has(code)) return;
          refusalsLogged.add(code);
          this.log.warn(
            `the udp socket held for port ${port} refused a datagram of ${holder}: ${error instanceof Error ? error.message : String(error)}. ` +
              `The datagram is dropped, and further ${code} refusals under this claim are dropped without a record.`,
            { "server.port": port, "error.type": code },
            { eventName: "telo.listener.send_refused" },
          );
        },
      });
      // Opened once the answer naming it is on its way.
      setImmediate(() => {
        sender = this.channels.open(inbound, "datagram");
        void pump();
      });
      this.claims.set(listener, {
        address: claim.address,
        suppliedBy: claim.suppliedBy,
        release: () => claim.release(),
        close: () => {
          pending.splice(0);
          setImmediate(() => sender?.close());
        },
      });
      return { listener, address: claim.address, suppliedBy: claim.suppliedBy, inbound, outbound };
    }
    return { listener: null };
  }

  private handOver(listener: string, connection: HandedConnection): void {
    const inbound = this.channels.mint();
    const outbound = this.channels.mint();
    this.connections.add(connection);
    let sender: ChannelSender | undefined;
    this.channels.expect(
      outbound,
      "connection",
      {
        chunk: (data) => connection.write(data),
        end: (error) => {
          this.connections.delete(connection);
          void connection.close(error);
        },
        failed: (error) =>
          this.log.warn(
            `a connection from ${connection.peer} refused what its application sent: ${error instanceof Error ? error.message : String(error)}. ` +
              `The connection is reset.`,
            { "network.peer.address": connection.peer, "error.type": errorTypeOf(error) },
            { eventName: "telo.listener.write_failed" },
          ),
      },
      () => sender,
    );
    this.link.notify("Listener.Accept", { session: this.link.session, listener, inbound, outbound, peer: connection.peer });
    const opened = (sender = this.channels.open(inbound, "connection"));
    void (async () => {
      try {
        for await (const chunk of connection.inbound) await opened.send(chunk);
        opened.close();
      } catch (error) {
        opened.close({ code: "ERR_CONNECTION_RESET", message: error instanceof Error ? error.message : String(error) });
      }
    })();
  }

  /** Answers a `Listener.Release`. */
  async release(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const claim = this.claims.get(String(payload.listener));
    if (claim) {
      this.claims.delete(String(payload.listener));
      await claim.release();
      claim.close();
    }
    return {};
  }

  /** The child is gone: its claims are released and its connections reset. */
  async closeAll(): Promise<void> {
    const claims = [...this.claims.values()];
    this.claims.clear();
    for (const claim of claims) {
      await claim.release();
      claim.close();
    }
    for (const connection of this.connections) {
      void connection.close({ code: "ERR_CHILD_PROCESS_EXITED", message: "the application serving the connection ended" });
    }
    this.connections.clear();
  }
}

/** The chunks of one inbound channel as an async iterable; a chunk is consumed once it is pulled. */
class InboundChunks implements AsyncIterable<Uint8Array> {
  private readonly queue: Array<{ data: Uint8Array; taken(): void }> = [];
  private readonly waiters: Array<() => void> = [];
  private ended: { error?: { code: string; message: string } } | undefined;

  push(data: Uint8Array): Promise<void> {
    return new Promise((taken) => {
      this.queue.push({ data, taken });
      this.waiters.shift()?.();
    });
  }

  end(error?: { code: string; message: string }): void {
    this.ended = error ? { error } : {};
    for (const wake of this.waiters.splice(0)) wake();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    for (;;) {
      const next = this.queue.shift();
      if (next) {
        next.taken();
        yield next.data;
        continue;
      }
      if (this.ended) {
        if (this.ended.error) throw Object.assign(new Error(this.ended.error.message), { code: this.ended.error.code });
        return;
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }
}

/**
 * The held sockets of a parent's claim chain, as a child kernel claims them:
 * one supplier's sockets the parent listed in `Runtime.Run`, each claim a
 * `Listener.Claim` over the link. A kernel started over the link hands them on
 * to its own children, which claim one level up.
 */
export class RemoteListeners implements InheritedListeners {
  private readonly accepts = new Map<string, { accept(connection: HandedConnection): void; holder: string; log: Logger }>();

  constructor(
    private readonly link: RuntimeLink,
    private readonly channels: LinkChannels,
    readonly supplier: ListenerSupplier,
    private readonly sockets: readonly HeldSocket[],
  ) {}

  held(): HeldSocket[] {
    return [...this.sockets];
  }

  /** A `Listener.Accept` naming one of this group's listeners; false for another's. */
  accept(payload: Record<string, unknown>): boolean {
    const target = this.accepts.get(String(payload.listener));
    if (!target) return false;
    const inbound = new InboundChunks();
    this.channels.expect(String(payload.inbound), "connection", {
      chunk: (data) => inbound.push(data),
      end: (error) => inbound.end(error),
      failed: () => undefined,
    }, () => sender);
    const sender = this.channels.open(String(payload.outbound), "connection");
    const connection: HandedConnection = {
      peer: String(payload.peer),
      inbound,
      write: (chunk) => sender.send(chunk),
      close: async (error) => sender.close(error),
    };
    try {
      target.accept(connection);
    } catch (error) {
      sender.close({ code: "ERR_CONNECTION_RESET", message: "the server failed to take the connection" });
      target.log.error(
        `${target.holder} failed to take a connection from ${connection.peer}: ${error instanceof Error ? error.message : String(error)}. ` +
          `The connection is destroyed.`,
        { "server.socket.supplied_by": this.supplier, "network.peer.address": connection.peer },
        { eventName: "telo.listener.accept_failed", error },
      );
    }
    return true;
  }

  private find(port: number, transport: PortTransport): HeldSocket | undefined {
    return this.sockets.find((socket) => socket.port === port && socket.transport === transport);
  }

  attach(): KernelListeners {
    return {
      supplier: this.supplier,
      addressOf: (port, transport) => this.find(port, transport)?.address,
      claim: (port, accept, holder, log) => this.claim(port, accept, holder, log),
      claimDatagrams: (port, receive, holder, log) => this.claimDatagrams(port, receive, holder, log),
      startupEnded: () => [],
      startupFailed: () => undefined,
      stopped: () => undefined,
    };
  }

  private async claim(
    port: number,
    accept: (connection: HandedConnection) => void,
    holder: string,
    log: Logger,
  ): Promise<ClaimedListener | null> {
    if (!this.find(port, "tcp")) return null;
    const answer = await this.link.request("Listener.Claim", { instance: holder, port, transport: "tcp" });
    listenerClaimAnswerForm("tcp", answer as never);
    if (answer.listener === null) return null;
    const listener = String(answer.listener);
    this.accepts.set(listener, { accept, holder, log });
    let released = false;
    return {
      address: String(answer.address),
      suppliedBy: answer.suppliedBy as ListenerSupplier,
      release: async () => {
        if (released) return;
        released = true;
        this.accepts.delete(listener);
        await this.link.request("Listener.Release", { instance: holder, listener });
      },
    };
  }

  private async claimDatagrams(
    port: number,
    receive: (datagram: HandedDatagram) => void,
    holder: string,
    log: Logger,
  ): Promise<ClaimedDatagramListener | null> {
    if (!this.find(port, "udp")) return null;
    const answer = await this.link.request("Listener.Claim", { instance: holder, port, transport: "udp" });
    listenerClaimAnswerForm("udp", answer as never);
    if (answer.listener === null) return null;
    const listener = String(answer.listener);
    this.channels.expect(String(answer.inbound), "datagram", {
      chunk: (data, peer) => {
        try {
          receive({ peer: peer!, data });
        } catch (error) {
          log.error(
            `${holder} failed to take a datagram from ${peer} on udp port ${port}: ${error instanceof Error ? error.message : String(error)}. ` +
              `The datagram is dropped.`,
            { "server.port": port, "server.socket.supplied_by": this.supplier, "network.peer.address": peer ?? "" },
            { eventName: "telo.listener.receive_failed", error },
          );
        }
      },
      end: () => undefined,
      failed: () => undefined,
    });
    const sender = this.channels.open(String(answer.outbound), "datagram");
    let released = false;
    return {
      address: String(answer.address),
      suppliedBy: answer.suppliedBy as ListenerSupplier,
      send: async (data, peer) => {
        if (released) throw new Error(`${holder}: sent on the udp socket held for port ${port} after releasing it`);
        try {
          readPeer(peer);
        } catch (error) {
          throw new TypeError(`${holder}: ${(error as Error).message}`);
        }
        if (data.length > MAX_DATAGRAM_BYTES) {
          throw new RangeError(`${holder}: a datagram of ${data.length} bytes exceeds the ${MAX_DATAGRAM_BYTES} a udp socket sends`);
        }
        await sender.send(data, peer);
      },
      release: async () => {
        if (released) return;
        released = true;
        sender.close();
        await this.link.request("Listener.Release", { instance: holder, listener });
      },
    };
  }
}
