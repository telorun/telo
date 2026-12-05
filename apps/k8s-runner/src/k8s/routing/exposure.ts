import type { PortMapping } from "@telorun/runner-core";

/** How a routing layer reaches a port's backend. */
export type Backend = "http" | "https" | "grpc";

/**
 * The routing table of this runner: which backend a layer routes a port to, or
 * `undefined` when it routes none. A runner does not expose a protocol token it
 * does not know, and a `local` or non-tcp port is never routed. A layer that
 * cannot reach a backend over TLS (a plain HTTPRoute) reads `https`, and `grpc`
 * which needs the backend-protocol annotation, as unknown tokens.
 */
export function backendFor(
  port: Pick<PortMapping, "protocol" | "transport" | "exposure">,
  layer: "ingress" | "gateway" | undefined,
): Backend | undefined {
  if (layer === undefined || port.exposure !== "network" || port.transport !== "tcp") return undefined;
  switch (port.protocol) {
    case "http":
      return "http";
    case "https":
    case "grpc":
      return layer === "ingress" ? port.protocol : undefined;
    default:
      return undefined;
  }
}
