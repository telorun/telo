import { writeUrlText, type UrlValue } from "@telorun/sdk";
import { EgressDeniedError, type DestinationList } from "@telorun/egress-policy";
import { guardedConnector } from "@telorun/egress-policy/connector";
import { isIP } from "node:net";
import { Agent, buildConnector, Dispatcher, Pool } from "undici";
import { UnlistedProxiedHostError } from "./egress-refusal.js";
import { noProxyMatcher } from "./no-proxy.js";
import { proxyFailureOf, ProxyFailure } from "./proxy-failure.js";
import type { ConnectOptions } from "./tls-material.js";

/** A client's `proxy`, its TLS material already read. */
export interface ProxyRoute {
  url: UrlValue;
  username?: string;
  password?: string;
  noProxy?: string[];
}

/** A client's `egress`, and whether it lists `public`: what admits a name only the proxy resolves. */
export interface ProxiedEgress {
  list: DestinationList;
  admitsPublic: boolean;
}

/** How long a proxy may take to answer CONNECT before its socket is dropped. A
 *  request's own timeout ends the call; this ends the abandoned handshake. */
const CONNECT_ANSWER_TIMEOUT = 30_000;

/**
 * Sends each request — every redirect hop on its own — by the route its origin
 * takes: direct for a `noProxy` host, tunnelled with CONNECT for `https`,
 * forwarded for `http`. Only `Proxy-Authorization` is added for the proxy;
 * nothing of the request goes into CONNECT.
 *
 * With an egress list a direct request is judged as its connection opens, and a proxied
 * one by the host as its URL writes it; the proxy's own address is never judged.
 */
export class ProxyDispatcher extends Dispatcher {
  private readonly bypasses: (url: URL) => boolean;
  private readonly direct: Agent;
  private readonly tunnel: Agent;
  private readonly proxy: Pool;
  private readonly address: string;
  private readonly servername: string;
  private readonly authorization: Record<string, string>;
  /** CONNECT handshakes the proxy has not answered yet. */
  private readonly handshakes = new Set<AbortController>();

  constructor(
    route: ProxyRoute,
    originTls: ConnectOptions = {},
    proxyTls: ConnectOptions = {},
    private readonly egress?: ProxiedEgress,
  ) {
    super();
    const url = new URL(writeUrlText(route.url));
    const host = url.hostname.replace(/^\[|\]$/g, "");
    this.address = `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;
    // Named explicitly: a forwarded request's Host is the origin's, and it must
    // not become the name the proxy's certificate is checked against.
    this.servername = proxyTls.servername ?? (isIP(host) ? "" : host);
    this.authorization =
      route.username === undefined
        ? {}
        : {
            "proxy-authorization": `Basic ${Buffer.from(`${route.username}:${route.password ?? ""}`).toString("base64")}`,
          };
    this.bypasses = noProxyMatcher(route.noProxy ?? []);

    const dialProxy = buildConnector({ ...proxyTls });
    this.proxy = new Pool(url.origin, {
      connect: (options, callback) =>
        dialProxy(options, (err, socket) =>
          err ? callback(ProxyFailure.unreachable(this.address, err), null) : callback(null, socket!),
        ),
    });
    this.direct = new Agent({ connect: egress ? guardedConnector(egress.list, originTls) : { ...originTls } });
    const dialOrigin = buildConnector({ ...originTls });
    this.tunnel = new Agent({
      connect: (options, callback) => {
        const name = options.hostname.includes(":") ? `[${options.hostname}]` : options.hostname;
        const authority = `${name}:${options.port || 443}`;
        const handshake = new AbortController();
        this.handshakes.add(handshake);
        this.proxy
          .connect({
            signal: handshake.signal,
            origin: url.origin,
            path: authority,
            headers: { host: authority, ...this.authorization },
            servername: this.servername,
            headersTimeout: CONNECT_ANSWER_TIMEOUT,
          } as Dispatcher.ConnectOptions)
          .finally(() => this.handshakes.delete(handshake))
          .then(
            ({ statusCode, socket }) => {
              if (statusCode < 200 || statusCode >= 300) {
                // The refusal is what is reported; the socket is only released.
                socket.on("error", () => {}).destroy();
                callback(ProxyFailure.refused(this.address, statusCode), null);
                return;
              }
              dialOrigin(
                {
                  ...options,
                  servername: originTls.servername ?? options.servername,
                  httpSocket: socket,
                } as buildConnector.Options,
                callback,
              );
            },
            (err: unknown) =>
              callback(proxyFailureOf(err) ?? ProxyFailure.unreachable(this.address, err), null),
          );
      },
    });
  }

  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    const origin = new URL(String(options.origin));
    if (this.bypasses(origin)) return this.direct.dispatch(options, handler);
    this.assertAdmitted(origin);
    if (origin.protocol === "https:") return this.tunnel.dispatch(options, handler);
    // `fetch` passes headers as a plain name-to-value object.
    const headers = { ...(options.headers as Record<string, string>) };
    headers.host ??= origin.host;
    return this.proxy.dispatch(
      {
        ...options,
        path: `${origin.origin}${options.path}`,
        headers: { ...headers, ...this.authorization },
        servername: this.servername,
      } as Dispatcher.DispatchOptions,
      this.refusingProxyAuth(handler),
    );
  }

  private assertAdmitted({ hostname, port, protocol }: URL): void {
    if (!this.egress) return;
    const host = hostname.replace(/^\[|\]$/g, "");
    const judged = this.egress.list.judgeWritten({ host, port: Number(port) || (protocol === "https:" ? 443 : 80) });
    if (judged.verdict === "refused") throw new EgressDeniedError(host, judged.address);
    if (judged.verdict === "unresolved" && !this.egress.admitsPublic) throw new UnlistedProxiedHostError(host);
  }

  /** A 407 to a forwarded request is the proxy's own, and `fetch` would report it
   *  as a nameless network error, so it is raised here. The handler is the
   *  prototype: `fetch` keeps its state on `this`. */
  private refusingProxyAuth(handler: Dispatcher.DispatchHandler): Dispatcher.DispatchHandler {
    const address = this.address;
    let abort: (reason: Error) => void;
    return Object.assign(Object.create(handler) as Dispatcher.DispatchHandler, {
      onConnect(this: unknown, stop: (reason?: Error) => void) {
        abort = stop;
        handler.onConnect?.call(this, stop);
      },
      onHeaders(this: unknown, ...args: Parameters<NonNullable<Dispatcher.DispatchHandler["onHeaders"]>>) {
        if (args[0] !== 407) return handler.onHeaders!.apply(this as Dispatcher.DispatchHandler, args);
        abort(ProxyFailure.refused(address, 407));
        return false;
      },
    });
  }

  /** Waits for requests in flight, but not for a tunnel the proxy never answered:
   *  its request has already timed out, and teardown would wait on it. */
  override async close(): Promise<void> {
    for (const handshake of this.handshakes) handshake.abort();
    await Promise.all([this.direct.close(), this.tunnel.close()]);
    await this.proxy.close();
  }

  override async destroy(): Promise<void> {
    await Promise.all([this.direct.destroy(), this.tunnel.destroy(), this.proxy.destroy()]);
  }
}
