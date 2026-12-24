import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import { RuntimeError, type ListenerSupplier } from "@telorun/sdk";

/** A resolved root port, as far as this refusal reads it. */
export interface HeldPortReading {
  readonly name: string;
  readonly suppliedBy?: ListenerSupplier;
}

/**
 * `ERR_PORT_LISTENER_UNDECLARED`: each root port the load's analysis marked as
 * reaching no listen endpoint (`marked`) whose socket is held by the host or by a
 * parent application. Nothing could claim the socket, and a server reading the
 * number through a plain port field would bind it itself and fail with
 * `EADDRINUSE`. A `0` supplied to this application itself is never such a port: it
 * is given a free number nothing holds. One error for every such port; undefined
 * when there is none.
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
      const head = `ports.${port.name}${env ? ` (${env})` : ""}`;
      const fix =
        port.suppliedBy === "host"
          ? `Feed ports.${port.name} to a server's endpoint typed Telo.ListenAddress.`
          : `Feed ports.${port.name} to a server's endpoint typed Telo.ListenAddress, or supply 0 to this ` +
            `application itself instead of forwarding the parent's own port, and read the number it was ` +
            `given from status.ports.`;
      const holder = port.suppliedBy === "host" ? "the host holds" : "a parent application holds";
      return (
        `${head} is served from a socket ${holder}, but no listen endpoint reads it: a server reading it ` +
        `through a plain port field would bind the number itself, which the held socket already occupies. ${fix}`
      );
    });
  return lines.length === 0 ? undefined : new RuntimeError("ERR_PORT_LISTENER_UNDECLARED", lines.join("\n"));
}
