import { discoveryUrl, normalizeAddress } from "../address.js";
import { queryViolations, violations, type Violation } from "../schema-validator.js";
import { GENERATION, MEDIA_TYPES } from "../generated/codes.js";
import type { Discovery, Id, Principal, Role } from "../generated/shapes.js";
import { etagOf, isIdempotencyKey, versionOfEtag } from "../preconditions.js";
import { effectiveRole, matchRequest, missingFeatures, type RequestDefinition, type RequestId, type RolePlace, type RoleSource } from "../requests.js";
import { decodeToken } from "../tokens.js";
import { isHostAdmin, judge, roleSources, shownTo } from "./judge.js";
import { Refusal } from "./refusal.js";

/** Who a credential stands for, and what it may do. */
export interface Caller {
  readonly principal: Principal;
  /** The role of the credential itself; null for an account that has none. */
  readonly role: Role | null;
  readonly projects: readonly Id[] | null;
  readonly stages: readonly Id[] | null;
  readonly expiresAt: string | null;
  /** The sentence a request of the host is refused with, for a client the host holds to projects. */
  readonly hostRequestsRefused?: string;
}

export interface HandledRequest {
  readonly definition: RequestDefinition;
  readonly parameters: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly body: any;
  readonly bytes: Uint8Array;
  readonly headers: Headers;
  readonly caller: Caller;
  /** The version `If-Match` names; null without one. */
  readonly ifMatch: number | null;
}

export interface Answer {
  readonly status: number;
  readonly body?: unknown;
  readonly version?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Bytes or a stream, in place of `body`. */
  readonly raw?: BodyInit;
  /** The created resource as it is when a repeat asks for it; `body` as it was without it. */
  readonly again?: () => unknown;
}

export type Handler = (request: HandledRequest) => Answer | Promise<Answer>;

export interface HostDescription {
  readonly address: string;
  readonly name: string;
  readonly version: string;
  readonly features: readonly string[];
  readonly versionTypes: readonly string[];
  readonly authorization?: Discovery["authorization"];
  /** Who a credential stands for; null for one that is not valid here. */
  readonly authenticate: (token: string) => Caller | null;
  readonly handlers: Partial<Record<RequestId, Handler>>;
  /** The ids of a project's stages; none for a project that is not there. */
  readonly stageIdsOf: (projectId: Id) => readonly Id[];
  /** The caller's membership of a project, beside the role of the credential itself. */
  readonly membershipOf?: (caller: Caller, projectId: Id) => RoleSource | null;
  /** `Access.canCreateProjects`; without, a host's admin limited to nothing. */
  readonly mayCreateProjects?: (caller: Caller) => boolean;
  /** The project a request names and the stage it acts in. */
  readonly scopeOf?: (request: HandledRequest) => { readonly projectId: Id | null; readonly stageId: Id | null; readonly protected: boolean } | null;
  /** Requests outside the generation's base: the exchanges of `authorization`. */
  readonly outside?: (request: Request, url: URL) => Promise<Response | null>;
}

/** The protocol's rules every host shares, around handlers that hold its state. Fetch-style, in memory. */
export class HostCore {
  readonly address: string;
  readonly base: string;
  private readonly answers = new Map<string, { fingerprint: string; answer: Answer }>();

  constructor(private readonly host: HostDescription) {
    this.address = normalizeAddress(host.address);
    this.base = `${this.address}/deploy/v${GENERATION}`;
  }

  discovery(): Discovery {
    const { name, version, features, versionTypes, authorization } = this.host;
    return { protocol: "telo-deploy", address: this.address, generations: [{ generation: GENERATION, url: this.base }], name, version, features: [...features], versionTypes: [...versionTypes], authorization: authorization ?? [{ type: "token" }] };
  }

  async handle(request: Request): Promise<Response> {
    try {
      return await this.answer(request);
    } catch (error) {
      if (error instanceof Refusal) return refused(error);
      throw error;
    }
  }

  private async answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const at = url.origin + url.pathname;
    if (at === discoveryUrl(this.address)) {
      if (request.method !== "GET") throw new Refusal("not_found");
      return Response.json(this.discovery());
    }
    const outside = await this.host.outside?.(request, url);
    if (outside) return outside;
    if (!at.startsWith(`${this.base}/`)) throw new Refusal("not_found");
    const caller = this.authenticate(request.headers);
    const matched = matchRequest(request.method, at.slice(this.base.length + 1));
    if (!matched) throw new Refusal("not_found");
    const { request: definition, parameters } = matched;
    const handler = this.host.handlers[definition.id];
    if (!handler || (definition.feature !== null && !this.host.features.includes(definition.feature))) {
      throw new Refusal("feature_unsupported", undefined, { extensions: { feature: definition.feature } });
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    const body = bodyOf(definition, request.headers, bytes);
    invalid(queryViolations(definition.id, url.searchParams));
    if (typeof definition.request === "string") invalid(violations(definition.request, body).map(({ pointer, message }) => ({ pointer: `/body${pointer}`, message })));
    const query = Object.fromEntries(url.searchParams);
    const [missing] = missingFeatures(definition.id, { body, query }, this.host.features);
    if (missing !== undefined && missing !== "archives") throw new Refusal("feature_unsupported", undefined, { extensions: { feature: missing } });
    const handled: HandledRequest = { definition, parameters, query: url.searchParams, body, bytes, headers: request.headers, caller, ifMatch: precondition(definition, request.headers) };
    this.permit(handled);
    const done = await this.once(handled, `${caller.principal.id} ${request.method} ${url.pathname}`, handler);
    const shape = definition.responses[String(done.status)];
    const shown = typeof shape === "string" && done.body !== undefined ? shownTo(shape, done.body, (place) => this.roleIn(caller, place), this.host.stageIdsOf, this.host.features.includes("members")) : done.body;
    return responseOf(definition, { ...done, body: shown });
  }

