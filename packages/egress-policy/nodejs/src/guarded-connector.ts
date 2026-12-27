import type { ConnectionOptions } from "node:tls";
// The file, not the package name: Bun answers `undici` with a stand-in that ignores `connect`.
import { buildConnector, errors } from "undici/index.js";

import { withoutBrackets } from "./address.js";
import type { DestinationList } from "./destination-list.js";
import { connectGuarded, type ResolveHost } from "./guarded-connection.js";

const CONNECT_TIMEOUT = 10_000;
const KEEP_ALIVE_PROBE = 60_000;

/** The TLS settings of a connection, and what undici's own connector takes beside them. What would
 *  choose the address is not among them. */
export interface GuardedConnectorOptions
  extends Omit<ConnectionOptions, "host" | "port" | "path" | "socket" | "lookup" | "timeout"> {
  /** The operating system's resolver when absent. */
  resolve?: ResolveHost;
  /** Milliseconds to resolve the name, connect and complete the TLS handshake; 10 seconds when
   *  absent, no bound when 0. */
  timeout?: number;
  allowH2?: boolean;
  maxCachedSessions?: number;
  /** On when absent, first probed after `keepAliveInitialDelay` (60 seconds). */
  keepAlive?: boolean;
  keepAliveInitialDelay?: number;
}

/**
 * The `connect` of an undici `Agent` or `Pool` whose every connection is judged by `list` as it
 * opens. The certificate and the `Host` header are held to the name asked for.
 */
export function guardedConnector(list: DestinationList, options: GuardedConnectorOptions = {}): buildConnector.connector {
  const { resolve, timeout = CONNECT_TIMEOUT, keepAlive = true, keepAliveInitialDelay = KEEP_ALIVE_PROBE, ...tls } = options;
  const secure = buildConnector({ ...tls, keepAlive, keepAliveInitialDelay, timeout: 0 });

  return (request, callback) => {
    const port = Number(request.port) || (request.protocol === "https:" ? 443 : 80);
    const host = withoutBrackets(request.hostname);
    // One deadline over resolving, connecting and the TLS handshake.
    const deadline = new AbortController();
    const timer = timeout
      ? setTimeout(
          () => deadline.abort(new errors.ConnectTimeoutError(`Connecting to ${host}:${port} took longer than ${timeout}ms.`)),
          timeout,
        )
      : undefined;
    const settle: buildConnector.Callback = (...outcome) => {
      clearTimeout(timer);
      callback(...outcome);
    };
    connectGuarded({ host, port }, list, {
      resolve,
      signal: deadline.signal,
      localAddress: request.localAddress ?? undefined,
    }).then(
      (socket) => {
        if (request.protocol !== "https:") {
          socket.setKeepAlive(keepAlive, keepAliveInitialDelay).setNoDelay(true);
          return settle(null, socket);
        }
        deadline.signal.addEventListener("abort", () => socket.destroy(deadline.signal.reason), { once: true });
        try {
          secure({ ...request, httpSocket: socket }, settle);
        } catch (err) {
          // TLS settings that cannot be read are thrown before the handshake.
          socket.destroy();
          settle(err as Error, null);
        }
      },
      (err: Error) => settle(err, null),
    );
  };
}
