import type { App, Deployment, Environment, Lookup, Placement, Principal, Project, Stage, Version } from "../generated/shapes.js";
import { idFrom, ID_PREFIXES } from "../ids.js";
import { encodeToken } from "../tokens.js";
import { encodeBase64url } from "../base64url.js";
import { withoutCredentials } from "../provenance.js";
import { normalizeAddress } from "../address.js";
import { HostCore, pageOf, type Caller, type Handler, type HandledRequest, type HostDescription } from "./host.js";
import { Refusal } from "./refusal.js";
import type { RequestId } from "../requests.js";

type Mutable<Shape> = { -readonly [Key in keyof Shape]: Shape[Key] };

export interface FixtureHostOptions {
  readonly address: string;
  /** The project, stages and apps it starts with; `shop` in `production` without. */
  readonly project?: string;
  readonly stages?: readonly string[];
  /** Each app's slug and the published application it deploys. */
  readonly apps?: Readonly<Record<string, string>>;
  /** The telo its deployments run on when none is named. */
  readonly telo?: string;
  readonly now?: () => Date;
}

const LIMITS = { instances: { min: 1, max: 20 }, cpuMillicores: { min: 50, max: 8000 }, memoryMiB: { min: 128, max: 16384 }, scaleToZero: "unavailable" };
const STORAGE = { offerings: [], sizeGib: null, totalGib: null };
const SUMMARY = ["name", "slug"] as const;

/**
 * A deploy host of exactly the ten required requests, with `oci` versions, in memory. It runs
 * nothing: each read of a deployment moves it one step, and one that is over is healthy.
 */
export class TenRequestHost {
  readonly core: HostCore;
  readonly address: string;
  /** An admin's deploy token. */
  readonly token: string;
  readonly projects = new Map<string, Mutable<Project>>();
  readonly stages = new Map<string, Mutable<Stage>>();
  readonly apps = new Map<string, Mutable<App>>();
  readonly environments = new Map<string, Mutable<Environment>>();
  readonly deployments = new Map<string, Mutable<Deployment>>();
  readonly callers = new Map<string, Caller>();
  readonly telo: string;
  protected readonly now: () => Date;
  protected readonly system: Principal = { type: "system", id: "host", name: null };

  constructor(options: FixtureHostOptions, extension: (host: TenRequestHost) => Partial<HostDescription> = () => ({})) {
    this.address = normalizeAddress(options.address);
    this.now = options.now ?? (() => new Date());
    this.telo = options.telo ?? "0.150.0";
    this.token = this.mint({ principal: { type: "token", id: this.newId("token"), name: "fixture" }, role: "admin", projects: null, stages: null, expiresAt: null });
    const project = this.addProject(options.project ?? "acme");
    for (const stage of options.stages ?? ["production"]) this.addStage(project, stage, { kind: "target", targetId: this.newId("target"), namespace: null, name: "fixture", provider: null });
    for (const [slug, ref] of Object.entries(options.apps ?? { shop: "registry.example.com/acme/shop" })) this.addApp(project, slug, { type: "oci", ref });
    const extended = extension(this);
    this.core = new HostCore({
      address: this.address,
      name: "Fixture host",
      version: "1",
      features: [],
      versionTypes: ["oci"],
      authenticate: (token) => this.callers.get(token) ?? null,
      scopeOf: (request) => this.scopeOf(request),
      stageIdsOf: (projectId) => this.stagesOf(projectId).map(({ id }) => id),
      ...extended,
      handlers: { ...this.handlers(), ...extended.handlers },
    });
  }

  handle(request: Request): Promise<Response> {
    return this.core.handle(request);
  }

  newId(kind: keyof typeof ID_PREFIXES): string {
    return idFrom(kind, crypto.getRandomValues(new Uint8Array(16)));
  }

  at(): string {
    return this.now().toISOString();
  }

