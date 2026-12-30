import { randomUUID } from "node:crypto";

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest, type RequestId } from "@modelcontextprotocol/sdk/types.js";
import type { RequestScope, RequestTrace } from "@telorun/http-dispatch";
import { type ControllerContext, InvokeError, type ResourceContext, RuntimeError } from "@telorun/sdk";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  describeRequest,
  isUnclaimed,
  type McpFailure,
  type McpSurface,
  ObservedTransport,
  responseFailure,
  responseOf,
  surfaceOf,
} from "./operation.js";
import {
  buildServer,
  type Bundles,
  resolveBundles,
  type SessionContext,
  type ServerInfo,
} from "./registry.js";

interface HttpEndpointManifest {
  kind: string;
  metadata: { name: string };
  serverInfo: ServerInfo;
  instructions?: string;
  /** When true, mint an `Mcp-Session-Id` on initialize and route follow-up
   *  requests to the same in-memory SDK Server. When false (default), every
   *  request is independent — required for horizontally scaled deployments
   *  without sticky session affinity. */
  stateful?: boolean;
  tools?: string[];
  resources?: string[];
  prompts?: string[];
}

interface SessionRecord {
  server: Server;
  transport: StreamableHTTPServerTransport;
  context: SessionContext;
  /** The HTTP request each in-flight JSON-RPC request arrived on. */
  requests: Map<RequestId, CarriedRequest>;
}

/** A JSON-RPC request, and the HTTP request whose unit of work it is part of. */
interface CarriedRequest {
  readonly trace: RequestTrace;
  reported?: boolean;
  answered?: boolean;
}

/** What the server says of the authentication in front of a mounted endpoint. */
interface MountAccess {
  readonly deniesAnonymous: boolean;
  readonly protectedResource: boolean;
  readonly issuers: readonly string[];
}

export async function register(_ctx: ControllerContext): Promise<void> {}

export class McpHttpEndpoint {
  private readonly sessions = new Map<string, SessionRecord>();
  /** HTTP requests a failure was reported for. */
  private readonly reported = new WeakSet<RequestTrace>();
  private bundles: Bundles = { tools: [], resources: [], prompts: [] };
  private surface: McpSurface = surfaceOf(this.bundles);

  constructor(
    private readonly resource: HttpEndpointManifest,
    private readonly ctx: ResourceContext,
  ) {}

  async init() {
    this.bundles = resolveBundles(
      this.resource,
      `${this.resource.kind}[${this.resource.metadata.name}]`,
    );
    this.surface = surfaceOf(this.bundles);
  }

  /** Mount contract — duck-typed against Http.Server's mount loop. The
   *  signature matches Http.Api.register(): `requestScope` is the transport's,
   *  and every tool call runs on the context of the HTTP request that carried it.
   *
   *  Routes are declared with `app.route(...)` directly rather than via
   *  `app.register(plugin, { prefix })`. The latter is async (the plugin
   *  loads inside `app.ready()`); declaring the route synchronously removes
   *  any ordering coupling with the host's `app.listen()` call. Both
   *  `<prefix>` and `<prefix>/` are registered so trailing-slash variants
   *  both reach the handler. */
  register(
    app: FastifyInstance,
    prefix: string,
    requestScope: RequestScope<FastifyRequest> | undefined,
    access?: MountAccess,
  ) {
    this.requireProtectedResource(access);
    const handler = async (request: FastifyRequest, reply: FastifyReply) => {
      if (!requestScope) {
        // Dispatching without one would root each tool call in a trace of its
        // own, detached from the request's span and from its cancellation.
        throw new RuntimeError(
          "ERR_MCP_REQUEST_SCOPE_MISSING",
          `${this.resource.kind}[${this.resource.metadata.name}] was mounted without a request scope, so it cannot dispatch ${request.method} ${request.url}`,
        );
      }
      return this.handleRequest(request, reply, requestScope.forRequest(request));
    };
    const methods = ["POST", "GET", "DELETE"];

    // Normalize prefix: strip a trailing slash unless the prefix is exactly
    // "/", so a configured `/mcp/` doesn't expand to `/mcp//`.
    const base =
      prefix && prefix !== "/" && prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;

    if (base && base !== "/") {
      app.route({ method: methods, url: base, handler });
      app.route({ method: methods, url: `${base}/`, handler });
    } else {
      app.route({ method: methods, url: "/", handler });
    }

    app.addHook("onClose", async () => {
      await this.closeAllSessions();
    });
  }

