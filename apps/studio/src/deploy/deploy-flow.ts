import type {
  App,
  AppSourceChoice,
  CreateApp,
  Deployment,
  Environment,
  PlacementChoice,
  Project,
  ProvenanceChoice,
  Stage,
  VersionChoice,
} from "@telorun/deploy-protocol";

import { DeployClient, DeployRefusal } from "./deploy-client";
import { slugOf } from "./deploy-block";

/** Where a deploy goes: a stage of a project. A null stage is the project's default. */
export interface DeployDestination {
  stage: string | null;
  /** Null where nothing names it yet. */
  project: string | null;
}

export interface DeployApplication {
  /** The Application's `metadata.name`. */
  name: string;
  /** Its workspace-relative directory, `.` at the root; null for an app no workspace records. */
  path: string | null;
}

/** What one deploy finds missing at the host and creates, in this order, behind one confirmation. */
export interface Creation {
  project?: { name: string; slug: string; stage: string | null };
  stage?: string;
  app?: CreateApp;
  environment?: true;
}

export interface DeployPlan {
  project: Project | null;
  stage: Stage | null;
  app: App | null;
  environment: Environment | null;
  creation: Creation;
}

/** The control plane holds several projects and the marker names none: a person picks. */
export class ProjectChoiceRequired extends Error {
  constructor(readonly projects: readonly Project[]) {
    super("The server holds more than one project and telo-workspace.yaml names none.");
    this.name = "ProjectChoiceRequired";
  }
}

export interface PlanInput {
  destination: DeployDestination;
  application: DeployApplication;
  /** What a project made by this deploy is called. */
  projectName: string;
  /** The recorded source paths of the project's apps that this workspace does not hold. */
  missingPaths: (apps: readonly App[]) => Promise<string[]>;
  signal?: AbortSignal;
}

async function pages<T>(next: (cursor: string | undefined) => Promise<{ items: readonly T[]; nextCursor: string | null }>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await next(cursor);
    all.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return all;
}

export function listProjects(client: DeployClient, signal?: AbortSignal): Promise<Project[]> {
  return pages(async (cursor) => (await client.call("listProjects", { query: { limit: 100, cursor }, signal })).body);
}

export function listApps(client: DeployClient, project: string, signal?: AbortSignal): Promise<App[]> {
  return pages(async (cursor) => (await client.call("listApps", { path: { project }, query: { limit: 100, cursor }, signal })).body);
}

export async function listStages(client: DeployClient, project: string, signal?: AbortSignal): Promise<Stage[]> {
  return [...(await client.call("listStages", { path: { project }, signal })).body.items];
}

/** The project's app this deploy is of: the source path the host recorded, else its name. */
export function findApp(apps: readonly App[], application: DeployApplication): App | undefined {
  const byPath = application.path === null ? undefined : apps.find((app) => app.source.type === "workspace" && app.source.path === application.path);
  if (byPath) return byPath;
  const byName = apps.filter((app) => app.source.type === "workspace" && app.source.name === application.name);
  return byName.length === 1 ? byName[0] : undefined;
}

export function appSourceOf(application: DeployApplication): AppSourceChoice {
  return { type: "workspace", name: application.name, ...(application.path !== null ? { path: application.path } : {}) };
}

/** Reads what exists and what a deploy would create; sends nothing that changes. */
export async function planDeploy(client: DeployClient, input: PlanInput): Promise<DeployPlan> {
  const { destination, application, signal } = input;
  let project: Project | null = null;
  if (destination.project !== null) {
    project = (await client.call("getProject", { path: { project: destination.project }, signal })).body;
  } else {
    const projects = await listProjects(client, signal);
    if (projects.length === 1) project = projects[0]!;
    else if (projects.length > 1) throw new ProjectChoiceRequired(projects);
  }
  const named = application.name;
  const displayName = named.slice(0, 100);
  const request = (missingPaths?: string[]): CreateApp => ({
    name: displayName,
    slug: slugOf(named),
    source: appSourceOf(application),
    ...(missingPaths !== undefined ? { missingPaths } : {}),
  });
  if (!project) {
    return {
      project: null,
      stage: null,
      app: null,
      environment: null,
      creation: {
        project: { name: input.projectName.slice(0, 100), slug: slugOf(input.projectName), stage: destination.stage },
        app: request(),
        environment: true,
      },
    };
  }
  const apps = await listApps(client, project.id, signal);
  const app = findApp(apps, application) ?? null;
  const { body } = await client.call("lookup", {
    query: { project: project.id, stage: destination.stage ?? undefined, app: app?.id },
    signal,
  });
  const creation: Creation = {};
  if (!body.stage) creation.stage = destination.stage ?? "production";
  if (!app) creation.app = request(await input.missingPaths(apps));
  if (!body.environment) creation.environment = true;
  return { project, stage: body.stage, app, environment: body.environment, creation };
}

