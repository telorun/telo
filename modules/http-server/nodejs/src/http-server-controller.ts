import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import {
  CatchEntry,
  dispatchCatches,
  parseCookieHeader,
  dispatchReturns,
  hostnameClaim,
  hostnameMatcher,
  hostnameMatcherOfOrigin,
  isIpLiteral,
  PROBLEM_MEDIA_TYPE,
  problemDetails,
  ReturnEntry,
  type HostnameMatcher,
  type RequestScope,
  type RequestTrace,
} from "@telorun/http-dispatch";
import {
  errorTypeOf,
  deriveContext,
  InvokeError,
  isCancellationError,
  isInvokeError,
  outcomeOf,
  RuntimeError,
  toPlainJson,
  SEVERITY,
  severityForLevel,
  type CancellationSource,
  type Invocable,
  resolveInvocableDispatcher,
  type SpanOutcome,
  type CompletionRecord,
  type OpenUnit,
  type KindRef,
  type LevelName,
  type ResourceContext,
  type ResourceInstance,
  type RuntimeResource,
  type TimeZoneCandidate,
} from "@telorun/sdk";
import Fastify, {
  FastifyInstance,
  LogController,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { maxHeaderSize, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { resolveHttpsOptions, type ServerTlsSettings } from "./tls-material.js";
import { ConnectionListener } from "./connection-listener.js";
import { localUrlOf } from "./local-url.js";
import type { ForwardedClientCertificate } from "./client-certificate.js";
import { requestConnection, withConnection, type RequestConnection } from "./request-connection.js";
import { fastifyReplySink } from "./fastify-reply-sink.js";
import { LiveReload } from "./live-reload.js";
import { integerSetting } from "./integer-setting.js";
import { requestBag } from "./request-binding.js";
import {
  boundedRequestBody,
  declaredContentLength,
  DEFAULT_MAX_BODY_BYTES,
  isRequestBodyOverLimit,
  REQUEST_BODY_TOO_LARGE_REASON,
  requestBodyArrived,
  requestBodyCancellation,
  RequestBodyOverLimit,
  requestBodyRefused,
  requestBodyTooLarge,
} from "./request-body-limit.js";
import { createFastifyTeloLogger } from "./fastify-telo-logger.js";
import { RequestSlot } from "./request-slot.js";
import { mergeResponseMedia, OPENAPI_VERSION } from "./openapi-document.js";
import { publishSpecServerUrlPolicy } from "./openapi-spec-servers.js";
import { HostRoutes, publishHostRoutes } from "./host-routes.js";
import { MalformedTargets } from "./malformed-target.js";
import { HostClass, hostClasses, NO_CLASS, type MountHostEntry } from "./host-precedence.js";
import { publishRequestHost, requestHostReader, type RequestHostReader } from "./request-host.js";
import { headerReads, type HeaderReads } from "./request-header-reads.js";
import { acceptedLanguages, RequestLanguage, withLang } from "./request-language.js";
import { RequestTimeZone, TIME_ZONE_COOKIE, withTimeZone } from "./request-time-zone.js";
import { requestValidation } from "./request-validation-problem.js";
import { accessRefusalOf } from "./access-refusal.js";
import type { CredentialRequest } from "./credential-source.js";
import { metadataPath, protectedResourceDocument, type ProtectedResourceSetting } from "./protected-resource.js";
import {
  mountAccessHook,
  liveEntries,
  liveThrottle,
  protectedResourceReadings,
  readingOf,
  requestOrigin,
  resourceOf,
  ROUTE_ACCESS,
  type AccessEntry,
  type AuthorizationSetting,
  type RouteAccess,
} from "./mount-access.js";

/** A mounted Telo.Mount instance (Http.Api, or another module's mount). The kernel injects the
 *  live instance into a mount's `mount` slot (x-telo-ref `Telo.Mount`) — cross-module refs
 *  resolve to an imported library's exported mount — and every mountable exposes register().
 *  `requestScope` gives each request's span context to whatever the mount dispatches. */
interface Mountable {
  register(
    app: FastifyInstance,
    prefix: string,
    requestScope: RequestScope<FastifyRequest>,
    access: MountAccess,
  ): void | Promise<void>;
}

/** What the server tells a mounted kind about the authentication in front of it. */
type MountAccess = {
  /** The mount's authentication refuses a caller presenting no credential. */
  deniesAnonymous: boolean;
  /** The mount publishes protected-resource metadata, which its 401s name. */
  protectedResource: boolean;
  /** The issuers the mount's verifiers publish. */
  issuers: readonly string[];
};

type CorsOptions = {
  origin?: string | boolean | string[];
  methods?: string | string[];
  allowedHeaders?: string | string[];
  exposedHeaders?: string | string[];
  credentials?: boolean;
  maxAge?: number | bigint;
  cacheControl?: number | bigint | string;
  preflightContinue?: boolean;
  optionsSuccessStatus?: number | bigint;
  preflight?: boolean;
  strictPreflight?: boolean;
  hideOptionsRoute?: boolean;
};

type MountGuard = {
  invoke: KindRef<Invocable>;
  inputs?: Record<string, unknown>;
  catches?: CatchEntry[];
};

type ResolvedGuard = {
  kind: string;
  name: string;
  inputs: Record<string, unknown>;
  catches?: CatchEntry[];
};

/** A mount's `authentication` / `authorization` as written; Phase 5 injects the
 *  live instance into each reference slot. */
type MountAuthentication = {
  verifiers?: Array<{ verifier: unknown; from: unknown }>;
  anonymous?: "allow" | "deny";
  throttle?: { budget: unknown; key?: unknown };
};
type MountAuthorization = { policy: unknown; inputs: unknown };

/** The kind and name of each access-check slot, captured before injection. */
type AccessRefs = {
  verifiers: Array<{ verifier: { kind: string; name: string }; from: { kind: string; name: string } }>;
  policy?: { kind: string; name: string };
  throttle?: { kind: string; name: string };
};

type HttpMount = {
  path?: string;
  authentication?: MountAuthentication;
  authorization?: MountAuthorization;
  protectedResource?: ProtectedResourceSetting;
  // x-telo-ref `Telo.Mount`: Phase 5 replaces this slot with the live mounted
  // instance (Http.Api, another module's mount), local or imported.
  mount?: Mountable;
  logging?: { level?: LevelName };
  /** Expanded at startup (`x-telo-eval: compile`); `false` leaves the mount out. */
  when?: boolean;
  guard?: MountGuard;
  /** References to address needs; opened with `ctx.resolveNeed`, never injected. */
  hostnames?: unknown[];
};


type HttpServerResource = RuntimeResource & {
  listen?: { address?: string; port?: number; tls?: ServerTlsSettings };
  /** The spelling `listen` replaced, refused at creation. */
  host?: unknown;
  port?: unknown;
  unknownHosts?: "serve" | "reject";
  trustForwardedHeaders?: boolean;
  trustProxy?: boolean | number | bigint;
  forwardedClientCertificate?: ForwardedClientCertificate;
  maxBodyBytes?: number;
  cors?: CorsOptions;
  contentTypeParsers?: Array<{ contentType: string; parser?: Invocable; stream?: boolean }>;
  openapi?: {
    info: {
      title: string;
      version: string;
    };
  };
  /** CEL over `request`: tags in preference order, evaluated per request. */
  preferredLanguages?: unknown;
  /** CEL over `request`: zone names in preference order, evaluated per request. */
  preferredTimeZones?: unknown;
  mounts?: HttpMount[];
  catches?: CatchEntry[];
  notFoundHandler?: {
    invoke: KindRef<Invocable>;
    inputs?: Record<string, unknown>;
    returns?: ReturnEntry[];
    catches?: CatchEntry[];
  };
};

/** What the server holds for one request from its first hook on. */
type RequestIntake = {
  reply: FastifyReply;
  cancellation: CancellationSource;
  /** Bytes of a streamed body handed on so far. */
  bodyPulled: number;
  /** Set once the server refused the body; it then decides the request. */
  refusal?: InvokeError;
  /** Negotiated by the unit's hook, once the request's unit is open. */
  language?: RequestLanguage;
  timeZone?: RequestTimeZone;
};

type ResolvedHandler = {
  kind: string;
  name: string;
  inputs: Record<string, any>;
  returns?: ReturnEntry[];
  catches?: CatchEntry[];
};

/** The `status.localUrl` type, as the kind's `status:` declares it. */
/** How long a mount may take to register before the server fails to start. */
const MOUNT_START_TIMEOUT_MS = 120_000;

const LOCAL_URL_TYPE = {
  "x-telo-type": { name: "Telo.Url", scheme: { enum: ["http", "https"] } },
};

class HttpServer implements ResourceInstance {
  /** Fastify's `close()` is the inverse of everything registered on the
   *  instance, so two effects name it; running it twice is a no-op. */
  private closed = false;
  /** Present only on a server built under a watch generation. */
  private liveReload: LiveReload | undefined;
  private readonly app: FastifyInstance;
  private readonly listener: ConnectionListener;
  private readonly address: string;
  private readonly port: number;
  /** Whether a proxy in front is trusted for the forwarded host and protocol. */
  private readonly trustsProxy: boolean;
  private readonly requestHost: RequestHostReader;
  /** The headers `preferredLanguages` reads: what a negotiated response also varies by. */
  private readonly preferenceReads: HeaderReads;
  /** The headers `preferredTimeZones` reads: what a response that read the zone also varies by. */
  private readonly timeZoneReads: HeaderReads;
  /** The hosts each active mount answers, read from its `hostnames` needs at init. */
  private mountHosts = new Map<HttpMount, MountHostEntry>();
  private readonly hostRoutes: HostRoutes;
  private readonly scheme: "http" | "https";
  private readonly resource: HttpServerResource;
  private readonly ctx: ResourceContext;
  private readonly resolvedNotFoundHandler: ResolvedHandler | null;
  private readonly resolvedGuards: WeakMap<HttpMount, ResolvedGuard>;
  private readonly accessRefs: WeakMap<HttpMount, AccessRefs>;
  /** The origin of each mount's first `Telo.PublicUrl`, read at init. */
  private mountOrigins = new Map<HttpMount, string>();
  private readonly malformedTargets = new MalformedTargets();
  private readonly requestTraces = new RequestSlot<
    RequestTrace & { principal: Readonly<Record<string, unknown>> | null }
  >();
  private readonly requestIntakes = new RequestSlot<RequestIntake>();
  /** Bodies the access stage read for a source that reads the body; each is its request's payload. */
  private readonly bufferedBodies = new WeakMap<FastifyRequest, Buffer>();
  private readonly requestConnections = new RequestSlot<RequestConnection>();
  private readonly requestScope: RequestScope<FastifyRequest> = {
    forRequest: (request) => {
      const trace = this.requestTraces.get(request);
      if (!trace) {
        throw new RuntimeError(
          "ERR_HTTP_REQUEST_SCOPE_MISSING",
          `Http.Server[${this.resource.metadata.name}] opened no request scope for ${request.method} ${request.url}`,
        );
      }
      return trace;
    },
  };

  constructor(
    resource: HttpServerResource,
    ctx: ResourceContext,
    resolvedNotFoundHandler: ResolvedHandler | null,
    resolvedGuards: WeakMap<HttpMount, ResolvedGuard>,
    accessRefs: WeakMap<HttpMount, AccessRefs>,
  ) {
    this.resource = resource;
    this.ctx = ctx;
    this.resolvedGuards = resolvedGuards;
    this.accessRefs = accessRefs;
    this.preferenceReads = headerReads(resource.preferredLanguages);
    this.timeZoneReads = headerReads(resource.preferredTimeZones);
    this.address = resource.listen?.address || "0.0.0.0";
    this.port = Number(resource.listen?.port || 0);
    this.scheme = resource.listen?.tls ? "https" : "http";
    this.resolvedNotFoundHandler = resolvedNotFoundHandler;
    this.hostRoutes = new HostRoutes(resource.metadata?.name ?? "");

    if (!this.port) {
      throw new Error("Http.Server listen.port is required");
    }
    // `trustProxy` is the single Fastify knob behind both the forwarded
    // protocol/host (request.protocol/host) and the canonical client address
    // (request.ip). An explicit `trustProxy` (boolean / hop-count) wins; absent
    // it, the legacy `trustForwardedHeaders` boolean still applies.
    //
    // The hop count is expressed as the predicate it means — trust the rightmost
    // N entries of X-Forwarded-For — rather than handed to Fastify as a number:
    // Fastify 5.12 stopped honouring the numeric form and now trusts NOTHING for
    // it, which would turn this kind's documented hop-count option into a silent
    // no-op. The spoofing hazard that motivated their change is the one the
    // schema already states: only enable this behind a trusted proxy.
    const configuredTrust = trustProxyOf(resource);
    const trustProxy: FastifyServerOptions["trustProxy"] =
      typeof configuredTrust === "number"
        ? (address, hop) => hop < configuredTrust
        : configuredTrust;
    this.trustsProxy = configuredTrust === true || (typeof configuredTrust === "number" && configuredTrust > 0);
    this.requestHost = requestHostReader(this.trustsProxy);
    // §13.3: replacement, not bridging — Fastify's Pino instance is swapped for
    // a Telo-backed adapter, so its records are Telo records at the source and
    // inherit the root `logging:` block's level, encoding, redaction, and sinks.
    //
    // The adapter is injected UNCONDITIONALLY. It used to be gated on `info`
    // being enabled, because that was what avoided building a per-request record
    // at a raised threshold — but disabled request logging now removes that cost
    // outright, so the gate's only remaining effect was to hand Fastify its null
    // logger at `level: warn` and silently drop every diagnostic it owns: the
    // error handler's own failures, reply-send failures, aborted-request hooks.
    // Those are exactly the records `warn` is supposed to KEEP. The adapter's
    // `emit` short-circuits on `log.enabled`, so a quiet server pays one
    // predicate per suppressed record and keeps its errors.
    //
    // A custom logger *instance* must be passed via Fastify 5's `loggerInstance`
    // option; passing it to `logger:` throws FST_ERR_LOG_INVALID_LOGGER_CONFIG.
    this.listener = new ConnectionListener({
      address: this.address,
      port: this.port,
      // Read here, so unreadable or mismatched material fails creation.
      ...(resource.listen?.tls ? { tls: resolveHttpsOptions(resource.listen.tls) } : {}),
      claim: (port, accept) => this.ctx.claimListener(port, accept),
      onHandshakeFailure: (failure) =>
        this.ctx.log.info(
          "TLS handshake failed",
          {
            ...(failure.address === undefined ? {} : { "network.peer.address": failure.address }),
            ...(failure.port === undefined ? {} : { "network.peer.port": failure.port }),
            "server.port": this.port,
            "error.type": failure.type,
            "error.message": failure.message,
          },
          { eventName: "http.server.tls_handshake.failed" },
        ),
      onAddressUnavailable: (unavailable) =>
        this.ctx.log.warn(
          "Address unavailable",
          {
            "server.address": unavailable.address,
            "server.port": unavailable.port,
            "error.type": unavailable.type,
            "error.message": unavailable.message,
          },
          { eventName: "http.server.address_unavailable" },
        ),
    });
    this.app = Fastify({
      serverFactory: this.listener.serverFactory,
      loggerInstance: createFastifyTeloLogger(this.ctx.log),
      // Fastify's own per-request lines are off: this kind emits its own from
      // `onRequest` / `onResponse` instead (see `installRequestLogging`), so the
      // access record's shape is this KIND's contract rather than Pino's prose —
      // which is what lets a Rust or Go implementation emit the same thing.
      // The top-level `disableRequestLogging` option is deprecated (FSTDEP023);
      // the log controller carries the same switch.
      logController: new LogController({ disableRequestLogging: true }),
      trustProxy,
      // A mount's `hostnames` are a route constraint, so precedence between
      // mounts answering one path is decided where the route is found.
      // A target whose escapes do not decode matches no route; see `MalformedTargets`.
      rewriteUrl: (req) => this.malformedTargets.rewrite(req),
      routerOptions: {
        // The router's default of 100 characters would refuse a parameter the request line holds.
        maxParamLength: maxHeaderSize,
        constraints: {
          teloHost: this.hostConstraint() as never,
          teloMalformedTarget: this.malformedTargets.constraint() as never,
        },
      },
      bodyLimit: Number(resource.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
      // A mount does real work while it registers (a UI mount builds and
      // addresses its browser entries); Fastify's 10 s default failed it on a
      // loaded host.
      pluginTimeout: MOUNT_START_TIMEOUT_MS,
      // Fastify validates nothing: each route reads its request through the
      // runtime's validator, which never strips an undeclared property.
      ...requestValidation,
    });
  }

  /**
   * The route constraint every mount route registers under, its value the
   * mount's id. A request derives the first precedence class of its host that
   * holds a route for its method and path (`hostClasses`), so a more specific
   * path in a lower class never wins over a route of a higher one; within the
   * class, path matching decides. Ids start with `#`, so none is a hostname.
   */
  private hostConstraint() {
    return {
      name: "teloHost",
      mustMatchWhenDerived: false,
      storage() {
        const masks = new Map<string, number>();
        return {
          get(value: unknown) {
            if (typeof value === "string") return masks.get(value) ?? null;
            if (!(value instanceof HostClass)) return null;
            let mask = 0;
            for (const id of value.ids) mask |= masks.get(id) ?? 0;
            return mask === 0 ? null : mask;
          },
          set(id: string, mask: number) {
            masks.set(id, mask);
          },
        };
      },
      deriveConstraint: (req: IncomingMessage) => this.hostClassFor(req),
    };
  }

  private hostClassFor(req: IncomingMessage): HostClass {
    const host = this.requestHost(req);
    const entries = [...this.mountHosts.values()];
    for (const candidate of hostClasses(entries, host)) {
      const found = this.app.findRoute({
        method: (req.method ?? "GET") as never,
        url: req.url ?? "/",
        constraints: { teloHost: candidate } as never,
      });
      if (found) return candidate;
    }
    return NO_CLASS;
  }

  /**
   * `unknownHosts: reject` — a host no mount's `hostnames` names is answered
   * `421 Misdirected Request` before anything else runs. An IP literal is never
   * refused: it is what a probe sent to the server's own address carries.
   */
  private installUnknownHostRefusal(): void {
    if (this.resource.unknownHosts !== "reject") return;
    this.app.addHook("onRequest", async (request, reply) => {
      const host = this.requestHost(request.raw);
      if (isIpLiteral(host)) return;
      for (const entry of this.mountHosts.values()) {
        if (entry.matchers.some((m) => hostnameClaim(m, host) !== undefined)) return;
      }
      const refusal = new InvokeError(
        "ERR_HOST_NOT_SERVED",
        `This server serves none of its mounts on host '${host}'.`,
        { host },
      );
      this.reportDecidingError(request, refusal);
      reply.code(421);
      reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
      return reply.send(this.refusalProblem(421, refusal, this.languageOf(request, reply)));
    });
  }

  /**
   * The hosts each active mount answers, read from the address needs its
   * `hostnames` reference. Each need must name the port this server listens on.
   */
  private resolveMountHosts(): Map<HttpMount, MountHostEntry> {
    const out = new Map<HttpMount, MountHostEntry>();
    const name = this.resource.metadata.name;
    const all = this.resource.mounts ?? [];
    let customDomains = false;
    for (let index = 0; index < all.length; index++) {
      const mount = all[index]!;
      if (mount.when === false) continue;
      const matchers: HostnameMatcher[] = [];
      const entry: MountHostEntry = {
        id: `#${index}`,
        label: `mounts[${index}]${mount.path ? ` (${mount.path})` : ""}`,
        matchers,
        restricted: mount.hostnames !== undefined,
        customDomains: false,
      };
      (mount.hostnames ?? []).forEach((_entry, position) => {
        const pointer = `/mounts/${index}/hostnames/${position}`;
        const need = this.ctx.resolveNeed(pointer);
        const parameters = need.parameters ?? {};
        const needName = need.target?.ref?.name ?? pointer;
        if (need.port !== undefined && need.port !== this.port) {
          throw new RuntimeError(
            "ERR_HOSTNAMES_PORT_MISMATCH",
            `Http.Server[${name}]: '${pointer}' names need '${needName}', served on port ` +
              `'${String(parameters.port)}' (${need.port}), and this server listens on port ${this.port}. ` +
              `A host routes an address to the port its need names, so this server never sees it.`,
          );
        }
        const url = need.fields.url as { host?: unknown } | undefined;
        const matcher =
          typeof need.fields.pattern === "string"
            ? hostnameMatcherOfOrigin(need.fields.pattern)
            : typeof url?.host === "string"
              ? hostnameMatcher(url.host)
              : undefined;
        if (!matcher) {
          throw new Error(
            `Http.Server[${name}]: '${pointer}' names need '${needName}', whose fulfilment holds no ` +
              `host to match — neither a url with a host nor a host pattern.`,
          );
        }
        matchers.push(matcher);
        if (!this.mountOrigins.has(mount) && typeof url?.host === "string") {
          this.mountOrigins.set(mount, urlOrigin(url as Record<string, unknown>));
        }
        if (parameters.customDomains === true) entry.customDomains = true;
      });
      customDomains ||= entry.customDomains;
      out.set(mount, entry);
    }
    if (customDomains && this.resource.unknownHosts === "reject") {
      throw new RuntimeError(
        "ERR_HTTP_UNKNOWN_HOSTS_CUSTOM_DOMAINS",
        `Http.Server[${name}] sets \`unknownHosts: reject\`, and a mount names ` +
          `an address taking custom domains, which may arrive on any host. Drop one of the two.`,
      );
    }
    return out;
  }

  /**
   * Registering plugins and routes: nothing observable, and nothing repeatable —
   * a route registers exactly once.
   *
   * Written as if it runs once, because it does. A failed `init()` recovers
   * through this effect and the instance is discarded, so the next pass builds a
   * fresh Fastify rather than re-entering one that already has half its routes —
   * which is what the mount-by-mount resumability bookkeeping used to buy, and
   * what Fastify's duplicate-route error used to punish.
   *
   * ONE effect, not one per plugin and mount: Fastify has no unregister, so
   * `close()` is the only real inverse of anything attached to the instance.
   * Registering a per-mount inverse that undid nothing would be decoration.
   */
  init() {
    return this.ctx.effect("fastify plugins and routes", async () => {
      await this.setupPlugins();
      await this.setupRoutes();
      return { result: undefined, inverse: () => this.closeApp() };
    });
  }

  /** Idempotent: two effects name `close()` as their inverse (the routes, and
   *  the open socket), and both may unwind in one teardown. */
  private async closeApp(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.app.close();
  }

  /**
   * The level a request's records must reach: that of the mount serving its path, or none.
   * Matched on the concrete path, since that is what a mount prefix attaches to, the
   * longest prefix first whether its mount states a level or not; mounts sharing a prefix
   * (told apart by hostname) use the most verbose. The mount set is fixed, so it is built
   * once.
   *
   * A mount's `logging.level` exists because the import-scoped threshold (§12.2)
   * governs a whole module instance: one `Http.Server` is one resource in one
   * scope, so it cannot quieten `/health` while leaving `/api` alone. This can.
   */
  private mountLogFloor(): (url: string) => number {
    const floors = new Map<string, number>();
    for (const mount of this.activeMounts()) {
      const prefix = (mount.path ?? "").replace(/\/+$/, "");
      const level = mount.logging?.level;
      const floor = level ? severityForLevel(level) : 0;
      floors.set(prefix, Math.min(floor, floors.get(prefix) ?? floor));
    }
    if ([...floors.values()].every((floor) => floor === 0)) return () => 0;
    const longestFirst = [...floors].sort(([a], [b]) => b.length - a.length);
    return (url) => {
      const path = url.replace(/[?#].*$/s, "");
      return longestFirst.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`))?.[1] ?? 0;
    };
  }

  /**
   * The mounts this server attaches, `when:`-gated ones dropped.
   *
   * `when` is a startup decision, not a per-request one: it resolves with the
   * rest of the server's configuration, so an excluded mount registers no routes
   * at all rather than answering 404 — which is what makes leaving the API
   * reference out of a production deployment mean something. The referenced
   * resource is still created and initialized: it is an ordinary ref slot, filled
   * before this server ever runs.
   */
  private activeMounts(): ReadonlyArray<HttpMount> {
    return (this.resource.mounts ?? []).filter((mount) => mount.when !== false);
  }

  /**
   * One unit of work per request, opened by the first root `onRequest` hook — before
   * CORS, a mount's guard and body parsing — and settled when the raw response
   * closes, which covers a streamed and a hijacked reply alike. Every dispatch
   * the request drives runs on its context, and a client disconnect cancels
   * that context. Continues an inbound W3C `traceparent`.
   *
   * The settle writes the request's one record, `http.server.request`; its contract
   * is that `event_name` and the attributes, never the message text.
   */
  private installRequestUnit() {
    const ref = { kind: "Http.Server", name: this.resource.metadata.name };
    const floorFor = this.mountLogFloor();
    this.app.addHook("onRequest", async (request, reply) => {
      const cancellation = this.ctx.createCancellationSource();
      const method = request.method;
      // The matched TEMPLATE, never the concrete path, and absent when nothing matched: it
      // is what records are aggregated on, so a 404 scan must not write into it.
      // `routeOptions` rebuilds an object on every access, so it is read once.
      const route = request.routeOptions.url;
      const traceparent = singleHeader(request.headers.traceparent);
      const tracestate = singleHeader(request.headers.tracestate);
      const opening = this.ctx.openUnit({
        ref,
        label: route === undefined ? method : `${method} ${route}`,
        attributes: { "http.request.method": method, "http.route": route },
        cancellation,
        ...(traceparent === undefined
          ? {}
          : { inbound: { traceparent, ...(tracestate === undefined ? {} : { tracestate }) } }),
      });
      let unit: OpenUnit | undefined;
      let decidedBy: DecidingError | undefined;
      let closed = false;
      let reportedLate = false;
      const floor = floorFor(request.url);
      const intake: RequestIntake = { reply, cancellation, bodyPulled: 0 };
      this.requestIntakes.set(request, intake);
      // Node detaches the response's socket before this listener runs.
      const socket = request.raw.socket;
      lingerOverUnreadBody(socket, request.raw, () => requestBodyArrived(request.raw, intake.bodyPulled));
      reply.raw.once("finish", () => {
        if (!requestBodyArrived(request.raw, intake.bodyPulled)) closeConnection(reply.raw, socket);
      });
      // Attached before the first await, so a disconnect during the open is seen.
      reply.raw.on("close", () => {
        closed = true;
        // Every byte was handed to the connection; `writableEnded` says only that `end()` ran.
        const completed = reply.raw.writableFinished;
        const ending = requestEnding(completed, reply, decidedBy, intake.refusal);
        // A request an error decided is settled before it is cancelled: the client did
        // not end it.
        if (!completed && !decidedBy) cancellation.cancel("client-disconnect");
        const settle = (open: OpenUnit) => {
          void open.settle(ending.outcome, {
            attributes: ending.attributes,
            error: ending.error,
            completionRecord: ending.severity < floor ? null : completionRecordOf(ending.severity, completed),
          });
          // A HEAD's source may still be at its first pull, which only cancelling ends.
          if (completed && method !== "HEAD") cancellation.dispose();
          else cancellation.cancel("client-disconnect");
        };
        // A failed open is reported by the hook awaiting it.
        if (unit) settle(unit);
        else void opening.then(settle, () => undefined);
      });
      const language = () => this.languageOf(request);
      const timeZone = () => this.timeZoneOf(request);
      const connection = this.connectionOf(request);
      const open = (unit = await opening);
      this.requestTraces.set(request, {
        context: open.context,
        get lang() {
          return language().lang;
        },
        get timeZone() {
          return timeZone().timeZone;
        },
        get tls() {
          return connection.tls;
        },
        get clientCertificate() {
          return connection.clientCertificate;
        },
        principal: null,
        reject: (error, options) => {
          const report = { error, unclaimed: options?.unclaimed === true };
          if (!closed) {
            decidedBy = report;
            return;
          }
          // The request's record is written; a failure nobody answered gets its own.
          if (reportedLate || SEVERITY.error < floor || !reportsAfterRecord(report)) return;
          reportedLate = true;
          this.ctx.log.error(
            "Request failed after its response closed",
            { "error.type": errorTypeOf(error) },
            { eventName: "http.server.request.failed_after_close", context: open.context, error },
          );
        },
      });
      intake.language = this.negotiateLanguage(request, reply);
      intake.timeZone = this.negotiateTimeZone(request, reply);
    });
    // The received side carries no outcome, so it is `debug`: its one use is a request
    // that hangs and never completes.
    this.app.addHook("onRequest", async (request) => {
      if (!this.ctx.log.enabled(SEVERITY.debug) || SEVERITY.debug < floorFor(request.url)) return;
      const route = request.routeOptions?.url;
      this.ctx.log.debug(
        "Request received",
        {
          "http.request.method": request.method,
          ...(route === undefined ? {} : { "http.route": route }),
          "url.path": request.url,
        },
        { eventName: "http.server.request.started", context: this.requestTraces.get(request)?.context },
      );
    });
    // Covers a response whose headers were set before its language was read.
    this.app.addHook("onSend", async (request) => {
      const intake = this.requestIntakes.get(request);
      intake?.language?.apply();
      intake?.timeZone?.apply();
    });
  }

  /** The request's TLS session and client certificate, read when first asked. */
  private connectionOf(request: FastifyRequest): RequestConnection {
    let connection = this.requestConnections.get(request);
    if (!connection) {
      const forwarded = this.resource.forwardedClientCertificate;
      connection = requestConnection(request, forwarded, (reason) =>
        this.ctx.log.warn(
          "Forwarded client certificate unreadable",
          {
            "httpserver.forwarded_certificate.header": forwarded!.header,
            "httpserver.forwarded_certificate.format": forwarded!.format,
            "error.message": reason,
          },
          {
            eventName: "http.server.forwarded_certificate.unreadable",
            context: this.requestTraces.get(request)?.context,
          },
        ),
      );
      this.requestConnections.set(request, connection);
    }
    return connection;
  }

  /** The language of a request: the server's `preferredLanguages` first, then
   *  `Accept-Language` by quality, then the application's own. */
  private negotiateLanguage(request: FastifyRequest, reply: FastifyReply): RequestLanguage {
    const translations = this.ctx.translations;
    const varies = translations.languages().length > 1;
    if (!varies) return this.fallbackLanguage(reply);
    const preferred: string[] = [];
    if (this.resource.preferredLanguages !== undefined) {
      const evaluated = this.ctx.moduleContext.expandWith(this.resource.preferredLanguages, {
        request: this.requestHead(request),
      });
      if (!Array.isArray(evaluated)) {
        throw preferredLanguagesInvalid(`produced ${describeKind(evaluated)}, not a list of strings`);
      }
      for (const tag of evaluated) {
        if (typeof tag !== "string") {
          throw preferredLanguagesInvalid(`produced a list holding ${describeKind(tag)}, not a string`);
        }
        preferred.push(tag);
      }
    }
    const tag = translations.negotiate([...preferred, ...acceptedLanguages(request.headers["accept-language"])]);
    return new RequestLanguage(tag, reply, translations, true, this.preferenceReads);
  }

  /** The zone of a request: the server's `preferredTimeZones` in order, then the
   *  `telo-time-zone` cookie; the kernel adds the Application's zone and `UTC`. */
  private negotiateTimeZone(request: FastifyRequest, reply: FastifyReply): RequestTimeZone {
    const candidates: TimeZoneCandidate[] = [];
    if (this.resource.preferredTimeZones !== undefined) {
      const evaluated = this.ctx.moduleContext.expandWith(this.resource.preferredTimeZones, {
        request: this.requestHead(request),
      });
      if (!Array.isArray(evaluated)) {
        throw preferredTimeZonesInvalid(`produced ${describeKind(evaluated)}, not a list of strings`);
      }
      evaluated.forEach((timeZone, index) => {
        if (typeof timeZone !== "string") {
          throw preferredTimeZonesInvalid(`produced a list holding ${describeKind(timeZone)}, not a string`);
        }
        candidates.push({ timeZone, source: `preferredTimeZones[${index}]`, suppliedBy: "application" });
      });
    }
    const reported = parseCookieHeader(request.headers.cookie)[TIME_ZONE_COOKIE];
    if (reported !== undefined) {
      candidates.push({ timeZone: reported, source: `the ${TIME_ZONE_COOKIE} cookie`, suppliedBy: "client" });
    }
    return new RequestTimeZone(this.ctx.resolveTimeZone(candidates), reply, this.timeZoneReads);
  }

  /** The request's zone; a request that failed before it was resolved gets the Application's own. */
  private timeZoneOf(request: FastifyRequest, reply?: FastifyReply): RequestTimeZone {
    const held = this.requestIntakes.get(request)?.timeZone;
    if (held) return held;
    return new RequestTimeZone(
      this.ctx.resolveTimeZone([]),
      reply ?? this.requestIntakes.get(request)!.reply,
      new Set(),
    );
  }

  /** The request head `preferredLanguages` and `preferredTimeZones` read. */
  private requestHead(request: FastifyRequest) {
    return withConnection(
      {
        method: request.method,
        path: request.url,
        targetUri: `${requestOrigin(request)}${request.url}`,
        host: this.requestHost(request.raw),
        headers: normalizeHeaders(request.headers),
        query: requestBag(request.query),
        cookies: parseCookieHeader(request.headers.cookie),
        ip: request.ip,
      },
      this.connectionOf(request),
    );
  }

  private fallbackLanguage(reply: FastifyReply): RequestLanguage {
    const translations = this.ctx.translations;
    return new RequestLanguage(translations.fallback, reply, translations, false, new Set());
  }

  /** The request's language; a request that failed before it was negotiated is answered in the application's own. */
  private languageOf(request: FastifyRequest, reply?: FastifyReply): RequestLanguage {
    const held = this.requestIntakes.get(request)?.language;
    if (held) return held;
    return this.fallbackLanguage(reply ?? this.requestIntakes.get(request)!.reply);
  }

  /** A refusal this server answers itself, outside any dispatch, as its problem:
   *  its display message is the one this kind declares for its code. */
  private refusalProblem(status: number, refusal: InvokeError, language: RequestLanguage) {
    return problemDetails(status, {
      code: refusal.code,
      data: refusal.data,
      displayMessage: language.show(
        refusal.displayMessage ?? this.ctx.declaredDisplayMessage(refusal.code, refusal.data),
      ),
    });
  }

  /**
   * A failure carrying no code — a crash, or the framework's own refusal of a
   * malformed request (an unparseable body, an unsupported media type) — as the
   * bare problem of its status: the framework's 4xx when it set one, else 500.
   * Its message goes to the log, on the request's record, and never onto the wire.
   */
  private answerUncoded(error: unknown, request: FastifyRequest, reply: FastifyReply) {
    const status = declaredStatusOf(error) ?? 500;
    this.reportDecidingError(request, error, { unclaimed: status >= 500 });
    reply.code(status);
    reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
    return reply.send(problemDetails(status));
  }

  /** The error that decided a response, reported to its request's unit. An error raised
   *  before the unit opened (its hook's own) has no record to ride on and is logged. */
  private reportDecidingError(request: FastifyRequest, error: unknown, options?: { unclaimed: boolean }): void {
    const trace = this.requestTraces.get(request);
    if (trace) trace.reject(error, options);
    else this.ctx.log.error("Request failed before it was opened", undefined, { error });
  }

  /**
   * Accept a multipart body out of the box.
   *
   * Fastify ships parsers for JSON and urlencoded and nothing else, so a route
   * receiving a file upload answered 415 before any handler ran — a failure that
   * names a media type the author DID send and points at no fix. Every server
   * taking an upload had to discover `contentTypeParsers` first.
   *
   * Registered as RAW BYTES rather than a string, because that is what a
   * multipart body is: decoding it as text corrupts every binary part, and the
   * parts are the point. The handler receives the undrained request body, counted
   * against the body limit as it is pulled, which `Multipart.Decoder` consumes.
   *
   * Registered UNCONDITIONALLY, as a regex. Fastify keys a duplicate on the exact
   * string (or the regex's `toString()`) and consults its string parsers before
   * its regex ones, so a declared `multipart/form-data` neither collides with this
   * nor is shadowed by it — it simply wins for its own type. Skipping the default
   * whenever any multipart parser was declared would instead disable it for the
   * SIBLING subtypes the author did not customize, so declaring a parser for
   * `form-data` would silently restore the 415 for `related` and `mixed`.
   */
  private installDefaultMultipartParser(): void {
    this.app.addContentTypeParser(/^multipart\//, this.streamedBody);
  }

  /**
   * A body of any `+json` type (RFC 6839) is read as `application/json` is: the
   * default JSON parser over the buffered text, so the same charset handling,
   * body limit, malformed-body refusal and schema validation apply. Registered
   * as a pattern, so a `contentTypeParsers` entry naming one exact type
   * replaces it for that type alone.
   */
  private installStructuredJsonParser(): void {
    const parseJson = this.app.getDefaultJsonParser("error", "error");
    this.app.addContentTypeParser(/^[^/;\s]+\/[^;\s]*\+json\s*(?:;.*)?$/i, { parseAs: "string" }, (_request, body, done) => {
      parseJson(_request, body as string, done);
    });
  }

  /**
   * The raw parser behind every streamed body: the undrained request, held to the
   * matched route's body limit. A declared length over the limit is refused before
   * anything is read; a chunked one is counted as the handler pulls it.
   */
  private readonly streamedBody = (
    request: FastifyRequest,
    payload: IncomingMessage,
    done: (error: Error | null, body?: unknown) => void,
  ): void => {
    const maxBodyBytes = request.routeOptions.bodyLimit;
    const contentLength = declaredContentLength(request.headers["content-length"]);
    if (contentLength !== undefined && contentLength > maxBodyBytes) {
      done(new RequestBodyOverLimit());
      return;
    }
    const intake = this.intakeOf(request);
    // A body the access stage already read is replayed whole; only the wire is counted.
    const source = this.bufferedBodies.has(request) ? payload : unreadRequestBody(payload, intake);
    done(
      null,
      boundedRequestBody(source, maxBodyBytes, () => {
        this.refuseStreamedBody(intake, requestBodyTooLarge(maxBodyBytes, contentLength));
        return requestBodyCancellation();
      }),
    );
  };

  private intakeOf(request: FastifyRequest): RequestIntake {
    const intake = this.requestIntakes.get(request);
    if (!intake) {
      throw new RuntimeError(
        "ERR_HTTP_REQUEST_SCOPE_MISSING",
        `Http.Server[${this.resource.metadata.name}] opened no request scope for ${request.method} ${request.url}`,
      );
    }
    return intake;
  }

  /**
   * A streamed body crossed its limit while a handler was reading it: the
   * request's own invocation is cancelled and the 413 is written at once, on the
   * raw response, so the reply is sent before the handler settles and nothing it
   * returns or throws afterwards is rendered. A response that already began
   * cannot carry a status any more, so its connection is closed instead.
   */
  private refuseStreamedBody(intake: RequestIntake, refusal: InvokeError): void {
    intake.refusal = refusal;
    intake.cancellation.cancel(REQUEST_BODY_TOO_LARGE_REASON);
    const { reply } = intake;
    const raw = reply.raw;
    if (raw.headersSent) {
      raw.destroy();
      return;
    }
    const body = JSON.stringify(
      this.refusalProblem(413, refusal, intake.language ?? this.fallbackLanguage(reply)),
    );
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) raw.setHeader(name, value);
    }
    raw.statusCode = 413;
    raw.setHeader("content-type", `${PROBLEM_MEDIA_TYPE}; charset=utf-8`);
    raw.setHeader("content-length", Buffer.byteLength(body));
    raw.setHeader("connection", "close");
    raw.end(body);
  }

  /** The same 413 for a body refused before any handler ran: a declared length
   *  over the limit, or a buffered body that drained past it. */
  private answerBodyTooLarge(request: FastifyRequest, reply: FastifyReply) {
    const refusal = requestBodyTooLarge(
      request.routeOptions.bodyLimit,
      declaredContentLength(request.headers["content-length"]),
    );
    this.intakeOf(request).refusal = refusal;
    reply.code(413);
    reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
    reply.header("Connection", "close");
    return reply.send(this.refusalProblem(413, refusal, this.languageOf(request, reply)));
  }

  /**
   * A response written while its request's body has not fully arrived says the
   * connection closes. The remainder is not drained: what the host still takes
   * off the socket while it closes is discarded, so the connection cannot carry
   * another request. Decided here for every response,
   * whoever wrote it; one whose headers went out earlier is closed at its end
   * by the request's `finish` listener. A response written while the server
   * closes says so too, since its connection ends after it.
   */
  private installUnreadBodyClose(): void {
    this.app.addHook("onSend", (request, reply, payload, done) => {
      if (this.listener.closing || !this.bodyArrived(request)) reply.header("Connection", "close");
      done();
    });
  }

  /**
   * The whole body, read for a source that reads it: within the route's body
   * limit, a declared length over it refused before anything is read. A body
   * over the limit is the server's own 413, raised before any source runs.
   */
  private async readBody(request: FastifyRequest): Promise<Uint8Array> {
    const held = this.bufferedBodies.get(request);
    if (held) return held;
    const maxBodyBytes = request.routeOptions.bodyLimit;
    const contentLength = declaredContentLength(request.headers["content-length"]);
    if (contentLength !== undefined && contentLength > maxBodyBytes) throw new RequestBodyOverLimit();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of unreadRequestBody(request.raw, this.intakeOf(request))) {
      length += chunk.byteLength;
      if (length > maxBodyBytes) throw new RequestBodyOverLimit();
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks, length);
    this.bufferedBodies.set(request, body);
    return body;
  }

  /** Every parser, a mount's included, and the streamed intake read a body the access stage read. */
  private installBufferedPayload(): void {
    this.app.addHook("preParsing", (request, _reply, payload, done) => {
      const body = this.bufferedBodies.get(request);
      if (!body) return done(null, payload);
      const replay = Readable.from([body], { objectMode: false }) as Readable & { receivedEncodedLength?: number };
      replay.receivedEncodedLength = body.byteLength;
      done(null, replay);
    });
  }

  private bodyArrived(request: FastifyRequest): boolean {
    return requestBodyArrived(request.raw, this.requestIntakes.get(request)?.bodyPulled ?? 0);
  }

  private async setupPlugins() {
    // First, so every later hook sees the target as sent.
    this.app.addHook("onRequest", async (request) => this.malformedTargets.restore(request.raw));
    this.installRequestUnit();
    // Before every mount and access check; present only under a watch generation.
    if (this.ctx.watchGeneration !== undefined) {
      this.liveReload = new LiveReload(this.ctx.watchGeneration);
      this.liveReload.install(this.app);
    }
    this.installUnknownHostRefusal();
    this.installUnreadBodyClose();
    this.installBufferedPayload();
    publishRequestHost(this.app, this.requestHost);
    publishHostRoutes(this.app, this.hostRoutes);
    // A JSON body's reader is not Telo, so a CEL value in it is written as its
    // plain form — RFC 3339 text for a timestamp, `"5400s"` for a duration,
    // base64url for bytes — whether or not the route declares a response schema.
    this.app.addHook("preSerialization", async (_request, _reply, payload) => toPlainJson(payload));
    this.installDefaultMultipartParser();
    this.installStructuredJsonParser();
    for (const { contentType, parser, stream } of this.resource.contentTypeParsers ?? []) {
      if (stream) {
        // Raw passthrough: no `parseAs`, so nothing is buffered and AJV never
        // sees the body. The matching route wraps `request.body` in a
        // `Stream<Uint8Array>` — see http-api-controller.
        this.app.addContentTypeParser(contentType, this.streamedBody);
      } else if (parser) {
        const parse = resolveInvocableDispatcher(
          parser,
          this.ctx,
          () => `Http.Server "${this.resource.metadata.name}": the '${contentType}' content type parser`,
        );
        this.app.addContentTypeParser(
          contentType,
          { parseAs: "string" },
          async (request, body, done) => {
            try {
              done(null, await parse({ body }, this.requestScope.forRequest(request).context));
            } catch (err) {
              done(err as Error, undefined);
            }
          },
        );
      } else {
        this.app.addContentTypeParser(contentType, { parseAs: "string" }, (_req, body, done) => {
          done(null, body);
        });
      }
    }

    if (this.resource.cors) {
      // Only forward the fields the manifest actually set. Spreading `undefined`
      // for an unset option overrides @fastify/cors's own defaults with
      // `undefined` — notably `preflight: undefined` disables the preflight 204
      // reply (its `OPTIONS *` handler then `callNotFound()`s → 404), which a
      // browser reports as "preflight … does not have HTTP ok status".
      const cfg = this.resource.cors;
      const corsOptions: Record<string, unknown> = {};
      for (const key of [
        "origin",
        "methods",
        "allowedHeaders",
        "exposedHeaders",
        "credentials",
        "maxAge",
        "cacheControl",
        "preflightContinue",
        "optionsSuccessStatus",
        "preflight",
        "strictPreflight",
        "hideOptionsRoute",
      ] as const) {
        if (cfg[key] !== undefined) corsOptions[key] = cfg[key];
      }
      // `maxAge` is printed into a header, which prints an int64 exactly; these
      // two @fastify/cors reads only as a number (a status code, and an integer
      // `cacheControl` it otherwise drops without a word).
      for (const key of ["optionsSuccessStatus", "cacheControl"] as const) {
        const value = cfg[key];
        if (value !== undefined && typeof value !== "string") {
          corsOptions[key] = integerSetting(
            value,
            `Http.Server[${this.resource.metadata.name}]`,
            `cors.${key}`,
          );
        }
      }
      await this.app.register(cors, corsOptions);
    }

    // The outermost rung of the catch ladder, and the last-resort problem.
    //
    // A route renders what its own `catches:` claims, then its router's; what
    // neither claims is rethrown and arrives here. That is what makes a
    // server-level list reach every mount — including a third-party one, whose
    // escaping errors genuinely are this server's to render — without widening the mount contract, which could only carry HTTP
    // outcome entries onto seams that have no use for them.
    //
    // A non-InvokeError has no `error.code` for a `when:` to key on, so it is
    // answered as the bare problem of its status.
    this.app.setErrorHandler(async (error, request, reply) => {
      // The server's own answer, ahead of every `catches:` list.
      if (isRequestBodyOverLimit(error)) return this.answerBodyTooLarge(request, reply);
      if (!isInvokeError(error)) return this.answerUncoded(error, request, reply);
      this.reportDecidingError(request, error);

      const language = this.languageOf(request, reply);
      const invokeError = {
        code: error.code,
        message: error.message,
        data: error.data,
        displayMessage: language.show(error.displayMessage),
      };
      const normalizedHeaders: Record<string, any> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        normalizedHeaders[key.toLowerCase()] = value;
      }
      const timeZone = this.timeZoneOf(request, reply);
      const requestContext = {
        request: withConnection(
          withTimeZone(withLang(
            {
              method: request.method,
              path: request.url,
              host: this.requestHost(request.raw),
              ip: request.ip,
              headers: normalizedHeaders,
              cookies: parseCookieHeader(request.headers.cookie),
              principal: this.requestTraces.get(request)?.principal ?? null,
            },
            () => language.lang,
          ), () => timeZone.timeZone),
          this.connectionOf(request),
        ),
      };
      const rendered = await dispatchCatches(
        this.resource.catches,
        invokeError,
        requestContext,
        (request.headers as Record<string, string | string[] | undefined>)["accept"]?.toString(),
        this.ctx.moduleContext,
        this.ctx.validateSchema.bind(this.ctx),
        fastifyReplySink(reply),
      );
      if (rendered) return;

      // An access refusal no rung claimed is answered with its own status.
      const access = accessRefusalOf(error);
      if (access) {
        // A status of the server's own that says it could not decide is a failure nothing claimed.
        if (access.status >= 500) this.reportDecidingError(request, error, { unclaimed: true });
        reply.code(access.status);
        reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
        return reply.send(problemDetails(access.status, invokeError));
      }

      // No rung claimed it. The message stays off the wire, so the request's record keeps it.
      this.reportDecidingError(request, error, { unclaimed: true });
      reply.code(500);
      reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
      return reply.send(problemDetails(500, invokeError));
    });
    if (this.resource.openapi) {
      // Each route is documented at its full `mount-prefix + path` (see
      // http-api-controller), so the server is a single origin, not one entry per
      // mount. The URL is relative (`/`), so the doc is correct on every host and
      // behind any proxy — the client resolves it against wherever the reference
      // was loaded.
      //
      // This registers the document and nothing that serves it: rendering it is
      // Http.Reference's, mounted where the author wants it. Collection has to
      // stay here because @fastify/swagger reads a route's schema through an
      // `onRoute` hook in its own encapsulation context, so it must be at the
      // root scope before any mount registers its routes.
      const servers = [{ url: "/" }];
      await this.app.register(swagger, {
        openapi: {
          openapi: OPENAPI_VERSION,
          info: this.resource.openapi.info,
          servers,
        },
        transformObject: (document) =>
          "openapiObject" in document ? mergeResponseMedia(document.openapiObject) : document.swaggerObject,
      });
      // A trusted proxy upgrades the relative default to the request's own
      // origin, built per request from the forwarded headers. The rewrite itself
      // belongs to whichever mount serves the document, which is the only side
      // that knows its path.
      publishSpecServerUrlPolicy(this.app, this.trustsProxy);
    }
  }

  private async setupRoutes(): Promise<void> {
    const mounts = this.activeMounts();
    this.mountHosts = this.resolveMountHosts();
    const restricted = [...this.mountHosts.values()].some((entry) => entry.restricted);
    this.hostRoutes.setMounts([...this.mountHosts.values()]);
    for (const skipped of (this.resource.mounts ?? []).filter((mount) => mount.when === false)) {
      // Said out loud: a route set that is absent because a condition excluded
      // it is indistinguishable at request time from one that failed to
      // register.
      this.ctx.log.debug(
        "Mount excluded by its `when` condition",
        { "http.route": skipped.path || "/" },
        { eventName: "http.server.mount.excluded" },
      );
    }
    if (!this.resolvedNotFoundHandler) {
      // No route matched and no handler is declared: the bare 404 problem. Set
      // before the mounts register, so a mount's own not-found handler for its
      // prefix (a static SPA fallback) still answers there.
      this.app.setNotFoundHandler(async (_request, reply) => {
        reply.code(404);
        reply.header("Content-Type", PROBLEM_MEDIA_TYPE);
        return reply.send(problemDetails(404));
      });
    }
    // const resolveSchema = createSchemaResolver(this.ctx);
    for (let index = 0; index < mounts.length; index++) {
      const mount = mounts[index];
      const prefix = mount.path || "";
      // `mount.mount` is the live Telo.Mount instance injected by the kernel at Phase 5
      // (x-telo-ref `Telo.Mount`) — a same-module or imported-library mount, uniformly.
      const api = mount.mount;
      if (!api || typeof api.register !== "function") {
        // Thrown, not recorded: Phase-5 injection runs again before the next
        // init pass, so a mount that is merely not created YET resolves then.
        throw new Error(
          `Failed to mount at "${prefix}": mount target did not resolve to a Telo.Mount instance`,
        );
      }
      const guard = this.resolvedGuards.get(mount);
      const hosts = this.mountHosts.get(mount)!;
      // An encapsulated context confines what belongs to this mount — its
      // guard's hook, its host constraint — to its own routes: CORS (and its
      // preflight route) and the not-found handler live in the root context and
      // never see either, and a sibling mount has its own. No `prefix` option —
      // the mount carries its prefix on each route, which keeps the OpenAPI
      // paths whole.
      await this.app.register(async (scope) => {
        scope.addHook("onRoute", (route) => {
          if (restricted) route.constraints = { ...(route.constraints ?? {}), teloHost: hosts.id };
          this.hostRoutes.record(route.url, route.method, hosts);
        });
        // Authentication, then authorization, then the guard: hooks run in the
        // order they are added.
        // codeql[js/missing-rate-limiting] this is the mount's authentication and authorization hook; throttling is the author's `authentication.throttle`, enforced inside it
        scope.addHook("onRequest", await this.accessHook(mount, index));
        scope.addHook("onRoute", (route) => this.checkRouteAccess(mount, index, route.config));
        if (guard) scope.addHook("onRequest", this.guardHook(guard, `/mounts/${index}/guard/invoke`));
        await api.register(scope, prefix, this.requestScope, await this.mountAccess(mount, index));
      });
      if (mount.protectedResource) {
        // Outside the mount's scope: its access hook never runs on the document.
        await this.app.register(async (scope) => {
          scope.addHook("onRoute", (route) => {
            if (restricted) route.constraints = { ...(route.constraints ?? {}), teloHost: hosts.id };
            this.hostRoutes.record(route.url, route.method, hosts);
          });
          await this.registerProtectedResource(scope, mount, index);
        });
      }
    }

    if (this.resolvedNotFoundHandler) {
      const handler = this.resolvedNotFoundHandler;
      this.app.setNotFoundHandler(async (request, reply) => {
        const normalizedHeaders: Record<string, any> = {};
        for (const [key, value] of Object.entries(request.headers)) {
          normalizedHeaders[key.toLowerCase()] = value;
        }
        const language = this.languageOf(request, reply);
        const timeZone = this.timeZoneOf(request, reply);
        const requestContext = {
          request: withConnection(
            withTimeZone(withLang(
              {
                method: request.method,
                path: request.url,
                host: this.requestHost(request.raw),
                // The transport's own bags, as maps in the CEL value domain — see `requestBag`.
                params: requestBag(request.params),
                query: requestBag(request.query),
                headers: normalizedHeaders,
                cookies: parseCookieHeader(request.headers.cookie),
                body: request.body,
              },
              () => language.lang,
            ), () => timeZone.timeZone),
            this.connectionOf(request),
          ),
        };
        const acceptHeader = (
          (request.headers as Record<string, string | string[] | undefined>)["accept"] as
            | string
            | undefined
        )?.toString();

        const trace = this.requestScope.forRequest(request);
        const sink = fastifyReplySink(reply, (stream) => this.ctx.bindStream(trace.context, stream));

        // The handler is dispatched exactly the evaluated `inputs:` map (`{}` when
        // omitted or written empty): nothing spread, nothing nested.
        const invokeInput: Record<string, any> =
          (this.ctx.moduleContext.expandWith(handler.inputs, requestContext) as any) ?? {};

        let result: any;
        try {
          result = await this.ctx.invoke(handler.kind, handler.name, invokeInput, {
            ctx: deriveContext(trace.context, { calledAt: "/notFoundHandler/invoke" }),
          });
        } catch (err) {
          if (requestBodyRefused(trace.context)) return reply;
          if (!isInvokeError(err)) throw err;
          trace.reject(err);
          // The not-found handler's own entries first; anything they decline
          // rethrows to the server's error handler, which is the same ladder a
          // mounted route's throw takes.
          const rendered = await dispatchCatches(
            handler.catches,
            {
              code: err.code,
              message: err.message,
              data: err.data,
              displayMessage: language.show(err.displayMessage),
            },
            requestContext,
            acceptHeader,
            this.ctx.moduleContext,
            this.ctx.validateSchema.bind(this.ctx),
            sink,
          );
          if (!rendered) throw err;
          return reply;
        }
        if (requestBodyRefused(trace.context)) return reply;

        if (handler.returns) {
          await dispatchReturns(
            handler.returns,
            result,
            requestContext,
            acceptHeader,
            this.ctx.moduleContext,
            this.ctx.validateSchema.bind(this.ctx),
            sink,
            trace,
          );
          return reply;
        }
        // A string status passes through to Fastify as the handler wrote it.
        reply.code(responseStatusOf(result?.status, this.resource.metadata.name) as number);
        if (result?.headers) {
          Object.entries(result.headers).forEach(([key, value]) =>
            reply.header(key, value as string),
          );
        }
        return reply.send(result?.body ?? result);
      });
    }
  }

  /** The mount's verifiers as the seam dispatches them. */
  private mountEntries(mount: HttpMount, index: number): AccessEntry[] {
    const verifiers = mount.authentication?.verifiers;
    if (!verifiers) return [];
    return liveEntries(verifiers, this.accessRefs.get(mount)!.verifiers, `/mounts/${index}/authentication/verifiers`);
  }

  private async mountAccess(mount: HttpMount, index: number): Promise<MountAccess> {
    return {
      deniesAnonymous: mount.authentication !== undefined && mount.authentication.anonymous !== "allow",
      protectedResource: mount.protectedResource !== undefined,
      issuers: (await protectedResourceReadings(this.mountEntries(mount, index))).issuers,
    };
  }

  /** `GET /.well-known/oauth-protected-resource<mount path>` (RFC 9728), unauthenticated. */
  private async registerProtectedResource(scope: FastifyInstance, mount: HttpMount, index: number): Promise<void> {
    const written = mount.protectedResource!;
    const readings = await protectedResourceReadings(this.mountEntries(mount, index));
    const path = mount.path ?? "";
    const publicOrigin = this.mountOrigins.get(mount);
    scope.route({
      method: "GET",
      url: metadataPath(path),
      handler: async (request, reply) => {
        reply.header("Content-Type", "application/json");
        return reply.send(
          protectedResourceDocument(resourceOf({ path, ...(publicOrigin ? { publicOrigin } : {}) }, request), written, readings),
        );
      },
    });
  }

  /** The mount's authentication and authorization hook, its slots read off the
   *  live instances Phase 5 injected. */
  private async accessHook(mount: HttpMount, index: number) {
    const refs = this.accessRefs.get(mount);
    const at = `/mounts/${index}`;
    const label = `Http.Server[${this.resource.metadata.name}] mounts[${index}]`;
    const authentication = mount.authentication
      ? {
          ...(mount.authentication.verifiers
            ? { verifiers: liveEntries(mount.authentication.verifiers, refs!.verifiers, `${at}/authentication/verifiers`) }
            : {}),
          ...(mount.authentication.anonymous ? { anonymous: mount.authentication.anonymous } : {}),
          ...(mount.authentication.throttle
            ? {
                throttle: liveThrottle(mount.authentication.throttle, refs!.throttle!, at, (key, request) =>
                  (this.ctx.moduleContext.expandWith({ key }, { request }) as { key: unknown }).key,
                ),
              }
            : {}),
        }
      : undefined;
    for (const entry of authentication?.verifiers ?? []) {
      if ((await readingOf(entry.from.instance)).requiresTrustedProxy === true && !this.trustsProxy) {
        throw proxySourceUntrusted(label, entry);
      }
    }
    const written = mount.authorization;
    const authorization: AuthorizationSetting | undefined = written
      ? {
          policy: {
            ...refs!.policy!,
            instance: written.policy as ResourceInstance,
            calledAt: `${at}/authorization/policy`,
          },
          evaluate: (request, principal) =>
            (this.ctx.moduleContext.expandWith(
              { inputs: written.inputs },
              { request: this.accessRequestContext(request, principal) },
            ) as { inputs: Record<string, unknown> }).inputs,
        }
      : undefined;
    return mountAccessHook({
      ctx: this.ctx,
      label,
      ...(authentication ? { authentication } : {}),
      ...(authorization ? { authorization } : {}),
      path: mount.path ?? "",
      ...(this.mountOrigins.has(mount) ? { publicOrigin: this.mountOrigins.get(mount)! } : {}),
      protectedResource: mount.protectedResource !== undefined,
      trace: (request) => this.requestTraces.get(request)!,
      credentialRequest: (request) => this.credentialRequest(request),
      readBody: (request) => this.readBody(request),
      declaredDisplayMessage: (code, data) => this.ctx.declaredDisplayMessage(code, data),
    });
  }

  /**
   * A route a mount registers with access settings of its own: a route whose
   * effective authentication denies anonymous callers with no verifier serves
   * nothing, and a forwarded identity belongs to a mount only.
   */
  private checkRouteAccess(mount: HttpMount, index: number, config: unknown): void {
    const route = (config as Record<string, unknown> | undefined)?.[ROUTE_ACCESS] as RouteAccess | undefined;
    const own = route?.authentication;
    if (!own) return;
    const verifiers = own.verifiers ?? mount.authentication?.verifiers ?? [];
    const anonymous = own.anonymous ?? mount.authentication?.anonymous ?? "deny";
    if (verifiers.length === 0 && anonymous === "deny") {
      throw new RuntimeError(
        "ERR_AUTHENTICATION_UNSATISFIABLE",
        `Http.Server[${this.resource.metadata.name}] mounts[${index}] mounts a route whose authentication denies ` +
          `anonymous callers while neither the route nor the mount names a verifier, so no request can be served there.`,
      );
    }
  }

  /** What a credential source reads; the body is added for a source that reads it. */
  private credentialRequest(request: FastifyRequest): CredentialRequest {
    const connection = this.connectionOf(request);
    return {
      method: request.method,
      path: request.url,
      targetUri: `${requestOrigin(request)}${request.url}`,
      host: this.requestHost(request.raw),
      headers: normalizeHeaders(request.headers),
      query: requestBag(request.query),
      cookies: parseCookieHeader(request.headers.cookie),
      ip: request.ip,
      tls: connection.tls,
      clientCertificate: connection.clientCertificate as Record<string, unknown> | null,
    };
  }

  /** `request` as a mount's `authorization` reads it. */
  private accessRequestContext(request: FastifyRequest, principal: Readonly<Record<string, unknown>> | null) {
    const language = this.languageOf(request);
    const timeZone = this.timeZoneOf(request);
    return withTimeZone(withLang(
      {
        headers: normalizeHeaders(request.headers),
        query: requestBag(request.query),
        path: request.url,
        host: this.requestHost(request.raw),
        cookies: parseCookieHeader(request.headers.cookie),
        method: request.method,
        ip: request.ip,
        principal,
      },
      () => language.lang,
    ), () => timeZone.timeZone);
  }

  /**
   * `onRequest` runs after the root context's hooks (the request's unit, CORS) and
   * before the body is parsed; the guard dispatches on the request's context, so
   * it nests under the request span and a client disconnect cancels it. A throw
   * no rung of `guard.catches` claims is rethrown to the server's error handler,
   * whose `catches:` and 500 problem follow — so a guard that fails never lets
   * the request through.
   */
  private guardHook(guard: ResolvedGuard, calledAt: string) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const language = this.languageOf(request, reply);
      const timeZone = this.timeZoneOf(request, reply);
      const requestContext = {
        request: withConnection(
          withTimeZone(withLang(
            {
              headers: normalizeHeaders(request.headers),
              cookies: parseCookieHeader(request.headers.cookie),
              query: requestBag(request.query),
              path: request.url,
              host: this.requestHost(request.raw),
              method: request.method,
              ip: request.ip,
              principal: this.requestScope.forRequest(request).principal,
            },
            () => language.lang,
          ), () => timeZone.timeZone),
          this.connectionOf(request),
        ),
      };
      const inputs =
        Object.keys(guard.inputs).length > 0
          ? ((this.ctx.moduleContext.expandWith(guard.inputs, requestContext) as Record<
              string,
              unknown
            >) ?? {})
          : {};
      const trace = this.requestScope.forRequest(request);
      try {
        await this.ctx.invoke(guard.kind, guard.name, inputs, {
          ctx: deriveContext(trace.context, { calledAt }),
        });
      } catch (err) {
        if (!isInvokeError(err)) throw err;
        trace.reject(err);
        const rendered = await dispatchCatches(
          guard.catches,
          {
            code: err.code,
            message: err.message,
            data: err.data,
            displayMessage: language.show(err.displayMessage),
          },
          requestContext,
          request.headers.accept?.toString(),
          this.ctx.moduleContext,
          this.ctx.validateSchema.bind(this.ctx),
          fastifyReplySink(reply),
        );
        if (!rendered) throw err;
        return reply;
      }
    };
  }

  /**
   * The hold, the listening socket — a held one when the host or the kernel
   * holds one for the port (`ctx.claimListener`), else a bind — then the announcement — no error handling of
   * its own. A `listen()` that throws — a bound port — unwinds the run frame, so
   * the hold is released and the routes are torn down without this method knowing
   * anything about recovery; the same unwind is what stops the server at teardown,
   * plain or TLS alike. The socket's inverse is registered the moment it listens,
   * so a failed announcement cannot leak it.
   */
  run() {
    return this.ctx
      .effect("kernel hold", async () => ({
        result: undefined,
        inverse: this.ctx.acquireHold(`http server ${this.resource.metadata.name}`),
      }))
      .effect("announce watch generations", async () => {
        const liveReload = this.liveReload;
        // A kernel older than ctx.onWatchGenerationChanged never moves a generation.
        const subscribe = this.ctx.onWatchGenerationChanged;
        const unsubscribe =
          liveReload && typeof subscribe === "function"
            ? subscribe.call(this.ctx, (generation) => liveReload.announce(generation))
            : () => {};
        // A cycle may have moved the generation between building this server and subscribing.
        const generation = this.ctx.watchGeneration;
        if (liveReload && generation !== undefined && generation !== liveReload.current) liveReload.announce(generation);
        return { result: undefined, inverse: unsubscribe };
      })
      .effect("listening socket", async () => {
        await this.app.ready();
        await this.listener.listen();
        const supplied = this.listener.suppliedSocket;
        const localUrl = localUrlOf(this.scheme, supplied?.address ?? this.address, this.port);
        this.ctx.log.info(
          "Listening",
          {
            "server.address": supplied?.address ?? this.address,
            ...(supplied === undefined ? {} : { "server.socket.supplied_by": supplied.suppliedBy }),
            "server.port": this.port,
            // The SOCKET's scheme, which is `https` only when `tls` is set. A public address is routinely
            // `https://` behind a terminator, so deriving from one would claim TLS
            // for a plaintext socket on the most common production deployment.
            "url.scheme": this.scheme,
            "url.full": localUrl,
          },
          { eventName: "http.server.started" },
        );
        await this.ctx.setStatus(
          this.ctx.readPlainEncoded(
            { localUrl },
            { type: "object", properties: { localUrl: LOCAL_URL_TYPE } },
          ) as Record<string, unknown>,
        );
        return {
          result: undefined,
          // Paired with the record above: a server that never listened has no
          // such effect, so it cannot report a close nothing matches with a start.
          // The drain starts first, but Fastify's close hooks run while it waits:
          // they are what end a long-lived response (an event stream) it waits on.
          inverse: async () => {
            await settleBoth(this.listener.close(), this.closeApp());
            this.ctx.log.info(
              "Stopped listening",
              { "server.address": supplied?.address ?? this.address, "server.port": this.port },
              { eventName: "http.server.stopped" },
            );
          },
        };
      })
      .effect("listening announced", async () => {
        await this.ctx.emitEvent(`${this.resource.metadata.name}.Listening`, {
          address: this.listener.suppliedSocket?.address ?? this.address,
          port: this.port,
          mounts: this.resource.mounts,
          openapi: this.resource.openapi,
        });
        return { result: undefined };
      });
  }
}

/** Awaits both, failing with every rejection. */
async function settleBoth(first: Promise<void>, second: Promise<void>): Promise<void> {
  const failures = (await Promise.allSettled([first, second]))
    .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
    .map((outcome) => outcome.reason);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Http.Server: stopping failed twice");
}

/** The status a handler's result answers with when no `returns:` entry decides
 *  it. A string stays Fastify's to read (and refuse), as it always was. */
function responseStatusOf(status: unknown, serverName: string): number | string {
  if (status === undefined || status === null) return 200;
  if (typeof status === "string") return status;
  return integerSetting(status, `Http.Server[${serverName}] notFoundHandler result`, "status");
}

/** `true`, `false` or a hop count; absent, the legacy `trustForwardedHeaders`. */
function trustProxyOf(resource: HttpServerResource): boolean | number {
  const configured = resource.trustProxy ?? resource.trustForwardedHeaders === true;
  return typeof configured === "boolean"
    ? configured
    : integerSetting(configured, `Http.Server[${resource.metadata?.name}]`, "trustProxy");
}

export async function create(
  resource: HttpServerResource,
  ctx: ResourceContext,
): Promise<ResourceInstance | null> {
  const label = `Http.Server[${resource.metadata?.name}]`;
  if (resource.port !== undefined || resource.host !== undefined) {
    throw new RuntimeError(
      "ERR_HTTP_SERVER_LISTEN_MOVED",
      `${label} writes the socket it binds at the top level, which moved under \`listen:\` — ` +
        `\`port\` is now \`listen.port\` and \`host\` is now \`listen.address\`.`,
    );
  }
  if (
    resource.unknownHosts === "reject" &&
    !(resource.mounts ?? []).some((mount) => mount.hostnames !== undefined)
  ) {
    throw new RuntimeError(
      "ERR_HTTP_UNKNOWN_HOSTS_NO_HOSTNAMES",
      `${label} sets \`unknownHosts: reject\`, and none of its mounts names \`hostnames\`, so ` +
        `every request whose host is not an IP literal would be refused.`,
    );
  }
  const trust = trustProxyOf(resource);
  if (resource.forwardedClientCertificate && !(trust === true || (typeof trust === "number" && trust > 0))) {
    throw new RuntimeError(
      "ERR_HTTP_FORWARDED_CERTIFICATE_UNTRUSTED",
      `${label} reads a forwarded client certificate from ` +
        `'${resource.forwardedClientCertificate.header}' but trusts no proxy, so any client could ` +
        `send that header. Set \`trustProxy\` to the proxy in front of this server.`,
    );
  }
  let resolvedNotFoundHandler: ResolvedHandler | null = null;
  if (resource.notFoundHandler) {
    const invoke = resource.notFoundHandler.invoke as unknown;
    let kind = "";
    let name = "";
    if (typeof invoke === "object" && invoke !== null) {
      const resolved = ctx.ensureKindRef(invoke);
      kind = resolved.kind;
      name = resolved.name;
    } else if (typeof invoke === "string") {
      // String form (schema oneOf: string | object) — resource name only.
      name = invoke;
    }
    resolvedNotFoundHandler = {
      kind,
      name,
      inputs: resource.notFoundHandler.inputs ?? {},
      returns: resource.notFoundHandler.returns,
      catches: resource.notFoundHandler.catches,
    };
  }
  const mounts = resource.mounts ?? [];
  if (mounts.some((mount) => mount.authentication) && !mounts.every((mount) => mount.authentication)) {
    const open = mounts.findIndex((mount) => !mount.authentication);
    throw new RuntimeError(
      "ERR_MOUNT_IMPLICITLY_PUBLIC",
      `${label} declares \`authentication\` on some mounts and not on mounts[${open}], so that mount is open ` +
        `to anyone. Declare \`authentication\` on every mount — \`{ anonymous: allow }\` for a public one.`,
    );
  }
  mounts.forEach((mount, index) => {
    const authentication = mount.authentication;
    if (mount.protectedResource && !authentication?.verifiers) {
      throw new RuntimeError(
        "ERR_PROTECTED_RESOURCE_WITHOUT_AUTHENTICATION",
        `${label} mounts[${index}] declares \`protectedResource\` on a mount whose \`authentication\` names no verifier, ` +
          `so the metadata would describe no authentication. List the mount's \`verifiers\`, or remove \`protectedResource\`.`,
      );
    }
    if (authentication && !authentication.verifiers && authentication.anonymous !== "allow") {
      throw new RuntimeError(
        "ERR_AUTHENTICATION_UNSATISFIABLE",
        `${label} mounts[${index}] denies anonymous callers and names no verifier, so no request can be served there.`,
      );
    }
  });
  // Kind and name of each access-check slot, captured before injection.
  const accessRefs = new WeakMap<HttpMount, AccessRefs>();
  for (const mount of mounts) {
    if (!mount.authentication && !mount.authorization) continue;
    accessRefs.set(mount, {
      ...(mount.authentication?.throttle ? { throttle: ctx.ensureKindRef(mount.authentication.throttle.budget) } : {}),
      verifiers: (mount.authentication?.verifiers ?? []).map((entry) => ({
        verifier: ctx.ensureKindRef(entry.verifier),
        from: ctx.ensureKindRef(entry.from),
      })),
      ...(mount.authorization ? { policy: ctx.ensureKindRef(mount.authorization.policy) } : {}),
    });
  }
  // Captured before Phase 5 injection replaces each `invoke` ref with the live
  // instance: dispatch goes by kind and name, like the not-found handler's.
  const resolvedGuards = new WeakMap<HttpMount, ResolvedGuard>();
  for (const mount of resource.mounts ?? []) {
    if (!mount.guard) continue;
    const { kind, name } = ctx.ensureKindRef(mount.guard.invoke);
    resolvedGuards.set(mount, {
      kind,
      name,
      inputs: mount.guard.inputs ?? {},
      catches: mount.guard.catches,
    });
  }
  return new HttpServer(resource, ctx, resolvedNotFoundHandler, resolvedGuards, accessRefs);
}

/** A header's value when it arrived exactly once; a repeated one is not a W3C
 *  carrier and is ignored like an invalid one. */
function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The error reported as deciding a request's response. */
type DecidingError = { error: unknown; unclaimed: boolean };

/** The status the framework put on an error of its own, when it is one that answers it. */
function declaredStatusOf(error: unknown): number | undefined {
  const declared = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof declared === "number" && declared >= 400 && declared < 600 ? declared : undefined;
}

/**
 * How a request's unit ends. `rejected` by the server's own refusal of the body, whatever
 * followed it. Otherwise by the error that decided the response, if any, whether or not the
 * response completed: a cancellation `cancelled`, an uncoded one the framework answered with
 * a 4xx `rejected`, else as a thrown value reads anywhere. With none, a response that never
 * completed was `cancelled` by its client, and a completed one is `ok` whatever status a
 * `returns:` entry chose.
 */
function requestEnding(
  completed: boolean,
  reply: FastifyReply,
  decidedBy: DecidingError | undefined,
  refusal: InvokeError | undefined,
): { outcome: SpanOutcome; severity: number; attributes: Record<string, unknown>; error?: unknown } {
  const status = reply.raw.headersSent ? reply.raw.statusCode : undefined;
  const attributes: Record<string, unknown> = { "http.response.status_code": status };
  let outcome: SpanOutcome = completed ? "ok" : "cancelled";
  if (refusal) {
    outcome = "rejected";
    attributes["error.type"] = errorTypeOf(refusal);
  } else if (decidedBy) {
    const { error } = decidedBy;
    const answered = status ?? declaredStatusOf(error);
    outcome =
      !isCancellationError(error) && !isInvokeError(error) && answered !== undefined && answered >= 400 && answered < 500
        ? "rejected"
        : outcomeOf(error);
  }
  // 4xx stays `info`: it is ordinary traffic, and a scanner must not read as an incident.
  const broken =
    (status ?? 0) >= 500 || outcome === "failed" || (outcome === "rejected" && !refusal && decidedBy?.unclaimed);
  return {
    outcome,
    severity: outcome !== "cancelled" && broken ? SEVERITY.error : SEVERITY.info,
    attributes,
    ...(!refusal && decidedBy ? { error: decidedBy.error } : {}),
  };
}

function completionRecordOf(severity: number, completed: boolean): CompletionRecord {
  return {
    severity,
    message: completed ? "Request completed" : "Request aborted",
    eventName: "http.server.request",
  };
}

/** Whether a failure raised after the request's record was written is logged on its own: one
 *  nothing claimed, or a crash. A cancellation and a refusal are not. */
function reportsAfterRecord({ error, unclaimed }: DecidingError): boolean {
  if (isCancellationError(error)) return false;
  const status = declaredStatusOf(error);
  return unclaimed || (outcomeOf(error) === "failed" && (status === undefined || status >= 500));
}

function normalizeHeaders(headers: FastifyRequest["headers"]): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

/**
 * The undrained request as a byte source that survives an early stop.
 *
 * Releasing the request's own iterator destroys the request, and what that does
 * to a response not yet written is the host's to decide: Node keeps the socket,
 * Bun's `node:http` closes it with an empty 200 — so a handler that stopped
 * reading (a refused part, a limit of its own) could not answer there. Releasing
 * this source leaves the request alone; what becomes of the unread remainder is
 * decided when the response is written.
 */
function unreadRequestBody(
  payload: IncomingMessage,
  intake: RequestIntake,
): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]() {
      const chunks = payload[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
      return {
        next: async () => {
          const pulled = await chunks.next();
          if (!pulled.done) intake.bodyPulled += pulled.value.byteLength;
          return pulled;
        },
        return: async () => ({ done: true, value: undefined }),
      };
    },
  };
}

