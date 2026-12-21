import { BlockList, isIP } from "node:net";

/** Whether a URL goes direct, by the client's `noProxy` entries: `host`,
 *  `host:port`, `*.suffix` (any depth, never the apex), an IP literal or a CIDR
 *  range. Matched against the URL's host as written; no name is resolved. */
export function noProxyMatcher(entries: readonly string[]): (url: URL) => boolean {
  const addresses = new BlockList();
  const hosts = new Set<string>();
  const hostPorts = new Set<string>();
  const suffixes: string[] = [];

  for (const entry of entries.map((item) => item.toLowerCase())) {
    const bracketed = /^\[(.*)\](?::(\d+))?$/.exec(entry);
    const literal = bracketed ? bracketed[1] : entry;
    if (bracketed?.[2] !== undefined) {
      hostPorts.add(`${canonicalIpv6(literal)}:${Number(bracketed[2])}`);
    } else if (literal.includes("/")) {
      const [network, prefix] = literal.split("/");
      addresses.addSubnet(network, Number(prefix), isIP(network) === 6 ? "ipv6" : "ipv4");
    } else if (isIP(literal) !== 0) {
      addresses.addAddress(literal, isIP(literal) === 6 ? "ipv6" : "ipv4");
    } else if (literal.startsWith("*.")) {
      suffixes.push(literal.slice(1));
    } else {
      const port = /^(.*):(\d+)$/.exec(literal);
      if (port) hostPorts.add(`${port[1]}:${Number(port[2])}`);
      else hosts.add(literal);
    }
  }

  return (url) => {
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (hosts.has(host) || hostPorts.has(`${host}:${port}`)) return true;
    const family = isIP(host);
    if (family !== 0) return addresses.check(host, family === 6 ? "ipv6" : "ipv4");
    return suffixes.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  };
}

/** An IPv6 address as a URL's host spells it. */
function canonicalIpv6(address: string): string {
  return new URL(`http://[${address}]`).hostname.slice(1, -1);
}
