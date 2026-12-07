import type { App, AppSourceChoice, Deployment, Environment, Project, ProvenanceChoice, Stage, VersionChoice } from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import { ControlPlaneRefusal, DeployCanceled, DeployError, notFound } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { followDeployment, printOutcome, succeeded } from "./deploy-report.js";
import type { DeploySession, Located } from "./deploy-session.js";

export interface PromoteOptions {
  readonly from?: string;
  readonly telo?: string;
  readonly create: boolean;
}

/**
 * `telo deploy promote <app> <stage>`: what the source stage runs, telo included, deployed in the
 * destination with the destination's values. Within one project of one host it is the host's
 * `promote`; to a stage the marker sends elsewhere the client copies — the archive by digest,
 * streamed — and the destination makes an ordinary deployment naming its `origin`. No value or
 * credential crosses.
 */
export async function promote(session: DeploySession, operand: string, stageName: string, options: PromoteOptions, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const out = output();
  const target = await session.destination(stageName);
  const origin = await session.destination(options.from);
  const sameProject = target.address === origin.address && target.project === origin.project;

  const sourceHost = await session.controlPlane(origin.address);
  const sourceProject = (await session.project(origin))!;
  const app = await session.appOf(sourceHost, sourceProject, operand);
  let fromStage = options.from;
  if (fromStage === undefined && sameProject) {
    const stages = await session.stages(sourceHost, sourceProject);
    const at = stages.findIndex((stage) => stage.slug === stageName || stage.id === stageName);
    if (at > 0) fromStage = stages[at - 1]!.slug;
  }
  const source = await session.locateApp(sourceHost, sourceProject, app, fromStage).catch((error: unknown) => {
    throw error instanceof ControlPlaneRefusal && error.code === "stage_required" ? error.namingStageBy("--from") : error;
  });
  if (source.environment.currentDeploymentId === null) {
    throw new ControlPlaneRefusal(sourceHost.address, 409, { type: "about:blank", title: "current deployment missing", status: 409, code: "current_deployment_missing", detail: `${app.slug} serves nothing in ${source.stage.slug} to promote.` });
  }
  const deployment = (await sourceHost.call("getDeployment", { path: { deployment: source.environment.currentDeploymentId }, ...(signal ? { signal } : {}) })).body;
  const telo = options.telo ?? deployment.runtime?.telo;
  out.errLine(out.stderr.dim(`${app.slug} · ${source.stage.slug} -> ${stageName} · ${deployment.id}${telo ? ` · telo ${telo}${options.telo ? " (--telo)" : ""}` : ""}`));

  if (sameProject) {
    const located = await environmentAt(session, sourceHost, sourceProject, app, stageName, options, prompts, signal);
    const { body } = await sourceHost.call("promote", {
      path: { environment: located.environment.id },
      body: { sourceEnvironmentId: source.environment.id, sourceDeploymentId: deployment.id, ...(options.telo ? { runtime: { telo: options.telo } } : {}) },
      ...(signal ? { signal } : {}),
    });
    return finish(located.controlPlane, body, located, signal);
  }

  const destinationHost = await session.controlPlane(target.address);
  const destinationProject = await session.project(target, { allowNone: false });
  const destinationApp = await appAt(session, destinationHost, destinationProject!, app, options, prompts, signal);
  const located = await environmentAt(session, destinationHost, destinationProject!, destinationApp, stageName, options, prompts, signal);
  const version = await copyVersion(sourceHost, sourceProject, destinationHost, destinationProject!, deployment, signal);
  if (!telo) throw new DeployError("ERR_DEPLOY_PROMOTION_SOURCE_UNAVAILABLE", `${deployment.id} names no telo yet; promote once it has been resolved.`, { deployment: deployment.id });
  const { body } = await destinationHost.call("createDeployment", {
    path: { environment: located.environment.id },
    body: {
      version,
      runtime: { telo },
      ...(deployment.provenance ? { provenance: provenanceChoice(deployment.provenance) } : {}),
      origin: { address: sourceHost.address, deploymentId: deployment.id, stage: source.stage.slug },
    },
    idempotencyKey: randomUUID(),
    ...(signal ? { signal } : {}),
  });
  return finish(destinationHost, body, located, signal);
}

async function finish(controlPlane: ControlPlane, deployment: Deployment, located: Located, signal: AbortSignal | undefined): Promise<void> {
  output().errLine(`  ${deployment.id}  ${deployment.status}`);
  const finished = await followDeployment(controlPlane, deployment, signal);
  printOutcome(finished);
  output().emit({
    ok: succeeded(finished),
    controlPlane: controlPlane.address,
    project: { id: located.project.id, slug: located.project.slug },
    stage: { id: located.stage.id, slug: located.stage.slug },
    app: { id: located.app.id, slug: located.app.slug },
    deployment: finished,
  });
  if (!succeeded(finished)) process.exitCode = 1;
}