/** How long a connection is held, unread, after a response that leaves request
 *  body on the wire. */
const UNREAD_BODY_LINGER_MS = 1000;

const closesAtOnce = new WeakMap<Socket, () => void>();

/**
 * Closing a socket that still holds unread request body makes the kernel reset
 * the connection, and a reset discards a response the client has not read yet
 * (macOS and Windows lose it every time). So when the host ends such a
 * connection, reading stops, the response is flushed with a FIN and the socket
 * is destroyed only after a short hold. Every connection is one this server's
 * own listener accepted, so its socket has `destroySoon` on every host.
 */
function lingerOverUnreadBody(
  socket: Socket,
  request: IncomingMessage,
  bodyArrived: () => boolean,
): void {
  const atOnce = closesAtOnce.get(socket) ?? socket.destroySoon.bind(socket);
  closesAtOnce.set(socket, atOnce);
  socket.destroySoon = () => {
    if (bodyArrived()) return atOnce();
    // A request nobody consumed is being dumped by the host, which restarts
    // the socket as it reads; it is stopped again each time.
    const stopReading = () => {
      request.pause();
      socket.pause();
    };
    socket.on("resume", stopReading);
    stopReading();
    socket.end();
    // Held, not unref'd: a handed connection's socket keeps nothing alive while paused, and the closing server awaits this one.
    // Real time: the hold gives the OS time to flush the response, which the kernel's clock does not measure.
    const hold = setTimeout(() => socket.destroy(), UNREAD_BODY_LINGER_MS);
    socket.once("close", () => clearTimeout(hold));
  };
}

