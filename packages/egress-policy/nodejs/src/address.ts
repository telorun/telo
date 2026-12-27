import { isIP } from "node:net";

/** An address in network byte order: 4 bytes, or 16. */
export type AddressBytes = readonly number[];

/** The addresses sharing the first `prefix` bits of `network`. */
export interface AddressRange {
  network: AddressBytes;
  prefix: number;
}

/** `::ffff:0:0/96`, `64:ff9b::/96` and `2002::/16`: how many bits stand before the IPv4 address. */
const EMBEDDING = [
  { block: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff], bits: 96 },
  { block: [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], bits: 96 },
  { block: [0x20, 0x02], bits: 16 },
];

/** The IPv4 ranges that are not public, 168.63.129.16 being Azure's host endpoint. */
const NOT_PUBLIC_IPV4 = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "168.63.129.16/32",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
].map(knownRange);

/** The only IPv6 block holding public addresses, and the ranges of it that are not. */
const GLOBAL_UNICAST = knownRange("2000::/3");
const NOT_PUBLIC_IPV6 = ["2001::/23", "2001:db8::/32", "3fff::/20"].map(knownRange);

/** Whether `address` is on the public internet. One that cannot be read is not. */
export function isPublicAddress(address: string): boolean {
  const bytes = readAddress(address);
  return bytes !== undefined && isPublic(bytes);
}

export function isPublic(bytes: AddressBytes): boolean {
  if (bytes.length === 4) return !NOT_PUBLIC_IPV4.some((range) => inRange(bytes, range));
  return inRange(bytes, GLOBAL_UNICAST) && !NOT_PUBLIC_IPV6.some((range) => inRange(bytes, range));
}

export function inRange(bytes: AddressBytes, { network, prefix }: AddressRange): boolean {
  return (
    bytes.length === network.length &&
    network.every((byte, at) => {
      const ignored = 8 - Math.min(8, Math.max(0, prefix - at * 8));
      return byte >> ignored === bytes[at]! >> ignored;
    })
  );
}

/** The bytes an address is judged by: without its zone, and an IPv4 address where the IPv6 one
 *  carries it. `undefined` when `text` is no address. */
export function readAddress(text: string): AddressBytes | undefined {
  return readRange(text, 128)?.network;
}

/** The range of the addresses sharing the first `prefix` bits of `text`; one inside a block that
 *  carries IPv4 addresses is the IPv4 range it carries. */
export function readRange(text: string, prefix: number): AddressRange | undefined {
  const address = withoutZone(text);
  const family = isIP(address);
  if (family === 0) return undefined;
  if (family === 4) return { network: address.split(".").map(Number), prefix: Math.min(prefix, 32) };
  const network = ipv6Bytes(address);
  const embedding = EMBEDDING.find(({ block }) => block.every((byte, at) => byte === network[at]));
  if (!embedding || prefix < embedding.bits) return { network, prefix };
  const { bits } = embedding;
  return { network: network.slice(bits / 8, bits / 8 + 4), prefix: Math.min(prefix - bits, 32) };
}

/** The address a host is written as, in the form a URL spells it, or `undefined` for a name. The
 *  IPv4 forms a resolver reads as an address are addresses too: `2130706433`, `0x7f.1`, `0177.0.0.1`. */
export function literalAddress(host: string): string | undefined {
  const address = withoutZone(withoutBrackets(host));
  const family = isIP(address);
  if (family === 4) return address;
  if (family === 6) return withoutBrackets(new URL(`http://[${address}]`).hostname);
  if (!/^[0-9a-fx.]+$/i.test(address) || !URL.canParse(`http://${address}`)) return undefined;
  const { hostname } = new URL(`http://${address}`);
  return isIP(hostname) === 4 ? hostname : undefined;
}

/** An IPv6 address without the brackets a URL writes it in; any other text unchanged. */
export function withoutBrackets(host: string): string {
  return host.replace(/^\[([^\]:]*:[^\]]*)\]$/, "$1");
}

function withoutZone(address: string): string {
  return address.includes(":") ? address.replace(/%.*$/s, "") : address;
}

function ipv6Bytes(address: string): number[] {
  const [head, tail] = withoutBrackets(new URL(`http://[${address}]`).hostname).split("::");
  const groups = (part: string | undefined): number[] => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const [first, last] = [groups(head), groups(tail)];
  const zeros = new Array<number>(8 - first.length - last.length).fill(0);
  return [...first, ...zeros, ...last].flatMap((group) => [group >> 8, group & 0xff]);
}

function knownRange(cidr: string): AddressRange {
  const [network, prefix] = cidr.split("/") as [string, string];
  return readRange(network, Number(prefix))!;
}