  mint(caller: Caller): string {
    const token = encodeToken({ kind: "deploy", address: this.address, secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))) });
    this.callers.set(token, caller);
    return token;
  }

  addProject(slug: string, name = slug): Mutable<Project> {
    const project: Mutable<Project> = { id: this.newId("project"), name, slug, defaultStageId: null, role: "admin", ...this.born() };
    this.projects.set(project.id, project);
    return project;
  }

  addStage(project: Mutable<Project>, slug: string, placement: Placement, options: { name?: string; protected?: boolean } = {}): Mutable<Stage> {
    const siblings = this.stagesOf(project.id);
    const isDefault = siblings.length === 0 && !options.protected;
    const stage: Mutable<Stage> = { id: this.newId("stage"), projectId: project.id, name: options.name ?? slug, slug, position: siblings.length + 1, isDefault, protected: options.protected ?? false, placement, ...this.born() };
    this.stages.set(stage.id, stage);
    if (isDefault) project.defaultStageId = stage.id;
    if (siblings.length > 0) project.version += 1;
    for (const app of this.appsOf(project.id)) this.addEnvironment(app, stage);
    return stage;
  }

  addApp(project: Project, slug: string, source: App["source"], name = slug): Mutable<App> {
    const app: Mutable<App> = { id: this.newId("app"), projectId: project.id, name, slug, source, deletedAt: null, restorableUntil: null, ...this.born() };
    this.apps.set(app.id, app);
    for (const stage of this.stagesOf(project.id)) this.addEnvironment(app, stage);
    return app;
  }

  addEnvironment(app: App, stage: Stage): Mutable<Environment> {
    const environment: Mutable<Environment> = {
      id: this.newId("environment"), projectId: app.projectId, appId: app.id, stageId: stage.id, protected: stage.protected, placement: stage.placement, limits: LIMITS, storage: STORAGE, needOfferings: [],
      label: null, url: null, replicas: 1, readyReplicas: null, cpuMillicores: 1000, memoryMiB: 512, timeouts: null, suspended: false, suspendedReason: null, health: "unknown", healthCheckedAt: null,
      scaleToZero: false, scaledToZero: false, scaleStatus: "applied", scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null, currentDeploymentId: null, latestDeploymentId: null, configurationChanged: null, deletedAt: null, restorableUntil: null, ...this.born(),
    };
    this.environments.set(environment.id, environment);
    return environment;
  }

  stagesOf(projectId: string): Mutable<Stage>[] {
    return [...this.stages.values()].filter((stage) => stage.projectId === projectId).sort((a, b) => a.position - b.position);
  }

  appsOf(projectId: string, deleted = false): Mutable<App>[] {
    return [...this.apps.values()].filter((app) => app.projectId === projectId && (app.deletedAt !== null) === deleted);
  }

  environmentOf(appId: string, stageId: string): Mutable<Environment> | null {
    return [...this.environments.values()].find((environment) => environment.appId === appId && environment.stageId === stageId && environment.deletedAt === null) ?? null;
  }

  /** The live one of an id, or the refusal every request gives for one that is not there. */
  named<Item extends object>(items: Map<string, Item>, id: string | undefined): Item {
    const found = id === undefined ? undefined : items.get(id);
    if (!found || ("deletedAt" in found && found.deletedAt !== null)) throw new Refusal("not_found");
    return found;
  }

  deploy(environment: Mutable<Environment>, caller: Caller, part: Pick<Deployment, "trigger" | "version" | "runtime"> & Partial<Deployment>): Mutable<Deployment> {
    if (environment.suspended) throw new Refusal("environment_suspended");
    for (const queued of this.deploymentsOf(environment.id)) if (queued.status === "queued") Object.assign(queued, { status: "superseded", finishedAt: this.at() });
    const deployment: Mutable<Deployment> = {
      id: this.newId("deployment"), environmentId: environment.id, placement: environment.placement, status: "queued", provenance: null, origin: null, sourceDeploymentId: null, spec: null, error: null,
      createdBy: caller.principal, createdAt: this.at(), startedAt: null, finishedAt: null, ...part,
    };
    this.deployments.set(deployment.id, deployment);
    environment.latestDeploymentId = deployment.id;
    return deployment;
  }

  deploymentsOf(environmentId: string): Mutable<Deployment>[] {
    return [...this.deployments.values()].filter((deployment) => deployment.environmentId === environmentId).reverse();
  }

  /** One step of a deployment, as if it were being worked on. */
  step(deployment: Mutable<Deployment>): void {
    if (deployment.finishedAt !== null) return;
    if (deployment.status === "queued") return void Object.assign(deployment, { status: "resolving", startedAt: this.at() });
    Object.assign(deployment, { status: "healthy", finishedAt: this.at() });
    const environment = this.environments.get(deployment.environmentId);
    if (environment) Object.assign(environment, { currentDeploymentId: deployment.id, health: "healthy", healthCheckedAt: this.at(), readyReplicas: environment.replicas });
  }

  private born(): { version: number; createdAt: string; updatedAt: string } {
    const at = this.at();
    return { version: 1, createdAt: at, updatedAt: at };
  }

  scopeOf({ definition, parameters, body }: HandledRequest): { projectId: string | null; stageId: string | null; protected: boolean } | null {
    const of = (projectId: string | null, stage?: Stage) => ({ projectId, stageId: stage?.id ?? null, protected: stage?.protected ?? false });
    const environmentId = parameters.environment ?? (parameters.deployment === undefined ? undefined : this.deployments.get(parameters.deployment)?.environmentId);
    if (environmentId !== undefined) {
      const environment = this.environments.get(environmentId);
      return environment ? of(environment.projectId, this.stages.get(environment.stageId)) : null;
    }
    // A request on a stage itself is of the project as a whole.
    if (parameters.stage !== undefined) {
      const stage = this.stages.get(parameters.stage);
      return stage ? of(stage.projectId) : null;
    }
    if (parameters.app !== undefined) {
      const app = this.apps.get(parameters.app);
      if (!app) return null;
      // A stage of another project is none of this one's: it gives the request no stage's role.
      const stage = definition.id === "createEnvironment" ? this.stages.get(body.stageId) : undefined;
      return of(app.projectId, stage?.projectId === app.projectId ? stage : undefined);
    }
    return parameters.project === undefined ? null : of(parameters.project);
  }

  private handlers(): Partial<Record<RequestId, Handler>> {
    const find = <Item extends { id: string; slug: string; deletedAt?: string | null }>(items: Iterable<Item>, name: string | null): Item | null =>
      name === null ? null : ([...items].find((item) => (item.id === name || item.slug === name) && (item.deletedAt ?? null) === null) ?? null);
    const visible = (caller: Caller): Mutable<Project>[] => [...this.projects.values()].filter(({ id }) => this.core.projectRole(caller, id) !== null);
    return {
      getAccess: ({ caller: { expiresAt, principal, projects, role, stages } }) => ({ status: 200, body: { principal, role, projects, stages, expiresAt } }),
      listProjects: ({ caller, query }) => ({ status: 200, body: pageOf(visible(caller), query) }),
      lookup: ({ caller, query }) => {
        if (query.get("project") === null) throw new Refusal("validation_failed", "Name a project.", { status: 400, errors: [{ pointer: "/query/project", code: "required", message: "is missing" }] });
        const project = find(visible(caller), query.get("project"));
        const stages = project ? this.stagesOf(project.id) : [];
        if (project && query.get("stage") === null && project.defaultStageId === null && stages.length > 0) {
          throw new Refusal("stage_required", undefined, { extensions: { stages: stages.map(({ id, ...stage }) => ({ id, ...Object.fromEntries(SUMMARY.map((name) => [name, stage[name]])) })) } });
        }
        const stage = find(stages, query.get("stage") ?? project?.defaultStageId ?? null);
        const app = project ? find(this.appsOf(project.id), query.get("app")) : null;
        const answer: Lookup = { project, stage, app, environment: app && stage ? this.environmentOf(app.id, stage.id) : null };
        return { status: 200, body: answer };
      },
      listStages: ({ parameters }) => ({ status: 200, body: { items: this.stagesOf(this.named(this.projects, parameters.project).id) } }),
      listApps: ({ parameters, query }) => ({ status: 200, body: pageOf(this.appsOf(this.named(this.projects, parameters.project).id, query.get("deleted") === "true"), query) }),
      getEnvironment: ({ parameters }) => {
        const environment = this.named(this.environments, parameters.environment);
        return { status: 200, body: environment, version: environment.version };
      },
      listDeployments: ({ parameters, query }) => ({ status: 200, body: pageOf(this.deploymentsOf(this.named(this.environments, parameters.environment).id).map((deployment) => ({ ...deployment, spec: null })), query) }),
      getDeployment: ({ parameters }) => {
        const deployment = this.named(this.deployments, parameters.deployment);
        const body = { ...deployment };
        this.step(deployment);
        return { status: 200, body };
      },
      createDeployment: ({ parameters, body, caller }) => {
        const environment = this.named(this.environments, parameters.environment);
        const app = this.apps.get(environment.appId)!;
        const { version: choice, runtime, provenance, origin } = body;
        const deployment = this.deploy(environment, caller, {
          trigger: "deploy",
          version: this.versionOf(choice, app),
          runtime: this.runtimeOf(runtime?.telo ?? this.deploymentsOf(environment.id)[0]?.runtime?.telo ?? this.telo),
          provenance: provenance ? { repository: provenance.repository === undefined ? null : withoutCredentials(provenance.repository), commit: provenance.commit ?? null, path: provenance.path ?? null, dirty: provenance.dirty ?? false, gitIgnoredFiles: provenance.gitIgnoredFiles ?? null } : null,
          origin: origin ? { address: origin.address, deploymentId: origin.deploymentId, stage: origin.stage ?? null } : null,
        });
        // A repeat answers the deployment as it is, and `not_found` once what it was made in is gone.
        const again = (): object => (this.named(this.environments, deployment.environmentId), { ...this.named(this.deployments, deployment.id) });
        return { status: 202, body: { ...deployment }, again };
      },
    };
  }

  runtimeOf(telo: string): NonNullable<Deployment["runtime"]> {
    return { telo, kernel: "node", artifacts: [{ type: "image", reference: `docker.io/telorun/node:${telo}-slim`, digest: `sha256:${"0".repeat(64)}` }] };
  }

  /** The version a request names, or its refusal. An archive is for a host that holds some. */
  versionOf(choice: { type: string; digest?: string; version?: string; ref?: string; integrity?: string }, app: App): Version {
    if (choice.type !== "oci") throw new Refusal("version_type_unsupported", undefined, { extensions: { versionTypes: ["oci"] } });
    const ref = choice.ref ?? (app.source.type === "oci" ? app.source.ref : undefined);
    if (ref === undefined) throw new Refusal("version_unavailable", "The app has no repository; name one.");
    return { type: "oci", ref, version: choice.version!, digest: choice.version!.startsWith("sha256:") ? choice.version! : null, integrity: choice.integrity ?? null };
  }
}
