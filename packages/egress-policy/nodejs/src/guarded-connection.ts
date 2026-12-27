import dns from "node:dns";
import net from "node:net";

import { literalAddress, withoutBrackets } from "./address.js";
import type { Destination, DestinationList } from "./destination-list.js";
import { EgressDeniedError } from "./egress-denied-error.js";
import { localhostAddresses } from "./localhost-names.js";

/** Every address of a name; a rejection is the connection's failure. */
export type ResolveHost = (host: string) => Promise<readonly string[]>;

export interface GuardedConnectionOptions {
  /** The operating system's resolver when absent. */
  resolve?: ResolveHost;
  /** Ends an attempt that has not connected yet, with its reason. */
  signal?: AbortSignal;
  /** The address of this machine to connect from. */
  localAddress?: string;
}

/**
 * Opens a TCP connection to `destination` when `list` admits it. Its name is resolved once, every
 * address judged, and only those addresses dialled, so a name that answers otherwise a moment later
 * leads nowhere else.
 *
 * @throws {EgressDeniedError} before anything is dialled, when one address is not admitted
 */
export async function connectGuarded(
  destination: Destination,
  list: DestinationList,
  { resolve = systemResolve, signal, localAddress }: GuardedConnectionOptions = {},
): Promise<net.Socket> {
  signal?.throwIfAborted();
  const host = withoutBrackets(destination.host);
  const literal = literalAddress(host);
  const addresses =
    literal !== undefined ? [literal] : (localhostAddresses(host) ?? (await unlessAborted(resolve(host), signal)));
  const refused = list.refusedAddress(destination, addresses);
  if (refused !== undefined) throw new EgressDeniedError(host, refused);
  if (addresses.length === 0) {
    throw Object.assign(new Error(`${host} has no address.`), { code: "ENOTFOUND", hostname: host });
  }

  const judged = addresses.map((address) => ({ address, family: net.isIP(address) }));
  return new Promise((connected, failed) => {
    const socket = net.connect({
      // A socket asks no lookup for an address, whose zone it needs.
      host: literal === undefined || net.isIP(host) !== 0 ? host : literal,
      port: destination.port,
      localAddress,
      lookup: (_host, options, answer) => {
        if (options.all) answer(null, judged);
        else answer(null, judged[0]!.address, judged[0]!.family);
      },
    });
    const abort = () => void socket.destroy(signal!.reason);
    const settle = () => {
      signal?.removeEventListener("abort", abort);
      socket.off("connect", onConnect);
      socket.off("error", onError);
    };
    const onConnect = () => {
      settle();
      connected(socket);
    };
    const onError = (err: Error) => {
      settle();
      failed(err);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** As `net.connect` itself asks. Read off `dns` per call: a host may replace the process's lookup. */
const systemResolve: ResolveHost = async (host) =>
  (await dns.promises.lookup(host, { all: true, hints: dns.ADDRCONFIG })).map(({ address }) => address);

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
