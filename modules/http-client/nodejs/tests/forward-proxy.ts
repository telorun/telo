/** A working forward proxy on loopback: CONNECT tunnels and absolute-form
 *  requests, with optional Basic auth, recording what reached it. */
import { createServer, request as forward, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type Socket } from "node:net";
import type { TlsOptions } from "node:tls";

export interface Reached {
  method: string;
  /** The request target: an authority for CONNECT, an absolute URL otherwise. */
  target: string;
  headers: IncomingHttpHeaders;
}

export interface ForwardProxy {
  port: number;
  reached: Reached[];
  close(): Promise<void>;
}

export interface ForwardProxyOptions {
  /** `user:password` it demands. */
  credentials?: string;
  /** Answer every request with this status instead of serving it. */
  refuse?: number;
  /** Serve the proxy itself over TLS. */
  tls?: TlsOptions;
}

/** The proxy serves only loopback targets, so a test cannot reach beyond the machine. */
function loopbackTarget(target: string): { port: number; path: string } | undefined {
  try {
    const url = new URL(target);
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return undefined;
    return { port: Number(url.port || 80), path: url.pathname + url.search };
  } catch {
    return undefined;
  }
}

export async function startForwardProxy(options: ForwardProxyOptions = {}): Promise<ForwardProxy> {
  const reached: Reached[] = [];
  const sockets = new Set<Socket>();
  const refusalOf = (headers: IncomingHttpHeaders): number | undefined => {
    if (options.refuse !== undefined) return options.refuse;
    if (options.credentials === undefined) return undefined;
    const expected = `Basic ${Buffer.from(options.credentials).toString("base64")}`;
    return headers["proxy-authorization"] === expected ? undefined : 407;
  };

  const server: Server = options.tls ? createTlsServer(options.tls) : createServer();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("request", (request, response) => {
    reached.push({ method: request.method!, target: request.url!, headers: request.headers });
    const refused = refusalOf(request.headers);
    if (refused !== undefined) {
      response.writeHead(refused).end();
      return;
    }
    const { "proxy-authorization": unused, ...headers } = request.headers;
    const target = loopbackTarget(request.url!);
    if (target === undefined) {
      response.writeHead(403).end();
      return;
    }
    // The host is fixed: this proxy only ever reaches the machine it runs on.
    const upstream = forward({ host: "127.0.0.1", port: target.port, path: target.path, method: request.method, headers }, (answer) => {
      response.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(response);
    });
    upstream.on("error", () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  server.on("connect", (request, client: Socket) => {
    reached.push({ method: "CONNECT", target: request.url!, headers: request.headers });
    client.on("error", () => client.destroy());
    const refused = refusalOf(request.headers);
    if (refused !== undefined) {
      client.end(`HTTP/1.1 ${refused} Refused\r\ncontent-length: 0\r\n\r\n`);
      return;
    }
    const target = new URL(`http://${request.url}`);
    const upstream = connect(Number(target.port || 80), target.hostname, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    reached,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
