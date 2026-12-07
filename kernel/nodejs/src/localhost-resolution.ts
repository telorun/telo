import dns, { type LookupAddress } from "node:dns";
import { syncBuiltinESMExports } from "node:module";

/**
 * `localhost` and every name beneath it resolve to loopback without a resolver
 * call (RFC 6761 §6.3; `kernel/specs/localhost-names.md`), for every outbound
 * connection made in this process: net, tls, http, `fetch` and WebSocket clients
 * all resolve through `dns.lookup`, so replacing it — and `dns.promises.lookup` —
 * is the one seam. Every other name, and every malformed call, goes to the
 * original lookup unchanged.
 */

const LOOPBACK: readonly LookupAddress[] = [
  { address: "127.0.0.1", family: 4 },
  { address: "::1", family: 6 },
];

const SUFFIX = ".localhost";
const INSTALLED = Symbol.for("telo.localhostResolution");

/** `localhost`, or a name ending `.localhost` with a label before it; ASCII case-insensitive, one trailing dot tolerated. */
export function isLocalhostName(hostname: string): boolean {
  const trimmed = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  const name = trimmed.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return name === "localhost" || (name.length > SUFFIX.length && name.endsWith(SUFFIX));
}

/** The loopback addresses `hostname` resolves to, in order of preference, or `undefined` when a resolver answers it. */
export function localhostAddresses(hostname: string): readonly string[] | undefined {
  return isLocalhostName(hostname) ? LOOPBACK.map((entry) => entry.address) : undefined;
}

type LookupOptions = { family?: unknown; all?: unknown; order?: unknown; verbatim?: unknown };

/** The answers for a lookup's options, or `undefined` for options the original lookup must judge. */
function loopbackAnswers(options: unknown): { all: boolean; answers: LookupAddress[] } | undefined {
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
  const ordered = read.order === "ipv6first" ? [...LOOPBACK].reverse() : [...LOOPBACK];
  return {
    all: read.all === true,
    answers: ordered.filter((entry) => family === 0 || entry.family === family).map((entry) => ({ ...entry })),
  };
}

type Lookup = (...args: unknown[]) => unknown;

/** `dns.lookup` answering localhost names itself and handing every other call to `fallback`. */
export function localhostLookup(fallback: Lookup): Lookup {
  return function lookup(this: unknown, ...args: unknown[]) {
    const [hostname, options, callback] = args;
    const done = typeof options === "function" ? options : callback;
    const reading = typeof options === "function" ? undefined : options;
    const resolved =
      typeof hostname === "string" && typeof done === "function" && isLocalhostName(hostname)
        ? loopbackAnswers(reading)
        : undefined;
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
    const resolved = typeof hostname === "string" && isLocalhostName(hostname) ? loopbackAnswers(options) : undefined;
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
