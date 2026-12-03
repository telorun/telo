import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { TenRequestHost, type FixtureHostOptions } from "./ten-request-host.js";

export interface ListeningHost {
  readonly host: TenRequestHost;
  readonly address: string;
  readonly token: string;
  close(): Promise<void>;
}

/** Serves a host on a loopback port; `make` builds it once its address is known. */
export async function listen<Host extends { handle(request: Request): Promise<Response> }>(make: (address: string) => Host, port = 0): Promise<{ host: Host; address: string; close(): Promise<void> }> {
  let host: Host | undefined;
  const server = createServer((incoming, outgoing) => {
    serve(host!, incoming, outgoing).catch((error: unknown) => {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end(String(error));
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  host = make(address);
  return {
    host,
    address,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** The ten-request host on a loopback port. */
export async function startFixtureHost(options: Omit<FixtureHostOptions, "address"> & { readonly port?: number } = {}): Promise<ListeningHost> {
  const { host, address, close } = await listen((at) => new TenRequestHost({ ...options, address: at }), options.port);
  return { host, address, token: host.token, close };
}

async function serve(host: { handle(request: Request): Promise<Response> }, incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const body = incoming.method === "GET" || incoming.method === "HEAD" ? null : await whole(incoming);
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) for (const one of [value].flat()) if (one !== undefined) headers.append(name, one);
  const answer = await host.handle(new Request(`http://${incoming.headers.host}${incoming.url}`, { method: incoming.method, headers, body: body as BodyInit | null }));
  answer.headers.forEach((value, name) => outgoing.setHeader(name, value));
  outgoing.writeHead(answer.status);
  if (!answer.body) return void outgoing.end();
  const stream = Readable.fromWeb(answer.body as import("node:stream/web").ReadableStream);
  outgoing.once("close", () => stream.destroy());
  stream.once("error", () => outgoing.destroy()).pipe(outgoing);
}

async function whole(incoming: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
