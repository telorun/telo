import * as http from "node:http";
import { RuntimeError } from "@telorun/sdk";

/** The host value naming the address the root kernel answers `GET /readyz` on. */
export const HEALTH_LISTEN_HOST_VALUE = "TELO_HOST_HEALTH_LISTEN";

/** What `GET /readyz` answers: `503` until the boot targets have run and from the moment teardown begins. */
export type Readiness = "starting" | "ready" | "stopping";

export interface HealthAddress {
  /** Absent for a host-less `:<port>`: every address family the machine has. */
  host?: string;
  port: number;
}

const QUOTED_LENGTH = 64;
const HOST_LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function invalid(value: string, reason: string): RuntimeError {
  const quoted = value.length > QUOTED_LENGTH ? `${value.slice(0, QUOTED_LENGTH)}…` : value;
  return new RuntimeError(
    "ERR_HEALTH_LISTEN_INVALID",
    `Host value ${HEALTH_LISTEN_HOST_VALUE} is ${JSON.stringify(quoted)}, which is not a listen address: ${reason}. ` +
      `Write <host>:<port> or :<port> with a port from 1 to 65535, such as 0.0.0.0:8080, [::1]:8080 or :8080, or unset it.`,
  );
}

function validHost(host: string): boolean {
  const v4 = IPV4.exec(host);
  if (v4) return v4.slice(1).every((octet) => Number(octet) <= 255);
  return host.split(".").every((label) => HOST_LABEL.test(label));
}

/** The address a host value names: `<host>:<port>` (an IPv6 host bracketed) or a host-less `:<port>`, port 1 to 65535. */
export function parseHealthAddress(value: string): HealthAddress {
  const colon = value.lastIndexOf(":");
  if (colon === -1) throw invalid(value, "it has no port");
  const rawHost = value.slice(0, colon);
  const rawPort = value.slice(colon + 1);
  if (!/^\d{1,5}$/.test(rawPort)) throw invalid(value, "the port is not a number from 1 to 65535");
  const port = Number(rawPort);
  if (port < 1 || port > 65535) {
    throw invalid(value, port === 0 ? "port 0 is refused, since nobody could learn the port it bound" : "the port is out of range");
  }
  if (rawHost.startsWith("[")) {
    if (!rawHost.endsWith("]")) throw invalid(value, "the bracketed host is not closed");
    const inner = rawHost.slice(1, -1);
    if (!inner.includes(":") || !/^[0-9A-Fa-f:.]+$/.test(inner)) throw invalid(value, "the bracketed host is not an IPv6 address");
    return { host: inner, port };
  }
  if (rawHost === "") return { port };
  if (rawHost.includes(":")) throw invalid(value, "an IPv6 host is written in brackets");
  if (!validHost(rawHost)) throw invalid(value, "the host is not an IP address or a host name");
  return { host: rawHost, port };
}

/**
 * The listener a host asks the root kernel for: it answers `GET` / `HEAD /readyz`
 * `503` until the boot targets have run, `200` while the application serves and
 * `503` again from teardown until the kernel has stopped. It is never a kernel
 * hold, so it keeps no process alive.
 */
export class ReadinessListener {
  private state: Readiness = "starting";
  private readonly server = http.createServer((request, response) => {
    const url = (request.url ?? "").split("?", 1)[0];
    if (url !== "/readyz") {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    const ready = this.state === "ready";
    response.writeHead(ready ? 200 : 503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : ready ? "ready\n" : `${this.state}\n`);
  });

  private constructor(private readonly value: string) {}

  /** Read `TELO_HOST_HEALTH_LISTEN` from `env` and listen there; none when it is unset. */
  static async open(env: Record<string, string | undefined>): Promise<ReadinessListener | undefined> {
    const value = env[HEALTH_LISTEN_HOST_VALUE];
    if (value === undefined) return undefined;
    const address = parseHealthAddress(value);
    const listener = new ReadinessListener(value);
    await listener.listen(address);
    return listener;
  }

  private listen(address: HealthAddress): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", (err: NodeJS.ErrnoException) => {
        reject(
          new RuntimeError(
            "ERR_HEALTH_LISTEN_UNAVAILABLE",
            `Host value ${HEALTH_LISTEN_HOST_VALUE} is ${JSON.stringify(this.value)}, and nothing can listen there ` +
              `(${err.code ?? err.message}). Free the address or name another.`,
          ),
        );
      });
      // With no host Node binds `::` dual-stack and falls back to IPv4 where IPv6 is unavailable.
      const onListening = () => {
        this.server.unref();
        resolve();
      };
      if (address.host === undefined) this.server.listen(address.port, onListening);
      else this.server.listen(address.port, address.host, onListening);
    });
  }

  set(state: Readiness): void {
    this.state = state;
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }
}