/** Ends a connection whose response is written while request body is still on
 *  the wire; what the host reads of it while closing is discarded. A response
 *  that announced the close is left to the host. */
function closeConnection(raw: ServerResponse, socket: Socket): void {
  if (String(raw.getHeader("connection")).toLowerCase() === "close") return;
  socket.destroySoon();
}

function describeKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "bigint") return "an int";
  if (typeof value === "object") return "a map";
  return `a ${typeof value}`;
}

function preferredTimeZonesInvalid(produced: string): InvokeError {
  return new InvokeError(
    "ERR_PREFERRED_TIME_ZONES_INVALID",
    `'preferredTimeZones' must evaluate to a list of strings, but the expression ${produced}.`,
  );
}

function preferredLanguagesInvalid(produced: string): InvokeError {
  return new InvokeError(
    "ERR_PREFERRED_LANGUAGES_INVALID",
    `'preferredLanguages' must evaluate to a list of strings, but the expression ${produced}.`,
  );
}

/** A forwarded identity read on a server that trusts no proxy. */
export function proxySourceUntrusted(label: string, entry: AccessEntry): RuntimeError {
  return new RuntimeError(
    "ERR_HTTP_PROXY_SOURCE_UNTRUSTED",
    `${label} reads a forwarded identity at '${entry.from.calledAt}' but trusts no proxy, so any client ` +
      `could send that header. Set \`trustProxy\` to the proxy in front of this server.`,
  );
}

/** A public URL's origin: its scheme, host and port. */
function urlOrigin(url: Record<string, unknown>): string {
  const host = String(url.host);
  const port = url.port === undefined || url.port === null ? "" : `:${String(url.port)}`;
  return `${String(url.scheme)}://${host.includes(":") ? `[${host}]` : host}${port}`;
}
