import { createGunzip } from "node:zlib";
import type { Readable } from "node:stream";
import { isMetricsStore, type IngestOutcome, type IngestRequest, type MetricsStore } from "@telorun/metrics";
import {
  integerInput,
  isCancellationError,
  type ControllerContext,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";
import { decodeMetricsJson } from "./decode-otlp-metrics-json.js";
import { decodeMetricsProtobuf } from "./decode-otlp-metrics-protobuf.js";
import { OtlpDecodeError } from "./otlp-decode-error.js";
import {
  CONTENT_TYPE,
  RPC_INTERNAL,
  RPC_INVALID_ARGUMENT,
  RPC_RESOURCE_EXHAUSTED,
  RPC_UNAVAILABLE,
  statusBody,
  successBody,
  type Encoding,
} from "./otlp-response.js";

/**
 * `OTLPReceiver.HttpEndpoint` — a `Telo.Mount` serving `POST /v1/metrics` of
 * OTLP/HTTP into a `Metrics.Store` (https://opentelemetry.io/docs/specs/otlp/#otlphttp).
 *
 * What it answers: `200` with an empty `ExportMetricsServiceResponse`, or with
 * `partial_success` naming the data points a store refused for its series limit;
 * `400` for a body that is not a valid export, `413` for one past `maxBodyBytes`
 * (counted after gunzip), `415` for a content type that is neither protobuf nor
 * JSON; `503` with `Retry-After` while the store fails, which a sender retries —
 * the store's idempotent ingest keeps a retried request from storing anything twice.
 * Failures carry a `google.rpc.Status` body in the request's encoding.
 */
export function register(_ctx: ControllerContext): void {}

const DEFAULT_MAX_BODY_BYTES = 4_194_304;
/** Seconds a sender is told to wait while the store is unavailable. */
const RETRY_AFTER_SECONDS = 1;
const PROTOBUF_TYPES = ["application/x-protobuf", "application/protobuf"];

interface EndpointManifest {
  kind?: string;
  metadata?: { name?: string };
  store: unknown;
  maxBodyBytes?: number | bigint;
}

/** The slice of a Fastify instance, request and reply this mount uses. */
interface Reply {
  code(status: number): Reply;
  header(name: string, value: string): Reply;
  send(body: Buffer): Reply;
  sent: boolean;
}

interface Request {
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}

interface App {
  hasContentTypeParser(contentType: string): boolean;
  removeContentTypeParser(contentType: string): void;
  addContentTypeParser(
    contentTypes: string[],
    options: { parseAs: "buffer" },
    parser: (request: unknown, body: Buffer, done: (error: Error | null, body?: unknown) => void) => void,
  ): void;
  route(options: {
    method: string;
    url: string;
    bodyLimit: number;
    preParsing: (request: Request, reply: unknown, payload: Readable, done: (error: Error | null, payload?: Readable) => void) => void;
    errorHandler: (error: Error & { statusCode?: number; code?: string }, request: Request, reply: Reply) => void;
    handler: (request: Request, reply: Reply) => Promise<Reply>;
  }): void;
}

interface RequestScope {
  forRequest(request: unknown): { context: InvokeContext; reject(error: unknown, options?: { unclaimed?: boolean }): void };
}

export class HttpEndpoint {
  readonly #maxBodyBytes: number;

  constructor(
    private readonly resource: EndpointManifest,
    private readonly ctx: ResourceContext,
  ) {
    const label = this.label();
    const max = resource.maxBodyBytes === undefined ? DEFAULT_MAX_BODY_BYTES : integerInput(resource.maxBodyBytes);
    if (max === undefined || max < 1) throw new Error(`${label}: 'maxBodyBytes' must be a positive integer, got ${String(resource.maxBodyBytes)}`);
    this.#maxBodyBytes = max;
  }

  private label(): string {
    return `${this.resource.kind ?? "OTLPReceiver.HttpEndpoint"} "${this.resource.metadata?.name ?? ""}"`;
  }

  /** Mount contract, as `Http.Server` drives it: routes are declared on the mount's own scope. */
  register(app: App, prefix: string, requestScope: RequestScope): void {
    const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    for (const type of PROTOBUF_TYPES) if (app.hasContentTypeParser(type)) app.removeContentTypeParser(type);
    app.addContentTypeParser(PROTOBUF_TYPES, { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.route({
      method: "POST",
      url: `${base}/v1/metrics`,
      bodyLimit: this.#maxBodyBytes,
      preParsing: gunzipped,
      errorHandler: (error, request, reply) => this.#refuse(error, request, reply, requestScope),
      handler: (request, reply) => this.#receive(request, reply, requestScope),
    });
  }

  async #receive(request: Request, reply: Reply, requestScope: RequestScope): Promise<Reply> {
    const encoding = encodingOf(request);
    let requests: IngestRequest[];
    try {
      requests = encoding === "protobuf" ? decodeMetricsProtobuf(request.body as Buffer) : decodeMetricsJson(request.body);
    } catch (error) {
      if (!(error instanceof OtlpDecodeError)) throw error;
      requestScope.forRequest(request).reject(error);
      return this.#answer(reply, encoding, 400, statusBody(encoding, RPC_INVALID_ARGUMENT, error.message));
    }

    const invokeCtx = requestScope.forRequest(request).context;
    const total: IngestOutcome = { accepted: 0, duplicates: 0, rejected: [] };
    try {
      const store = this.#store();
      for (const one of requests) {
        const outcome = await store.ingest(one, invokeCtx);
        total.accepted += outcome.accepted;
        total.duplicates += outcome.duplicates;
        total.rejected.push(...outcome.rejected);
      }
    } catch (error) {
      if (isCancellationError(error)) throw error;
      requestScope.forRequest(request).reject(error);
      const reason = error instanceof Error ? error.message : String(error);
      reply.header("retry-after", String(RETRY_AFTER_SECONDS));
      return this.#answer(reply, encoding, 503, statusBody(encoding, RPC_UNAVAILABLE, `the metric store is unavailable: ${reason}`));
    }

    const rejected = total.rejected.reduce((n, series) => n + series.points, 0);
    if (rejected > 0) this.ctx.log.warn(`${this.label()}: ${rejected} data points were over the store's series limit`, undefined, { context: invokeCtx });
    const names = [...new Set(total.rejected.map((series) => series.name))].slice(0, 5).join(", ");
    return this.#answer(
      reply,
      encoding,
      200,
      successBody(encoding, rejected, rejected === 0 ? "" : `${rejected} data points were over the store's series limit per metric: ${names}`),
    );
  }

  /** Errors raised before the handler: a body past its limit, a content type no parser reads, a bad gzip stream. */
  #refuse(
    error: Error & { statusCode?: number; code?: string },
    request: Request,
    reply: Reply,
    requestScope: RequestScope,
  ): void {
    const encoding = encodingOf(request);
    const claimed = error.code === "FST_ERR_CTP_BODY_TOO_LARGE" || (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500);
    requestScope.forRequest(request).reject(error, { unclaimed: !claimed });
    if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      this.#answer(reply, encoding, 413, statusBody(encoding, RPC_RESOURCE_EXHAUSTED, `the request body exceeds maxBodyBytes (${this.#maxBodyBytes})`));
      return;
    }
    const status = error.statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      this.#answer(reply, encoding, status, statusBody(encoding, RPC_INVALID_ARGUMENT, error.message));
      return;
    }
    this.#answer(reply, encoding, 500, statusBody(encoding, RPC_INTERNAL, "the endpoint failed to process the request"));
  }

  #answer(reply: Reply, encoding: Encoding, status: number, body: Buffer): Reply {
    return reply.code(status).header("content-type", CONTENT_TYPE[encoding]).send(body);
  }

  #store(): MetricsStore {
    return this.ctx.resolveRef(this.resource.store, isMetricsStore, () => `${this.label()}: 'store'`, "Metrics.Store");
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

function encodingOf(request: Request): Encoding {
  const type = String(request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  return PROTOBUF_TYPES.includes(type) ? "protobuf" : "json";
}

/** A gzip-encoded body is read decompressed, so `maxBodyBytes` bounds what it expands to. */
function gunzipped(
  request: Request,
  _reply: unknown,
  payload: Readable,
  done: (error: Error | null, payload?: Readable) => void,
): void {
  if (String(request.headers["content-encoding"] ?? "").trim().toLowerCase() !== "gzip") {
    done(null, payload);
    return;
  }
  const unzip = createGunzip() as ReturnType<typeof createGunzip> & { receivedEncodedLength?: number };
  unzip.receivedEncodedLength = 0;
  payload.on("data", (chunk: Buffer) => {
    unzip.receivedEncodedLength! += chunk.length;
  });
  unzip.on("error", (error) => {
    (error as { statusCode?: number }).statusCode = 400;
  });
  payload.on("error", (error) => unzip.destroy(error));
  payload.pipe(unzip);
  done(null, unzip);
}

export async function create(resource: EndpointManifest, ctx: ResourceContext): Promise<HttpEndpoint> {
  return new HttpEndpoint(resource, ctx);
}
