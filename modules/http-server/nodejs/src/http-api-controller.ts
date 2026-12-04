import { Static, Type } from "@sinclair/typebox";
import {
  CatchEntry,
  ContentEntry,
  dispatchCatches,
  dispatchReturns,
  parseCookieHeader,
  PROBLEM_MEDIA_TYPE,
  problemDetails,
  ReturnEntry,
  type RequestScope,
  validateNoContentTypeHeader,
  validateStreamWhenDoesNotReferenceResult,
} from "@telorun/http-dispatch";
import {
  ControllerContext,
  deriveContext,
  ERR_INPUT_INVALID,
  Invocable,
  InvokeError,
  isCancellationError,
  isInvokeError,
  RuntimeError,
  isLiveSlot,
  KindRef,
  plainSchemaOf,
  plainSchemaWithShapes,
  Ref,
  ResourceContext,
  ResourceInstance,
  Stream,
} from "@telorun/sdk";
import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { documentingResponseMedia, type ResponseMedia } from "./openapi-document.js";
import { fastifyReplySink } from "./fastify-reply-sink.js";
import { requestBag } from "./request-binding.js";
import { requestBodyRefused } from "./request-body-limit.js";
import { requestHostOf } from "./request-host.js";
import { withConnection } from "./request-connection.js";
import { withLang } from "./request-language.js";
import { withTimeZone } from "./request-time-zone.js";
import { liveEntries, liveThrottle, readingOf, ROUTE_ACCESS, type AuthorizationSetting, type RouteAccess } from "./mount-access.js";
import {
  plainEncodedIssues,
  textPartValidator,
  type RequestLocation,
} from "./request-validation-problem.js";

const UNION_KEYWORDS: ReadonlySet<string> = new Set(["oneOf", "anyOf"]);

const HttpApiRouteManifest = Type.Object({
  request: Type.Object({
    path: Type.String(),
    method: Type.String(),
    schema: Type.Optional(
      Type.Object({
        params: Type.Optional(Type.Any()),
        query: Type.Optional(Type.Any()),
        body: Type.Optional(Type.Any()),
        headers: Type.Optional(Type.Any()),
        cookies: Type.Optional(Type.Any()),
      }),
    ),
  }),
  maxBodyBytes: Type.Optional(Type.Integer({ minimum: 1 })),
  authentication: Type.Optional(Type.Any()),
  authorization: Type.Optional(Type.Any()),
  handler: Type.Optional(Type.Unsafe<KindRef<Invocable>>(Ref("telo#Invocable"))),
  inputs: Type.Optional(Type.Record(Type.String(), Type.Any())),
  returns: Type.Array(ReturnEntry),
  catches: Type.Optional(Type.Array(CatchEntry)),
  operationId: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String())),
});
type HttpApiRouteManifest = Static<typeof HttpApiRouteManifest>;

const HttpApiManifest = Type.Object({
  routes: Type.Array(HttpApiRouteManifest),
  catches: Type.Optional(Type.Array(CatchEntry)),
});
type HttpApiManifest = Static<typeof HttpApiManifest>;

export async function register(_ctx: ControllerContext): Promise<void> {}

export type { CatchEntry, ContentEntry, ReturnEntry };

type HandlerRef = { kind: string; name: string };

/** The kind and name of each of a route's access-check slots, captured before injection. */
type RouteAccessRefs = {
  verifiers: Array<{ verifier: HandlerRef; from: HandlerRef }>;
  policy?: HandlerRef;
  throttle?: HandlerRef;
};

export class HttpServerApi implements ResourceInstance {
  constructor(
    private readonly ctx: ResourceContext,
    readonly manifest: HttpApiManifest,
    private readonly handlerRefs: WeakMap<object, HandlerRef>,
    private readonly apiName: string,
    private readonly accessRefs: WeakMap<object, RouteAccessRefs>,
  ) {}

