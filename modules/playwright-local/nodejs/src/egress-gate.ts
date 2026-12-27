import { type Destination, DestinationList, connectGuarded, egressDenialOf } from "@telorun/egress-policy";
import { ERR_PLAYWRIGHT_EGRESS_DENIED } from "@telorun/playwright";
import type { ResourceContext } from "@telorun/sdk";
import { once } from "node:events";
import * as net from "node:net";

/** How many refused destinations are remembered; a page may ask for any number. */
const KEPT_REFUSALS = 1000;
const DEFAULT_PORTS: Record<string, string> = { "http:": "80", "https:": "443" };

/** A place in the order connections were asked for. */
export type Moment = number;

/**
 * Where the browsers of a host may connect, judged on the addresses dialled. A browser is
 * never told why its connection failed, so the refusals are remembered here for whoever
 * sees its page fail.
 */
export class EgressGate {
  private readonly list: DestinationList | undefined;
  /** When each destination was last refused, the latest last. */
  private readonly refusals = new Map<string, Moment>();
  private moment: Moment = 0;

  constructor(
    egress: readonly string[] | undefined,
    private readonly log: Pick<ResourceContext["log"], "warn">,
  ) {
    this.list = egress && DestinationList.of(egress);
  }

  /** Whether any destination is refused at all. */
  get restrict(): boolean {
    return this.list !== undefined;
  }

  /** A TCP connection to `destination`; an `EgressDeniedError` when it is not admitted. */
  async connect(destination: Destination, signal: AbortSignal): Promise<net.Socket> {
    if (!this.list) return connectAnywhere(destination, signal);
    try {
      return await connectGuarded(destination, this.list, { signal });
    } catch (err) {
      const denial = egressDenialOf(err);
      if (denial) this.refused(destination, denial.address);
      throw err;
    }
  }

  now(): Moment {
    return this.moment;
  }

  /** Whether a connection to where `url` leads was refused after `moment`. */
  refusedSince(url: string, moment: Moment): boolean {
    const { protocol, hostname, port } = new URL(url);
    const refusal = this.refusals.get(keyOf(hostname, port || DEFAULT_PORTS[protocol]));
    return refusal !== undefined && refusal > moment;
  }

  /** The address goes to this record alone: a failure may reach whoever chose the page. */
  private refused({ host, port }: Destination, address: string): void {
    this.log.warn("The host's egress list does not admit the destination; the browser's connection was refused", {
      "error.type": ERR_PLAYWRIGHT_EGRESS_DENIED,
      "server.address": host,
      "server.port": port,
      "network.peer.address": address,
    });
    const key = keyOf(host, port);
    this.refusals.delete(key);
    this.refusals.set(key, ++this.moment);
    if (this.refusals.size > KEPT_REFUSALS) this.refusals.delete(this.refusals.keys().next().value!);
  }
}

async function connectAnywhere({ host, port }: Destination, signal: AbortSignal): Promise<net.Socket> {
  signal.throwIfAborted();
  const socket = net.connect({ host, port });
  try {
    await once(socket, "connect", { signal });
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

/** One spelling of a destination, whichever of the proxy and the page names it. */
function keyOf(host: string, port: string | number | undefined): string {
  return `${host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")} ${port}`;
}
