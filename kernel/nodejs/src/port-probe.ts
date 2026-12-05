import type { ApplicationPortDeclaration } from "@telorun/analyzer";
import type { Logger } from "@telorun/sdk";
import * as dgram from "node:dgram";
import * as net from "node:net";

/**
 * Whether `port` is already bound on the wildcard address, by binding it once and
 * letting go. The probe is advisory: only "in use" answers true. Any other refusal (a
 * privileged port, a missing address family) means "not known busy" — the server's own
 * bind stays the refusal — and is logged at debug naming the port entry.
 */
export async function isPortInUse(
  declaration: ApplicationPortDeclaration,
  port: number,
  log: Logger,
): Promise<boolean> {
  const socket = declaration.transport === "udp" ? dgram.createSocket("udp4") : net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      const bound = () => {
        socket.off("error", reject);
        resolve();
      };
      if (socket instanceof net.Server) socket.listen({ host: "0.0.0.0", port }, bound);
      else socket.bind({ address: "0.0.0.0", port }, bound);
    });
  } catch (error) {
    if (socket instanceof dgram.Socket) socket.close();
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return true;
    log.debug(
      `the busy-port probe of ports.${declaration.name} (${declaration.transport} ${port}) could not bind ` +
        `and says nothing about it: ${(error as Error).message}`,
      { "server.port": port, "telo.port.key": declaration.name },
      { eventName: "telo.port.probe_failed", error },
    );
    return false;
  }
  await new Promise<void>((resolve) => (socket as net.Server).close(() => resolve()));
  return false;
}
