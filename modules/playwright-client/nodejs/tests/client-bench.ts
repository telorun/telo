import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpClientController } from "@telorun/http-client";
import type { PlaywrightHost } from "@telorun/playwright";
import { type Clock, HOST_CLOCK, NOOP_LOGGER, type ResourceContext, createCancellationSource } from "@telorun/sdk";
import { Host } from "../src/index.js";

export const SESSION = "pws_4kQ9xT2mZr7LbV1nCw8YdE";

export interface Received {
  method: string;
  path: string;
  session: string | string[] | undefined;
  contentType: string | undefined;
  body: Buffer;
}
type Answer = (response: ServerResponse, request: IncomingMessage) => void;

/** A server a test answers for, one request at a time, with everything it received. */
export class WireServer {
  readonly received: Received[] = [];
  /** How each next request is answered; the last one stays for all that follow. */
  answers: Answer[] = [];
  private readonly server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    this.received.push({
      method: request.method!,
      path: request.url!,
      session: request.headers["playwright-session-id"],
      contentType: request.headers["content-type"],
      body: Buffer.concat(chunks),
    });
    const answer = this.answers.length > 1 ? this.answers.shift()! : this.answers[0]!;
    answer(response, request);
  });

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return `127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    if (this.server.listening) await new Promise((resolve) => this.server.close(resolve));
  }
}

export const answering =
  (status: number, body?: unknown, contentType = "application/json"): Answer =>
  (response) =>
    void response.writeHead(status, body === undefined ? {} : { "content-type": contentType }).end(body === undefined ? undefined : JSON.stringify(body));

export const hangingUp: Answer = (_response, request) => void request.socket.destroy();

/** A `PlaywrightClient.Host` through a real `Http.Client` set up as `client`. */
export async function remoteHost(
  client: Record<string, unknown>,
  { clock = HOST_CLOCK, warned, timeout }: { clock?: Clock; warned?: (message: string) => void; timeout?: unknown } = {},
): Promise<PlaywrightHost> {
  const ctx = {
    clock,
    log: { ...NOOP_LOGGER, warn: (message: string) => warned?.(message) },
    resolveRef: (value: unknown) => value,
    createCancellationSource: () => createCancellationSource(clock),
    expandValue: (value: unknown) => value,
    effect: async (_reason: string, body: () => Promise<unknown>) => void (await body()),
  } as unknown as ResourceContext;
  const http = await HttpClientController.create({ metadata: { name: "server" }, ...client }, ctx);
  await http.init(ctx);
  return Host.create({ kind: "Acme.Host", metadata: { name: "browser" }, client: http, timeout }, ctx);
}
