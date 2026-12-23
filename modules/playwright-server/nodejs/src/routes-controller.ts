import {
  isSessionId,
  type OperationEntry,
  OPERATIONS,
  type PlaywrightHost,
  resolvePlaywrightHost,
  runCodeDisabled,
  SESSION_ID_PATTERN,
  type SessionOptions,
  sessionDigest,
} from "@telorun/playwright";
import type { RequestScope } from "@telorun/http-dispatch";
import {
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  RuntimeError,
  resolveInvocableDispatcher,
  valueIssue,
  writePlainJson,
} from "@telorun/sdk";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { type WireAnswer, problemOf } from "./wire-problem.js";
import { invalid, jsonObject, requestArguments, unquoted } from "./wire-request.js";

/** Names the session; the path holds only its digest, since addresses are logged. */
const SESSION_HEADER = "playwright-session-id";

const SESSION_OPTIONS = { $ref: "telo://Playwright/SessionOptions" };

interface RoutesResource {
  kind: string;
  metadata: { name: string };
  host: unknown;
  allowRunCode: boolean;
  /** One operation per entry of `OPERATIONS`, in any order. */
  operations: unknown[];
}

interface ServedOperation {
  inputType: Record<string, unknown>;
  dispatch(inputs: Record<string, unknown>, invocation: InvokeContext): Promise<unknown>;
}

type SessionHandler = (session: string, request: FastifyRequest, invocation: InvokeContext) => Promise<WireAnswer>;

/**
 * The routes of `PlaywrightServer.Api`; the wire is normative in docs/wire.md. A session
 * is opened and closed on the host itself, since the caller minted its id. Everything
 * else is dispatched to the operation's own kind, which holds a request from anywhere to
 * the same contract as a step of an application.
 */
class Routes implements ResourceInstance {
  private host!: PlaywrightHost;
  private served = new Map<string, ServedOperation>();

  constructor(
    private readonly resource: RoutesResource,
    private readonly ctx: ResourceContext,
  ) {}

  async init(): Promise<void> {
    const { host, operations } = this.resource;
    this.host = resolvePlaywrightHost(this.ctx, host, () => `${this.label}: 'host'`);
    this.served = new Map(
      operations.map((operation, at) => {
        const { kind, inputType } = this.ctx.resolveContract!(`/operations/${at}`);
        const dispatch = resolveInvocableDispatcher(operation, this.ctx, () => `${this.label}: 'operations[${at}]'`);
        return [kind, { inputType: inputType!, dispatch }];
      }),
    );
  }

  /** Mount contract, as `Http.Server` drives it: routes are declared on the mount's own scope. */
  register(app: FastifyInstance, prefix: string, requestScope: RequestScope<FastifyRequest>): void {
    const url = `${prefix.replace(/\/+$/, "")}/sessions/:digest`;
    const route = (method: string, path: string, handle: SessionHandler): void => {
      app.route({ method, url: path, handler: (request, reply) => this.answer(request, reply, requestScope, handle) });
    };
    route("PUT", url, (session, request, invocation) => this.open(session, request, invocation));
    route("DELETE", url, async (session, _request, invocation) => {
      await this.host.close({ session }, invocation);
      return { status: 204 };
    });
    for (const entry of OPERATIONS) {
      const operation = this.operationOf(entry);
      route("POST", `${url}/${entry.operation}`, (session, request, invocation) =>
        this.perform(entry, operation, session, request, invocation),
      );
    }
  }

  snapshot(): Record<string, unknown> {
    return {};
  }

  private get label(): string {
    return `${this.resource.kind} "${this.resource.metadata.name}"`;
  }

  private operationOf({ kind }: OperationEntry): ServedOperation {
    const operation = this.served.get(`Playwright.${kind}`);
    if (!operation) throw new RuntimeError("ERR_INVALID_VALUE", `${this.label}: 'operations' names no Playwright.${kind}.`);
    return operation;
  }

  private async answer(
    request: FastifyRequest,
    reply: FastifyReply,
    requestScope: RequestScope<FastifyRequest>,
    handle: SessionHandler,
  ): Promise<FastifyReply> {
    const { context, reject } = requestScope.forRequest(request);
    let answer: WireAnswer;
    try {
      answer = await handle(sessionOf(request), request, context);
    } catch (err) {
      // The caller is gone, or the server has answered for the body itself.
      if (context.cancellation.isCancelled) return reply.hijack();
      const problem = problemOf(err);
      if (!problem) throw err;
      reject(err);
      answer = problem;
    }
    if (answer.mediaType !== undefined) reply.header("content-type", answer.mediaType);
    return reply.code(answer.status).send(answer.body);
  }

  private async open(session: string, request: FastifyRequest, invocation: InvokeContext): Promise<WireAnswer> {
    const options = this.read(jsonObject(request.body ?? {}), SESSION_OPTIONS) as SessionOptions;
    const { tabs } = await this.host.open({ session, options }, invocation);
    return json({ session, tabs });
  }

  private async perform(
    { operation }: OperationEntry,
    served: ServedOperation,
    session: string,
    request: FastifyRequest,
    invocation: InvokeContext,
  ): Promise<WireAnswer> {
    if (operation === "run-code" && !this.resource.allowRunCode) throw runCodeDisabled();
    const written = await requestArguments(request);
    if ("session" in written) {
      throw invalid("The session is named by the header alone.", valueIssue("/session", "additionalProperties", { additionalProperty: "session" }));
    }
    const inputs = this.read({ ...written, session }, served.inputType) as Record<string, unknown>;
    const output = await served.dispatch(inputs, invocation);
    if (operation !== "take-screenshot") return json(output);
    const { content, mediaType } = output as { content: Uint8Array; mediaType: string };
    return { status: 200, mediaType, body: Buffer.from(content) };
  }

  private read(value: Record<string, unknown>, schema: Record<string, unknown>): unknown {
    try {
      return this.ctx.readPlainEncoded(value, schema, { validated: false });
    } catch (err) {
      throw unquoted(err);
    }
  }
}

/** The session a request is for. What it presented is never quoted. */
function sessionOf(request: FastifyRequest): string {
  const session = request.headers[SESSION_HEADER];
  if (session === undefined) {
    throw invalid("The request has no Playwright-Session-Id header.", valueIssue("/session", "required", { missingProperty: "session" }));
  }
  if (!isSessionId(session)) {
    throw invalid("The Playwright-Session-Id header holds no session id.", valueIssue("/session", "pattern", { pattern: SESSION_ID_PATTERN }));
  }
  if (sessionDigest(session) !== (request.params as { digest: string }).digest) {
    throw invalid("The path is not of the session the Playwright-Session-Id header names.", valueIssue("/session", "invalid"));
  }
  return session;
}

function json(body: unknown): WireAnswer {
  return { status: 200, mediaType: "application/json", body: writePlainJson(body) };
}

export function register(): void {}

export async function create(resource: RoutesResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Routes(resource, ctx);
}