/** The words of what a plan creates, for the one confirmation. */
export function creationWords(creation: Creation): string[] {
  return [
    ...(creation.project ? [`project '${creation.project.name}' with stage '${creation.project.stage ?? "production"}'`] : []),
    ...(creation.stage ? [`stage '${creation.stage}'`] : []),
    ...(creation.app ? [`app '${creation.app.slug}'`] : []),
    ...(!creation.app && creation.environment ? ["the app in that stage"] : []),
  ];
}

export interface Located {
  project: Project;
  stage: Stage;
  app: App;
  environment: Environment;
  created: string[];
}

/**
 * Makes what the plan found missing — project, stage, app, environment, in that order — as the CLI's
 * deploy does, under idempotency keys of their own.
 */
export async function realizePlan(
  client: DeployClient,
  plan: DeployPlan,
  destination: DeployDestination,
  placement: PlacementChoice | undefined,
  signal?: AbortSignal,
): Promise<Located> {
  const created: string[] = [];
  let { project, stage, app, environment } = plan;
  const { creation } = plan;
  if (!project) {
    client.requireFor("createProject");
    const made = creation.project!;
    project = (
      await client.call("createProject", {
        body: {
          name: made.name,
          slug: made.slug,
          ...(placement ? { placement } : {}),
          ...(made.stage !== null ? { stage: { name: made.stage, slug: made.stage } } : {}),
        },
        idempotencyKey: crypto.randomUUID(),
        signal,
      })
    ).body;
    created.push(`project ${project.slug}`);
  }
  if (creation.stage) {
    client.requireFor("createStage");
    stage = (
      await client.call("createStage", {
        path: { project: project.id },
        body: { name: creation.stage, slug: creation.stage, ...(placement ? { placement } : {}) },
        idempotencyKey: crypto.randomUUID(),
        signal,
      })
    ).body;
    created.push(`stage ${stage.slug}`);
  }
  if (!app) {
    client.requireFor("createApp");
    app = (
      await client.call("createApp", {
        path: { project: project.id },
        body: creation.app!,
        idempotencyKey: crypto.randomUUID(),
        signal,
      })
    ).body;
    created.push(`app ${app.slug}`);
  }
  if (creation.project || creation.stage || creation.app) {
    const { body } = await client.call("lookup", {
      query: { project: project.id, stage: stage?.id ?? destination.stage ?? undefined, app: app.id },
      signal,
    });
    stage = body.stage;
    environment = body.environment;
  }
  if (!stage) {
    throw new DeployRefusal(409, "stage_required", `Project ${project.slug} has no stage after it was created; ${client.address} found no placement for one. Create it in the CLI with --target.`);
  }
  if (!environment) {
    client.requireFor("createEnvironment");
    environment = (
      await client.call("createEnvironment", {
        path: { app: app.id },
        body: { stageId: stage.id },
        idempotencyKey: crypto.randomUUID(),
        signal,
      })
    ).body;
    created.push(`${app.slug} in ${stage.slug}`);
  }
  return { project, stage, app, environment, created };
}

/** Uploads the source archive unless the project holds it already; true when it was sent. */
export async function uploadSource(client: DeployClient, project: string, digest: string, bytes: Uint8Array, signal?: AbortSignal): Promise<boolean> {
  if (await client.holdsArchive(project, digest, signal)) return false;
  await client.putSource(project, digest, bytes, signal);
  return true;
}

export interface WorkspaceVersion {
  digest: string;
  bytes: Uint8Array;
  provenance: ProvenanceChoice | undefined;
}

/**
 * Creates the deployment under one idempotency key, so a retry yields one. A source the project no
 * longer holds is uploaded once more.
 */