  /** A forwarded identity is a mount's alone: whether the proxy is trusted is the server's. */
  async init() {
    for (const [index, route] of (this.manifest.routes ?? []).entries()) {
      for (const entry of (route.authentication?.verifiers ?? []) as Array<{ from: ResourceInstance }>) {
        if ((await readingOf(entry.from)).requiresTrustedProxy === true) {
          throw new RuntimeError(
            "ERR_HTTP_PROXY_SOURCE_ON_ROUTE",
            `Http.Api[${this.apiName}] routes[${index}] reads a forwarded identity in its own \`authentication\`. ` +
              `Only a mount's can: whether the proxy is trusted is the server's. Move the entry to the mount.`,
          );
        }
      }
    }
  }

  /** `requestScope` is the transport's: each route dispatches on the span the
   *  transport opened for the request, which also carries its cancellation. */
  register(
    app: FastifyInstance,
    prefix: string,
    requestScope: RequestScope<FastifyRequest> | undefined,
  ) {
    // Register each route at its full `prefix + path` on the root app rather than
    // inside a `{ prefix }`-encapsulated context. Fastify encapsulation makes
    // @fastify/swagger strip the prefix from the documented path, which conflates
    // routes from different mounts (e.g. an Api at `/admin` documented as `/links`).
    // Carrying the prefix on the path keeps the OpenAPI doc unambiguous for any mix
    // of mounts; a single `servers` origin is set by the server controller.
    const routes = this.manifest.routes || [];
    routes.forEach((route, index) => {
      this.registerRoute(app, route, index, normalizeMountPrefix(prefix), requestScope);
    });
  }

  /**
   * What the server's access hook reads off this route: the route's own
   * authentication and authorization, each replacing the mount's, and the
   * route's and router's catch lists for a refusal.
   */
  private routeAccess(
    route: HttpApiRouteManifest,
    routeIndex: number,
    requestScope: RequestScope<FastifyRequest>,
  ): RouteAccess {
    const refs = this.accessRefs.get(route as unknown as object);
    const at = `/routes/${routeIndex}`;
    const written = route.authentication as
      | { verifiers?: Array<{ verifier: unknown; from: unknown }>; anonymous?: "allow" | "deny"; throttle?: { budget: unknown; key?: unknown } }
      | undefined;
    const policy = route.authorization as { policy: unknown; action: unknown; resource?: unknown } | undefined;
    const authorization: AuthorizationSetting | undefined = policy
      ? {
          policy: { ...refs!.policy!, instance: policy.policy as ResourceInstance, calledAt: `${at}/authorization/policy` },
          evaluate: (request, principal) =>
            this.ctx.moduleContext.expandWith(
              { action: policy.action, resource: policy.resource ?? null },
              { request: this.refusalContext(request, requestScope, principal).request },
            ) as { action: unknown; resource: unknown },
        }
      : undefined;
    return {
      ...(written
        ? {
            authentication: {
              ...(written.verifiers
                ? { verifiers: liveEntries(written.verifiers, refs!.verifiers, `${at}/authentication/verifiers`) }
                : {}),
              ...(written.anonymous ? { anonymous: written.anonymous } : {}),
              ...(written.throttle
                ? {
                    throttle: liveThrottle(written.throttle, refs!.throttle!, at, (key, request) =>
                      (this.ctx.moduleContext.expandWith({ key }, { request }) as { key: unknown }).key,
                    ),
                  }
                : {}),
            },
          }
        : {}),
      ...(authorization ? { authorization } : {}),
      render: async (error, request, reply) => {
        if (!isInvokeError(error)) return false;
        const trace = requestScope.forRequest(request);
        const invokeError = {
          code: error.code,
          message: error.message,
          data: error.data,
          displayMessage: error.displayMessage
            ? this.ctx.translations.translate(trace.lang, error.displayMessage)
            : error.displayMessage,
        };
        const args = [
          invokeError,
          this.refusalContext(request, requestScope, trace.principal),
          request.headers.accept?.toString(),
          this.ctx.moduleContext,
          this.ctx.validateSchema.bind(this.ctx),
          fastifyReplySink(reply),
        ] as const;
        return (await dispatchCatches(route.catches, ...args)) || (await dispatchCatches(this.manifest.catches, ...args));
      },
    };
  }

