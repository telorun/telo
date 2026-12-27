import { egressDenialOf } from "@telorun/egress-policy";
import type { ResourceContext } from "@telorun/sdk";
import { randomBytes, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";
import type { EgressGate } from "./egress-gate.js";
import type { OriginRules } from "./origin-rules.js";

const CHALLENGE = 'Basic realm="browser"';
/** The proxy answers this itself; `.invalid` names no host. */
const ADMISSION_URL = "http://admission.invalid/";

/** An agent asks this of itself for each connection, and takes the answer late. */
interface ConnectingAgent {
  createConnection: (to: { host: string; port: string | number }, opened: (err: Error | null, socket?: net.Socket) => void) => void;
}

/**
 * The way out for a browser whose pages may not reach everything: a forward proxy on the
 * loopback address that refuses the origins the rules refuse, then every connection
 * `egress` does. Playwright's own request interception never sees a redirect, so it
 * cannot keep a page from an address an allowed one redirects to; every connection the
 * browser opens passes here.
 *
 * The loopback address is every local process's, so only a request carrying
 * {@link credentials}, made anew at each start and known to the browser alone, is served.
 */
export class OriginProxy {
  private readonly agent = new http.Agent({ keepAlive: true });
  private readonly sockets = new Set<net.Socket>();
  private readonly stopping = new AbortController();
  readonly credentials = { username: randomBytes(12).toString("base64url"), password: randomBytes(24).toString("base64url") };
  private readonly authorization = Buffer.from(
    `Basic ${Buffer.from(`${this.credentials.username}:${this.credentials.password}`).toString("base64")}`,
  );

  private constructor(
    private readonly server: http.Server,
    private readonly rules: OriginRules,
    private readonly egress: EgressGate,
    private readonly log: ResourceContext["log"],
  ) {
    (this.agent as unknown as ConnectingAgent).createConnection = ({ host, port }, opened) => {
      egress.connect({ host, port: Number(port) }, this.stopping.signal).then((socket) => opened(null, socket.setNoDelay(true)), opened);
    };
    server.on("connection", (socket) => this.track(socket));
    server.on("request", (request, response) => this.forward(request, response));
    server.on("connect", (request, client, head) => this.tunnel(request, client as net.Socket, head));
  }

  static async start(rules: OriginRules, egress: EgressGate, log: ResourceContext["log"]): Promise<OriginProxy> {
    const server = http.createServer();
    const proxy = new OriginProxy(server, rules, egress, log);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => log.error("The browser's proxy failed.", {}, { error: err }));
    return proxy;
  }

  /** A page loading this has its browser asked for the credential and answer. */
  readonly admissionUrl = ADMISSION_URL;

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.sockets) socket.destroy();
    this.agent.destroy();
    await closed;
  }

  /** A plain `http://` request. A refused or failed one is a dropped connection: an answer
   *  of the proxy's own would reach the page as the site's. */
  private forward(request: http.IncomingMessage, response: http.ServerResponse): void {
    const drop = (): void => void request.socket.destroy();
    response.on("error", drop);
    if (!this.authorized(request)) {
      return void response.writeHead(407, { "proxy-authenticate": CHALLENGE, "content-length": "0" }).end();
    }
    if (request.url === ADMISSION_URL) {
      return void response.writeHead(200, { "content-type": "text/html", "content-length": "0", "cache-control": "no-store" }).end();
    }
    const url = URL.canParse(request.url!) ? new URL(request.url!) : undefined;
    if (url?.protocol !== "http:" || !this.rules.permits(url.href)) return drop();
    const upstream = http.request(
      {
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port || 80,
        method: request.method,
        path: url.pathname + url.search,
        headers: withoutHeaders(request.rawHeaders, /^proxy-/i),
        agent: this.agent,
      },
      (answer) => this.relay(answer, response, drop),
    );
    // A switch of protocols nobody asked for, which would otherwise never be answered.
    upstream.on("upgrade", (_answer, socket) => {
      socket.destroy();
      drop();
    });
    upstream.on("error", drop);
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  }

  /** Hand the site's answer to the browser. One the site wrote and this server cannot
   *  (a status or reason HTTP forbids) is a dropped connection too. */
  private relay(answer: http.IncomingMessage, response: http.ServerResponse, drop: () => void): void {
    const discard = (): void => {
      answer.destroy();
      drop();
    };
    answer.on("error", drop);
    // A demand for a proxy credential is this proxy's alone to make.
    if (answer.statusCode === 407) return discard();
    try {
      // The trailers are not passed on, so they are not announced.
      response.writeHead(answer.statusCode!, answer.statusMessage, withoutHeaders(answer.rawHeaders, /^trailer$/i));
      answer.pipe(response);
    } catch (err) {
      this.log.warn("A site's answer could not be passed on to the browser.", {}, { error: err });
      discard();
    }
  }

  /** `https://`, `wss://` and `ws://` traffic. */
  private tunnel(request: http.IncomingMessage, client: net.Socket, head: Buffer): void {
    // The server gives the socket up with no listener, and a client may reset it at any time.
    client.on("error", () => client.destroy());
    if (!this.authorized(request)) return refuseTunnel(client, `407 Proxy Authentication Required\r\nProxy-Authenticate: ${CHALLENGE}`);
    const target = URL.canParse(`tunnel://${request.url}`) ? new URL(`tunnel://${request.url}`) : undefined;
    if (!target?.port || !this.rules.permitsTunnel(target.hostname, target.port)) {
      return refuseTunnel(client, "403 Forbidden");
    }
    const left = new AbortController();
    // `end` is a browser hanging up, for which its half of the connection waits.
    for (const gone of ["end", "close"]) client.on(gone, () => left.abort());
    const destination = { host: target.hostname.replace(/^\[|\]$/g, ""), port: Number(target.port) };
    this.egress.connect(destination, AbortSignal.any([left.signal, this.stopping.signal])).then(
      (upstream) => this.join(client, upstream, head),
      (err: unknown) => (egressDenialOf(err) ? refuseTunnel(client, "403 Forbidden") : client.destroy()),
    );
  }

  private join(client: net.Socket, upstream: net.Socket, head: Buffer): void {
    this.track(upstream);
    // Either end going takes the other with it, which is how the browser learns of it.
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
    if (client.destroyed) return void upstream.destroy();
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  }

  private authorized(request: http.IncomingMessage): boolean {
    const presented = Buffer.from(request.headers["proxy-authorization"] ?? "");
    // The length is the same at every start, so it gives nothing away.
    return presented.length === this.authorization.length && timingSafeEqual(presented, this.authorization);
  }

  private track(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
  }
}

function refuseTunnel(client: net.Socket, status: string): void {
  client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
}

function withoutHeaders(rawHeaders: readonly string[], dropped: RegExp): string[] {
  const kept: string[] = [];
  for (let at = 0; at < rawHeaders.length; at += 2) {
    if (!dropped.test(rawHeaders[at]!)) kept.push(rawHeaders[at]!, rawHeaders[at + 1]!);
  }
  return kept;
}
