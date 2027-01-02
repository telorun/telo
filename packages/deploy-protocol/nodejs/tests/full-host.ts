import { encodeToken } from "../src/tokens.js";
import { encodeBase64url } from "../src/base64url.js";
import { encodeEvent } from "../src/event-stream.js";
import { FEATURES, MEDIA_TYPES } from "../src/generated/codes.js";
import { problem } from "../src/problems.js";
import type { RequestId } from "../src/requests.js";
import type { TargetCapability, TargetSession } from "../src/generated/shapes.js";
import { pageOf, Refusal, TenRequestHost, type Answer, type Caller, type HandledRequest, type Handler, type HostDescription } from "../src/fixture-host/index.js";
import { fullHostBaseDomains } from "./full-host-base-domains.js";
import { accountAuthorization, checkLimit, fullHostMembers, type AccountsWorld } from "./full-host-members.js";

/** A public need of what an environment runs, as `declare` names it. */
export interface DeclaredAddress {
  readonly need: string;
  readonly type?: "Telo.PublicUrl" | "Telo.PublicHostPattern";
  readonly port?: string;
  readonly primary?: boolean;
  readonly customDomains?: boolean;
  /** What routing it last observed went wrong; none when left out. */
  readonly error?: { readonly code: string; readonly message: string; readonly detail: string | null };
}

/** A durable directory need of what an environment runs. */
export interface DeclaredVolume {
  readonly need: string;
  readonly access?: "single-writer" | "shared";
  readonly sizeGib?: number;
}

/** What a provisioner answers to `GET /v1/offering`. */
export interface ProvisionerAnswer {
  readonly type: { readonly module: string; readonly name: string };
  readonly version: string;
  readonly features?: readonly string[];
  readonly external?: boolean;
}

/** What a test says of an environment the host runs nothing for, and the DNS it would find. */
export interface FullHostWorld extends AccountsWorld {
  /** The public and durable directory needs of what the environment runs, replacing what was said before. */
  declare(environmentId: string, runs: { readonly addresses?: readonly DeclaredAddress[]; readonly volumes?: readonly DeclaredVolume[] }): void;
  /** A domain whose proof record the host's DNS checks find. */
  prove(domain: string): void;
  /** An environment whose version declares one `telo.run/provisioner+http` port, and what its provisioner answers to `GET /v1/offering`. */
  provision(environmentId: string, answer: ProvisionerAnswer): void;
  /** The editor sessions placed on a target, and whether it takes them, replacing what was said before. */
  sessions(targetId: string, placed: readonly TargetSession[], capability?: TargetCapability): void;
  /** What a target's agent reports its wildcard records point at. */
  routes(targetId: string, routingAddresses: readonly string[]): void;
  /** Whether a target has room for what a move or a drain brings it of an environment; true until said otherwise. */
  room(environmentId: string, room: boolean): void;
}

const worlds = new WeakMap<TenRequestHost, FullHostWorld>();

/** The world of a host `fullHost` made. */
export function fullHostWorld(host: TenRequestHost): FullHostWorld {
  const world = worlds.get(host);
  if (!world) throw new TypeError("not a host fullHost made");
  return world;
}

export type FullHostHandlers = Partial<Record<RequestId, Handler>>;

/** What a full host's placement does about scale to zero; `optional` unless a test says otherwise. Where the host lists no `scale.toZero` it is `unavailable`. `handlers` replaces some of the handlers the host answers with: it receives them all and returns those to replace. */
export interface FullHostOptions {
  readonly scaleToZero?: "required" | "optional";
  readonly handlers?: (own: FullHostHandlers) => FullHostHandlers;
  /** The host's clock. */
  readonly now?: () => Date;
  /** Whether the host serves a page that takes an invitation's link; true unless a test says otherwise. */
  readonly invitationPage?: boolean;
  /** Whether the two offered placements are targets the host lists, so that one can be drained; a test that makes targets of their names leaves it out. */
  readonly listedPlacements?: boolean;
  /** The targets offered as placements, by name; `eu-1` and `eu-2` unless a test says otherwise. */
  readonly placements?: readonly string[];
  /** Whether the host chooses a placement where several are offered and no default is set; true unless a test says otherwise. */
  readonly choosesPlacement?: boolean;
  /** The most items the host puts on a page, whatever the request asks for. */
  readonly maxPageSize?: number;
  /** Whether `getAccess` sends `canCreateProjects`; true unless a test says otherwise. */
  readonly tellsProjectCreation?: boolean;
  /** How a credential is obtained, in place of the host's own list: another issuer, fewer clients. */
  readonly authorization?: HostDescription["authorization"];
}

/** Every feature in memory, so that every check of the runner runs against something. */
export function fullHost(address: string, features: readonly string[] = Object.keys(FEATURES), options: FullHostOptions = {}): TenRequestHost {
  return new TenRequestHost({ address, stages: ["production", "staging"], now: options.now }, (host) => extension(host, features, options));
}