  /** `request` before its body: what a route's authorization and a refusal's catch entries read. */
  private refusalContext(
    request: FastifyRequest,
    requestScope: RequestScope<FastifyRequest>,
    principal: Readonly<Record<string, unknown>> | null,
  ) {
    const trace = requestScope.forRequest(request);
    return {
      request: withConnection(
        withTimeZone(withLang(
          {
            method: request.method,
            path: request.url,
            host: requestHostOf(request.server, request),
            params: requestBag(request.params),
            query: requestBag(request.query),
            headers: normalizeHeaders(request.headers),
            cookies: parseCookieHeader(request.headers.cookie),
            body: null,
            ip: request.ip,
            principal,
          },
          () => trace.lang,
        ), () => trace.timeZone),
        trace,
      ),
    };
  }

  private registerRoute(
    app: FastifyInstance,
    route: HttpApiRouteManifest,
    routeIndex: number,
    prefix: string,
    requestScope: RequestScope<FastifyRequest> | undefined,
  ) {
    // After Phase 5 injection, KindRef<Invocable> is replaced with the live Invocable instance.
    const handler = route.handler as unknown as ResourceInstance | undefined;
    const handlerRef = this.handlerRefs.get(route as unknown as object);
    const handlerKind = handlerRef?.kind ?? "";
    const handlerName = handlerRef?.name ?? "";
    const translatedPath = joinMountPath(prefix, translateOpenApiPath(route.request.path));

    const schema: any = { response: {} };

    // A live-typed body is delivered as a raw `Stream<Uint8Array>` (see the
    // server's `contentTypeParsers[].stream`); it is opaque to AJV, so skip
    // body-schema registration and wrap the raw request stream in the handler.
    //
    // Read through the SDK accessor rather than by string-matching the keyword.
    // A module may import `@telorun/sdk` and nothing else, and before the value
    // types were unified there was nothing on that surface to read — so this was
    // a literal key comparison, the same shape as the four surfaces that
    // string-matched `x-telo-ref` before `ref-slot.ts`.
    const streamBody = isLiveSlot(route.request.schema?.body);

    // Fastify validates, and OpenAPI documents, the TEXT a client sends: an
    // instance-typed slot (`Telo.Timestamp`) is registered as its plain
    // encoding's schema, and a named shape it references as a shared schema —
    // its plain twin where it reaches one. Every declared location is then read
    // as its declaration says before the handler — instances decoded, declared
    // integers made CEL integers — since `request.*` is read by CEL.
    const declaredRequest = new Map<RequestLocation, Record<string, any>>();
    const register = (location: RequestLocation, key: string, declared: unknown) => {
      if (!declared) return;
      const plain = plainSchemaWithShapes(
        declared as Record<string, any>,
        (ref) => this.ctx.lookupSchema(ref) as Record<string, unknown> | undefined,
      );
      for (const [id, shape] of Object.entries(plain.shapes)) {
        if (!app.getSchema(id)) app.addSchema(shape);
      }
      schema[key] = plain.schema;
      declaredRequest.set(location, declared as Record<string, any>);
    };
    register("query", "querystring", route.request.schema?.query);
    register("params", "params", route.request.schema?.params);
    if (!streamBody) register("body", "body", route.request.schema?.body);
    register("headers", "headers", route.request.schema?.headers);
    // Fastify reads `cookies` for the OpenAPI document only and validates
    // nothing, so the route validates them itself, as text like a query.
    register("cookies", "cookies", route.request.schema?.cookies);
    const cookiesRefused = schema.cookies ? textPartValidator("cookies", schema.cookies) : undefined;

    // OpenAPI operation metadata — @fastify/swagger reads these off the route
    // schema and renders them into the generated document.
    if (route.operationId) schema.operationId = route.operationId;
    if (route.summary) schema.summary = route.summary;
    if (route.description) schema.description = route.description;
    if (route.tags) schema.tags = route.tags;

    // Response schemas: register the FIRST content[mime].schema we find for
    // each status. Multiple MIMEs per status all get the same response shape
    // (Fastify's response schema is per-status, not per-MIME); the per-MIME
    // schema field is for AJV validation in dispatchReturns, separate from
    // Fastify's per-status response schema registration.
    for (const entry of route.returns) {
      if (!entry.content) continue;
      for (const [, c] of Object.entries(entry.content)) {
        if (c.schema && schema.response[entry.status] === undefined) {
          schema.response[entry.status] = plainSchemaOf(c.schema);
        }
      }
    }

    const cookieStatuses = statusesSettingCookies(route);
    const responseMedia = responseMediaOf(route);
    const access = requestScope ? this.routeAccess(route, routeIndex, requestScope) : undefined;
    app.route({
      method: route.request.method as any,
      url: translatedPath,
      schema,
      config: {
        ...(cookieStatuses.size === 0 && responseMedia.size === 0
          ? {}
          : { swaggerTransform: documentingResponses(cookieStatuses, responseMedia) }),
        ...(access ? { [ROUTE_ACCESS]: access } : {}),
      } as never,
      // Replaces the server's `maxBodyBytes` for this route, larger or smaller.
      ...(route.maxBodyBytes === undefined ? {} : { bodyLimit: Number(route.maxBodyBytes) }),
      // A body refused at a union is answered from the runtime's judged reading
      // below: the transport's validator reports every branch it tried.
      attachValidation: true,
      handler: async (request: FastifyRequest, reply: FastifyReply) => {
        const transportRefusal = request.validationError as
          | (Error & { validationContext?: string; validation?: Array<{ keyword?: string }> })
          | undefined;
        // A union's branches are judged by the runtime, never mapped finding by finding.
        const bodyRefused =
          transportRefusal?.validationContext === "body" &&
          (transportRefusal.validation ?? []).some((finding) => UNION_KEYWORDS.has(finding.keyword ?? ""));
        // Anything else is answered as the server answers a refused request.
        if (transportRefusal && !bodyRefused) throw transportRefusal;
        if (!requestScope) {
          // Dispatching without one would root a trace of its own, detached from
          // the request's span and from its cancellation.
          throw new RuntimeError(
            "ERR_HTTP_REQUEST_SCOPE_MISSING",
            `Http.Api[${this.apiName}] was registered without a request scope, so it cannot dispatch ${request.method} ${request.url}`,
          );
        }
        const trace = requestScope.forRequest(request);
        const refuseInput = (error: unknown, issues: unknown[]) => {
          trace.reject(error);
          const data = { issues };
          const declared = this.ctx.declaredDisplayMessage(ERR_INPUT_INVALID, data);
          reply.code(400);
          reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
          return reply.send(
            problemDetails(400, {
              code: ERR_INPUT_INVALID,
              data,
              displayMessage: declared && this.ctx.translations.translate(trace.lang, declared),
            }),
          );
        };
        const received: Record<RequestLocation, unknown> = {
          query: request.query,
          params: request.params,
          body: request.body,
          headers: request.headers,
          cookies: parseCookieHeader(request.headers.cookie),
        };
        if (bodyRefused) {
          // The transport stopped at the body, so no later part was read yet.
          try {
            this.ctx.readPlainEncoded(received.body, declaredRequest.get("body")!, { validated: false });
          } catch (err) {
            if (!isInvokeError(err) || err.code !== ERR_INPUT_INVALID) throw err;
            return refuseInput(err, plainEncodedIssues("body", err.data));
          }
          // Two validators of one schema disagreeing: the transport's refusal stands.
          throw transportRefusal;
        }
        const cookieIssues = cookiesRefused?.(received.cookies);
        if (cookieIssues) {
          return refuseInput(
            new InvokeError(ERR_INPUT_INVALID, `${request.method} ${request.url}: the request's cookies are refused`, {
              issues: cookieIssues,
            }),
            cookieIssues,
          );
        }
        for (const [location, declared] of declaredRequest) {
          try {
            received[location] = this.ctx.readPlainEncoded(received[location], declared);
          } catch (err) {
            if (!isInvokeError(err) || err.code !== ERR_INPUT_INVALID) throw err;
            return refuseInput(err, plainEncodedIssues(location, err.data));
          }
        }
        const requestContext = {
          request: withConnection(withTimeZone(withLang({
            method: request.method,
            path: request.url,
            // The host the server routed the request by — `X-Forwarded-Host`
            // only behind a proxy the server trusts.
            host: requestHostOf(app, request),
            // The transport's own bags, as maps in the CEL value domain — see
            // `requestBag`. Fastify builds them with a prototype of its own, which
            // the member-read seam reads as a value holding no members.
            params: requestBag(received.params),
            query: requestBag(received.query),
            headers: normalizeHeaders(received.headers as FastifyRequest["headers"]),
            cookies: received.cookies,
            body: streamBody ? toByteStream(request) : received.body,
            // Canonical client address — honours X-Forwarded-For per the
            // server's `trustProxy` setting (Fastify resolves it).
            ip: request.ip,
            principal: trace.principal,
          }, () => trace.lang), () => trace.timeZone), trace),
        };
        const acceptHeader = (
          (request.headers as Record<string, string | string[] | undefined>)["accept"] as
            | string
            | undefined
        )?.toString();
        // The handler receives the resolved inputs directly: a templated handler's
        // `${{ inputs.X }}` reads these as its `inputs` bag, and a plain invocable
        // reads the fields off its argument. (This previously also nested a second
        // `inputs: resolvedInputs` copy — which nothing read, and which surfaced as
        // duplicated data in the debug trace.)
        const invokeInput: Record<string, any> = route.inputs
          ? ((this.ctx.moduleContext.expandWith(route.inputs, requestContext) as any) ?? {})
          : {};

        const sink = fastifyReplySink(reply);

        let result: unknown;
        try {
          result = handler
            ? await this.ctx.invokeResolved(
                handlerKind,
                handlerName,
                handler,
                invokeInput,
                deriveContext(trace.context, { calledAt: `/routes/${routeIndex}/handler` }),
              )
            : undefined;
        } catch (err) {
          // The server already answered 413; nothing the handler did is rendered.
          if (requestBodyRefused(trace.context)) return reply;
          if (isCancellationError(err)) {
            trace.reject(err);
            if (!reply.sent) reply.code(499).send();
            return;
          }
          if (!isInvokeError(err)) throw err;
          // Reported before rendering: the response may complete, and its span
          // settle, while a rung is still being awaited.
          trace.reject(err);
          // The route's own entries, then this router's. An unmatched throw
          // leaves the router entirely, so the server's list — and, failing
          // that, the transport's 500 problem — renders it. Rendering it here
          // would make every outer rung of the ladder unreachable.
          const invokeError = {
            code: err.code,
            message: err.message,
            data: err.data,
            displayMessage: err.displayMessage
              ? this.ctx.translations.translate(trace.lang, err.displayMessage)
              : err.displayMessage,
          };
          const dispatchArgs = [
            invokeError,
            requestContext,
            acceptHeader,
            this.ctx.moduleContext,
            this.ctx.validateSchema.bind(this.ctx),
            sink,
          ] as const;
          if (await dispatchCatches(route.catches, ...dispatchArgs)) return;
          if (await dispatchCatches(this.manifest.catches, ...dispatchArgs)) return;
          throw err;
        }
        if (requestBodyRefused(trace.context)) return reply;

        return dispatchReturns(
          route.returns,
          result,
          requestContext,
          acceptHeader,
          this.ctx.moduleContext,
          this.ctx.validateSchema.bind(this.ctx),
          sink,
          (err, errCtx) => {
            // Headers are already flushed, so this failure can't reach Fastify's
            // error handler (which logs pre-stream throws) — log it here, on the
            // same request logger `logger:` configures, so a mid-stream failure
            // isn't silent server-side. The event below stays for debug tooling.
            reply.log.error(
              {
                err,
                path: route.request.path,
                method: route.request.method,
                status: errCtx.status,
                mime: errCtx.mime,
              },
              "Http.Api stream failed after response headers were flushed",
            );
            return this.ctx.emitEvent("Http.Api.streamFailed", {
              path: route.request.path,
              method: route.request.method,
              status: errCtx.status,
              mime: errCtx.mime,
              error: this.ctx.errorValueOf(err),
            });
          },
        );
      },
    });
  }
}

