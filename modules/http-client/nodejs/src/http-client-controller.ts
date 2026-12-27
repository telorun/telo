import {
  RuntimeError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type UrlValue,
} from "@telorun/sdk";
import { DestinationList } from "@telorun/egress-policy";
import { guardedConnector } from "@telorun/egress-policy/connector";
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import {
  sendRequest,
  type ClientTransport,
  type CredentialApplier,
  type HttpResponse,
  type RetryPolicy,
  type SendOptions,
  type SendRequest,
} from "./client-send.js";
import {
  CredentialScope,
  ERR_HTTP_CREDENTIAL_ORIGIN_WILDCARD,
  ERR_HTTP_CREDENTIAL_ORIGINS_MISSING,
  credentialOriginWildcard,
  credentialOriginsMissing,
  isScopedHeader,
  wildcardOrigin,
} from "./credential-scope.js";
import { ProxyDispatcher, type ProxyRoute } from "./proxy-dispatcher.js";
import { resolveConnectOptions, type TlsSettings } from "./tls-material.js";

/** An `Http.Client` instance as another module's code reaches it: it sends. */
export interface HttpClient {
  /** Whether it names an origin a credential may be sent to. A client of an older `http-client`
   *  has no such member: its `send` decides. */
  readonly namesOrigin?: boolean;
  send(request: SendRequest, options?: SendOptions, invokeCtx?: InvokeContext): Promise<HttpResponse>;
}

/** Whether a resolved slot value is a client that sends; recognised by its method. */
export function isHttpClient(value: unknown): value is HttpClient {
  return value !== null && typeof value === "object" && typeof (value as HttpClient).send === "function";
}

interface HttpClientManifest {
  metadata?: { name?: string };
  baseUrl?: string;
  credentialOrigins?: UrlValue[];
  egress?: string[];
  headers?: Record<string, string>;
  timeout?: number;
  maxRedirects?: number;
  throwOnHttpError?: boolean;
  retry?: RetryPolicy;
  credential?: unknown;
  tls?: TlsSettings;
  proxy?: (ProxyRoute & { tls?: TlsSettings }) | null;
}

class HttpClientResource implements ResourceInstance, HttpClient {
  readonly metadata: { name?: string; [key: string]: any };
  private applier?: CredentialApplier | null;
  private dispatcher?: Dispatcher;
  private readonly scope: CredentialScope;

  constructor(
    private readonly manifest: HttpClientManifest,
    private readonly ctx: ResourceContext,
  ) {
    this.metadata = manifest.metadata ?? {};
    const wildcard = wildcardOrigin(manifest.credentialOrigins);
    if (wildcard !== undefined) {
      throw new RuntimeError(ERR_HTTP_CREDENTIAL_ORIGIN_WILDCARD, credentialOriginWildcard(this.metadata.name ?? null, wildcard));
    }
    this.scope = new CredentialScope(manifest.baseUrl, manifest.credentialOrigins);
    if (this.scope.declared) return;
    const scoped = Object.keys(manifest.headers ?? {}).filter((name) => isScopedHeader(name.toLowerCase()));
    if (manifest.credential || scoped.length > 0) {
      const holder = manifest.credential ? "its 'credential'" : `its header '${scoped[0]}'`;
      throw new RuntimeError(
        ERR_HTTP_CREDENTIAL_ORIGINS_MISSING,
        credentialOriginsMissing(this.metadata.name ?? null, holder),
      );
    }
  }

  /**
   * The credential to apply, resolved in THIS client's context — the slot is the
   * client's, so an aliased ref resolves against the module that authored it
   * rather than whichever module the send was called from.
   *
   * Resolved on first use rather than in the constructor, so a client created
   * before its credential is initialized does not race the init order.
   * Deliberately absent from `snapshot()`: value flow publishes what the author
   * configured, and a credential is a live collaborator, not a readable value.
   */
  private credential(): CredentialApplier | undefined {
    if (this.applier === undefined) {
      this.applier = this.manifest.credential
        ? resolveInvocableDispatcher(
            this.manifest.credential,
            this.ctx,
            () => `Http.Client "${this.metadata.name ?? ""}": 'credential'`,
          )
        : null;
    }
    return this.applier ?? undefined;
  }