/** The app's environment in the destination stage, created there behind a confirmation, or with `--create`. */
async function environmentAt(
  session: DeploySession,
  controlPlane: ControlPlane,
  project: Project,
  app: App,
  stageName: string,
  options: PromoteOptions,
  prompts: DeployPrompts | null,
  signal: AbortSignal | undefined,
): Promise<Located> {
  const { body } = await controlPlane.call("lookup", { query: { project: project.id, stage: stageName, app: app.id }, ...(signal ? { signal } : {}) });
  if (!body.stage) throw notFound(controlPlane.address, `There is no stage '${stageName}' in project ${project.slug}.`);
  let environment: Environment | null = body.environment;
  if (!environment) {
    await confirm(`Add ${app.slug} to stage ${body.stage.slug} at ${controlPlane.address}?`, options, prompts, `${app.slug} is not in stage ${body.stage.slug}`);
    controlPlane.requireFeatures("createEnvironment");
    environment = (await controlPlane.call("createEnvironment", { path: { app: app.id }, body: { stageId: body.stage.id }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
  }
  return { controlPlane, project, stage: body.stage as Stage, app, environment };
}

/** The same app at another host: by its source, else its slug, else created there. */
async function appAt(session: DeploySession, controlPlane: ControlPlane, project: Project, app: App, options: PromoteOptions, prompts: DeployPrompts | null, signal: AbortSignal | undefined): Promise<App> {
  const apps = await session.apps(controlPlane, project);
  const same = apps.find((candidate) => JSON.stringify(candidate.source) === JSON.stringify(app.source)) ?? apps.find((candidate) => candidate.slug === app.slug);
  if (same) return same;
  await confirm(`Create app ${app.slug} at ${controlPlane.address}?`, options, prompts, `${app.slug} is no app of project ${project.slug} at ${controlPlane.address}`);
  controlPlane.requireFeatures("createApp");
  const source: AppSourceChoice = app.source.type === "oci" ? { type: "oci", ref: app.source.ref } : { type: "workspace", name: app.source.name, ...(app.source.path !== null ? { path: app.source.path } : {}) };
  return (await controlPlane.call("createApp", { path: { project: project.id }, body: { name: app.name, slug: app.slug, source }, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
}

async function confirm(question: string, options: PromoteOptions, prompts: DeployPrompts | null, missing: string): Promise<void> {
  if (options.create) return;
  if (!prompts) throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `${missing}. Pass --create, or promote at a terminal to be asked.`);
  if (!(await prompts.confirm(question, false))) throw new DeployCanceled("Nothing was created or deployed.");
}

/**
 * The version as the destination can deploy it: an archive copied by digest and streamed, which the
 * destination verifies; a published application only named. One the source no longer keeps, or the
 * destination does not deploy, is the client's refusal.
 */
async function copyVersion(source: ControlPlane, sourceProject: Project, destination: ControlPlane, destinationProject: Project, deployment: Deployment, signal: AbortSignal | undefined): Promise<VersionChoice> {
  const unavailable = (why: string): DeployError =>
    new DeployError("ERR_DEPLOY_PROMOTION_SOURCE_UNAVAILABLE", `${deployment.id} cannot be promoted to ${destination.address}: ${why}.`, { deployment: deployment.id });
  const { version } = deployment;
  if (version.type === "oci") {
    if (!destination.host.discovery.versionTypes.includes("oci")) throw unavailable("it does not deploy published applications");
    return { type: "oci", version: version.digest ?? version.version, ref: version.ref, ...(version.integrity ? { integrity: version.integrity } : {}) };
  }
  // A source is copied as the archive built from it.
  if (version.type === "source" && version.archive === null) throw unavailable("its source is not built yet");
  const digest = version.type === "archive" ? version.digest : version.type === "source" ? version.archive : null;
  if (digest === null) throw unavailable(`its version is of the type '${(version as { type: string }).type}', which this telo does not copy`);
  if (!destination.host.discovery.versionTypes.includes("archive")) throw unavailable("it does not deploy archives");
  if (await destination.holdsArchive(destinationProject.id, digest, signal)) return { type: "archive", digest };
  // Streamed through a file of this machine, so an upload the destination breaks off is sent again
  // without asking the source twice; the destination verifies the digest of what arrives.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-promote-"));
  try {
    const file = path.join(scratch, "archive.tar.gz");
    let answer;
    try {
      answer = await source.open("getArchive", { path: { project: sourceProject.id, digest }, accept: "application/vnd.telo.application-archive.v1.tar+gzip", idleMs: 120_000, ...(signal ? { signal } : {}) });
    } catch (error) {
      if (error instanceof ControlPlaneRefusal && error.status === 404) throw unavailable(`${source.address} keeps its archive no longer`);
      throw error;
    }
    await pipeline(answer.body, fs.createWriteStream(file));
    const bytes = fs.statSync(file).size;
    await destination.putArchive(destinationProject.id, digest, () => fs.createReadStream(file), bytes, signal);
    output().errLine(`  copied the archive (${bytes} bytes)`);
    return { type: "archive", digest };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function provenanceChoice(provenance: NonNullable<Deployment["provenance"]>): ProvenanceChoice {
  return {
    ...(provenance.repository !== null ? { repository: provenance.repository } : {}),
    ...(provenance.commit !== null ? { commit: provenance.commit, gitIgnoredFiles: provenance.gitIgnoredFiles ?? 0 } : {}),
    ...(provenance.path !== null ? { path: provenance.path } : {}),
    ...(provenance.dirty ? { dirty: true } : {}),
  };
}