export async function create(resource: any, ctx: ResourceContext): Promise<HttpServerApi> {
  ctx.validateSchema(resource, HttpApiManifest);
  validateNoContentTypeHeader(resource);
  validateStreamWhenDoesNotReferenceResult(resource);
  // Capture handler {kind, name} before Phase 5 injection overwrites the ref
  // with a live Invocable instance. invokeResolved() needs the kind/name to
  // emit properly-scoped Invoked / InvokeRejected events.
  const handlerRefs = new WeakMap<object, HandlerRef>();
  // Kind and name of each access-check slot, captured before injection.
  const accessRefs = new WeakMap<object, RouteAccessRefs>();
  for (const route of resource.routes ?? []) {
    if (route.authentication || route.authorization) {
      accessRefs.set(route, {
        verifiers: (route.authentication?.verifiers ?? []).map((entry: { verifier: unknown; from: unknown }) => ({
          verifier: ctx.ensureKindRef(entry.verifier),
          from: ctx.ensureKindRef(entry.from),
        })),
        ...(route.authorization ? { policy: ctx.ensureKindRef(route.authorization.policy) } : {}),
        ...(route.authentication?.throttle ? { throttle: ctx.ensureKindRef(route.authentication.throttle.budget) } : {}),
      });
    }
  }
  for (const route of resource.routes ?? []) {
    const h = route.handler;
    if (!h) continue;
    if (typeof h === "object") {
      handlerRefs.set(route, ctx.ensureKindRef(h));
    } else if (typeof h === "string") {
      // String form (schema oneOf: string | object) — only the resource name
      // is given, not the kind. Phase 5 injects the live instance either way;
      // invoke events on this route just emit with an empty kind.
      handlerRefs.set(route, { kind: "", name: h });
    }
  }
  return new HttpServerApi(ctx, resource, handlerRefs, resource?.metadata?.name ?? "", accessRefs);
}

