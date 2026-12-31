import * as http from "node:http";
import type { AddressInfo } from "node:net";

/** Who a key the fake hub issued belongs to. */
export interface FakeHubKey {
  readonly id: string;
  readonly keyId: string;
  readonly expiresAt?: string | null;
}

export interface FakeHubRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: string;
}

export interface FakeHubAnswer {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
}

export interface FakeHubOptions {
  /** By the key itself; `delete` one to revoke it. */
  readonly keys?: Record<string, FakeHubKey>;
  /** A hub that announces no sign-in and serves no `GET /access`. */
  readonly older?: boolean;
  /** Answers a request in the hub's place; `"hang"` never answers it. */
  readonly respond?: (request: FakeHubRequest) => FakeHubAnswer | Promise<FakeHubAnswer> | "hang" | undefined;
}

/** A hub's HTTP surface on loopback: discovery, `GET /access` and the two register routes. */
export class FakeHub {
  readonly requests: FakeHubRequest[] = [];
  readonly keys: Record<string, FakeHubKey>;
  /** Refs the hub knows, by the status it answers. */
  readonly registered = new Map<string, string>();

  private constructor(
    private readonly server: http.Server,
    private readonly options: FakeHubOptions,
  ) {
    this.keys = { ...options.keys };
  }

  static async start(options: FakeHubOptions = {}): Promise<FakeHub> {
    const server = http.createServer();
    const hub = new FakeHub(server, options);
    server.on("request", (request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", async () => {
        const seen = {
          method: request.method!,
          url: request.url!,
          authorization: request.headers.authorization,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        hub.requests.push(seen);
        const answer = (await options.respond?.(seen)) ?? hub.answer(seen);
        if (answer === "hang") return;
        response.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
        response.end(answer.body === undefined ? "" : JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return hub;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private answer(request: FakeHubRequest): FakeHubAnswer {
    const url = new URL(request.url, this.url);
    const key = request.authorization?.replace(/^Bearer /, "");
    const holder = key === undefined ? undefined : this.keys[key];
    const refused = { status: 401, body: { code: "ERR_HTTP_UNAUTHENTICATED", error: "API key refused" } };

    if (request.method === "GET" && url.pathname === "/.well-known/telo-hub") {
      return { status: 200, body: { manifestCaches: [], ...(this.options.older ? {} : { authorization: [{ type: "api-key" }] }) } };
    }
    if (request.method === "GET" && url.pathname === "/access" && !this.options.older) {
      if (!holder) return refused;
      return {
        status: 200,
        body: {
          principal: { type: "organization", id: holder.id },
          keyId: holder.keyId,
          scopes: ["register"],
          expiresAt: holder.expiresAt ?? null,
        },
      };
    }
    if (request.method === "POST" && url.pathname === "/register") {
      if (key !== undefined && !holder) return refused;
      const { ref } = JSON.parse(request.body) as { ref: string };
      this.registered.set(ref, "pending");
      return { status: 202, body: { registered: true, ref, status: "pending" } };
    }
    if (request.method === "GET" && url.pathname === "/register/status") {
      const ref = url.searchParams.get("ref")!;
      const status = this.registered.get(ref);
      if (status === undefined) return { status: 404, body: { ref, status: "unknown", error: "not registered" } };
      return { status: 200, body: { ref, status, latestVersion: "", versionsKnown: 0, versionsIngested: 0, error: "" } };
    }
    return { status: 404, body: { title: "not found", status: 404 } };
  }
}
