import { FEATURES } from "./generated/codes.js";
import { MEMBER_FEATURES, REQUESTS } from "./generated/request-table.js";
import type { Id, Role, RequestShapes } from "./generated/shapes.js";

export type RequestId = keyof RequestShapes;

/** One row of the request table, shared by a client and a server. */
export interface RequestDefinition<Id extends string = RequestId> {
  readonly id: Id;
  readonly area: string;
  readonly method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | (string & {});
  /** Relative to a generation's `url`, with `{name}` segments; `discover`'s alone is absolute. */
  readonly path: string;
  /** The feature that advertises it; null for a required request. */
  readonly feature: string | null;
  /** The least role; null for any credential. */
  readonly role: Role | null | (string & {});
  /**
   * `host`: with the role `admin`, one whose credential is limited to no project or stage.
   * `project-creation`: whoever `Access.canCreateProjects` is true for. `project-or-self`: the role in
   * the project, or any member where the account in the path is their own. `none`: no credential. A
   * host refuses a scope it does not know.
   */
  readonly scope: "project" | "host" | "project-creation" | "project-or-self" | "none" | (string & {});
  /** In a protected stage it takes an `admin`, or a `deployer` whose stage limit names the stage. */
  readonly protectedStage: boolean;
  readonly query: readonly string[];
  readonly ifMatch: "required" | "optional" | null | (string & {});
  readonly idempotencyKey: "required" | "honoured" | null | (string & {});
  readonly etag: boolean;
  /** The schema definition of its body, or the media type of its bytes. */
  readonly request: string | { readonly binary: string } | null;
  readonly responses: Readonly<Record<string, string | { readonly stream: string } | { readonly binary: string } | null>>;
  /** The codes it refuses with beyond the ones every request may. */
  readonly refusals: readonly string[];
}

const byId = new Map(REQUESTS.map((request) => [request.id, request]));

export function requestNamed(id: RequestId): RequestDefinition {
  return byId.get(id) as RequestDefinition;
}

/** The requests a host that advertises `features` serves. */
export function servedRequests(features: Iterable<string>): readonly RequestDefinition[] {
  const served = new Set(features);
  return REQUESTS.filter((request) => request.feature === null || served.has(request.feature));
}

/** A request as a client is about to send it, or a server received it. */
export interface OutgoingRequest {
  readonly body?: unknown;
  readonly query?: Readonly<Record<string, unknown>>;
}

/**
 * The features `request` takes and `features` lacks: its own, and those of the members, parameters
 * and variants it carries. A client sends nothing while any is missing.
 */
export function missingFeatures(id: RequestId, request: OutgoingRequest, features: Iterable<string>): readonly string[] {
  const served = new Set(features);
  const needed = new Set<string>();
  const own = requestNamed(id).feature;
  if (own !== null) needed.add(own);
  for (const entry of MEMBER_FEATURES) {
    if (!entry.requests.includes(id)) continue;
    const [, part, name] = entry.at.split("/") as [string, "body" | "query", string];
    const holder = request[part];
    const value = holder !== null && typeof holder === "object" ? (holder as Record<string, unknown>)[name] : undefined;
    if (value === undefined || (part === "query" && (value === false || value === "false"))) continue;
    const matches = Object.entries(entry.when ?? {}).every(([member, expected]) => (value as Record<string, unknown> | null)?.[member] === expected);
    if (matches) needed.add(entry.feature);
  }
  return [...needed].filter((feature) => !served.has(feature));
}

/** The URL of a request: `base` is a generation's `url`, a parameter one encoded path segment. */
export function requestUrl(base: string, id: RequestId, parameters: Readonly<Record<string, string>> = {}, query: Readonly<Record<string, string | number | boolean | readonly string[] | undefined>> = {}): string {
  const definition = requestNamed(id);
  if (id === "discover") throw new TypeError("discover is addressed by discoveryUrl");
  const path = definition.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = parameters[name];
    // A dot segment would be resolved away before the request is sent.
    if (value === undefined || value === "" || value === "." || value === "..") throw new TypeError(`${id}: the path parameter ${name} is ${value === undefined ? "missing" : `"${value}"`}`);
    return encodeURIComponent(value);
  });
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end--;
  const url = new URL(`${base.slice(0, end)}/${path}`);
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (!definition.query.includes(name)) throw new TypeError(`${id} takes no query parameter ${name}`);
    for (const one of Array.isArray(value) ? (value as readonly string[]) : [String(value)]) url.searchParams.append(name, one);
  }
  return url.href;
}

