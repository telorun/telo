/**
 * One hub, over HTTP: discovery, the key check and the two register routes. Each
 * method is one request — no retry — under the caller's cancellation and a
 * deadline of its own, sent under `TELO_EGRESS`, following no redirect. A key is
 * sent to `GET /access` and `POST /register` alone and is never part of a
 * message.
 */
import { retryAfter } from "@telorun/deploy-protocol";
import { EgressDeniedError, transportFetch } from "@telorun/kernel";
import { networkCauseCode, networkFailureReason } from "@telorun/sdk";
import { normalizeAddress } from "@telorun/service-address";
import { HubRequestFailure } from "./hub-request-failure.js";

export const HUB_REQUEST_TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 300;

export interface HubDiscovery {
  readonly manifestCaches: readonly string[];
  /** The `type` of each way to sign in; empty for a hub that announces none. */
  readonly signIn: readonly string[];
}

export interface HubAccess {
  readonly principal: { readonly type: string; readonly id: string };
  readonly keyId: string;
  readonly scopes: readonly string[];
  readonly expiresAt: string | null;
}

export type HubIndexingStatus = "pending" | "ingesting" | "ready" | "failed" | "unknown";

export interface HubRegistrationStatus {
  readonly ref: string;
  /** `unknown`: the hub does not know the ref. */
  readonly status: HubIndexingStatus;
  readonly latestVersion: string | null;
  readonly versionsKnown: number | null;
  readonly versionsIngested: number | null;
  readonly error: string | null;
}

export interface HubRegistration {
  /** The ref as the hub recorded it. */
  readonly ref: string;
  readonly status: string;
}

export interface HubClientOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** The signal that ends a request after its deadline; a real timer when absent. */
  readonly deadline?: (timeoutMs: number) => AbortSignal;
}

export interface HubRequestOptions {
  readonly signal?: AbortSignal;
  /** This request's deadline, in place of the client's. */
  readonly timeoutMs?: number;
}

export interface HubStatusOptions extends HubRequestOptions {
  /** A key to strip from the answer's text; it is not sent. */
  readonly redact?: string;
}

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  /** The parsed body; `undefined` when it is no JSON object. */
  readonly body: Record<string, unknown> | undefined;
}

