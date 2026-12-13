import {
  MEDIA_TYPES,
  missingFeatures,
  requestNamed,
  requestUrl,
  type RequestId,
  type RequestShapes,
} from "@telorun/deploy-protocol";

import type { DeployApi } from "../control-plane/discovery";
import { problemOf, problemWords } from "../problem-details";
import type { RunnerCredentials } from "../run/runner-credentials";

/** A deploy host's refusal, read by its Problem's `code`. */
export class DeployRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The Problem's members beyond the standard ones (`apps` of `app_source_mismatch`, …). */
    readonly extensions: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "DeployRefusal";
  }
}

/** A request the host does not serve: its feature is not advertised. */
export class DeployFeatureMissing extends Error {
  constructor(readonly features: readonly string[], host: string) {
    super(`${host} does not serve ${features.join(", ")}.`);
    this.name = "DeployFeatureMissing";
  }
}

/** The host does not take a type of version Studio deploys by. */
export class DeployVersionTypeMissing extends Error {
  constructor(readonly versionType: string, host: string) {
    super(`${host} does not take ${versionType} versions, which is how Studio deploys a workspace. Upgrade the server to a release that serves them, or deploy with \`telo deploy\`.`);
    this.name = "DeployVersionTypeMissing";
  }
}

export interface DeployRequest<Id extends RequestId> {
  path?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>;
  body?: RequestShapes[Id]["body"];
  ifMatch?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface DeployHost {
  address: string;
  name: string;
  api: DeployApi;
}

const RETRIED_STATUSES = new Set([429, 503]);
const MAX_RETRY_WAIT_MS = 10_000;

/**
 * The deploy API of one host, over `fetch`: one request table, credentials from
 * the sign-in's seam (each attempt signs its own proof), a refusal always the
 * host's Problem read by `code`. 429 and 503 are tried again once after the
 * time the host names, as the CLI does.
 */
export class DeployClient {
  constructor(
    readonly host: DeployHost,
    private readonly credentials: RunnerCredentials,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  get address(): string {
    return this.host.address;
  }

  supports(feature: string): boolean {
    return this.host.api.features.includes(feature);
  }

  get versionTypes(): readonly string[] {
    return this.host.api.versionTypes;
  }

  /** Throws before anything is sent when the host does not take the type of version. */
  requireVersionType(type: "source" | "archive" | "oci"): void {
    if (!this.versionTypes.includes(type)) throw new DeployVersionTypeMissing(type, this.host.name);
  }

  /** Throws before anything is sent when the host lacks what the request takes. */
  requireFor<Id extends RequestId>(id: Id, request: DeployRequest<Id> = {}): void {
    const missing = missingFeatures(id, { body: request.body, query: request.query }, this.host.api.features);
    if (missing.length > 0) throw new DeployFeatureMissing(missing, this.host.name);
  }

  async call<Id extends RequestId>(
    id: Id,
    request: DeployRequest<Id> = {},
  ): Promise<{ body: RequestShapes[Id]["response"]; etag: string | null }> {
    this.requireFor(id, request);
    const response = await this.send(id, request);
    const etag = response.headers.get("etag");
    if (response.status === 204 || (response.status === 201 && !response.headers.get("content-type"))) {
      return { body: undefined as RequestShapes[Id]["response"], etag };
    }
    const text = await response.text();
    return { body: (text === "" ? undefined : JSON.parse(text)) as RequestShapes[Id]["response"], etag };
  }

  /** A stream's response, opened; the caller reads its body. */
  async open(id: RequestId, request: DeployRequest<RequestId> = {}, lastEventId?: string): Promise<Response> {
    this.requireFor(id, request);
    return this.send(id, request, { accept: "text/event-stream", ...(lastEventId ? { "last-event-id": lastEventId } : {}) });
  }

  /** `headArchive`: whether the project holds the archive. */
  async holdsArchive(project: string, digest: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.send("headArchive", { path: { project, digest }, ...(signal ? { signal } : {}) }, {}, [404]);
    return response.status === 200;
  }

  /** `putArchive` of an application archive; true when the host was new to it. */
  putArchive(project: string, digest: string, bytes: Uint8Array, signal?: AbortSignal): Promise<boolean> {
    return this.put(project, digest, bytes, MEDIA_TYPES.archive, signal);
  }

  /** `putArchive` of a source archive, told apart by its media type; true when the host was new to it. */
  putSource(project: string, digest: string, bytes: Uint8Array, signal?: AbortSignal): Promise<boolean> {
    return this.put(project, digest, bytes, MEDIA_TYPES.source, signal);
  }

  private async put(project: string, digest: string, bytes: Uint8Array, mediaType: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.send(
      "putArchive",
      { path: { project, digest }, body: bytes as never, ...(signal ? { signal } : {}) },
      { "content-type": mediaType },
    );
    await response.body?.cancel();
    return response.status === 201;
  }

  /** `getArchive`: the bytes of an archive the project holds. */
  async getArchive(project: string, digest: string, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.send("getArchive", { path: { project, digest }, ...(signal ? { signal } : {}) }, { accept: MEDIA_TYPES.archive });
    return new Uint8Array(await response.arrayBuffer());
  }

  private async send(
    id: RequestId,
    request: DeployRequest<RequestId>,
    extra: Record<string, string> = {},
    tolerate: readonly number[] = [],
  ): Promise<Response> {
    const definition = requestNamed(id);
    const url = requestUrl(this.host.api.url, id, request.path ?? {}, request.query ?? {});
    const method = definition.method;
    const isBinary = typeof definition.request === "object" && definition.request !== null;
    const body =
      request.body === undefined ? undefined : isBinary ? (request.body as unknown as BodyInit) : JSON.stringify(request.body);
    for (let attempt = 0; ; attempt++) {
      const first = await this.attempt(method, url, request, body, extra, isBinary);
      let response = first.response;
      if (await this.credentials.retry?.(response, first.sent)) {
        await response.body?.cancel();
        response = (await this.attempt(method, url, request, body, extra, isBinary)).response;
      }
      if (response.ok || tolerate.includes(response.status)) return response;
      if (attempt === 0 && RETRIED_STATUSES.has(response.status) && !request.signal?.aborted) {
        const wait = retryWait(response.headers.get("retry-after"));
        if (wait !== null) {
          await response.body?.cancel();
          await this.sleep(wait);
          continue;
        }
      }
      throw await refusalOf(response, `${method} ${id}`);
    }
  }

  private async attempt(
    method: string,
    url: string,
    request: DeployRequest<RequestId>,
    body: BodyInit | undefined,
    extra: Record<string, string>,
    isBinary: boolean,
  ): Promise<{ response: Response; sent: Record<string, string> }> {
    const sent = await this.credentials.headers({ method, url });
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(body !== undefined && !isBinary ? { "content-type": "application/json" } : {}),
      ...(request.ifMatch !== undefined ? { "if-match": request.ifMatch } : {}),
      ...(request.idempotencyKey !== undefined ? { "idempotency-key": request.idempotencyKey } : {}),
      ...extra,
      ...sent,
    };
    const response = await this.fetchImpl(url, {
      method,
      headers,
      redirect: "error",
      ...(body !== undefined ? { body } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    return { response, sent };
  }
}

function retryWait(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const ms = seconds * 1000;
  return ms <= MAX_RETRY_WAIT_MS ? ms : null;
}

/** The refusal an answer stands for. */
export async function refusalOf(response: Response, what: string): Promise<DeployRefusal> {
  let body: unknown = null;
  if (response.headers.get("content-type")?.startsWith(MEDIA_TYPES.problem) || response.headers.get("content-type")?.includes("json")) {
    try {
      body = await response.json();
    } catch {
      body = null;
    }
  } else {
    await response.body?.cancel();
  }
  const problem = problemOf(response.status, body);
  if (!problem) return new DeployRefusal(response.status, `http_${response.status}`, `${what} was refused: HTTP ${response.status}.`);
  const { code, detail, errors, type, title, status, ...extensions } = problem;
  void [detail, errors, type, title, status];
  return new DeployRefusal(response.status, code, problemWords(problem) ?? `${what} was refused (${code}).`, extensions);
}
