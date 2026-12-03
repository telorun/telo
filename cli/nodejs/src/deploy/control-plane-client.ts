import {
  discoveryUrl,
  EventStreamDecoder,
  FEATURES,
  isRetryable,
  missingFeatures,
  normalizeAddress,
  parseProblem,
  requestNamed,
  requestUrl,
  retryAfter,
  sharesOrigin,
  versionOfEtag,
  type Discovery,
  type RequestId,
  type RequestShapes,
  type StreamEvent,
} from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { ControlPlaneRefusal, DeployError } from "./deploy-error.js";
import { openRequest, readBody, WireUnreachable, type WireAnswer } from "./control-plane-wire.js";

/** The generations of the deploy protocol this client speaks. */
export const PROTOCOL_GENERATIONS: readonly number[] = [1];

/** Far past any answer of the protocol but an archive or a stream. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
const MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 60_000;

/** A control plane as its discovery describes it. */
export interface DiscoveredHost {
  readonly address: string;
  readonly discovery: Discovery;
  /** The generation's base every request path is relative to. */
  readonly base: string;
  /** The PEM root its requests trust, when its credential pins one. */
  readonly ca?: string;
}

/** What a request carries to say who sends it. */
export interface ControlPlaneCredential {
  /** Where it came from, in words a person can act on; never the credential itself. */
  readonly source: string;
  /** Whether it came from `TELO_DEPLOY_TOKEN` or `TELO_DEPLOY_ID_TOKEN`, which a sign-in does not repair. */
  readonly fromEnvironment: boolean;
  headers(method: string, url: string, nonce?: string): Record<string, string>;
}

/**
 * What the host at `address` is: `GET /.well-known/telo-deploy[/<path>]`, no credential. Another
 * address, a generation off the address's origin or an answer that is no discovery is a host this
 * client sends nothing to.
 */