export class HubClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly deadline: (timeoutMs: number) => AbortSignal;

  constructor(
    readonly address: string,
    options: HubClientOptions = {},
  ) {
    this.fetchImpl = options.fetch ?? transportFetch;
    this.timeoutMs = options.timeoutMs ?? HUB_REQUEST_TIMEOUT_MS;
    this.deadline = options.deadline ?? ((timeoutMs) => AbortSignal.timeout(timeoutMs));
  }

  async discover(options: HubRequestOptions = {}): Promise<HubDiscovery> {
    const answer = await this.send("GET", "/.well-known/telo-hub", options);
    const { body } = answer;
    if (answer.status !== 200 || !body || !Array.isArray(body.manifestCaches)) {
      throw this.failureOf(answer, "serves no hub discovery document");
    }
    return {
      manifestCaches: body.manifestCaches.filter((entry) => typeof entry === "string"),
      signIn: Array.isArray(body.authorization)
        ? body.authorization.flatMap((entry) => (isObject(entry) && typeof entry.type === "string" ? [entry.type] : []))
        : [],
    };
  }

  async getAccess(key: string, options: HubRequestOptions = {}): Promise<HubAccess> {
    const answer = await this.send("GET", "/access", { ...options, key });
    const { body } = answer;
    const principal = body?.principal;
    if (
      answer.status !== 200 ||
      !body ||
      !isObject(principal) ||
      typeof principal.type !== "string" ||
      typeof principal.id !== "string" ||
      typeof body.keyId !== "string" ||
      !Array.isArray(body.scopes) ||
      (body.expiresAt !== null && typeof body.expiresAt !== "string")
    ) {
      throw this.failureOf(answer, "answered GET /access with something that is not a hub's answer", { sent: key });
    }
    return {
      principal: { type: shown(principal.type, key), id: shown(principal.id, key) },
      keyId: shown(body.keyId, key),
      scopes: body.scopes.flatMap((scope) => (typeof scope === "string" ? [shown(scope, key)] : [])),
      expiresAt: typeof body.expiresAt === "string" ? shown(body.expiresAt, key) : null,
    };
  }

  async registrationStatus(ref: string, options: HubStatusOptions = {}): Promise<HubRegistrationStatus> {
    const answer = await this.send("GET", `/register/status?ref=${encodeURIComponent(ref)}`, options);
    const { body } = answer;
    const status = body?.status;
    const known = answer.status === 200 && (status === "pending" || status === "ingesting" || status === "ready" || status === "failed");
    // A 404 is the hub's answer only when it says so: any server answers 404.
    const unknown = answer.status === 404 && status === "unknown";
    if (!body || typeof body.ref !== "string" || !(known || unknown)) {
      throw this.failureOf(answer, "answered GET /register/status with something that is not a hub's answer", {
        redact: options.redact,
      });
    }
    // A hub answers "" where it has nothing to say.
    const text = (value: unknown): string | null =>
      typeof value === "string" && value !== "" ? shown(value, options.redact) : null;
    return {
      ref: shown(body.ref, options.redact),
      status: status as HubIndexingStatus,
      latestVersion: text(body.latestVersion),
      versionsKnown: typeof body.versionsKnown === "number" ? body.versionsKnown : null,
      versionsIngested: typeof body.versionsIngested === "number" ? body.versionsIngested : null,
      error: text(body.error),
    };
  }

  /** `POST /register`; anonymous without a `key`. */
  async register(ref: string, options: HubRequestOptions & { key?: string } = {}): Promise<HubRegistration> {
    const answer = await this.send("POST", "/register", { ...options, json: { ref } });
    const { body } = answer;
    if (answer.status === 202 && body && typeof body.ref === "string" && typeof body.status === "string") {
      return { ref: shown(body.ref, options.key), status: shown(body.status, options.key) };
    }
    if (answer.status === 400 && typeof body?.error === "string") {
      throw new HubRequestFailure("refused", `${this.address} refused the ref: ${shown(body.error, options.key)}`, {
        temporary: false,
        status: 400,
        refused: "ref",
      });
    }
    throw this.failureOf(answer, "answered POST /register with something that is not a hub's answer", { sent: options.key });
  }

  /** The failure an answer that is not the expected one stands for. */
  private failureOf(
    answer: Answer,
    unexpected: string,
    { sent, redact = sent }: { sent?: string; redact?: string } = {},
  ): HubRequestFailure {
    const { status, body } = answer;
    const said = typeof body?.error === "string" ? `: ${shown(body.error, redact)}` : "";
    if (status === 401 && sent !== undefined) {
      return new HubRequestFailure("refused", `${this.address} refused the key${said}`, {
        temporary: false,
        status,
        refused: "key",
      });
    }
    if (status === 429 || status >= 500) {
      // Delta seconds or an HTTP date.
      const header = retryAfter(answer.headers.get("retry-after"), new Date());
      const seconds =
        header !== null ? Math.ceil(header / 1000) : typeof body?.retryAfter === "number" ? body.retryAfter : undefined;
      return new HubRequestFailure("temporary", `${this.address} answered ${status}${said}`, {
        temporary: true,
        status,
        ...(status === 429 && seconds !== undefined ? { retryAfterSeconds: seconds } : {}),
      });
    }
    const why =
      status >= 300 && status < 400
        ? "answered a redirect, which is never followed"
        : `${unexpected} (status ${status})`;
    return new HubRequestFailure("unexpected", `${this.address} ${why}`, { temporary: false, status });
  }

  private async send(
    method: "GET" | "POST",
    path: string,
    options: HubRequestOptions & { key?: string; json?: unknown },
  ): Promise<Answer> {
    const { key, signal, json } = options;
    // A key never leaves over plain http: this throws for such an address.
    if (key !== undefined) normalizeAddress(this.address);
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const deadline = this.deadline(timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.address}${path}`, {
        method,
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: {
          accept: "application/json",
          ...(json !== undefined ? { "content-type": "application/json" } : {}),
          ...(key !== undefined ? { authorization: `Bearer ${key}` } : {}),
        },
        ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
      });
      return { status: response.status, headers: response.headers, body: await readObject(response) };
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof EgressDeniedError) {
        throw new HubRequestFailure("unreachable", `${this.address} may not be reached: ${error.message}`, {
          temporary: false,
          cause: error,
        });
      }
      if (deadline.aborted) {
        throw new HubRequestFailure("unreachable", `${this.address} did not answer within ${timeoutMs / 1000} s`, {
          temporary: true,
          cause: error,
        });
      }
      const code = networkCauseCode(error);
      throw new HubRequestFailure("unreachable", `${this.address} could not be reached (${code ?? (error as Error).message})`, {
        temporary: networkFailureReason(code) !== "tls",
        cause: error,
      });
    }
  }
}

/** The body as a JSON object, read up to {@link MAX_ANSWER_BYTES}. */
async function readObject(response: Response): Promise<Record<string, unknown> | undefined> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (response.body) {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      length += chunk.byteLength;
      // Leaving the loop cancels the stream.
      if (length > MAX_ANSWER_BYTES) return undefined;
      chunks.push(chunk);
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // Not JSON: the caller reports the answer as no hub's.
    return undefined;
  }
  return isObject(parsed) ? parsed : undefined;
}

/** A hub's text as it may be printed: no control character, no copy of the key, bounded. */
function shown(text: string, key?: string): string {
  const redacted = key ? text.split(key).join("<key>") : text;
  const printable = redacted.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");
  return printable.length > MAX_TEXT_LENGTH ? `${printable.slice(0, MAX_TEXT_LENGTH)}…` : printable;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
