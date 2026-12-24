import { InvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type {
  HttpResponse,
  RequestSendOptions,
  ResponseClassifier,
  ResponseFacts,
  ResponseType,
  RetryFailure,
  RetryPolicy,
  SendRequest,
} from "./client-send.js";
import { defaultClient, isHttpClient, type HttpClient } from "./http-client-controller.js";

interface HttpRequestManifest extends Partial<SendRequest> {
  metadata?: { name?: string };
  client?: unknown;
  timeout?: number;
  maxRedirects?: number;
  throwOnHttpError?: boolean;
  success?: unknown;
  retryOn?: unknown;
  retry?: RetryPolicy;
  retries?: number;
  mode?: "buffer" | "stream";
  inputs?: Partial<SendRequest>;
}

/** What a request sends, each member kept at the resource's root, in its
 *  `inputs:` and in the call. */
const REQUEST_MEMBERS = [
  "url",
  "method",
  "query",
  "headers",
  "body",
  "bodyEncoding",
  "responseType",
  "idempotencyKey",
  "idempotent",
] as const satisfies readonly (keyof SendRequest)[];

/**
 * A response classifier from either spelling of the same field.
 *
 * EXPANDED FIRST, then branched on. The field is `x-telo-eval: runtime`, so what
 * the manifest hands over is a compiled expression whenever the author wrote
 * CEL — and the expression is free to produce either spelling, since the
 * declared schema admits both. Branching on the raw declaration instead read a
 * CEL-produced list as a predicate (never `true`, so every response was
 * classified a failure, silently) and a CEL leaf inside a literal list as `NaN`
 * (matching no status). Expansion is per response because the scope is the
 * response.
 *
 * Absent leaves the client's send default in force.
 */
function classifier(
  field: string,
  declared: unknown,
  expand: (expr: unknown, scope: Record<string, unknown>) => unknown,
): ResponseClassifier | undefined {
  if (declared === undefined || declared === null) return undefined;
  return ({ status, headers, body }: ResponseFacts) => {
    const value = expand(declared, { status, headers, body });
    if (typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.some((code) => Number(code) === status);
    // Neither spelling. Raised rather than read as `false`, which would classify
    // every response the same way and give no clue why.
    throw new InvokeError(
      "ERR_HTTP_CLASSIFIER_INVALID",
      `Http.Request: '${field}' must resolve to a list of status codes or a boolean, ` +
        `but produced ${value === null ? "null" : typeof value}.`,
      { field, value },
    );
  };
}

/**
 * A key the resource bakes, handed over as the header it is: every call of the
 * resource sends the same one, so it states nothing about repeating a call, and the
 * send must read the request as `telo check` and the kernel do.
 */
function withoutBakedKey(request: SendRequest, callerInput: Record<string, unknown>): SendRequest {
  const { idempotencyKey, ...rest } = request;
  if (typeof idempotencyKey !== "string" || typeof callerInput.idempotencyKey === "string") return request;
  return { ...rest, headers: { ...request.headers, "idempotency-key": idempotencyKey } };
}

/** The client's published policy, read only to honour the deprecated `retries`. */
function clientRetry(client: HttpClient): RetryPolicy | undefined {
  const snapshot = (client as { snapshot?: () => { retry?: RetryPolicy } }).snapshot;
  return snapshot?.call(client).retry;
}

/**
 * The declarative operation over a client's `send`: it layers the request from
 * its declaration and the call, turns its CEL fields into send options and sends
 * through its `client`, or a default one.
 *
 * The client is always a LIVE instance, through the context's own resolver: a
 * top-level request holds one after Phase-5 injection, and a request declared
 * inline in a step or a `with:` scope is rescued by `ctx.resolveRef`.
 */
class HttpRequestResource implements ResourceInstance {
  constructor(
    private readonly manifest: HttpRequestManifest,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(input: any, invokeCtx?: InvokeContext): Promise<HttpResponse> {
    const ctx = this.ctx;
    const m = this.manifest;
    const client: HttpClient = m.client
      ? ctx.resolveRef(m.client, isHttpClient, () => "Http.Request 'client'", "Http.Client")
      : defaultClient(ctx);

    // Each member is the call's, else `inputs:`'s, else the resource's own field: the
    // order the kind's `x-telo-idempotent-input` marks give `telo check`.
    // CEL expressions inside any of these resolve against `input` as the context.
    const callerInput = (input ?? {}) as Record<string, unknown>;
    const layered: Record<string, unknown> = {
      ...Object.fromEntries(REQUEST_MEMBERS.map((member) => [member, m[member]])),
      ...m.inputs,
      ...callerInput,
    };
    const resolved = withoutBakedKey(ctx.expandValue(layered, callerInput) as SendRequest, callerInput);
    if (typeof resolved.url !== "string") {
      const message =
        "Http.Request: no 'url' to send to — write one in the call's inputs, in the resource's `inputs:` or on the resource itself.";
      throw new InvokeError("ERR_INPUT_INVALID", message, { issues: [{ path: "url", message }] });
    }

    // `mode` is deprecated, so it decides only where no layer states a `responseType`.
    const responseType: ResponseType = resolved.responseType ?? (m.mode === "stream" ? "stream" : "json");

    // The order `telo check` reads a budget in: the request's `retry.attempts`, else
    // its `retries`, `0` included, over whichever policy holds the rest; else no
    // re-attempt under a `retry` stating none, else the client's policy.
    const policy = m.retry ?? (m.retries !== undefined ? clientRetry(client) : undefined);
    const retry =
      m.retries !== undefined && m.retry?.attempts === undefined ? { ...policy, attempts: m.retries } : policy;

    const evaluate = (expr: unknown, scope: Record<string, unknown>): unknown =>
      ctx.expandValue(expr, { ...callerInput, ...scope });
    const ownRetryAfter = m.retry?.retryAfter;

    const options: RequestSendOptions = {
      timeout: m.timeout,
      maxRedirects: m.maxRedirects,
      throwOnHttpError: m.throwOnHttpError,
      retry,
      success: classifier("success", m.success, evaluate),
      retryOn: classifier("retryOn", m.retryOn, evaluate),
      ...(ownRetryAfter === undefined
        ? {}
        : { retryAfter: (error: RetryFailure) => evaluate(ownRetryAfter, { error }) }),
      sender: { kind: "HttpClient.Request", name: m.metadata?.name ?? "" },
    };
    return client.send(
      { ...resolved, bodyEncoding: resolved.bodyEncoding ?? "utf8", responseType },
      options,
      invokeCtx,
    );
  }
}

export function register(): void {}

export async function create(
  resource: HttpRequestManifest,
  ctx: ResourceContext,
): Promise<HttpRequestResource> {
  return new HttpRequestResource(resource, ctx);
}