  get namesOrigin(): boolean {
    return this.scope.declared;
  }

  /** Builds the dispatcher, so bad material fails the client's start rather than
   *  its first request. A client with no TLS, proxy or egress list allocates nothing. */
  init(ctx: ResourceContext) {
    const { tls, proxy, egress } = this.manifest;
    if (!tls && !proxy && !egress) return;
    return ctx.effect("http dispatcher", async () => {
      const origin = tls ? resolveConnectOptions(tls) : undefined;
      const toProxy = proxy?.tls ? resolveConnectOptions(proxy.tls, "proxy.tls") : undefined;
      for (const [at, settings] of [["tls", tls], ["proxy.tls", proxy?.tls]] as const) {
        if (settings?.insecureSkipVerify) {
          ctx.log.warn("TLS verification is disabled for this client", {
            "http.client": this.metadata.name ?? "",
            "http.client.setting": at,
          });
        }
      }
      const admitted = egress && DestinationList.of(egress);
      const dispatcher = proxy
        ? new ProxyDispatcher(proxy, origin, toProxy, admitted && { list: admitted, admitsPublic: admitsPublic(egress) })
        : new Agent({ connect: admitted ? guardedConnector(admitted, origin) : origin });
      this.dispatcher = dispatcher;
      return {
        result: undefined,
        inverse: async () => {
          this.dispatcher = undefined;
          await dispatcher.close();
        },
      };
    });
  }

  private transport(): ClientTransport | undefined {
    const { tls, proxy, egress } = this.manifest;
    if (!tls && !proxy && !egress) return undefined;
    // A client that set them never sends without them: no dispatcher means it is not started.
    if (!this.dispatcher) {
      throw new Error(
        `Http.Client "${this.metadata.name ?? ""}": its TLS, proxy or egress settings are not available (the client is not started).`,
      );
    }
    return { fetch: undiciFetch, dispatcher: this.dispatcher };
  }

  /** Sends one request through this client. Normative: docs/client-contract.md. */
  send(request: SendRequest, options?: SendOptions, invokeCtx?: InvokeContext): Promise<HttpResponse> {
    const m = this.manifest;
    return sendRequest(
      {
        name: this.metadata.name ?? null,
        baseUrl: m.baseUrl,
        headers: m.headers,
        timeout: m.timeout,
        maxRedirects: m.maxRedirects,
        throwOnHttpError: m.throwOnHttpError,
        retry: m.retry,
        credential: this.credential(),
        scope: this.scope,
        transport: this.transport(),
        log: this.ctx.log,
        clock: this.ctx.clock,
        evaluateRetryAfter: (value, error) => this.ctx.expandValue(value, { error }),
      },
      request,
      options,
      invokeCtx,
    );
  }

  // Policy defaults are published only when DECLARED: `undefined` is what tells a
  // request "the client said nothing here", and defaulting them would make every
  // client override a request's own setting with a value nobody wrote.
  snapshot() {
    return {
      baseUrl: this.manifest.baseUrl ?? "",
      headers: this.manifest.headers ?? {},
      timeout: this.manifest.timeout ?? 10000,
      maxRedirects: this.manifest.maxRedirects ?? 5,
      ...(this.manifest.throwOnHttpError === undefined
        ? {}
        : { throwOnHttpError: this.manifest.throwOnHttpError }),
      ...(this.manifest.retry === undefined ? {} : { retry: this.manifest.retry }),
    };
  }
}

const admitsPublic = (egress: readonly string[]) => egress.some((entry) => entry.toLowerCase() === "public");

/** A client with no settings, logging and timing on the caller's context: what a
 *  module sends through where its author named no client. */
export function defaultClient(ctx: ResourceContext): HttpClient {
  return new HttpClientResource({}, ctx);
}

export function register(): void {}

export async function create(
  resource: HttpClientManifest,
  ctx: ResourceContext,
): Promise<HttpClientResource> {
  return new HttpClientResource(resource, ctx);
}
