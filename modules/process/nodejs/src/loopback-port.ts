import type { Clock } from "@telorun/sdk";
import { connect } from "node:net";

const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1"];
/** A loopback connection is answered at once; one that is not has met a firewall or a full backlog. */
const CONNECT_TIMEOUT_MS = 1_000;

/** Whether something accepts a TCP connection on `port` of the loopback interface, over IPv4 or IPv6. */
export async function acceptsConnections(port: number, clock: Clock): Promise<boolean> {
  const answers = await Promise.all(LOOPBACK_ADDRESSES.map((host) => accepts(host, port, clock)));
  return answers.includes(true);
}

function accepts(host: string, port: number, clock: Clock): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (accepted: boolean) => {
      disarm();
      socket.destroy();
      resolve(accepted);
    };
    const disarm = clock.schedule(CONNECT_TIMEOUT_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    // Every refusal says the same thing here: nothing accepts on this address.
    socket.once("error", () => settle(false));
  });
}
