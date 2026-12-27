import { inRange, isPublic, literalAddress, readAddress, readRange, type AddressRange } from "./address.js";
import { localhostAddresses } from "./localhost-names.js";

/** Where a connection is asked to go, the host as the caller names it. */
export interface Destination {
  host: string;
  port: number;
}

/** What a host says before any name is resolved: `unresolved` is a name no entry holds. */
export type WrittenVerdict =
  | { verdict: "admitted" }
  | { verdict: "refused"; address: string }
  | { verdict: "unresolved" };

type Entry =
  | { admits: "public" }
  | { admits: "name"; name: string; port?: number }
  | { admits: "beneath"; suffix: string }
  | { admits: "range"; range: AddressRange; port?: number };

/** An entry no destination list can hold. */
export class DestinationEntryError extends Error {
  constructor(readonly entry: string) {
    super(
      `'${entry}' is not a destination: write 'public', a host, 'host:port', '*.suffix', an IP address or a CIDR range.`,
    );
    this.name = "DestinationEntryError";
  }
}

const NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
/** A last label a URL reads as part of an IPv4 address, so no name ends in one. */
const NUMERIC_END = /(^|\.)([0-9]+|0x[0-9a-f]*)$/;

/**
 * The destinations that may be connected to. A host is admitted when an entry holds its name, or
 * when every address it resolves to is held by some entry.
 */
export class DestinationList {
  private constructor(private readonly entries: readonly Entry[]) {}

  /** @throws {DestinationEntryError} for an entry outside the grammar */
  static of(entries: readonly string[]): DestinationList {
    if (entries.length === 0) throw new TypeError("A destination list needs at least one entry.");
    return new DestinationList(entries.map(readEntry));
  }

  /** The first of the addresses `destination` resolves to that keeps it from being connected to. */
  refusedAddress(destination: Destination, addresses: readonly string[]): string | undefined {
    if (this.admitsName(destination)) return undefined;
    return addresses.find((address) => !this.admitsAddress(address, destination.port));
  }

  /** The verdict on the host as written, for a destination whose name another host resolves. */
  judgeWritten(destination: Destination): WrittenVerdict {
    const literal = literalAddress(destination.host);
    const known = literal === undefined ? localhostAddresses(destination.host) : [literal];
    const refused = this.refusedAddress(destination, known ?? []);
    if (refused !== undefined) return { verdict: "refused", address: refused };
    return { verdict: known || this.admitsName(destination) ? "admitted" : "unresolved" };
  }

  private admitsName({ host, port }: Destination): boolean {
    if (literalAddress(host) !== undefined) return false;
    const name = host.toLowerCase().replace(/\.$/, "");
    return this.entries.some((entry) => {
      if (entry.admits === "name") return entry.name === name && (entry.port ?? port) === port;
      return entry.admits === "beneath" && name.length > entry.suffix.length && name.endsWith(entry.suffix);
    });
  }

  private admitsAddress(address: string, port: number): boolean {
    const bytes = readAddress(address);
    if (!bytes) return false;
    return this.entries.some((entry) => {
      if (entry.admits === "public") return isPublic(bytes);
      return entry.admits === "range" && inRange(bytes, entry.range) && (entry.port ?? port) === port;
    });
  }
}

/** Every public address, and nothing else. */
export const PUBLIC_DESTINATIONS = DestinationList.of(["public"]);

function readEntry(written: string): Entry {
  const entry = written.toLowerCase();
  if (entry === "public") return { admits: "public" };
  const refused = new DestinationEntryError(written);
  if (/[^a-z0-9_.:/[\]*-]/.test(entry)) throw refused;

  const [, network, bits] = /^([^/]*)\/(\d{1,3})$/.exec(entry) ?? [];
  if (network !== undefined) {
    const prefix = Number(bits);
    const range = prefix <= (network.includes(":") ? 128 : 32) ? readRange(network, prefix) : undefined;
    if (!range) throw refused;
    return { admits: "range", range };
  }

  // An IPv6 address without brackets has no port and stays whole.
  const [, host, portText] = /^(\[.*\]|[^:]+)(?::(\d{1,5}))?$/.exec(entry) ?? [undefined, entry];
  const port = portText === undefined ? undefined : Number(portText);
  if (port !== undefined && (port < 1 || port > 65535)) throw refused;
  const literal = literalAddress(host);
  if (literal !== undefined) return { admits: "range", range: readRange(literal, 128)!, port };

  const beneath = host.startsWith("*.") && port === undefined;
  const name = host.slice(beneath ? 2 : 0).replace(/\.$/, "");
  if (!NAME.test(name) || NUMERIC_END.test(name)) throw refused;
  return beneath ? { admits: "beneath", suffix: `.${name}` } : { admits: "name", name, port };
}
