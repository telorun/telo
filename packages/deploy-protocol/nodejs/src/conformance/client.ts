import { normalizeAddress } from "../address.js";
import { MEDIA_TYPES, PROBLEMS } from "../generated/codes.js";
import type { Discovery, Problem } from "../generated/shapes.js";
import { isRetryable, parseProblem, retryAfter } from "../problems.js";
import { requestNamed, requestUrl, type RequestId } from "../requests.js";
import { violations } from "../schema-validator.js";

/** A check that did not hold. */
export class Broken extends Error {}
/** A check that could not be made here. */
export class Skipped extends Error {}

export function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Broken(message);
}

export interface CallOptions {
  readonly parameters?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>>;
  readonly body?: unknown;
  readonly bytes?: Uint8Array;
  readonly ifMatch?: number | string;
  readonly key?: string;
  /** Another credential; null for none. */
  readonly token?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface Called {
  readonly status: number;
  readonly headers: Headers;
  readonly body: any;
  readonly problem: (Problem & Readonly<Record<string, unknown>>) | null;
  /** The bytes of an answer that is neither JSON nor a problem; unread for a stream. */
  readonly response: Response;
}

const RETRIES = 4;

/** Sends requests of the table and holds every answer to it and to the schema. */
export class ConformanceClient {
  readonly address: string;
  discovery!: Discovery;

  constructor(
    address: string,
    private readonly token: string,
    private readonly fetch: typeof globalThis.fetch,
  ) {
    this.address = normalizeAddress(address);
  }

  get base(): string {
    return this.discovery.generations.find(({ generation }) => generation === 1)!.url;
  }

  serves(feature: string): boolean {
    return this.discovery.features.includes(feature);
  }

  async call(id: RequestId, options: CallOptions = {}): Promise<Called> {
    const definition = requestNamed(id);
    const headers = new Headers(options.headers);
    const token = options.token === undefined ? this.token : options.token;
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
    if (options.ifMatch !== undefined) headers.set("if-match", typeof options.ifMatch === "number" ? `"${options.ifMatch}"` : options.ifMatch);
    if (options.key !== undefined) headers.set("idempotency-key", options.key);
    let body: BodyInit | undefined;
    if (options.bytes !== undefined) {
      headers.set("content-type", MEDIA_TYPES.archive);
      body = options.bytes as BodyInit;
    } else if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    const url = requestUrl(this.base, id, options.parameters, options.query);
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetch(url, { method: definition.method, headers, body, redirect: "manual" });
      if (isRetryable(response.status) && attempt < RETRIES) {
        await response.body?.cancel();
        const wait = retryAfter(response.headers.get("retry-after"), new Date());
        expect(wait !== null || (response.status !== 429 && response.status !== 503), `${id} answered ${response.status} with no Retry-After`);
        await new Promise((resolve) => setTimeout(resolve, wait ?? 1000));
        continue;
      }
      return this.held(id, response);
    }
  }

  private async held(id: RequestId, response: Response): Promise<Called> {
    const definition = requestNamed(id);
    const { status, headers } = response;
    if (status >= 400) {
      // An answer to HEAD has no body to say its code in.
      if (definition.method === "HEAD") return { status, headers, body: null, problem: null, response };
      const problem = parseProblem({ status, contentType: headers.get("content-type"), body: await response.text() });
      expect(problem, `${id} answered ${status} with no ${MEDIA_TYPES.problem}`);
      const found = violations("Problem", problem);
      expect(found.length === 0, `${id} answered a problem whose ${found[0]?.pointer} ${found[0]?.message}`);
      const known = Object.hasOwn(PROBLEMS, problem.code) ? (PROBLEMS as Record<string, { status: readonly number[] }>)[problem.code]! : null;
      expect(known === null || known.status.includes(status), `${id} answered ${problem.code} with ${status}`);
      return { status, headers, body: null, problem, response };
    }
    expect(Object.hasOwn(definition.responses, String(status)), `${id} answered ${status}, which is none of ${Object.keys(definition.responses).join(", ")}`);
    const shape = definition.responses[String(status)]!;
    if (typeof shape !== "string") {
      if (shape !== null && "stream" in shape) expect(headers.get("content-type")?.startsWith(MEDIA_TYPES.events), `${id} answered no ${MEDIA_TYPES.events}`);
      return { status, headers, body: null, problem: null, response };
    }
    expect(headers.get("content-type")?.startsWith("application/json"), `${id} answered no application/json`);
    const body: unknown = await response.json();
    const found = violations(shape, body);
    expect(found.length === 0, `${id} answered a ${shape} whose ${found[0]?.pointer || "/"} ${found[0]?.message}`);
    if (definition.etag) expect(headers.get("etag"), `${id} answered no ETag`);
    return { status, headers, body, problem: null, response };
  }

  /** The answer of a request that must succeed. */
  async ok(id: RequestId, options: CallOptions = {}): Promise<any> {
    const called = await this.call(id, options);
    expect(called.problem === null && called.status < 400, `${id} was refused: ${called.status} ${called.problem?.code ?? ""} ${called.problem?.detail ?? ""}`);
    return called.body;
  }

  /** Holds a request to one refusal. */
  async refused(id: RequestId, code: string, options: CallOptions = {}): Promise<Problem & Readonly<Record<string, unknown>>> {
    const called = await this.call(id, options);
    if (called.status < 400) await called.response.body?.cancel().catch(() => {});
    expect(called.problem?.code === code, `${id} answered ${called.status} ${called.problem?.code ?? ""} where ${code} was due`);
    return called.problem!;
  }

  /** Every item of a collection, page by page. */
  async all(id: RequestId, options: CallOptions = {}): Promise<any[]> {
    const items: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page: { items: unknown[]; nextCursor: string | null } = await this.ok(id, { ...options, query: { ...options.query, cursor, limit: 100 } });
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return items;
  }
}