/** Each status a route's entries set cookies with, and whether that entry has a body. */
function statusesSettingCookies(route: HttpApiRouteManifest): Map<number, boolean> {
  const statuses = new Map<number, boolean>();
  for (const entry of [...route.returns, ...(route.catches ?? [])]) {
    if (!entry.cookies?.length) continue;
    const hasBody = !!entry.content && Object.keys(entry.content).length > 0;
    statuses.set(entry.status, (statuses.get(entry.status) ?? false) || hasBody);
  }
  return statuses;
}

/**
 * Each status's declared media types, the first schema of each kept; a status
 * declaring one schema'd `application/json` is documented as it is registered.
 */
function responseMediaOf(route: HttpApiRouteManifest): Map<number, ResponseMedia> {
  const statuses = new Map<number, Map<string, Record<string, any> | undefined>>();
  for (const entry of route.returns) {
    for (const [mediaType, c] of Object.entries(entry.content ?? {})) {
      const media = statuses.get(entry.status) ?? new Map<string, Record<string, any> | undefined>();
      media.set(mediaType, media.get(mediaType) ?? (c.schema ? plainSchemaOf(c.schema) : undefined));
      statuses.set(entry.status, media);
    }
  }
  for (const [status, media] of statuses) {
    if (media.size === 1 && media.get("application/json")) statuses.delete(status);
  }
  return statuses;
}