export async function createDeployment(
  client: DeployClient,
  located: Located,
  version: VersionChoice,
  telo: string | undefined,
  upload: WorkspaceVersion | null,
  signal?: AbortSignal,
): Promise<Deployment> {
  const idempotencyKey = crypto.randomUUID();
  const body = {
    version,
    ...(telo !== undefined ? { runtime: { telo } } : {}),
    ...(upload?.provenance ? { provenance: upload.provenance } : {}),
  };
  for (let attempt = 0; ; attempt++) {
    try {
      return (await client.call("createDeployment", { path: { environment: located.environment.id }, body, idempotencyKey, signal })).body;
    } catch (error) {
      if (attempt === 0 && error instanceof DeployRefusal && error.code === "archive_missing" && upload) {
        await client.putSource(located.project.id, upload.digest, upload.bytes, signal);
        continue;
      }
      throw error;
    }
  }
}

/**
 * Deploys what another environment of the same control plane runs, as `--from` does: within one
 * project the host's `promote`; to another project the archive is copied by digest and the deployment
 * names its origin.
 */
export async function promoteFrom(
  client: DeployClient,
  source: { project: Project; environment: Environment },
  located: Located,
  telo: string | undefined,
  originStage: string | null,
  signal?: AbortSignal,
): Promise<Deployment> {
  const currentId = source.environment.currentDeploymentId;
  if (currentId === null) {
    throw new DeployRefusal(409, "current_deployment_missing", `${source.environment.id} serves nothing to deploy from.`);
  }
  const current = (await client.call("getDeployment", { path: { deployment: currentId }, signal })).body;
  const idempotencyKey = crypto.randomUUID();
  if (source.project.id === located.project.id) {
    client.requireFor("promote");
    return (
      await client.call("promote", {
        path: { environment: located.environment.id },
        body: {
          sourceEnvironmentId: source.environment.id,
          sourceDeploymentId: current.id,
          ...(telo !== undefined ? { runtime: { telo } } : {}),
        },
        idempotencyKey,
        signal,
      })
    ).body;
  }
  const version = await copiedVersion(client, source.project.id, located.project.id, current, signal);
  const runtime = telo ?? current.runtime?.telo;
  if (runtime === undefined) {
    throw new DeployRefusal(409, "promotion_source_invalid", `${current.id} names no telo yet; deploy from it once it has been resolved.`);
  }
  return (
    await client.call("createDeployment", {
      path: { environment: located.environment.id },
      body: {
        version,
        runtime: { telo: runtime },
        ...(current.provenance ? { provenance: provenanceChoice(current.provenance) } : {}),
        origin: { address: client.address, deploymentId: current.id, ...(originStage !== null ? { stage: originStage } : {}) },
      },
      idempotencyKey,
      signal,
    })
  ).body;
}

/**
 * What the destination is told to deploy for a version another project runs: an `oci` version is named;
 * an archive is copied by digest, and a source is copied as the archive built from it.
 */
export async function copiedVersion(client: DeployClient, from: string, to: string, deployment: Deployment, signal?: AbortSignal): Promise<VersionChoice> {
  const { version } = deployment;
  if (version.type === "oci") {
    return { type: "oci", version: version.digest ?? version.version, ref: version.ref, ...(version.integrity ? { integrity: version.integrity } : {}) };
  }
  const digest = version.type === "source" ? version.archive : version.digest;
  if (digest === null || digest === undefined) {
    throw new DeployRefusal(409, "promotion_source_invalid", `${deployment.id} runs a source that is not built yet, so there is no archive to copy; deploy from it once it has been built.`);
  }
  if (!(await client.holdsArchive(to, digest, signal))) {
    const bytes = await client.getArchive(from, digest, signal);
    await client.putArchive(to, digest, bytes, signal);
  }
  return { type: "archive", digest };
}

function provenanceChoice(provenance: NonNullable<Deployment["provenance"]>): ProvenanceChoice {
  return {
    ...(provenance.repository !== null ? { repository: provenance.repository } : {}),
    ...(provenance.commit !== null ? { commit: provenance.commit, gitIgnoredFiles: provenance.gitIgnoredFiles ?? 0 } : {}),
    ...(provenance.path !== null ? { path: provenance.path } : {}),
    ...(provenance.dirty ? { dirty: true } : {}),
  };
}