export async function discover(address: string, options: { ca?: string; signal?: AbortSignal } = {}): Promise<DiscoveredHost> {
  const normalized = normalizeAddress(address);
  const url = discoveryUrl(normalized);
  let answer: WireAnswer;
  let body: Buffer;
  try {
    answer = await openRequest({ method: "GET", url, headers: { accept: "application/json" }, ...options });
    body = await readBody(answer, MAX_ANSWER_BYTES);
  } catch (error) {
    if (error instanceof WireUnreachable) {
      throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${normalized} could not be reached: ${error.message}`, { address: normalized }, { cause: error });
    }
    throw error;
  }
  const unrecognized = (why: string): DeployError =>
    new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED", `${normalized} is no control plane this telo recognizes: ${why}. Nothing was sent to it.`, { address: normalized });
  if (answer.status >= 300 && answer.status < 400) throw unrecognized(`${url} answered a redirect to ${answer.header("location") ?? "nowhere"}, which is never followed`);
  if (answer.status !== 200) throw unrecognized(`${url} answered ${answer.status}`);
  let discovery: Discovery;
  try {
    discovery = JSON.parse(body.toString("utf8")) as Discovery;
  } catch {
    throw unrecognized(`${url} answered no JSON`);
  }
  if (discovery === null || typeof discovery !== "object" || discovery.protocol !== "telo-deploy" || typeof discovery.address !== "string" || !Array.isArray(discovery.generations)) {
    throw unrecognized(`${url} answered no telo-deploy discovery`);
  }
  let said: string;
  try {
    said = normalizeAddress(discovery.address);
  } catch {
    throw unrecognized(`its discovery names '${discovery.address}', which is no address`);
  }
  if (said !== normalized) {
    throw new DeployError(
      "ERR_DEPLOY_CONTROL_PLANE_MISMATCH",
      `${normalized} says it is ${said}. Nothing was sent to it; use the address it serves, or check what answers at this one.`,
      { address: normalized, answered: said },
    );
  }
  const known = discovery.generations
    .filter((entry) => entry !== null && typeof entry === "object" && PROTOCOL_GENERATIONS.includes(entry.generation))
    .sort((a, b) => b.generation - a.generation)[0];
  if (known === undefined) {
    const offered = discovery.generations.map((entry) => entry?.generation).join(", ") || "none";
    throw new DeployError(
      "ERR_DEPLOY_PROTOCOL_UNSUPPORTED",
      `${normalized} serves deploy protocol generation ${offered}, and this telo speaks ${PROTOCOL_GENERATIONS.join(", ")}. Upgrade telo, or the control plane.`,
      { address: normalized, generations: discovery.generations.map((entry) => entry?.generation) },
    );
  }
  if (typeof known.url !== "string" || !sharesOrigin(normalized, known.url)) throw unrecognized(`generation ${known.generation} is served at ${String(known.url)}, off the address's origin`);
  return {
    address: normalized,
    discovery: { ...discovery, features: Array.isArray(discovery.features) ? discovery.features : [], versionTypes: Array.isArray(discovery.versionTypes) ? discovery.versionTypes : [], authorization: Array.isArray(discovery.authorization) ? discovery.authorization : [] },
    base: known.url,
    ...(options.ca !== undefined ? { ca: options.ca } : {}),
  };
}

export interface CallOptions<Id extends RequestId> {
  readonly path?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>;
  readonly body?: RequestShapes[Id]["body"];
  readonly ifMatch?: number;
  /** Sends one, kept across retries; required where the request creates a deployment. */
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

export interface CallAnswer<Id extends RequestId> {
  readonly status: number;
  readonly body: RequestShapes[Id]["response"];
  /** The resource's version, from its `ETag`. */
  readonly version: number | null;
}

/** The requests that create a deployment, and so always carry an `Idempotency-Key`. */
const DEPLOYMENT_CREATING: ReadonlySet<RequestId> = new Set(["createDeployment", "promote", "rollback", "redeploy", "restart"]);

/** A discovered host and the credential its requests carry. */
export class ControlPlane {
  constructor(
    readonly host: DiscoveredHost,
    readonly credential: ControlPlaneCredential,
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void> = pause,
  ) {}

  get address(): string {
    return this.host.address;
  }

  get name(): string {
    return this.host.discovery.name;
  }

  supports(feature: string): boolean {
    return this.host.discovery.features.includes(feature);
  }

  /** Refuses before anything is sent when the host does not advertise what the request takes. */
  requireFeatures<Id extends RequestId>(id: Id, request: { body?: unknown; query?: Readonly<Record<string, unknown>> } = {}): void {
    const missing = missingFeatures(id, request, this.host.discovery.features);
    if (missing.length === 0) return;
    const described = missing.map((feature) => `${feature} (${(FEATURES as Record<string, string>)[feature] ?? "not of this generation"})`).join(", ");
    throw new DeployError(
      "ERR_DEPLOY_FEATURE_UNSUPPORTED",
      `${this.address} does not serve ${described}; nothing was sent.`,
      { address: this.address, features: missing },
    );
  }

  /** One request with a JSON answer, retried where the protocol says it may be. */
  async call<Id extends RequestId>(id: Id, options: CallOptions<Id> = {}): Promise<CallAnswer<Id>> {
    this.requireFeatures(id, { body: options.body, query: options.query });
    const url = requestUrl(this.host.base, id, options.path, options.query);
    const method = methodOf(id);
    const key = options.idempotencyKey ?? (DEPLOYMENT_CREATING.has(id) ? randomUUID() : undefined);
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.ifMatch !== undefined) headers["if-match"] = `"${options.ifMatch}"`;
    if (key !== undefined) headers["idempotency-key"] = key;
    const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
    const repeatable = method === "GET" || method === "HEAD" || method === "PUT" || method === "DELETE" || key !== undefined;
    const answer = await this.exchange(method, url, headers, body, repeatable, options.signal);
    const text = (await this.read(answer)).toString("utf8");
    if (answer.status >= 200 && answer.status < 300) {
      let parsed: unknown = undefined;
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED", `${this.address} answered ${id} with a body that is not JSON.`, { address: this.address });
        }
      }
      const etag = answer.header("etag");
      return { status: answer.status, body: parsed as RequestShapes[Id]["response"], version: etag === null ? null : versionOfEtag(etag) };
    }
    throw this.refusal(answer, text);
  }

  /** A request whose answer is read as it arrives: an archive, or an event stream. */
  async open<Id extends RequestId>(id: Id, options: CallOptions<Id> & { lastEventId?: string; accept?: string; idleMs?: number; range?: string } = {}): Promise<WireAnswer> {
    this.requireFeatures(id, { body: options.body, query: options.query });
    const url = requestUrl(this.host.base, id, options.path, options.query);
    const headers: Record<string, string> = { accept: options.accept ?? "text/event-stream" };
    if (options.lastEventId !== undefined) headers["last-event-id"] = options.lastEventId;
    if (options.range !== undefined) headers.range = options.range;
    const answer = await this.exchange(methodOf(id), url, headers, undefined, true, options.signal, options.idleMs);
    if (answer.status >= 200 && answer.status < 300) return answer;
    throw this.refusal(answer, (await this.read(answer)).toString("utf8"));
  }

  /** `putArchive`, the bytes streamed again from `file` on each attempt; true when the host is new to it. */
  async putArchive(project: string, digest: string, stream: () => Readable, bytes: number, signal?: AbortSignal): Promise<boolean> {
    this.requireFeatures("putArchive");
    const url = requestUrl(this.host.base, "putArchive", { project, digest });
    const headers = { "content-type": "application/vnd.telo.application-archive.v1.tar+gzip", "content-length": String(bytes) };
    const answer = await this.exchange("PUT", url, headers, stream, true, signal, 300_000);
    const text = (await this.read(answer)).toString("utf8");
    if (answer.status === 201) return true;
    if (answer.status === 200) return false;
    throw this.refusal(answer, text);
  }

  /** `headArchive`: whether the project holds the archive. */
  async holdsArchive(project: string, digest: string, signal?: AbortSignal): Promise<boolean> {
    this.requireFeatures("headArchive");
    const url = requestUrl(this.host.base, "headArchive", { project, digest });
    const answer = await this.exchange("HEAD", url, {}, undefined, true, signal);
    await this.read(answer);
    if (answer.status === 200) return true;
    if (answer.status === 404) return false;
    throw this.refusal(answer, "");
  }

  private async exchange(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: Uint8Array | (() => Readable) | undefined,
    repeatable: boolean,
    signal: AbortSignal | undefined,
    idleMs?: number,
  ): Promise<WireAnswer> {
    let nonce: string | undefined;
    let nonceResent = false;
    for (let attempt = 1; ; attempt++) {
      let answer: WireAnswer;
      try {
        answer = await openRequest({
          method,
          url,
          headers: { ...headers, ...this.credential.headers(method, url, nonce) },
          ...(body !== undefined ? { body } : {}),
          ...(this.host.ca !== undefined ? { ca: this.host.ca } : {}),
          ...(signal ? { signal } : {}),
          ...(idleMs !== undefined ? { idleMs } : {}),
        });
      } catch (error) {
        if (!(error instanceof WireUnreachable)) throw error;
        if (attempt < MAX_ATTEMPTS && (repeatable || !error.mayBeLost)) {
          await this.sleep(backoff(attempt), signal);
          continue;
        }
        throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${this.address} could not be reached: ${error.message}`, { address: this.address }, { cause: error });
      }
      // RFC 9449 §9: a resource server's nonce, sent once more with it.
      const offered = answer.header("dpop-nonce");
      if (answer.status === 401 && offered !== null && !nonceResent) {
        nonceResent = true;
        nonce = offered;
        await this.read(answer).catch(() => undefined);
        continue;
      }
      const retryable = answer.status === 429 || answer.status === 503 || (repeatable && isRetryable(answer.status));
      if (!retryable || attempt >= MAX_ATTEMPTS) return answer;
      await this.read(answer).catch(() => undefined);
      await this.sleep(Math.min(MAX_WAIT_MS, retryAfter(answer.header("retry-after"), new Date()) ?? backoff(attempt)), signal);
    }
  }

  private async read(answer: WireAnswer): Promise<Buffer> {
    try {
      return await readBody(answer, MAX_ANSWER_BYTES);
    } catch (error) {
      if (error instanceof WireUnreachable) throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${this.address}: ${error.message}`, { address: this.address }, { cause: error });
      throw new DeployError("ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE", `${this.address} broke off its answer: ${(error as Error).message}`, { address: this.address }, { cause: error });
    }
  }

  private refusal(answer: WireAnswer, text: string): Error {
    if (answer.status >= 300 && answer.status < 400) {
      return new DeployError(
        "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED",
        `${this.address} answered a redirect to ${answer.header("location") ?? "nowhere"}, which is never followed.`,
        { address: this.address },
      );
    }
    if (answer.status === 401) {
      return this.credential.fromEnvironment
        ? new DeployError("ERR_DEPLOY_TOKEN_INVALID", `${this.address} does not accept the credential from ${this.credential.source}: it is unknown, expired or revoked there.`, { address: this.address })
        : new DeployError(
            "ERR_DEPLOY_NOT_SIGNED_IN",
            `${this.address} does not accept ${this.credential.source}: it is expired or revoked. Run \`telo auth login ${this.address}\`.`,
            { address: this.address },
          );
    }
    const problem = parseProblem({ status: answer.status, contentType: answer.header("content-type"), body: text }) ?? {
      type: "about:blank",
      title: `answered ${answer.status}`,
      status: answer.status,
      code: answer.status === 404 ? "not_found" : answer.status >= 500 ? "internal_error" : "unrecognized",
      detail: `${this.address} answered ${answer.status} with no problem document.`,
    };
    return new ControlPlaneRefusal(this.address, answer.status, problem);
  }
}

/** The events of a stream as they arrive, with the id each can be resumed after. */
export async function* streamEvents(answer: WireAnswer): AsyncGenerator<StreamEvent & { readonly lastEventId: string | null }> {
  const decoder = new EventStreamDecoder();
  try {
    for await (const chunk of answer.body) {
      for (const event of decoder.push(chunk as Uint8Array)) yield { ...event, lastEventId: decoder.lastEventId };
    }
  } catch (error) {
    if (error instanceof WireUnreachable) return;
    if ((error as NodeJS.ErrnoException).code === "ECONNRESET" || (error as Error).message === "aborted") return;
    throw error;
  }
}

function methodOf(id: RequestId): string {
  return requestNamed(id).method;
}

/** Seconds of backoff: 1, 2, 4, 8, at most `MAX_WAIT_MS`. */
function backoff(attempt: number): number {
  return Math.min(MAX_WAIT_MS, 1000 * 2 ** (attempt - 1));
}

export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    const aborted = (): void => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", aborted, { once: true });
  });
}