/**
 * The route's OpenAPI operation with the media types each status declares and a
 * `Set-Cookie` response header on each status that sets cookies. Applied to the
 * document only — the schema Fastify serializes with is never touched.
 */
function documentingResponses(cookieStatuses: Map<number, boolean>, media: Map<number, ResponseMedia>) {
  const withSetCookie = documentingSetCookie(cookieStatuses);
  return (route: { schema: any; url: string }) => {
    const { schema, url } = withSetCookie(route);
    return { schema: media.size === 0 ? schema : documentingResponseMedia(schema, media), url };
  };
}

function documentingSetCookie(statuses: Map<number, boolean>) {
  return ({ schema, url }: { schema: any; url: string }) => {
    const response: Record<string, any> = { ...(schema?.response ?? {}) };
    for (const [status, hasBody] of statuses) {
      const declared = response[status] ?? (hasBody ? {} : { type: "null" });
      response[status] = {
        ...declared,
        headers: {
          ...(declared.headers ?? {}),
          "Set-Cookie": {
            type: "string",
            description: "One line per cookie the response sets or clears.",
          },
        },
      };
    }
    return { schema: { ...schema, response }, url };
  };
}

/**
 * Translates OpenAPI path format {paramName} to Fastify format :paramName
 * Example: /api/v1/users/{userId} -> /api/v1/users/:userId
 */