  /** A client finds the authorization server through the resource's metadata, so a protected endpoint needs it. */
  private requireProtectedResource(access: MountAccess | undefined): void {
    if (!access?.deniesAnonymous) return;
    const label = `${this.resource.kind}[${this.resource.metadata.name}]`;
    if (!access.protectedResource) {
      throw new RuntimeError(
        "ERR_MCP_PROTECTED_RESOURCE_MISSING",
        `${label} is mounted behind authentication that denies anonymous callers, without \`protectedResource:\` ` +
          `on the mount, so an MCP client cannot discover the authorization server. Declare \`protectedResource:\` on the mount.`,
      );
    }
    if (access.issuers.length === 0) {
      throw new RuntimeError(
        "ERR_MCP_PROTECTED_RESOURCE_MISSING",
        `${label} is mounted behind authentication whose verifiers publish no issuer, so its protected-resource ` +
          `metadata names no authorization server for an MCP client to use. Use a verifier that trusts an issuer.`,
      );
    }
  }

  /** Report a JSON-RPC failure to the request's record: the endpoint answers it itself,
   *  inside a 200 as a rule, so the transport cannot tell. */
  private report(trace: RequestTrace, failure: McpFailure): void {
    this.reported.add(trace);
    trace.reject(failure.error, { unclaimed: isUnclaimed(failure) });
  }

  /** The SDK's transport refuses a request on the raw response without telling anyone
   *  (`Accept`, the protocol version, a message it cannot read): the status is what it says. */
  private hand(reply: FastifyReply, trace: RequestTrace): void {
    reply.raw.once("finish", () => {
      const status = reply.raw.statusCode;
      if (status < 400 || this.reported.has(trace)) return;
      this.report(trace, {
        error: new InvokeError(String(status), `Mcp: the request was refused with status ${status}`),
        claimed: true,
      });
    });
    reply.hijack();
  }

  private async handleRequest(
    request: FastifyRequest,
    reply: FastifyReply,
    trace: RequestTrace,
  ) {
    const body = request.body as Record<string, unknown> | undefined;

    if (!this.resource.stateful) {
      // Stateless: every request gets a fresh server+transport pair. The
      // SDK's stateless transport (`sessionIdGenerator: undefined`) does not
      // mint or validate `Mcp-Session-Id` — any header the client sends is
      // ignored. Required for horizontally scaled deploys without sticky
      // affinity at the LB.
      const record = await this.createSession({ stateful: false });
      this.carry(record, body, trace, reply);
      this.hand(reply, trace);
      try {
        await record.transport.handleRequest(request.raw, reply.raw, body);
      } finally {
        await this.closeRecord(record);
      }
      return;
    }

    const sessionHeader = (request.headers["mcp-session-id"] ?? "") as string;

    let record: SessionRecord | undefined;
    if (sessionHeader) {
      record = this.sessions.get(sessionHeader);
      if (!record) {
        this.report(trace, { error: new InvokeError("-32001", "Mcp: unknown session"), claimed: true });
        reply.code(404);
        reply.header("Content-Type", "application/json");
        return reply.send({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Mcp: unknown session" },
          id: null,
        });
      }
    } else if (request.method === "POST" && body && isInitializeRequest(body)) {
      record = await this.createSession({ stateful: true });
    } else {
      this.report(trace, {
        error: new InvokeError("-32000", "Mcp: missing Mcp-Session-Id header (or initialize request body)"),
        claimed: true,
      });
      reply.code(400);
      reply.header("Content-Type", "application/json");
      return reply.send({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Mcp: missing Mcp-Session-Id header (or initialize request body)",
        },
        id: null,
      });
    }

