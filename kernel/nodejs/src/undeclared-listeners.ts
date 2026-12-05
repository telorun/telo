import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import { RuntimeError, type ListenerSupplier } from "@telorun/sdk";

/** A resolved root port, as far as this refusal reads it. */
export interface HeldPortReading {
  readonly name: string;
  readonly suppliedBy?: ListenerSupplier;
}

/**
 * `ERR_PORT_LISTENER_UNDECLARED`: each root port the load's analysis marked as
 * reaching no listen endpoint (`marked`) whose socket is held — assigned for a `0`,
 * or held by the host or an ancestor. Nothing could claim the socket, and a server
 * reading the number through a plain port field would bind it itself and fail with
 * `EADDRINUSE`. One error for every such port; undefined when there is none.
 */
export function undeclaredListenerRefusal(
  resolved: readonly HeldPortReading[],
  marked: ReadonlySet<string>,
  declarations: ReadonlyMap<string, ApplicationPortDeclaration>,
): RuntimeError | undefined {
  const lines = resolved
    .filter((port) => port.suppliedBy !== undefined && marked.has(port.name))
    .map((port) => {
      const env = declarations.get(port.name)?.env ?? "";
      const holder = port.suppliedBy === "host" ? "the host holds" : "a kernel holds (the port was supplied 0)";
      return (
        `ports.${port.name}${env ? ` (${env})` : ""} is served from a socket ${holder}, but no listen endpoint ` +
        `reads it (PORT_LISTENER_UNDECLARED): a server reading it through a plain port field would bind the number ` +
        `itself, which the held socket already occupies. Feed ports.${port.name} to a server's endpoint typed Telo.ListenAddress, ` +
        `or supply a concrete port number${env ? ` through ${env}` : ""}.`
      );
    });
  return lines.length === 0 ? undefined : new RuntimeError("ERR_PORT_LISTENER_UNDECLARED", lines.join("\n"));
}
