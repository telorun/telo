import { InvokeError, isCancellationError, type InvokeContext, type ResourceContext } from "@telorun/sdk";

export const ERR_ALERTING_HTTP_UNAVAILABLE = "ERR_ALERTING_HTTP_UNAVAILABLE";
export const ERR_ALERTING_HTTP_REFUSED = "ERR_ALERTING_HTTP_REFUSED";

type Credential = (inputs: Record<string, unknown>, ctx?: InvokeContext) => Promise<unknown>;

interface ClientInstance {
  snapshot(): { baseUrl?: string; headers?: Record<string, string>; timeout?: number };
  credential?(): Credential | undefined;
  transport?(): { fetch: typeof fetch; dispatcher: unknown } | undefined;
}

export const isClient = (value: unknown): value is ClientInstance =>
  value !== null && typeof value === "object" && typeof (value as ClientInstance).snapshot === "function";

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
}

/** The HTTP client of one remote manager: its address, its credential and its transport. */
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
    const client = this.ctx.resolveRef(this.client, isClient, () => `${this.label}: 'client'`, "Http.Client");
    const config = client.snapshot();
    const credential = client.credential?.();
    const transport = client.transport?.();
    const root = /^https?:\/\//.test(this.url) ? this.url : `${config.baseUrl ?? ""}${this.url}`;
    const endpoint = `${root.replace(/\/+$/, "")}${request.path}`;
    const body = request.body === undefined ? undefined : JSON.stringify(request.body);
    const attempt = async (forceRefresh: boolean) => {
      let headers: Record<string, string> = { ...(config.headers ?? {}), accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) };
      const query = new URLSearchParams(request.query ?? []);
      const target = () => (query.size === 0 ? endpoint : `${endpoint}?${query}`);
      if (credential) {
        const applied = (await credential(
          { request: { method: request.method, url: target(), headers, query: Object.fromEntries(query) }, forceRefresh },
          invokeCtx,
        )) as { headers?: Record<string, string>; query?: Record<string, string> } | undefined;
        headers = { ...headers, ...(applied?.headers ?? {}) };
        for (const [key, value] of Object.entries(applied?.query ?? {})) query.set(key, value);
      }
      const timeout = AbortSignal.timeout(config.timeout ?? 10_000);
      const signal = invokeCtx ? AbortSignal.any([timeout, invokeCtx.cancellation.signal]) : timeout;
      const send = transport?.fetch ?? fetch;
      return send(target(), {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal,
        ...(transport ? { dispatcher: transport.dispatcher } : {}),
      } as RequestInit);
    };
    let response: Response;
    try {
      response = await attempt(false);
      if (response.status === 401 && credential) response = await attempt(true);
    } catch (error) {
      if (isCancellationError(error) || invokeCtx?.cancellation.signal.aborted) throw error;
      throw this.unavailable(`could not reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}`, error);
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed, text };
  }
}