function translateOpenApiPath(openApiPath: string): string {
  return openApiPath.replace(/{([a-zA-Z_][a-zA-Z0-9_]*)}/g, ":$1");
}

/**
 * Normalizes a mount prefix into a path segment that prepends cleanly to a route
 * path: the root mount (`""` / `"/"`) contributes nothing, and a trailing slash
 * is dropped so `"/admin" + "/links"` is `/admin/links`, never `/admin//links`.
 */
function normalizeMountPrefix(prefix: string): string {
  if (!prefix || prefix === "/") return "";
  return prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
}

/** Join a normalized mount prefix with a translated route path. A collection
 *  route declared at `/` sits at the mount root itself (`/todos` + `/` → `/todos`),
 *  not a trailing-slash variant Fastify would treat as a distinct, unmatched URL.
 *  An empty prefix (root mount) keeps `/`. */
function joinMountPath(prefix: string, path: string): string {
  if (path === "/") return prefix || "/";
  return prefix + path;
}

/**
 * Wraps an incoming request's raw body as a `Stream<Uint8Array>`. Requires a
 * stream content-type parser (`contentTypeParsers[].stream`, or the built-in
 * multipart one) for the request's Content-Type — only then is `request.body`
 * the undrained payload, counted against the body limit as it is pulled.
 * Without one, Fastify has already consumed the socket to build a string/object
 * body, so `request.raw` is drained; fail fast with an actionable error rather
 * than yield an empty stream or hang.
 */
function toByteStream(request: FastifyRequest): Stream<Uint8Array> {
  const body = request.body as unknown;
  if (!body || typeof (body as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !== "function") {
    const contentType = (request.headers["content-type"] as string | undefined) ?? "(none)";
    throw new InvokeError(
      "ERR_REQUEST_BODY_NOT_STREAMED",
      `Route declares a Telo.Stream request body, but the body for content-type ` +
        `"${contentType}" arrived parsed, not streamed. Register a raw stream parser on ` +
        `the Http.Server: contentTypeParsers: [{ contentType: "${contentType}", stream: true }].`,
    );
  }
  return new Stream(toUint8Chunks(body as AsyncIterable<Uint8Array | Buffer>));
}

async function* toUint8Chunks(
  source: AsyncIterable<Uint8Array | Buffer>,
): AsyncIterable<Uint8Array> {
  for await (const chunk of source) {
    yield chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  }
}

/**
 * Normalizes all header keys to lowercase as per Telo spec
 */
function normalizeHeaders(headers: Record<string, any>): Record<string, any> {
  const normalized: Record<string, any> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}
