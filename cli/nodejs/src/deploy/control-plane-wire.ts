import * as http from "node:http";
import * as https from "node:https";
import type { Readable } from "node:stream";

/**
 * One HTTP exchange with a control plane, over Node's own client: a redirect is an answer, never
 * followed, and a pinned authority replaces every other root for that one request.
 */

export interface WireRequest {
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Bytes, or a fresh stream of them per attempt. */
  readonly body?: Uint8Array | (() => Readable);
  /** The PEM certificate that is the only root this request trusts. */
  readonly ca?: string;
  /** Verify nothing: only for fetching a host's own certificates, which then decide. */
  readonly unverified?: boolean;
  readonly signal?: AbortSignal;
  /** How long the connection may stay silent before it is given up; 30 s when left out. */
  readonly idleMs?: number;
}

export interface WireAnswer {
  readonly status: number;
  header(name: string): string | null;
  readonly body: Readable;
}

/** The request had no answer. `mayBeLost` when the host may have acted on it. */
export class WireUnreachable extends Error {
  constructor(
    message: string,
    readonly mayBeLost: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "WireUnreachable";
  }
}

const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]);

export function openRequest(request: WireRequest): Promise<WireAnswer> {
  const url = new URL(request.url);
  const secure = url.protocol === "https:";
  if (!secure && url.protocol !== "http:") return Promise.reject(new TypeError(`${request.url} is no http(s) URL`));
  const idleMs = request.idleMs ?? 30_000;
  return new Promise<WireAnswer>((resolve, reject) => {
    const options: https.RequestOptions = {
      method: request.method,
      headers: { ...request.headers },
      ...(request.signal ? { signal: request.signal } : {}),
      ...(secure && request.ca !== undefined ? { ca: request.ca } : {}),
      // codeql[js/disabling-certificate-validation] only the authority fetch is unverified: what it answers is trusted solely by the SHA-256 fingerprint the credential pins, and it carries no credential
      ...(secure && request.unverified ? { rejectUnauthorized: false } : {}),
      // A pooled socket would carry one request's pinned trust into another's.
      agent: false,
    };
    const outgoing = (secure ? https : http).request(url, options, (incoming) => {
      incoming.setTimeout(idleMs, () => incoming.destroy(new WireUnreachable(`${url.origin} went silent for ${idleMs / 1000} s`, true)));
      resolve({
        status: incoming.statusCode ?? 0,
        header: (name) => {
          const value = incoming.headers[name.toLowerCase()];
          return value === undefined ? null : Array.isArray(value) ? value.join(", ") : value;
        },
        body: incoming,
      });
    });
    outgoing.setTimeout(idleMs, () => outgoing.destroy(new WireUnreachable(`${url.origin} did not answer within ${idleMs / 1000} s`, true)));
    outgoing.on("error", (error: NodeJS.ErrnoException) => {
      if (request.signal?.aborted) return reject(request.signal.reason);
      if (error instanceof WireUnreachable) return reject(error);
      const code = error.code ?? "";
      reject(new WireUnreachable(`${url.origin} could not be reached: ${error.message}`, !NEVER_SENT.has(code), { cause: error }));
    });
    const body = request.body;
    if (body === undefined) outgoing.end();
    else if (body instanceof Uint8Array) outgoing.end(body);
    else {
      const stream = body();
      stream.on("error", (error) => outgoing.destroy(error));
      stream.pipe(outgoing);
    }
  });
}

/** The whole body, refused past `maxBytes`. */
export async function readBody(answer: WireAnswer, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of answer.body) {
    bytes += (chunk as Buffer).length;
    if (bytes > maxBytes) {
      answer.body.destroy();
      throw new WireUnreachable(`the answer is larger than ${maxBytes} bytes`, true);
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Seconds of backoff: 1, 2, 4, 8, at most a minute. */
export function backoff(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** (attempt - 1));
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

/** A GET asked again while its connection is lost, `attempts` tries in all, `backoff` apart; an answer ends it. */
export async function askAgainWhileLost<T>(ask: () => Promise<T>, attempts: number, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof WireUnreachable) || attempt >= attempts) throw error;
      await pause(backoff(attempt), signal);
    }
  }
}