  /** The caller's role in a place, by its credential and its membership. */
  roleIn(caller: Caller, place: RolePlace): Role | null {
    return effectiveRole(this.sourcesOf(caller, place.projectId), place);
  }

  /** The caller's role in a project as a whole; null for one it may not see. */
  projectRole(caller: Caller, projectId: Id): Role | null {
    return this.roleIn(caller, { projectId, stageIds: this.host.stageIdsOf(projectId) });
  }

  private sourcesOf(caller: Caller, projectId: Id): readonly RoleSource[] {
    return roleSources(caller, this.host.membershipOf?.(caller, projectId) ?? null);
  }

  private authenticate(headers: Headers): Caller {
    const token = /^Bearer (\S+)$/i.exec(headers.get("authorization") ?? "")?.[1];
    const caller = token !== undefined && this.isOurs(token) ? this.host.authenticate(token) : null;
    if (!caller) throw new Refusal("unauthorized");
    return caller;
  }

  private isOurs(token: string): boolean {
    try {
      const { kind, address } = decodeToken(token);
      return kind === "deploy" && address === this.address;
    } catch {
      return false;
    }
  }

  private permit(request: HandledRequest): void {
    const { definition, parameters, caller } = request;
    const scope = this.host.scopeOf?.(request) ?? null;
    const projectId = scope?.projectId ?? null;
    const sources = projectId === null ? [] : this.sourcesOf(caller, projectId);
    const stageIds = projectId === null ? [] : this.host.stageIdsOf(projectId);
    judge({ definition, parameters, caller, scope, sources, stageIds, mayCreateProjects: this.host.mayCreateProjects?.(caller) ?? isHostAdmin(caller) });
  }

  /** The effect of a key once, and the resource as it is for a repeat. */
  private async once(request: HandledRequest, scope: string, handler: Handler): Promise<Answer> {
    const rule = request.definition.idempotencyKey;
    const key = request.headers.get("idempotency-key");
    if (rule === null || (key === null && rule === "honoured")) return handler(request);
    if (key === null || !isIdempotencyKey(key)) throw new Refusal("idempotency_key_required");
    const fingerprint = canonical(request.body);
    const stored = this.answers.get(`${scope} ${key}`);
    if (stored) {
      if (stored.fingerprint !== fingerprint) throw new Refusal("idempotency_key_reused");
      return stored.answer.again ? { ...stored.answer, body: stored.answer.again() } : stored.answer;
    }
    const answer = await handler(request);
    this.answers.set(`${scope} ${key}`, { fingerprint, answer });
    return answer;
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, member: unknown) =>
    member !== null && typeof member === "object" && !Array.isArray(member) ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : 1))) : member,
  );
}

function bodyOf(definition: RequestDefinition, headers: Headers, bytes: Uint8Array): unknown {
  if (typeof definition.request !== "string") return undefined;
  // `Empty` is also written as no body at all.
  if (bytes.length === 0) return {};
  if (headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() !== "application/json") throw new Refusal("validation_failed", "The body is not application/json.", { status: 400 });
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal("validation_failed", "The body is not JSON.", { status: 400 });
  }
}

function invalid(found: readonly Violation[]): void {
  if (found.length === 0) return;
  throw new Refusal("validation_failed", undefined, { status: 400, errors: found.map(({ pointer, message }) => ({ pointer, code: "invalid", message })) });
}

function precondition(definition: RequestDefinition, headers: Headers): number | null {
  const header = headers.get("if-match");
  if (definition.ifMatch === null || (header === null && definition.ifMatch === "optional")) return null;
  if (header === null) throw new Refusal("precondition_required");
  const version = versionOfEtag(header);
  if (version === null) throw new Refusal("version_mismatch", undefined, { extensions: { currentVersion: null } });
  return version;
}

function responseOf(definition: RequestDefinition, answer: Answer): Response {
  const headers = new Headers(answer.headers);
  if (definition.etag && answer.version !== undefined) headers.set("etag", etagOf(answer.version));
  if (answer.raw !== undefined) return new Response(answer.raw, { status: answer.status, headers });
  if (answer.body === undefined) return new Response(null, { status: answer.status, headers });
  return Response.json(answer.body, { status: answer.status, headers });
}

function refused(refusal: Refusal): Response {
  const { status } = refusal.problem;
  const headers = new Headers({ "content-type": MEDIA_TYPES.problem });
  if (status === 401) headers.set("www-authenticate", 'Bearer realm="telo-deploy"');
  if (status === 429 || status === 503) headers.set("retry-after", "1");
  return new Response(JSON.stringify(refusal.problem), { status, headers });
}

/** A page of a collection: the cursor is the place of the next item, opaque to a client. */
export function pageOf<Item>(items: readonly Item[], query: URLSearchParams): { items: readonly Item[]; nextCursor: string | null } {
  const limit = Number(query.get("limit") ?? 50);
  const cursor = query.get("cursor");
  const start = cursor === null ? 0 : Number(/^at-(\d{1,9})$/.exec(cursor)?.[1] ?? Number.NaN);
  if (Number.isNaN(start)) throw new Refusal("validation_failed", "The cursor is not of this list.", { status: 400, errors: [{ pointer: "/query/cursor", code: "invalid", message: "is not a cursor of this list" }] });
  const end = start + limit;
  return { items: items.slice(start, end), nextCursor: end < items.length ? `at-${end}` : null };
}