    // Hand the raw request/response off to the SDK transport. Fastify has
    // already parsed the body, so we pass it explicitly — the transport will
    // not re-read the stream.
    this.carry(record, body, trace, reply);
    this.hand(reply, trace);
    await record.transport.handleRequest(request.raw, reply.raw, body);
  }

  /**
   * Binds every JSON-RPC request the HTTP body carries to the HTTP request's unit until
   * its response closes — which is after the transport has written each of those
   * requests' responses to it — and puts what the one request is on that unit. A body
   * carrying several names none of them.
   */
  private carry(record: SessionRecord, body: unknown, trace: RequestTrace, reply: FastifyReply): void {
    const messages = (Array.isArray(body) ? body : [body]).filter(
      (message): message is { id: RequestId; method: string; params?: unknown } => {
        if (!message || typeof message !== "object") return false;
        const { id, method } = message as { id?: unknown; method?: unknown };
        return typeof method === "string" && (typeof id === "string" || typeof id === "number");
      },
    );
    if (messages.length === 0) return;
    if (messages.length === 1) {
      const { method, params } = messages[0]!;
      this.ctx.setUnitAttributes(trace.context, describeRequest(this.surface, method, params).attributes);
    }
    const carried = messages.map((message) => {
      const request: CarriedRequest = { trace };
      record.requests.set(message.id, request);
      return [message.id, request] as const;
    });
    reply.raw.on("close", () => {
      for (const [id, request] of carried) {
        if (record.requests.get(id) === request) record.requests.delete(id);
      }
    });
  }

  private async createSession({ stateful }: { stateful: boolean }): Promise<SessionRecord> {
    const sessionContext: SessionContext = { id: "", clientInfo: {}, capabilities: {} };

    // Pre-allocate the SessionRecord shell so the onsessioninitialized
    // closure can capture a stable object reference and register the session
    // synchronously, before the transport writes the initialize response.
    // Registering after `await transport.handleRequest()` would open a race
    // where the client's follow-up request races with the registration.
    const record = { context: sessionContext, requests: new Map() } as SessionRecord;

    const transport = new StreamableHTTPServerTransport(
      stateful
        ? {
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id: string) => {
              sessionContext.id = id;
              this.sessions.set(id, record);
            },
          }
        : { sessionIdGenerator: undefined },
    );
    record.transport = transport;

    record.server = buildServer({
      serverInfo: this.resource.serverInfo,
      instructions: this.resource.instructions,
      bundles: this.bundles,
      sessionResolver: () => sessionContext,
      dispatchContext: (requestId) => {
        const context = record.requests.get(requestId)?.trace.context;
        if (!context) {
          throw new RuntimeError(
            "ERR_MCP_REQUEST_SCOPE_MISSING",
            `${this.resource.kind}[${this.resource.metadata.name}]: request ${String(requestId)} arrived on no HTTP request this endpoint is serving`,
          );
        }
        return context;
      },
      observer: {
        serving: (requestId) => {
          const carried = record.requests.get(requestId);
          return {
            answered: () => {
              if (carried) carried.answered = true;
            },
            failed: (failure) => {
              if (!carried) return;
              carried.reported = true;
              this.report(carried.trace, failure);
            },
          };
        },
      },
      ctx: this.ctx,
      moduleContext: this.ctx.moduleContext,
    });

    const observed = new ObservedTransport(transport, {
        // A response no handler reported on: an unknown method, invalid params, or a
        // result the SDK itself refused.
        sent: (message) => {
          const response = responseOf(message);
          const carried = response && record.requests.get(response.id);
          if (!response?.error || !carried || carried.reported) return;
          this.report(carried.trace, responseFailure(response.error, carried.answered === true));
        },
    });
    if (stateful) {
      observed.onclose = () => {
        if (sessionContext.id) {
          this.sessions.delete(sessionContext.id);
        }
      };
    }

    await record.server.connect(observed);
    return record;
  }

  private async closeRecord(record: SessionRecord): Promise<void> {
    const sessionId = record.context.id || "<unbound>";
    try {
      await record.transport.close();
    } catch (err) {
      await this.ctx.emitEvent(`${this.resource.metadata.name}.SessionCloseFailed`, {
        sessionId,
        stage: "transport",
        error: this.ctx.errorValueOf(err),
      });
    }
    try {
      await record.server.close();
    } catch (err) {
      await this.ctx.emitEvent(`${this.resource.metadata.name}.SessionCloseFailed`, {
        sessionId,
        stage: "server",
        error: this.ctx.errorValueOf(err),
      });
    }
  }

  private async closeAllSessions(): Promise<void> {
    const records = Array.from(this.sessions.values());
    this.sessions.clear();
    for (const record of records) {
      await this.closeRecord(record);
    }
  }
}

export async function create(
  resource: HttpEndpointManifest,
  ctx: ResourceContext,
): Promise<McpHttpEndpoint> {
  return new McpHttpEndpoint(resource, ctx);
}
