import type { PortExposure, PortMapping, PortProtocol, RunnerEndpoint } from "../contract.js";

/** A port mapping as it may arrive: a current one, or the older shape whose
 *  `protocol` held the transport and which carried no `exposure`. */
export interface RawPortMapping {
  port: number;
  protocol: string;
  transport?: PortProtocol;
  exposure?: PortExposure;
  publicHosts?: string[];
}

/**
 * Read a mapping by the `/v1` contract. Without `transport` it comes from an
 * older client or kernel: its `protocol` is the transport, `tcp` meaning `http`
 * (a `udp` one names no application protocol, so it keeps the token and routes
 * nowhere), and its exposure is `network`.
 */
export function readPortMapping(raw: RawPortMapping): PortMapping {
  const { publicHosts } = raw;
  const exposure = raw.exposure ?? "network";
  const rest = publicHosts !== undefined ? { publicHosts } : {};
  if (raw.transport !== undefined) {
    return { port: raw.port, protocol: raw.protocol, transport: raw.transport, exposure, ...rest };
  }
  const transport: PortProtocol = raw.protocol === "udp" ? "udp" : "tcp";
  return { port: raw.port, protocol: raw.protocol === "tcp" ? "http" : raw.protocol, transport, exposure, ...rest };
}

/** The mapping of a routed endpoint, which carries only its transport: the
 *  declared mapping of that port when the app has one, else the reading of a
 *  bare transport. */
export function endpointMapping(endpoint: RunnerEndpoint, declared: readonly PortMapping[]): PortMapping {
  const found = declared.find((p) => p.port === endpoint.port && p.transport === endpoint.protocol);
  return found ?? readPortMapping({ port: endpoint.port, protocol: endpoint.protocol });
}

/** A tcp port a network may reach: what a runner routes, dials and publishes. */
export function isExposedTcp(port: Pick<PortMapping, "transport" | "exposure">): boolean {
  return port.transport === "tcp" && port.exposure === "network";
}
