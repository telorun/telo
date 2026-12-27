import dns, { type LookupAddress } from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { isIP } from "node:net";

import { localhostAddresses } from "@telorun/egress-policy";

/**
 * `localhost` and every name beneath it resolve to loopback without a resolver
 * call (RFC 6761 §6.3; `kernel/specs/localhost-names.md`), for every outbound
 * connection made in this process: net, tls, http, `fetch` and WebSocket clients
 * all resolve through `dns.lookup`, so replacing it — and `dns.promises.lookup` —
 * is the one seam. Every other name, and every malformed call, goes to the
 * original lookup unchanged.
 */

const INSTALLED = Symbol.for("telo.localhostResolution");

type LookupOptions = { family?: unknown; all?: unknown; order?: unknown; verbatim?: unknown };

/** The answers for a lookup of `hostname`, or `undefined` when the original lookup must judge it: no
 *  localhost name, or options that are not a lookup's. */
function loopbackAnswers(hostname: unknown, options: unknown): { all: boolean; answers: LookupAddress[] } | undefined {
  const addresses = typeof hostname === "string" ? localhostAddresses(hostname) : undefined;
  if (!addresses) return undefined;
  let read: LookupOptions;
  if (options === undefined || options === null) read = {};
  else if (typeof options === "number") read = { family: options };
  else if (typeof options === "object") read = options as LookupOptions;
  else return undefined;
  if (read.all !== undefined && typeof read.all !== "boolean") return undefined;
  const family =
    read.family === undefined || read.family === 0
      ? 0
      : read.family === 4 || read.family === "IPv4"
        ? 4
        : read.family === 6 || read.family === "IPv6"
          ? 6
          : undefined;
  if (family === undefined) return undefined;
  const loopback: LookupAddress[] = addresses.map((address) => ({ address, family: isIP(address) }));
  const ordered = read.order === "ipv6first" ? loopback.reverse() : loopback;
  return {
    all: read.all === true,
    answers: ordered.filter((entry) => family === 0 || entry.family === family),
  };
}

type Lookup = (...args: unknown[]) => unknown;

/** `dns.lookup` answering localhost names itself and handing every other call to `fallback`. */
export function localhostLookup(fallback: Lookup): Lookup {
  return function lookup(this: unknown, ...args: unknown[]) {
    const [hostname, options, callback] = args;
    const done = typeof options === "function" ? options : callback;
    const reading = typeof options === "function" ? undefined : options;
    const resolved = typeof done === "function" ? loopbackAnswers(hostname, reading) : undefined;
    if (!resolved) return fallback.apply(this, args);
    if (resolved.all) process.nextTick(done as Lookup, null, resolved.answers);
    else process.nextTick(done as Lookup, null, resolved.answers[0].address, resolved.answers[0].family);
    return undefined;
  };
}

/** `dns.promises.lookup` answering localhost names itself and handing every other call to `fallback`. */
export function localhostPromiseLookup(fallback: Lookup): Lookup {
  return function lookup(this: unknown, ...args: unknown[]) {
    const [hostname, options] = args;
    const resolved = loopbackAnswers(hostname, options);
    if (!resolved) return fallback.apply(this, args);
    return Promise.resolve(resolved.all ? resolved.answers : resolved.answers[0]);
  };
}

/**
 * Installs both lookups process-wide, once whichever copy of the kernel asks.
 * `node:dns` named imports are updated too (`syncBuiltinESMExports`).
 */
export function installLocalhostResolution(): void {
  const current = dns.lookup as unknown as Lookup & { [INSTALLED]?: true };
  if (current[INSTALLED]) return;
  const lookup = localhostLookup(current) as Lookup & { [INSTALLED]?: true };
  // `util.promisify(dns.lookup)` reads its own symbols off the function.
  for (const symbol of Object.getOwnPropertySymbols(current)) {
    Object.defineProperty(lookup, symbol, Object.getOwnPropertyDescriptor(current, symbol)!);
  }
  lookup[INSTALLED] = true;
  dns.lookup = lookup as unknown as typeof dns.lookup;
  dns.promises.lookup = localhostPromiseLookup(dns.promises.lookup as unknown as Lookup) as unknown as typeof dns.promises.lookup;
  syncBuiltinESMExports();
}