function extension(host: TenRequestHost, features: readonly string[], options: FullHostOptions): Partial<HostDescription> {
  const cap: "required" | "optional" | "unavailable" = features.includes("scale.toZero") ? (options.scaleToZero ?? "optional") : "unavailable";
  const replace = options.handlers;
  const people = fullHostMembers(host, { invitationPage: options.invitationPage ?? true });
  const accounted = features.includes("members");
  const at = (): string => host.at();
  const variables = new Map<string, { revision: number; saved: Map<string, any> }>();
  const recorded = new Map<string, Map<string, any>>();
  const needs = new Map<string, Map<string, any>>();
  const archives = new Map<string, Uint8Array>();
  const collections = { domains: new Map<string, any>(), baseDomains: new Map<string, any>(), targets: new Map<string, any>(), tokens: new Map<string, any>(), trusts: new Map<string, any>() };
  const audit: any[] = [];
  const addresses = new Map<string, Map<string, any>>();
  const volumes = new Map<string, any>();
  const provisioners = new Map<string, ProvisionerAnswer>();
  const offerings = new Map<string, any>();
  const proven = new Set<string>();
  const placed = new Map<string, readonly TargetSession[]>();
  let defaultPlacement: any = null;
  const offeredTargets = (options.placements ?? ["eu-1", "eu-2"]).map((name, index) => ({
    kind: "target", targetId: host.newId("target"), namespace: null as string | null, name, provider: null, ...(accounted ? { isolated: index === 0 } : {}),
  }));
  const placement = offeredTargets[0]!;
  /** The environments a target has no room for. */
  const full = new Set<string>();
  /** What each stage's last move moved: the deployment moving an environment, null for one that ran nothing. */
  const moves = new Map<string, Map<string, string | null>>();
  /** Per drained target: who drained it, and the deployment moving each environment, null for one that ran nothing. */
  const drains = new Map<string, { caller: Caller; moves: Map<string, string | null> }>();
  const option = { placement, limits: { instances: { min: 1, max: 5 }, cpuMillicores: { min: 1, max: 1 }, memoryMiB: { min: 1, max: 1 }, scaleToZero: cap }, defaults: { replicas: 1, cpuMillicores: 1, memoryMiB: 1 }, storage: { offerings: [], sizeGib: null, totalGib: null }, allowedNamespaces: [], isDefault: true };
  /** The setting each environment stored; `Environment.scaleToZero` serves the one in force under the cap. */
  const stored = new Map<string, boolean>();
  const openTo = (project: string): any[] => [...offerings.values()].filter((one) => one.available && (one.allowedProjectIds === null || one.allowedProjectIds.includes(project)));
  /** What a viewer reads of the offerings a new claim of each environment could be made from. */
  const offered = (): void => {
    for (const environment of host.environments.values()) {
      environment.needOfferings = openTo(environment.projectId).map(({ name, type, version, features }) => ({ name, type, version, features }));
    }
  };
  const holding = (environmentIds: readonly string[]): void => {
    const held = [...offerings.values()].filter((one) => environmentIds.includes(one.environmentId));
    if (held.length > 0) throw new Refusal("need_offering_exists", `The environment holds the need offering ${held[0].name}.`, { extensions: { needOfferingIds: held.map(({ id }) => id) } });
  };
  const served = <Item extends { id: string; limits: object; scaleToZero: boolean }>(environment: Item): Item => {
    environment.limits = { ...environment.limits, scaleToZero: cap };
    environment.scaleToZero = cap === "required" ? true : cap === "unavailable" ? false : (stored.get(environment.id) ?? false);
    return environment;
  };
  for (const environment of host.environments.values()) served(environment);
  const addEnvironment = host.addEnvironment.bind(host);
  host.addEnvironment = (app, stage) => {
    const made = served(addEnvironment(app, stage));
    offered();
    return made;
  };
  const page = ({ query }: HandledRequest, items: readonly unknown[], more: object = {}): Answer => {
    const asked = new URLSearchParams(query);
    if (options.maxPageSize !== undefined) asked.set("limit", String(Math.min(Number(asked.get("limit") ?? 50), options.maxPageSize)));
    return { status: 200, body: { ...pageOf(items, asked), ...more } };
  };
  const env = ({ parameters }: HandledRequest) => host.named(host.environments, parameters.environment);
  const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const free = (siblings: Iterable<{ id: string; slug: string }>, slug: string, id?: string): void => {
    for (const other of siblings) if (other.slug === slug && other.id !== id) throw new Refusal("slug_taken");
  };
  const at_ = (request: HandledRequest, resource: any): void => {
    if (request.ifMatch !== null && request.ifMatch !== resource.version) throw new Refusal("version_mismatch", undefined, { extensions: { currentVersion: resource.version } });
  };
  const changed = (resource: any, part: object): Answer => {
    Object.assign(resource, part, { version: resource.version + 1, updatedAt: at() });
    return { status: 200, body: resource, version: resource.version };
  };
  /** Removes the environments of a stage or project going, unless one is live and was ever deployed. */
  const removedWith = (of: (environment: { stageId: string; projectId: string }) => boolean): void => {
    const going = [...host.environments.values()].filter(of);
    const blocking = going.filter((environment) => environment.deletedAt === null && host.deploymentsOf(environment.id).length > 0);
    if (blocking.length > 0) throw new Refusal("environment_exists", undefined, { extensions: { environmentIds: blocking.map(({ id }) => id) } });
    for (const environment of going) host.environments.delete(environment.id);
  };
  /** A repeat answers the resource as it is, and `not_found` once it is gone. */
  const created = (held: Map<string, any>, resource: any): Answer => ({ status: 201, body: { ...resource }, version: resource.version, again: () => ({ ...host.named(held, resource.id) }) });
  const deployed = (deployment: any): Answer => ({
    status: 202, body: { ...deployment },
    again: () => (host.named(host.environments, deployment.environmentId), { ...host.named(host.deployments, deployment.id) }),
  });
  const valuesOf = (id: string) => {
    if (!variables.has(id)) variables.set(id, { revision: 0, saved: new Map() });
    return variables.get(id)!;
  };
  /** A drained target is no placement. */
  const usable = (): (typeof placement)[] => offeredTargets.filter(({ targetId }) => !collections.targets.get(targetId)?.drain);
  const offeredPlacements = (): object[] => usable().map((one) => (one === placement ? option : { ...option, placement: one, isDefault: false }));
  const withNamespace = (on: any, choice: any): any => (choice?.namespace === undefined ? on : { ...on, namespace: choice.namespace });
  /** Where no placement is named: the default, else the only one, else the first where the host chooses. */
  const chosen = (): (typeof placement) | undefined => {
    const open = usable();
    const preferred = open.find(({ targetId }) => targetId === defaultPlacement?.placement.targetId);
    return preferred ?? (open.length === 1 || (options.choosesPlacement ?? true) ? open[0] : undefined);
  };
  const place = (choice: any): any => {
    const found = choice === undefined ? chosen() : usable().find(({ targetId }) => targetId === choice.targetId);
    if (!found) throw new Refusal("placement_required", choice === undefined && usable().length > 1 ? "Several targets can run it and none is the default." : undefined);
    return withNamespace(found, choice);
  };
  /** A stage's own target is the one its environments are made on, which need not be one offered. */
  const placeFor = (stage: any, choice: any): any => (choice.targetId === stage.placement.targetId ? withNamespace(stage.placement, choice) : place(choice));
  const environmentsIn = (stageId: string): any[] => [...host.environments.values()].filter((environment) => environment.stageId === stageId && environment.deletedAt === null).sort((a, b) => (a.id < b.id ? -1 : 1));
  const short = (id: string | null) => {
    const one = id === null ? null : host.deployments.get(id)!;
    return one && { id: one.id, trigger: one.trigger, status: one.status, version: one.version, runtime: one.runtime, provenance: one.provenance, errorCode: one.error?.code ?? null, createdAt: one.createdAt, finishedAt: one.finishedAt };
  };
  const mismatch = (project: string, body: any, self?: string): void => {
    if (body.acceptSource) return;
    const found = host.appsOf(project).filter((app) => app.id !== self && app.source.type === "workspace" && ((body.missingPaths ?? []).includes(app.source.path) || app.source.name === body.source.name));
    if (found.length > 0) throw new Refusal("app_source_mismatch", undefined, { extensions: { apps: found.map(({ id, name, slug, source }) => ({ id, name, slug, source })) } });
  };
  const source = (choice: any): any => (choice.type === "workspace" ? { path: null, ...choice } : choice);
  const current = (environment: any): any => {
    if (environment.currentDeploymentId === null) throw new Refusal("current_deployment_missing");
    return host.deployments.get(environment.currentDeploymentId)!;
  };
  const notErased = (deployment: any): void => {
    const names = [...(recorded.get(deployment.id) ?? [])].filter(([, value]) => value === null).map(([name]) => name);
    if (names.length > 0) throw new Refusal("recorded_value_erased", undefined, { extensions: { names, redeployDeploymentId: deployment.id } });
  };
  const deploy = host.deploy.bind(host);
  host.deploy = (environment, caller, part) => {
    const deployment = deploy(environment, caller, part);
    const from = ["rollback", "restart", "move", "drain"].includes(part.trigger as string) ? recorded.get(part.sourceDeploymentId!) : valuesOf(environment.id).saved;
    recorded.set(deployment.id, new Map(from));
    if (from !== recorded.get(part.sourceDeploymentId!)) environment.configurationChanged = null;
    return deployment;
  };
  /** The target something is placed on; none on a subscription. */
  const targetOn = (held: { readonly placement: any }): string | undefined => held.placement.targetId;
  /** The deployment of an id while it is going on. */
  const unfinished = (id: string | null | undefined) => {
    const deployment = id ? host.deployments.get(id) : undefined;
    return deployment?.finishedAt === null ? deployment : undefined;
  };
  const cancel = (deployment: object): void => void Object.assign(deployment, { status: "canceled", finishedAt: at() });
  /** Moves an environment: by a deployment of what it runs, or at once, answering null, where it runs nothing. */
  const send = (environment: any, destination: any, caller: Caller, trigger: "move" | "drain"): string | null => {
    // Its addresses stay under the domain they were given under here.
    domains.domainOf(environment.id);
    if (environment.currentDeploymentId === null || environment.suspended || environment.deletedAt !== null) {
      environment.placement = destination;
      return null;
    }
    const { version, runtime, id } = current(environment);
    return host.deploy(environment, caller, { trigger, version, runtime, sourceDeploymentId: id, placement: destination }).id;
  };
  /** What a stage's move has not finished goes where the stage now points. */
  const redirect = (stageId: string, destination: any, caller: Caller): void => {
    const last = moves.get(stageId);
    for (const [environmentId, id] of last ?? []) {
      const deployment = id === null ? undefined : host.deployments.get(id);
      const environment = host.environments.get(environmentId);
      if (!deployment || deployment.status === "healthy" || !environment || environment.deletedAt !== null) continue;
      if (deployment.finishedAt === null) cancel(deployment);
      if (targetOn(environment) === destination.targetId) last!.delete(environmentId);
      else last!.set(environmentId, send(environment, destination, caller, "move"));
    }
  };
  const boundTo = (targetId: string): any[] => [...host.environments.values()].filter((environment) => targetOn(environment) === targetId);
  const stageMoving = (environment: any) => unfinished(moves.get(environment.stageId)?.get(environment.id));
  const placementAt = (targetId: string): any =>
    offeredTargets.find((one) => one.targetId === targetId) ?? { kind: "target", targetId, namespace: null, name: collections.targets.get(targetId).name, provider: null, ...(accounted ? { isolated: false } : {}) };
  /** A drain takes what is bound to its target and no stage's move is moving; `retry` takes what it left blocked too. */
  const advance = (target: any, retry = false): void => {
    const drain = drains.get(target.id);
    if (!drain) return;
    const destination = placementAt(target.drain.toTargetId);
    for (const environment of boundTo(target.id)) {
      const mine = drain.moves.get(environment.id);
      if (stageMoving(environment) || unfinished(mine) || (mine !== undefined && !retry)) continue;
      drain.moves.set(environment.id, send(environment, destination, drain.caller, "drain"));
    }
    const left = boundTo(target.id);
    if (left.length === 0) domains.handOver(target, collections.targets.get(target.drain.toTargetId));
    const moving = left.filter((environment) => stageMoving(environment) || unfinished(drain.moves.get(environment.id))).length;
    Object.assign(target.drain, { remaining: left.length, moving, blocked: left.length - moving });
  };
  /** A target as it is read, counting what it forwards. */
  const counted = (target: any): any => Object.assign(target, { forwarding: domains.forwards(target).length });
  /** Each read of a drain is a step of what is moving off its target. */
  const followed = (target: any): any => {
    const drain = drains.get(target.id);
    if (!drain) return target;
    for (const environment of boundTo(target.id)) {
      const deployment = stageMoving(environment) ?? unfinished(drain.moves.get(environment.id));
      if (deployment) host.step(deployment);
    }
    advance(target);
    return counted(target);
  };
  const moveOf = (id: string | null | undefined) => {
    if (id === undefined) return null;
    const deployment = id === null ? null : host.deployments.get(id)!;
    const status = !deployment || deployment.status === "healthy" ? "moved" : deployment.finishedAt === null ? "moving" : "blocked";
    return { status, deployment: short(id), error: deployment?.error ?? null };
  };
  const targetEnvironment = (environment: any, id: string | null | undefined) => ({ environment, project: host.projects.get(environment.projectId), app: host.apps.get(environment.appId), stage: host.stages.get(environment.stageId), move: moveOf(id) });
  // A moved environment runs at the destination once the deployment moving it is healthy.
  const step = host.step.bind(host);
  host.step = (deployment) => {
    const moving = (deployment.trigger === "move" || deployment.trigger === "drain") && deployment.finishedAt === null;
    if (moving && full.has(deployment.environmentId)) {
      const error = { code: "capacity_exceeded", message: "There is no room for this where the environment runs.", detail: "512 MiB asked, 128 MiB free", diagnostics: [] };
      return void Object.assign(deployment, { status: "failed", finishedAt: at(), error });
    }
    step(deployment);
    if ((deployment.trigger === "move" || deployment.trigger === "drain") && deployment.status === "healthy") host.environments.get(deployment.environmentId)!.placement = deployment.placement!;
  };
  const versionOf = host.versionOf.bind(host);
  host.versionOf = (choice, app) => {
    if (choice.type !== "archive" && choice.type !== "source") return versionOf(choice, app);
    if (!archives.has(`${app.projectId} ${choice.digest}`)) throw new Refusal("archive_missing", undefined, { extensions: { digest: choice.digest } });
    return choice.type === "source" ? { type: "source", digest: choice.digest!, archive: null } : { type: "archive", digest: choice.digest! };
  };
  const remove = (environment: any): any => Object.assign(environment, { deletedAt: at(), restorableUntil: new Date(Date.now() + 30 * 86_400_000).toISOString() });
  const restored = (environment: any): any => Object.assign(environment, { deletedAt: null, restorableUntil: null, suspended: true, suspendedReason: "restored" });
  const challenge = (domain: string) => ({ type: "TXT", name: `_telo.${domain}`, value: `telo-${domain}` });
  const sha = async (bytes: Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const unzipped = async (bytes: Uint8Array): Promise<Uint8Array | null> => new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer().catch(() => new ArrayBuffer(0)));
  /** The listing digest of an archive of plain ustar files, which is all these tests store. */
  const digestOf = async (bytes: Uint8Array): Promise<string | null> => {
    const tar = (await unzipped(bytes))!;
    const text = (from: number, length: number): string => new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, "");
    const lines: string[] = [];
    for (let offset = 0; offset < tar.length && tar[offset] !== 0; ) {
      const size = Number.parseInt(text(offset + 124, 12), 8);
      lines.push(`${(Number.parseInt(text(offset + 100, 8), 8) & 0o777).toString(8)} ${size} ${await sha(tar.subarray(offset + 512, offset + 512 + size))} ${text(offset, 100)}\n`);
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    if (lines.length === 0) return null;
    const path = (line: string): string => line.split(" ")[3]!;
    return `sha256:${await sha(new TextEncoder().encode(`telo-archive-1\n${lines.sort((a, b) => (path(a) < path(b) ? -1 : 1)).join("")}`))}`;
  };
  const enrolled = (): string => encodeToken({ kind: "enrollment", address: host.address, secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))) });
  const principal = { type: "token", id: "fixture", name: null };
  const addTarget = (name: string, id = host.newId("target")): object & { id: string } => {
    const unavailable = (code: string, message: string) => ({ status: "unavailable", code, message });
    const capabilities = { sessions: unavailable("sessions_unavailable", "no base domain"), desktopHost: unavailable("desktop_host_unavailable", "Only This computer runs desktop apps.") };
    const made: any = { id, name, driver: null, isolated: null, settings: {}, facts: {}, credentialsSetAt: null, grants: [], update: "automatic", agent: null, status: "unverified", checkedAt: null, checks: null, capabilities, platform: null, allowedProjectIds: null, allowedNamespaces: null, baseDomains: [], defaultBaseDomain: null, routingAddresses: null, storageOfferings: [], capacity: null, version: 1, createdAt: at(), updatedAt: at(), deletedAt: null, drain: null, forwarding: 0, sessions: { max: 0, running: 0 } };
    collections.targets.set(id, made);
    return made;
  };
  if (options.listedPlacements) for (const { name, targetId } of offeredTargets) addTarget(name, targetId);
  const collection = (name: keyof typeof collections, parameter: string, request: HandledRequest): any => host.named(collections[name], request.parameters[parameter]);

  const durable = new Map<string, Map<string, DeclaredVolume>>();
  const defaultAddress = (environment: any, address: any): string => {
    const label = `${host.apps.get(environment.appId)!.slug}-${host.stages.get(environment.stageId)!.slug}`;
    const name = address.primary ? label : `${label}--${address.need.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const base = domains.domainOf(environment.id) ?? "apps.example.test";
    return address.type === "Telo.PublicHostPattern" ? `https://*.${name}.${base}` : `https://${name}.${base}`;
  };
  const wantedOf = (environment: any, address: any): string => (address.domain === null ? defaultAddress(environment, address) : `https://${address.domain}`);
  const addressOf = (environment: any, address: any): object => {
    const rollout = address.rollout === null ? undefined : host.deployments.get(address.rollout);
    if (rollout?.status === "healthy") address.applied = wantedOf(environment, address);
    const value = environment.currentDeploymentId === null ? null : (address.applied ?? defaultAddress(environment, address));
    const failed = rollout?.status === "failed" ? { code: "routing_unavailable", message: "The address cannot be routed where this environment runs.", detail: null } : null;
    const domain = (name: string, use: string) => ({ domain: name, use, routing: "routed", tls: "ready", error: address.error });
    return {
      need: address.need, type: address.type, port: address.port, primary: address.primary, customDomains: address.customDomains, value,
      wanted: { value: wantedOf(environment, address), error: failed },
      domains: [...(address.domain === null ? [] : [domain(address.domain, "address")]), ...address.extraDomains.map((name: string) => domain(name, "extra"))],
      routing: address.error?.code === "routing_unavailable" ? "refused" : "routed", tls: address.error?.code === "public_url_unreachable" ? "failed" : "ready",
      error: address.error, dnsRecord: null, observedAt: value === null ? null : at(),
    };
  };
  /** A changed value is rolled out (trigger `addresses`) where something runs; extra domains change in place. */
  const assignAddress = (environment: any, address: any, domain: string | null, extraDomains: string[], caller: any): void => {
    const before = wantedOf(environment, address);
    Object.assign(address, { domain, extraDomains });
    const current = environment.currentDeploymentId === null ? undefined : host.deployments.get(environment.currentDeploymentId);
    if (wantedOf(environment, address) !== before && current && !environment.suspended) {
      address.rollout = host.deploy(environment, caller, { trigger: "addresses", version: current.version, runtime: current.runtime, sourceDeploymentId: current.id }).id;
    }
  };
  /** What an environment that runs something answers at. */
  const urlsOf = (environmentId: string): string[] => {
    const environment = host.environments.get(environmentId)!;
    if (environment.currentDeploymentId === null) return [];
    return [...(addresses.get(environmentId)?.values() ?? [])].map((address) => address.applied ?? defaultAddress(environment, address));
  };
  const domains = fullHostBaseDomains(host, collections.targets, urlsOf);
  const primaryOf = (environmentId: string): any => [...(addresses.get(environmentId)?.values() ?? [])].find((address) => address.primary);
  const newVolume = (environment: any, need: string, access: string, sizeGib: number, state: string): any => {
    const made = {
      id: host.newId("volume"), environmentId: environment.id, appId: environment.appId, need, access, sizeGib, capacityGib: null, offering: null,
      directory: `/var/lib/telo-agent/volumes/${environment.id}/${need}`, state, detachedAt: null, detachedFrom: null, deletesAt: null, environmentDeletedAt: null, createdAt: at(), updatedAt: at(),
    };
    volumes.set(made.id, made);
    return made;
  };
  const volumesBy = (keep: (volume: any) => boolean): any[] =>
    [...volumes.values()].filter(keep).sort((a, b) => (a.need === null) !== (b.need === null) ? (a.need === null ? 1 : -1) : String(a.need ?? a.detachedFrom).localeCompare(String(b.need ?? b.detachedFrom)));
  const changedValues = (environment: any, part: { volumes: string[] }): void => {
    const was = environment.configurationChanged ?? { variables: [], needs: [], resources: [], volumes: [] };
    if (environment.currentDeploymentId !== null) environment.configurationChanged = { ...was, volumes: [...new Set([...was.volumes, ...part.volumes])] };
  };
  worlds.set(host, {
    ...people.world,
    sessions(targetId, sessions, capability) {
      const target = collections.targets.get(targetId);
      if (!target) throw new TypeError(`no target ${targetId}`);
      placed.set(targetId, sessions);
      const running = sessions.filter((session) => session.status === "starting" || session.status === "running").length;
      target.sessions = { max: target.sessions.max, running };
      if (capability) target.capabilities = { ...target.capabilities, sessions: capability };
    },
    declare(environmentId, runs) {
      const environment = host.environments.get(environmentId);
      if (!environment) throw new TypeError(`no environment ${environmentId}`);
      const kept = addresses.get(environmentId) ?? new Map<string, any>();
      addresses.set(environmentId, new Map((runs.addresses ?? []).map((declared) => [declared.need, {
        domain: null, extraDomains: [], applied: null, rollout: null, ...kept.get(declared.need),
        need: declared.need, type: declared.type ?? "Telo.PublicUrl", port: declared.port ?? "http", primary: declared.primary ?? false, customDomains: declared.customDomains ?? false, error: declared.error ?? null,
      }])));
      const needs = new Map((runs.volumes ?? []).map((declared) => [declared.need, declared]));
      durable.set(environmentId, needs);
      for (const volume of volumes.values()) {
        if (volume.environmentId !== environmentId) continue;
        if (volume.need !== null && !needs.has(volume.need)) Object.assign(volume, { need: null, detachedFrom: volume.need, detachedAt: at(), deletesAt: new Date(Date.now() + 30 * 86_400_000).toISOString() });
        else if (volume.need === null && needs.has(volume.detachedFrom) && !volumesBy((one) => one.environmentId === environmentId && one.need === volume.detachedFrom).length) {
          Object.assign(volume, { need: volume.detachedFrom, detachedFrom: null, detachedAt: null, deletesAt: null });
        }
        if (volume.need !== null && volume.state === "pending") volume.state = "ready";
      }
      for (const [need, declared] of needs) {
        if (!volumesBy((one) => one.environmentId === environmentId && one.need === need).length) newVolume(environment, need, declared.access ?? "single-writer", declared.sizeGib ?? 1, "ready");
      }
    },
    routes(targetId, routingAddresses) {
      const target = collections.targets.get(targetId);
      if (!target) throw new TypeError(`no target ${targetId}`);
      target.routingAddresses = [...routingAddresses];
    },
    room(environmentId, room) {
      if (!host.environments.has(environmentId)) throw new TypeError(`no environment ${environmentId}`);
      if (room) full.delete(environmentId);
      else full.add(environmentId);
    },
    prove(domain) {
      proven.add(domain);
    },
    provision(environmentId, answer) {
      if (!host.environments.has(environmentId)) throw new TypeError(`no environment ${environmentId}`);
      provisioners.set(environmentId, answer);
    },
  });

  const handlers: FullHostHandlers = {
    createProject: ({ body, caller }) => {
      const slug = body.slug ?? slugOf(body.name);
      if (slug === "") throw new Refusal("validation_failed", "The name gives no slug; send one.", { status: 422, errors: [{ pointer: "/body/slug", code: "required", message: "The name gives no slug; send one." }] });
      free(host.projects.values(), slug);
      // Chosen before anything is made: a refusal leaves no project behind.
      const on = place(body.placement);
      const project = host.addProject(slug, body.name);
      host.addStage(project, body.stage?.slug ?? slugOf(body.stage?.name ?? "Production"), on, { name: body.stage?.name ?? "Production" });
      people.created(project.id, caller);
      const answer = created(host.projects, project);
      const again = () => {
        if (host.core.projectRole(caller, project.id) === null) throw new Refusal("not_found");
        return answer.again!();
      };
      return { ...answer, again };
    },
    getProject: ({ parameters }) => ({ status: 200, body: host.named(host.projects, parameters.project), version: host.projects.get(parameters.project!)!.version }),
    updateProject: (request) => {
      const project = host.named(host.projects, request.parameters.project);
      at_(request, project);
      return changed(project, request.body);
    },
    deleteProject: ({ parameters }) => {
      const project = host.named(host.projects, parameters.project);
      removedWith((environment) => environment.projectId === project.id);
      for (const stage of host.stagesOf(project.id)) host.stages.delete(stage.id);
      host.projects.delete(project.id);
      people.removedProject(project.id);
      return { status: 204 };
    },
    listProjectPlacements: (request) => page(request, offeredPlacements()),
    listPlacements: (request) => (host.named(host.projects, request.parameters.project), page(request, offeredPlacements())),
    createStage: ({ parameters, body }) => {
      const project = host.named(host.projects, parameters.project);
      free(host.stagesOf(project.id), body.slug ?? slugOf(body.name));
      return created(host.stages, host.addStage(project, body.slug ?? slugOf(body.name), place(body.placement), body));
    },
    getStage: ({ parameters }) => ({ status: 200, body: host.named(host.stages, parameters.stage), version: host.stages.get(parameters.stage!)!.version }),
    updateStage: (request) => {
      const stage = host.named(host.stages, request.parameters.stage);
      at_(request, stage);
      const project = host.projects.get(stage.projectId)!;
      if (request.body.protected && stage.isDefault) {
        changed(project, { defaultStageId: null });
        stage.isDefault = false;
      }
      for (const environment of host.environments.values()) if (environment.stageId === stage.id && request.body.protected !== undefined) environment.protected = request.body.protected;
      // Another namespace on the stage's own target is for environments created from then on.
      const destination = request.body.placement && placeFor(stage, request.body.placement);
      // From a subscription nothing moves: the target is for environments created from then on.
      if (destination && stage.placement.kind === "target" && destination.targetId !== (stage.placement as any).targetId) {
        const environments = environmentsIn(stage.id);
        const used = environments.some((environment) => host.deploymentsOf(environment.id).length > 0);
        if (used && features.includes("stages.move")) {
          const message = "An app was deployed in the stage, so its placement is changed by moving it.";
          throw new Refusal("stage_in_use", message, { errors: [{ pointer: "/body/placement", code: "stage_in_use", message }] });
        }
        if (!used) for (const environment of environments) environment.placement = destination;
      }
      return changed(stage, { ...request.body, ...(destination ? { placement: destination } : {}) });
    },
    deleteStage: ({ parameters }) => {
      const stage = host.named(host.stages, parameters.stage);
      removedWith((environment) => environment.stageId === stage.id);
      host.stages.delete(stage.id);
      people.removedStage(stage.id);
      changed(host.projects.get(stage.projectId), stage.isDefault ? { defaultStageId: null } : {});
      return { status: 204 };
    },
    moveStage: (request) => {
      const stage = host.named(host.stages, request.parameters.stage);
      at_(request, stage);
      if ([stage, ...environmentsIn(stage.id)].some((held) => targetOn(held) === undefined)) {
        throw new Refusal("feature_unsupported", "A stage with anything on a subscription is not moved.", { extensions: { feature: null } });
      }
      const destination = placeFor(stage, request.body.placement);
      const moving = environmentsIn(stage.id).filter((environment) => environment.placement.targetId !== destination.targetId);
      holding(moving.map(({ id }) => id));
      // What has not switched, moved by the stage or by a drain, is canceled unless it goes to the target named now.
      const arriving = new Map<string, string>();
      for (const environment of host.environments.values()) {
        if (environment.stageId !== stage.id) continue;
        const deployment = unfinished(moves.get(stage.id)?.get(environment.id)) ?? unfinished(drains.get(targetOn(environment)!)?.moves.get(environment.id));
        if (!deployment) continue;
        if (targetOn(deployment as { placement: unknown }) === destination.targetId) arriving.set(environment.id, deployment.id);
        else cancel(deployment);
      }
      moves.set(stage.id, new Map(moving.map((environment) => [environment.id, arriving.get(environment.id) ?? send(environment, destination, request.caller, "move")])));
      // What the stage's move now makes is the drain's no more: stopping the drain leaves it, and the drain takes it only once it ends blocked.
      for (const { id, placement } of moving) drains.get(placement.targetId!)?.moves.delete(id);
      return { ...changed(stage, { placement: destination }), status: 202 };
    },
    listStageEnvironments: (request) => {
      const stage = host.named(host.stages, request.parameters.stage);
      const last = moves.get(stage.id);
      const items = environmentsIn(stage.id).map((environment) => {
        const id = last?.get(environment.id);
        // Each read is a step of what is moving.
        const deployment = unfinished(id);
        if (deployment) host.step(deployment);
        return targetEnvironment(environment, id);
      });
      return page(request, items);
    },
    setStageOrder: (request) => {
      const { parameters, body } = request;
      const project = host.named(host.projects, parameters.project);
      at_(request, project);
      const stages = host.stagesOf(project.id);
      if (JSON.stringify(stages.map(({ id }) => id).sort()) !== JSON.stringify([...body.stageIds].sort())) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/stageIds", code: "invalid_value", message: "is not the project's stages" }] });
      changed(project, {});
      for (const stage of stages) stage.position = body.stageIds.indexOf(stage.id) + 1;
      return { status: 200, body: { items: host.stagesOf(parameters.project!) } };
    },
    setDefaultStage: (request) => {
      const { parameters, body } = request;
      const project = host.named(host.projects, parameters.project);
      at_(request, project);
      const stage = host.stagesOf(project.id).find(({ id }) => id === body.stageId);
      if (!stage || stage.protected) throw new Refusal("validation_failed", "The stage cannot be the default.", { status: 422, errors: [{ pointer: "/body/stageId", code: "invalid_value", message: "cannot be the default" }] });
      for (const one of host.stagesOf(project.id)) one.isDefault = one === stage;
      return changed(project, { defaultStageId: stage.id });
    },
    createApp: ({ parameters, body }) => {
      const project = host.named(host.projects, parameters.project);
      const slug = body.slug ?? slugOf(body.name);
      mismatch(project.id, body);
      free(host.appsOf(project.id), slug);
      return created(host.apps, host.addApp(project, slug, source(body.source), body.name));
    },
    getApp: ({ parameters }) => ({ status: 200, body: host.named(host.apps, parameters.app), version: host.apps.get(parameters.app!)!.version }),
    updateApp: (request) => {
      const app = host.named(host.apps, request.parameters.app);
      at_(request, app);
      return changed(app, { ...request.body, ...(request.body.source ? { source: source(request.body.source) } : {}) });
    },
    deleteApp: ({ parameters, query }) => {
      const app = host.named(host.apps, parameters.app);
      holding([...host.environments.values()].filter((environment) => environment.appId === app.id).map(({ id }) => id));
      for (const environment of host.environments.values()) if (environment.appId === app.id && environment.deletedAt === null) remove(environment);
      Object.assign(app, remove(app));
      if (query.get("purge") === "true") Object.assign(app, { restorableUntil: null });
      return { status: 202, body: app };
    },
    restoreApp: ({ parameters }) => {
      const app = host.apps.get(parameters.app!);
      if (!app || app.restorableUntil === null) throw new Refusal("not_found");
      for (const environment of host.environments.values()) if (environment.appId === app.id) restored(environment);
      Object.assign(app, { deletedAt: null, restorableUntil: null });
      return { status: 200, body: app };
    },
    listEnvironments: (request) => {
      const app = host.named(host.apps, request.parameters.app);
      return page(request, [...host.environments.values()].filter((one) => one.appId === app.id && (one.deletedAt !== null) === (request.query.get("deleted") === "true")));
    },
    createEnvironment: ({ parameters, body }) => {
      const app = host.named(host.apps, parameters.app);
      const stage = host.named(host.stages, body.stageId);
      if (stage.projectId !== app.projectId) throw new Refusal("not_found");
      if (host.environmentOf(app.id, stage.id)) throw new Refusal("environment_exists");
      return created(host.environments, host.addEnvironment(app, stage));
    },
    updateEnvironment: (request) => {
      at_(request, env(request));
      return changed(env(request), request.body);
    },
    deleteEnvironment: (request) => {
      holding([env(request).id]);
      return { status: 202, body: remove(env(request)) };
    },
    restoreEnvironment: ({ parameters }) => {
      const environment = host.environments.get(parameters.environment!);
      if (!environment || environment.restorableUntil === null) throw new Refusal("not_found");
      if (host.environmentOf(environment.appId, environment.stageId)) throw new Refusal("environment_exists");
      return { status: 200, body: restored(environment) };
    },
    getDeploymentState: (request) => {
      const project = host.named(host.projects, request.parameters.project);
      return page(request, host.appsOf(project.id).map((app) => ({ app, environments: host.stagesOf(project.id).flatMap((stage) => host.environmentOf(app.id, stage.id) ?? []).map((environment) => ({ environment, currentDeployment: short(environment.currentDeploymentId), latestDeployment: short(environment.latestDeploymentId) })) })));
    },
    getDefaultPlacement: () => {
      if (!defaultPlacement) throw new Refusal("not_found");
      return { status: 200, body: defaultPlacement };
    },
    setDefaultPlacement: ({ body, caller }) => ({ status: 200, body: (defaultPlacement = { placement: place(body.placement), limits: option.limits, storage: option.storage, usable: true, setAt: at(), setBy: caller.principal }) }),
    clearDefaultPlacement: () => {
      defaultPlacement = null;
      return { status: 204 };
    },
    promote: (request) => {
      const { body, caller } = request;
      const environment = env(request);
      const from = host.named(host.environments, body.sourceEnvironmentId);
      if (from.id === environment.id || from.appId !== environment.appId) throw new Refusal("promotion_source_invalid");
      if (from.currentDeploymentId !== body.sourceDeploymentId) throw new Refusal("source_deployment_changed", undefined, { extensions: { currentDeploymentId: from.currentDeploymentId } });
      const { version, runtime, provenance, id } = current(from);
      return deployed(host.deploy(environment, caller, { trigger: "promote", version, runtime, provenance, sourceDeploymentId: id }));
    },
    rollback: (request) => {
      const environment = env(request);
      const healthy = host.deploymentsOf(environment.id).filter(({ status, id }) => status === "healthy" && id !== environment.currentDeploymentId);
      const to = request.body.deploymentId === undefined ? healthy[0] : healthy.find(({ id }) => id === request.body.deploymentId);
      if (!to) throw new Refusal("rollback_candidate_missing");
      notErased(to);
      return deployed(host.deploy(environment, request.caller, { trigger: "rollback", version: to.version, runtime: to.runtime, sourceDeploymentId: to.id }));
    },
    redeploy: (request) => {
      const { version, runtime, id } = current(env(request));
      return deployed(host.deploy(env(request), request.caller, { trigger: "redeploy", version, runtime, sourceDeploymentId: id }));
    },
    restart: (request) => {
      const deployment = current(env(request));
      notErased(deployment);
      const { version, runtime, id } = deployment;
      return deployed(host.deploy(env(request), request.caller, { trigger: "restart", version, runtime, sourceDeploymentId: id }));
    },
    suspend: (request) => ({ status: 200, body: Object.assign(env(request), { suspended: true, suspendedReason: "requested" }) }),
    resume: (request) => ({ status: 200, body: Object.assign(env(request), { suspended: false, suspendedReason: null }) }),
    scale: (request) => {
      const environment = env(request);
      const { replicas, scaleToZero } = request.body;
      if (scaleToZero !== undefined) {
        const message = cap === "required" && !scaleToZero ? "this placement scales every environment to zero" : cap === "unavailable" && scaleToZero ? "this placement cannot scale an environment to zero" : null;
        if (message !== null) throw new Refusal("validation_failed", "The setting is refused.", { status: 422, errors: [{ pointer: "/body/scaleToZero", code: "validation_failed", message }] });
        stored.set(environment.id, scaleToZero);
        served(environment);
      }
      return { status: 200, body: Object.assign(environment, replicas === undefined ? {} : { replicas }) };
    },
    cancelDeployment: ({ parameters }) => {
      const deployment = host.named(host.deployments, parameters.deployment);
      if (deployment.finishedAt !== null) throw new Refusal("deployment_not_cancelable", undefined, { extensions: { deploymentStatus: deployment.status } });
      return { status: 200, body: Object.assign(deployment, { status: "canceled", finishedAt: at() }) };
    },
    streamDeploymentEvents: ({ parameters, headers }) => {
      const deployment = host.named(host.deployments, parameters.deployment);
      // Followed until it is over: 204 only answers a finished deployment.
      while (deployment.finishedAt === null) host.step(deployment);
      const all = ["queued", deployment.status].map((status, index) => ({ seq: index + 1, at: at(), status, message: `It is ${status}.`, code: null, detail: null }));
      const rest = all.filter(({ seq }) => seq > Number(headers.get("last-event-id") ?? 0));
      return rest.length === 0 ? { status: 204 } : { status: 200, raw: rest.map((event) => encodeEvent({ id: event.seq, data: event })).join(""), headers: { "content-type": MEDIA_TYPES.events } };
    },
    streamLogs: (request) => {
      env(request);
      if (request.query.get("until") !== null && request.query.get("follow") !== "false") throw new Refusal("validation_failed", "`until` is for a stream that does not follow.", { status: 400, errors: [{ pointer: "/query/until", code: "invalid_value", message: "only with follow=false" }] });
      return { status: 200, raw: encodeEvent({ id: "1", data: { type: "line", time: at(), instance: "a", deploymentId: null, run: 0, stream: "stdout", truncated: false, kind: "text", text: "hello" } }) + encodeEvent({ data: { type: "end", code: "complete", message: "That is all." } }), headers: { "content-type": MEDIA_TYPES.events } };
    },
    listVariables: (request) => {
      const { revision, saved } = valuesOf(env(request).id);
      const name = request.query.get("name");
      const items = [...saved].filter(([one]) => name === null || one === name).map(([one, { value, secret }]) => ({ name: one, secret, value: secret ? null : value, updatedAt: at(), updatedBy: principal }));
      return { ...page(request, items, { revision }), version: revision };
    },
    writeVariables: (request) => {
      const { body, ifMatch } = request;
      const environment = env(request);
      const values = valuesOf(environment.id);
      if (ifMatch !== null && ifMatch !== values.revision) throw new Refusal("version_mismatch", undefined, { extensions: { currentVersion: values.revision } });
      for (const name of [...Object.keys(body.set ?? {}), ...(body.unset ?? [])]) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Refusal("variable_name_invalid");
        if (name.startsWith("TELO_")) throw new Refusal("variable_reserved");
      }
      for (const [name, value] of Object.entries<any>(body.set ?? {})) values.saved.set(name, { secret: values.saved.get(name)?.secret ?? false, ...value });
      for (const name of body.unset ?? []) values.saved.delete(name);
      for (const name of body.eraseRecorded ?? []) for (const deployment of host.deploymentsOf(environment.id)) if (recorded.get(deployment.id)?.has(name)) recorded.get(deployment.id)!.set(name, null);
      values.revision += 1;
      environment.configurationChanged = environment.currentDeploymentId === null ? null : { variables: [...new Set([...(environment.configurationChanged?.variables ?? []), ...Object.keys(body.set ?? {}), ...(body.unset ?? [])])], needs: [], resources: [], volumes: [] };
      return { status: 200, body: { revision: values.revision, configurationChanged: environment.configurationChanged }, version: values.revision };
    },
    listNeeds: (request) => page(request, [...(needs.get(env(request).id)?.values() ?? [])]),
    getNeed: (request) => ({ status: 200, body: host.named(needs.get(env(request).id) ?? new Map(), request.parameters.need) }),
    setNeed: (request) => {
      const all = needs.get(env(request).id) ?? new Map();
      needs.set(env(request).id, all);
      const { values, offering } = request.body;
      if ((values === undefined) === (offering === undefined)) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body", code: "validation_failed", message: "names both values and an offering, or neither" }] });
      if (offering !== undefined) {
        const open = openTo(env(request).projectId).map(({ name }) => name);
        if (!open.includes(offering)) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/offering", code: "validation_failed", message: `No offering ${offering} is open to this project; open are ${open.join(", ") || "none"}.` }] });
      }
      all.set(request.parameters.need!, { need: request.parameters.need, fields: Object.keys(values ?? {}), offering: offering ?? null, updatedAt: at(), updatedBy: principal });
      return { status: 200, body: all.get(request.parameters.need!) };
    },
    unsetNeed: (request) => {
      needs.get(env(request).id)?.delete(request.parameters.need!);
      return { status: 204 };
    },
    listAddresses: (request) => {
      const environment = env(request);
      return page(request, [...(addresses.get(environment.id)?.values() ?? [])].map((address) => addressOf(environment, address)));
    },
    setAddress: (request) => {
      const environment = env(request);
      const address = addresses.get(environment.id)?.get(request.parameters.need!);
      if (!address) throw new Refusal("not_found");
      const { domain, extraDomains } = request.body;
      const errors: { pointer: string; code: string; message: string }[] = [];
      const judge = (name: string, pointer: string): void => {
        const held = [...collections.domains.values()].find((one) => one.domain === name);
        if (held && held.environmentId !== environment.id) throw new Refusal("address_in_use", `${name} is another environment's.`);
        if (!held) errors.push({ pointer, code: "domain_unknown", message: `${name} is no domain of the environment` });
        else if (!held.verified) errors.push({ pointer, code: "domain_unverified", message: `${name} is not verified` });
      };
      if (domain !== null) judge(domain, "/body/domain");
      extraDomains.forEach((name: string, index: number) => {
        if (!address.customDomains) errors.push({ pointer: `/body/extraDomains/${index}`, code: "custom_domains_undeclared", message: `${request.parameters.need} declares no customDomains` });
        else judge(name, `/body/extraDomains/${index}`);
      });
      if (errors.length > 0) throw new Refusal("domain_not_assignable", undefined, { errors });
      assignAddress(environment, address, domain, [...extraDomains], request.caller);
      return { status: 200, body: addressOf(environment, address) };
    },
    listDomains: (request) => {
      const { id } = env(request);
      return page(request, [...collections.domains.values()].filter(({ environmentId }) => environmentId === id));
    },
    createDomain: (request) => {
      const { domain } = request.body;
      if ([...collections.domains.values()].some((one) => one.domain === domain)) throw new Refusal("address_in_use");
      const assign = request.body.assign;
      const assignment = assign === undefined ? null : { need: assign.need ?? primaryOf(env(request).id)?.need ?? null, use: assign.use };
      const made = { id: host.newId("domain"), environmentId: env(request).id, domain, verified: false, verifiedAt: null, challenge: challenge(domain), assignment: assignment?.need ? assignment : null, lastCheck: null, recordMissingSince: null, detachedAt: null, expiresAt: at(), createdAt: at() };
      collections.domains.set(made.id, made);
      return created(collections.domains, made);
    },
    getDomain: (request) => (env(request), { status: 200, body: collection("domains", "domain", request) }),
    deleteDomain: (request) => (collections.domains.delete(collection("domains", "domain", request).id), { status: 204 }),
    verifyDomain: (request) => {
      const domain = collection("domains", "domain", request);
      if (domain.verified) return { status: 200, body: domain };
      if (!proven.has(domain.domain)) return { status: 200, body: Object.assign(domain, { lastCheck: { at: at(), code: "record_missing" } }) };
      Object.assign(domain, { verified: true, verifiedAt: at(), expiresAt: null, lastCheck: { at: at(), code: "verified" } });
      const address = domain.assignment && addresses.get(domain.environmentId)?.get(domain.assignment.need);
      if (address) {
        if (domain.assignment.use === "address") assignAddress(env(request), address, domain.domain, address.extraDomains, request.caller);
        else if (!address.extraDomains.includes(domain.domain)) address.extraDomains = [...address.extraDomains, domain.domain];
      }
      return { status: 200, body: domain };
    },
    connectDomain: (request) => (env(request), { status: 200, body: { records: [{ ...collection("domains", "domain", request).challenge, note: null }], connect: null } }),
    listVolumes: (request) => {
      const { id } = env(request);
      return page(request, volumesBy((volume) => volume.environmentId === id));
    },
    listProjectVolumes: (request) => {
      const project = host.named(host.projects, request.parameters.project);
      const app = request.query.get("app");
      return page(request, volumesBy((volume) => host.environments.get(volume.environmentId)?.projectId === project.id && (app === null || volume.appId === app)));
    },
    setVolume: (request) => {
      const environment = env(request);
      const need = request.parameters.need!;
      const { offering, sizeGib } = request.body;
      const invalid = (pointer: string, message: string): Refusal => new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer, code: "invalid_value", message }] });
      let volume = [...volumes.values()].find((one) => one.environmentId === environment.id && one.need === need);
      if (volume) {
        if (sizeGib !== undefined && sizeGib < volume.sizeGib) throw invalid("/body/sizeGib", `only grows; it is ${volume.sizeGib}`);
        if (offering !== undefined && offering !== (volume.offering?.id ?? null)) throw invalid("/body/offering", "never changes");
        Object.assign(volume, { sizeGib: sizeGib ?? volume.sizeGib, state: sizeGib !== undefined && sizeGib > volume.sizeGib ? "resizing" : volume.state, updatedAt: at() });
      } else {
        if (offering !== undefined) throw invalid("/body/offering", "is no storage offering of the placement");
        volume = newVolume(environment, need, "single-writer", sizeGib ?? 1, "pending");
      }
      changedValues(environment, { volumes: [need] });
      return { status: 200, body: volume };
    },
    deleteVolume: (request) => {
      const environment = env(request);
      const volume = volumes.get(request.parameters.volume!);
      if (!volume || volume.environmentId !== environment.id) throw new Refusal("not_found");
      if (volume.need !== null) throw new Refusal("volume_attached", `It is the volume of ${volume.need}.`);
      volumes.delete(volume.id);
      return { status: 202, body: Object.assign(volume, { state: "deleting", updatedAt: at() }) };
    },
    moveVolume: (request) => {
      const environment = env(request);
      const volume = volumes.get(request.parameters.volume!);
      if (!volume || volume.environmentId !== environment.id) throw new Refusal("not_found");
      if (volume.need !== null) throw new Refusal("volume_attached", `It is the volume of ${volume.need}.`);
      const need = request.body.need;
      const wanted = durable.get(environment.id)?.get(need);
      const taken = [...volumes.values()].some((one) => one.environmentId === environment.id && one.need === need);
      if (!wanted || taken || (wanted.access ?? "single-writer") !== volume.access) {
        throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/need", code: "invalid_value", message: !wanted ? "is no durable directory need of what runs" : taken ? "has a volume" : "has another access" }] });
      }
      Object.assign(volume, { need, detachedAt: null, detachedFrom: null, deletesAt: null, updatedAt: at() });
      changedValues(environment, { volumes: [need] });
      return { status: 200, body: volume };
    },
    headArchive: ({ parameters }) => ({ status: archives.has(`${parameters.project} ${parameters.digest}`) ? 200 : 404 }),
    putArchive: async ({ parameters, bytes }) => {
      const actual = await digestOf(bytes);
      if (actual !== parameters.digest) throw new Refusal("archive_digest_mismatch", undefined, { extensions: { actualDigest: actual } });
      const key = `${host.named(host.projects, parameters.project).id} ${parameters.digest}`;
      const status = archives.has(key) ? 200 : 201;
      archives.set(key, bytes);
      return { status };
    },
    getArchive: ({ parameters, headers }): Answer => {
      const bytes = host.named(archives as Map<string, any>, `${host.named(host.projects, parameters.project).id} ${parameters.digest}`) as Uint8Array;
      const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "");
      if (!range) return { status: 200, raw: bytes as BodyInit, headers: { "content-type": MEDIA_TYPES.archive } };
      const [from, to] = [Number(range[1]), Number(range[2])];
      return { status: 206, raw: bytes.slice(from, to + 1) as BodyInit, headers: { "content-type": MEDIA_TYPES.archive, "content-range": `bytes ${from}-${to}/${bytes.length}` } };
    },
    listTeloVersions: (request) => page(request, [{ version: host.telo, kernels: ["node"], stored: true }], { minimum: host.telo }),
    listTargets: (request) => {
      for (const target of collections.targets.values()) {
        advance(target);
        counted(target);
      }
      return page(request, [...collections.targets.values()], { drivers: request.query.get("cursor") === null ? [] : null });
    },
    createTarget: ({ body }) => {
      const target: any = addTarget(body.name);
      domains.held(target, body.baseDomains ?? []);
      return created(collections.targets, target);
    },
    getTarget: (request) => ({ status: 200, body: followed(collection("targets", "target", request)), version: collection("targets", "target", request).version }),
    updateTarget: (request) => {
      const target = collection("targets", "target", request);
      at_(request, target);
      const { sessions, baseDomains, ...rest } = request.body;
      if (baseDomains !== undefined) domains.held(target, baseDomains);
      // Lowering the most stops none of those running.
      if (sessions !== undefined) target.sessions = { max: sessions.max, running: target.sessions.running };
      return changed(target, rest);
    },
    deleteTarget: (request) => {
      const gone = collection("targets", "target", request);
      const holds = [...host.environments.values()].filter((environment) => {
        const going = stageMoving(environment) ?? unfinished(drains.get(targetOn(environment)!)?.moves.get(environment.id));
        return targetOn(environment) === gone.id || (going !== undefined && targetOn(going as { placement: unknown }) === gone.id);
      });
      if (holds.length > 0 || [...host.stages.values()].some((stage) => targetOn(stage) === gone.id)) throw new Refusal("environment_exists", undefined, { extensions: { environmentIds: holds.map(({ id }) => id) } });
      domains.remove(gone);
      collections.targets.delete(gone.id);
      drains.delete(gone.id);
      placed.delete(gone.id);
      // No agent enrolls here, so there is no machine to clean: gone at once.
      return { status: 202, body: { ...gone, deletedAt: at() } };
    },
    testTarget: (request) => {
      const target = collection("targets", "target", request);
      const requestedAt = at();
      // Over at once: one check of what an agent would be asked, passing where one has enrolled.
      Object.assign(target, { checkedAt: requestedAt, status: target.agent ? "ready" : "failing", checks: [{ code: "agent_connected", status: target.agent ? "pass" : "fail", message: target.agent ? "Its agent is connected." : "No agent has enrolled." }] });
      return { status: 202, body: { requestedAt } };
    },
    createEnrollment: (request) => {
      collection("targets", "target", request);
      const token = enrolled();
      return { status: 201, body: { token, expiresAt: at(), commands: [{ driver: "docker", command: "curl -fsSL https://telo.example.com/agent/docker.sh -o docker.sh && sudo sh docker.sh" }] } };
    },
    revokeAgent: (request) => (collection("targets", "target", request), { status: 204 }),
    drainTarget: (request) => {
      const target = collection("targets", "target", request);
      const held = [...offerings.values()].filter((one) => one.targetId === target.id);
      if (held.length > 0) throw new Refusal("need_offering_exists", `The target holds the environment of the need offering ${held[0].name}.`, { extensions: { needOfferingIds: held.map(({ id }) => id) } });
      const toTargetId = request.body.toTargetId ?? target.drain?.toTargetId;
      const destination = toTargetId === undefined ? undefined : collections.targets.get(toTargetId);
      if (!destination || destination.id === target.id || destination.drain) throw new Refusal("placement_required");
      if (!domains.takes(target, destination)) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/toTargetId", code: "invalid_value", message: "would hold more than 16 base domains" }] });
      if (target.drain && target.drain.toTargetId !== destination.id) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/toTargetId", code: "invalid_value", message: "is not the destination of the drain going on" }] });
      if (!target.drain) {
        target.drain = { toTargetId: destination.id, startedAt: at(), startedBy: request.caller.principal, remaining: 0, moving: 0, blocked: 0 };
        drains.set(target.id, { caller: request.caller, moves: new Map() });
        // The stages and the default placement name the destination before anything has moved.
        const named = placementAt(destination.id);
        for (const stage of host.stages.values()) {
          if (targetOn(stage) !== target.id) continue;
          changed(stage, { placement: named });
          redirect(stage.id, named, request.caller);
        }
        if (defaultPlacement?.placement.targetId === target.id) defaultPlacement = { ...defaultPlacement, placement: named };
      }
      advance(target, true);
      return { status: 200, body: counted(target) };
    },
    undrainTarget: (request) => {
      const target = collection("targets", "target", request);
      for (const id of drains.get(target.id)?.moves.values() ?? []) {
        const deployment = unfinished(id);
        if (deployment) cancel(deployment);
      }
      drains.delete(target.id);
      target.drain = null;
      return { status: 200, body: target };
    },
    listTargetEnvironments: (request) => {
      const target = followed(collection("targets", "target", request));
      const drain = drains.get(target.id);
      const ids = new Set([...boundTo(target.id).map(({ id }) => id), ...(drain?.moves.keys() ?? [])]);
      const items = [...ids].sort().flatMap((id) => host.environments.get(id) ?? []).map((environment) => targetEnvironment(environment, stageMoving(environment)?.id ?? drain?.moves.get(environment.id)));
      return page(request, items);
    },
    listForwards: (request) => page(request, domains.forwards(collection("targets", "target", request))),
    listTargetSessions: (request) => page(request, [...(placed.get(collection("targets", "target", request).id) ?? [])]),
    listBaseDomains: (request) => page(request, [...collections.baseDomains.values()]),
    createBaseDomain: ({ body: { domain } }) => {
      if ([...collections.baseDomains.values()].some((one) => one.domain === domain)) throw new Refusal("base_domain_in_use");
      const made = { id: host.newId("baseDomain"), domain, verified: false, verifiedAt: null, challenge: challenge(domain), lastCheck: null, targetIds: [], createdAt: at() };
      collections.baseDomains.set(made.id, made);
      return created(collections.baseDomains, made);
    },
    getBaseDomain: (request) => ({ status: 200, body: collection("baseDomains", "baseDomain", request) }),
    deleteBaseDomain: (request) => (collections.baseDomains.delete(collection("baseDomains", "baseDomain", request).id), { status: 204 }),
    verifyBaseDomain: (request) => ({ status: 200, body: collection("baseDomains", "baseDomain", request) }),
    listTokens: (request) => page(request, [...collections.tokens.values()].map(({ token: hidden, ...record }) => record)),
    createToken: ({ body, caller }) => {
      checkLimit(host, body);
      const record = { id: host.newId("token"), name: body.name, role: body.role, projects: body.projects ?? null, stages: body.stages ?? null, createdBy: caller.principal, createdAt: at(), lastUsedAt: null, expiresAt: body.expiresAt ?? null };
      const token = host.mint({ principal: { type: "token", id: record.id, name: record.name }, role: record.role, projects: record.projects, stages: record.stages, expiresAt: record.expiresAt });
      collections.tokens.set(record.id, { ...record, token });
      return { status: 201, body: { token, record } };
    },
    revokeToken: (request) => {
      const gone = collection("tokens", "token", request);
      host.callers.delete(gone.token);
      collections.tokens.delete(gone.id);
      return { status: 204 };
    },
    listTrusts: (request) => page(request, [...collections.trusts.values()]),
    createTrust: ({ body, caller }) => {
      checkLimit(host, body);
      const made = { id: host.newId("trust"), name: body.name, type: body.type, issuer: body.issuer ?? "https://token.actions.githubusercontent.com", claims: body.claims ?? { repository: [body.repository], ...(body.ref ? { ref: [body.ref] } : {}), ...(body.environment ? { environment: [body.environment] } : {}) }, role: body.role, projects: body.projects ?? null, stages: body.stages ?? null, createdBy: caller.principal, createdAt: at(), lastUsedAt: null };
      collections.trusts.set(made.id, made);
      return created(collections.trusts, made);
    },
    deleteTrust: (request) => (collections.trusts.delete(collection("trusts", "trust", request).id), { status: 204 }),
    listAudit: (request) => page(request, [...people.audit, ...audit]),
    listNeedOfferings: (request) => page(request, [...offerings.values()]),
    createNeedOffering: ({ body }) => {
      const environment = host.environments.get(body.environmentId);
      const answer = provisioners.get(body.environmentId);
      if (!environment || environment.deletedAt !== null || !answer) throw new Refusal("validation_failed", undefined, { status: 422, errors: [{ pointer: "/body/environmentId", code: "validation_failed", message: "is no environment of a version that declares one telo.run/provisioner+http port" }] });
      holding([environment.id]);
      if ([...offerings.values()].some((one) => one.name === body.name)) throw new Refusal("slug_taken");
      const made = { id: host.newId("needOffering"), name: body.name, environmentId: environment.id, targetId: environment.placement.kind === "target" ? environment.placement.targetId : null, allowedProjectIds: body.allowedProjectIds ?? null, ...answer, features: [...(answer.features ?? [])], external: answer.external ?? false, available: true, message: null };
      offerings.set(made.id, made);
      offered();
      return created(offerings, made);
    },
    getNeedOffering: (request) => ({ status: 200, body: host.named(offerings, request.parameters.offering) }),
    updateNeedOffering: (request) => {
      const offering = host.named(offerings, request.parameters.offering);
      offering.allowedProjectIds = request.body.allowedProjectIds;
      offered();
      return { status: 200, body: offering };
    },
    deleteNeedOffering: (request) => {
      offerings.delete(host.named(offerings, request.parameters.offering).id);
      offered();
      return { status: 204 };
    },
    // No provisioner here makes a claim, so there is none to list or delete.
    listNeedClaims: (request) => (env(request), page(request, [])),
    deleteNeedClaim: (request) => {
      env(request);
      throw new Refusal("not_found");
    },
    listProjectNeedClaims: (request) => (host.named(host.projects, request.parameters.project), page(request, [])),
  };
  /** What an account-less `getAccess` says of the credential, `canCreateProjects` left out. */
  const untoldAccess = (told: Handler): Handler => async (request) => {
    const answer = await told(request);
    const { canCreateProjects: _, ...body } = answer.body as Record<string, unknown>;
    return { ...answer, body };
  };
  audit.push({ id: "aud_0000000000000000000000", at: at(), actor: principal, action: "project.created", target: null, projectId: null, clientAddress: null, userAgent: null, metadata: {} });
  return {
    features,
    ...(accounted ? people.description : {}),
    scopeOf: (request) => {
      const { invitation } = request.parameters;
      if (invitation === undefined) return host.scopeOf(request);
      const projectId = people.projectOfInvitation(invitation);
      return projectId === null ? null : { projectId, stageId: null, protected: false };
    },
    versionTypes: features.includes("archives") ? ["archive", "source", "oci"] : ["oci"],
    authorization: options.authorization ?? (accounted ? accountAuthorization(host.address) : [{ type: "token" }, { type: "id-token", url: `${host.address}/deploy/id-token` }]),
    handlers: { ...handlers, ...(accounted ? people.handlers : {}), ...((options.tellsProjectCreation ?? true) ? {} : { getAccess: untoldAccess(people.handlers.getAccess!) }), ...(replace?.(handlers) ?? {}) },
    outside: async (request, url) => (url.href === `${host.address}/deploy/id-token` ? new Response(JSON.stringify({ ...problem("unauthorized"), sent: request.method }), { status: 401, headers: { "content-type": MEDIA_TYPES.problem, "www-authenticate": "Bearer" } }) : null),
  };
}
