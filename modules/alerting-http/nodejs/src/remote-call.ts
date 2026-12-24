import { isHttpClient } from "@telorun/http-client";
import { InvokeError, isCancellationError, type InvokeContext, type ResourceContext } from "@telorun/sdk";

export const ERR_ALERTING_HTTP_UNAVAILABLE = "ERR_ALERTING_HTTP_UNAVAILABLE";
export const ERR_ALERTING_HTTP_REFUSED = "ERR_ALERTING_HTTP_REFUSED";

export interface RemoteAnswer {
  status: number;
  /** The parsed JSON body; undefined when it is empty or not JSON. */
  body: unknown;
  text: string;
}

export interface RemoteRequest {
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: [string, string][];
  body?: unknown;
  /** Whether a POST may be repeated without changing more than one does. */
  idempotent?: boolean;
}

/** The HTTP calls of one remote manager, sent through its client. */
export class RemoteCall {
  constructor(
    private readonly label: string,
    private readonly client: unknown,
    private readonly url: string,
    private readonly ctx: ResourceContext,
  ) {}

  unavailable(message: string, cause?: unknown): InvokeError {
    return new InvokeError(ERR_ALERTING_HTTP_UNAVAILABLE, `${this.label}: ${message}`, undefined, cause === undefined ? undefined : { cause });
  }

  refused(request: RemoteRequest, answer: RemoteAnswer): InvokeError {
    const reason = typeof answer.body === "string" ? answer.body : (answer.body as { message?: string } | undefined)?.message ?? answer.text;
    if (answer.status >= 500) return this.unavailable(`${request.method} ${request.path} answered ${answer.status}: ${reason}`);
    return new InvokeError(ERR_ALERTING_HTTP_REFUSED, `${this.label}: ${request.method} ${request.path} was refused (${answer.status}): ${reason}`, { status: answer.status });
  }

  async send(request: RemoteRequest, invokeCtx?: InvokeContext): Promise<RemoteAnswer> {
    const client = this.ctx.resolveRef(this.client, isHttpClient, () => `${this.label}: 'client'`, "Http.Client");
    // A path joined to the client's base URL by the client; repeated query keys
    // (matcher filters) are written into the URL.
    const endpoint = `${this.url.replace(/\/+$/, "")}${request.path}`;
    const query = new URLSearchParams(request.query ?? []);
    const target = query.size === 0 ? endpoint : `${endpoint}?${query}`;
    let response;
    try {
      response = await client.send(
        {
          url: target,
          method: request.method,
          headers: { accept: "application/json" },
          ...(request.body === undefined ? {} : { body: request.body as object }),
          ...(request.idempotent ? { idempotent: true } : {}),
          responseType: "text",
        },
        { throwOnHttpError: false },
        invokeCtx,
      );
    } catch (error) {
      if (isCancellationError(error) || invokeCtx?.cancellation.signal.aborted) throw error;
      throw this.unavailable(`could not reach ${target}: ${error instanceof Error ? error.message : String(error)}`, error);
    }
    const text = response.body as string;
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed, text };
  }
}