export interface MatchedRequest {
  readonly request: RequestDefinition;
  readonly parameters: Readonly<Record<string, string>>;
}

const segmentsOf = new Map(REQUESTS.map((request) => [request.id, request.path.split("/")]));

/**
 * The request of a method and a path relative to a generation's `url`, its parameters decoded; a
 * literal segment wins over a parameter. `null` when there is none.
 */
export function matchRequest(method: string, path: string): MatchedRequest | null {
  const given = path.replace(/^\//, "").split("/");
  let best: (MatchedRequest & { literals: number }) | null = null;
  for (const request of REQUESTS) {
    if (request.method !== method || request.id === "discover") continue;
    const segments = segmentsOf.get(request.id)!;
    if (segments.length !== given.length) continue;
    const parameters: Record<string, string> = {};
    let literals = 0;
    const matches = segments.every((segment, at) => {
      const value = given[at]!;
      if (!segment.startsWith("{")) {
        literals += 1;
        return segment === value;
      }
      if (value === "") return false;
      try {
        parameters[segment.slice(1, -1)] = decodeURIComponent(value);
      } catch {
        return false;
      }
      return true;
    });
    if (matches && (best === null || literals > best.literals)) best = { request, parameters, literals };
  }
  return best && { request: best.request, parameters: best.parameters };
}

/** Whether the feature is one this generation defines. A host may advertise others. */
export function isKnownFeature(feature: string): feature is keyof typeof FEATURES {
  return Object.hasOwn(FEATURES, feature);
}

const RANK: Readonly<Record<string, number>> = { viewer: 1, deployer: 2, admin: 3 };

/** Whether `role` permits what asks for `minimum`. A role not known permits nothing. */
export function permits(role: string | null, minimum: Role): boolean {
  return role !== null && Object.hasOwn(RANK, role) && RANK[role]! >= RANK[minimum]!;
}

/** One thing that gives a caller a role: the role of the credential itself, or a membership. */
export interface RoleSource {
  readonly role: string | null;
  /** The only projects it gives a role in; null for no such limit. An empty list is a limit. A membership names its one project. */
  readonly projects: readonly Id[] | null;
  /** The only stages in which it is more than a viewer; null for no such limit. An empty list is a limit. */
  readonly stages: readonly Id[] | null;
}

/** A stage as a role is judged in it; a `Stage` is one. */
export interface RoleStage {
  readonly projectId: Id;
  readonly id: Id;
  readonly protected: boolean;
}

/** A project as a whole. `stageIds`: its stages, or at least those of them a source's `stages` names. */
export interface RoleProject {
  readonly projectId: Id;
  readonly stageIds: readonly Id[];
}

export type RolePlace = RoleProject | RoleStage;

/**
 * The role the sources give in a place, their limits applied here: the highest that one source alone
 * gives there, so two limited ones never add up. Null when none gives one, and then the project does
 * not exist for the caller; a role not known gives nothing.
 */
export function effectiveRole(sources: readonly RoleSource[], place: RolePlace): Role | null {
  let best: Role | null = null;
  for (const source of sources) {
    const given = roleFrom(source, place);
    if (given !== null && (best === null || RANK[given]! > RANK[best]!)) best = given;
  }
  return best;
}

function roleFrom({ role, projects, stages }: RoleSource, place: RolePlace): Role | null {
  if (!permits(role, "viewer")) return null;
  if (projects !== null && !projects.includes(place.projectId)) return null;
  if (role === "viewer") return "viewer";
  if (stages === null) return !("stageIds" in place) && place.protected && role === "deployer" ? "viewer" : (role as Role);
  if ("stageIds" in place) return stages.some((id) => place.stageIds.includes(id)) ? "deployer" : "viewer";
  return stages.includes(place.id) ? (role as Role) : "viewer";
}
