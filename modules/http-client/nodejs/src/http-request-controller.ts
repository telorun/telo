import { InvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type {
  HttpResponse,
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

    // Build the effective inputs by layering, lowest precedence to highest:
    //   1. manifest-level fields (url, method, ...) — fallback defaults
    //   2. m.inputs — manifest-baked inputs (legacy, still supported when present)
    //   3. call-site `input` — the canonical sibling-form invocation args
    // CEL expressions inside any of these resolve against `input` as the context.
    const callerInput = (input ?? {}) as Record<string, unknown>;
    const manifestInputs: Partial<SendRequest> = {
      url: m.url,
      method: m.method,
      query: m.query,
      headers: m.headers,
      body: m.body,
      ...m.inputs,
      ...callerInput,
    };
    const resolved = ctx.expandValue(manifestInputs, callerInput) as SendRequest;

    // `mode` is config and `responseType` is an input, so the deprecated field can
    // only ever be the fallback — a call that states one wins over an instance
    // that stated the other years ago.
    const responseType: ResponseType = resolved.responseType ?? (m.mode === "stream" ? "stream" : "json");

    // `retries` is the deprecated spelling of exactly one field of `retry`, so it
    // fills that field of whichever policy is in force rather than competing with it.
    const declaredRetry = m.retry ?? (m.retries !== undefined ? clientRetry(client) : undefined);
    const retry =
      m.retries !== undefined && declaredRetry?.attempts === undefined
        ? { ...declaredRetry, attempts: m.retries }
        : declaredRetry;

    const evaluate = (expr: unknown, scope: Record<string, unknown>): unknown =>
      ctx.expandValue(expr, { ...callerInput, ...scope });
    const ownRetryAfter = m.retry?.retryAfter;

    return client.send(
      { ...resolved, responseType },
      {
        timeout: m.timeout,
        maxRedirects: m.maxRedirects,
        throwOnHttpError: m.throwOnHttpError,
        retry,
        success: classifier("success", m.success, evaluate),
        retryOn: classifier("retryOn", m.retryOn, evaluate),
        ...(ownRetryAfter === undefined
          ? {}
          : { retryAfter: (error: RetryFailure) => evaluate(ownRetryAfter, { error }) }),
      },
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
