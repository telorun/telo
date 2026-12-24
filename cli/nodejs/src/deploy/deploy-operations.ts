import { violations, type Deployment } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import { ControlPlaneRefusal, notFound } from "./deploy-error.js";
import { deploymentLine, followDeployment, printOutcome, printScope, succeeded, versionText } from "./deploy-report.js";
import type { DeploySession, Located } from "./deploy-session.js";

/**
 * The operations on one app in one stage: restart, suspend, resume, scale, rollback, redeploy, and
 * a deployment named by id — which carries its own stage.
 */

/** Follows a deployment an operation made, prints how it ended, and fails the command when it did not serve. */
export async function finish(located: Pick<Located, "controlPlane">, deployment: Deployment, envelope: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  output().errLine(`  ${deployment.id}  ${deployment.status}`);
  const finished = await followDeployment(located.controlPlane, deployment, signal);
  printOutcome(finished);
  output().emit({ ok: succeeded(finished), ...envelope, deployment: finished });
  if (!succeeded(finished)) process.exitCode = 1;
}

export function scopeOf(located: Located): Record<string, unknown> {
  return {
    controlPlane: located.controlPlane.address,
    project: { id: located.project.id, slug: located.project.slug },
    stage: { id: located.stage.id, slug: located.stage.slug },
    app: { id: located.app.id, slug: located.app.slug },
  };
}

export async function restart(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call("restart", { path: { environment: located.environment.id }, body: {}, ...(signal ? { signal } : {}) }).catch(redeployInstead(session, located));
  await finish(located, body, scopeOf(located), signal);
}

/** A rollback or restart refused for a value erased since: the redeploy the host names, as a command of this app and stage. */
function redeployInstead(session: DeploySession, located: Located): (error: unknown) => never {
  return (error) => {
    if (error instanceof ControlPlaneRefusal && error.code === "recorded_value_erased" && typeof error.problem.redeployDeploymentId === "string") {
      throw error.suggesting(session.nextCommand(`redeploy ${located.app.slug} --deployment ${error.problem.redeployDeploymentId}`, located.stage));
    }
    throw error;
  };
}

export async function suspendOrResume(session: DeploySession, operand: string | undefined, verb: "suspend" | "resume", signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call(verb, { path: { environment: located.environment.id }, body: {}, ...(signal ? { signal } : {}) });
  output().line(body.suspended ? "suspended" : "running");
  output().emit({ ok: true, ...scopeOf(located), environment: { id: body.id, suspended: body.suspended, latestDeploymentId: body.latestDeploymentId } });
}

/** Why `--replicas` is refused before anything is sent, by the request's own schema. */
export function replicasProblem(replicas: unknown): string | undefined {
  const found = violations("Scale", { replicas });
  return found.length === 0 ? undefined : `--replicas ${String(replicas)}: ${found.map((violation) => violation.message).join("; ")}. Running nothing is \`telo deploy suspend\`.`;
}

/** The usage refusal of a `scale` naming nothing to change. */
export const NOTHING_TO_SCALE = "Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.";

/** What `scale` sends: only the members the user gave. */
export interface ScaleChange {
  readonly replicas?: number;
  readonly scaleToZero?: boolean;
}

export async function scale(session: DeploySession, operand: string | undefined, change: ScaleChange, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call("scale", { path: { environment: located.environment.id }, body: { ...change }, ...(signal ? { signal } : {}) });
  output().line(`replicas ${body.replicas}  ${body.scaleToZero ? "scales to zero" : "always on"}  ${body.scaleStatus}${body.scaleErrorCode ? `  ${body.scaleErrorCode}` : ""}`);
  output().emit({
    ok: true,
    ...scopeOf(located),
    environment: {
      id: body.id,
      replicas: body.replicas,
      readyReplicas: body.readyReplicas,
      scaleToZero: body.scaleToZero ?? null,
      scaledToZero: body.scaledToZero ?? null,
      scaleStatus: body.scaleStatus,
      scaleErrorCode: body.scaleErrorCode,
      scaleErrorMessage: body.scaleErrorMessage ?? null,
      scaleErrorDetail: body.scaleErrorDetail ?? null,
    },
  });
}

/**
 * Where an operation naming a deployment acts: that deployment's own environment, whatever the
 * default stage is. It must be a deployment of the app the command names.
 */
async function locateByDeployment(session: DeploySession, operand: string | undefined, deploymentId: string): Promise<{ located: Located; deployment: Deployment }> {
  // The control plane and project are those of the stage the command names, the default's when it names none.
  const destination = await session.destination();
  const controlPlane = await session.controlPlane(destination.address);
  const project = (await session.project(destination))!;
  const app = await session.appOf(controlPlane, project, operand);
  const deployment = (await controlPlane.call("getDeployment", { path: { deployment: deploymentId } })).body;
  const environment = (await controlPlane.call("getEnvironment", { path: { environment: deployment.environmentId } })).body;
  if (environment.appId !== app.id) throw notFound(controlPlane.address, `${deploymentId} is no deployment of ${app.slug}.`);
  const stage = (await session.stages(controlPlane, project)).find((candidate) => candidate.id === environment.stageId);
  if (!stage) throw notFound(controlPlane.address, `The stage of ${deploymentId} is not one this credential may see.`);
  return { located: { controlPlane, project, stage, app, environment }, deployment };
}

export async function rollback(session: DeploySession, operand: string | undefined, to: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = to === undefined ? await session.locate(operand) : (await locateByDeployment(session, operand, to)).located;
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane
    .call("rollback", { path: { environment: located.environment.id }, body: to === undefined ? {} : { deploymentId: to }, ...(signal ? { signal } : {}) })
    .catch(redeployInstead(session, located));
  await finish(located, body, scopeOf(located), signal);
}

export async function redeploy(session: DeploySession, operand: string | undefined, deploymentId: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = deploymentId === undefined ? await session.locate(operand) : (await locateByDeployment(session, operand, deploymentId)).located;
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call("redeploy", { path: { environment: located.environment.id }, body: deploymentId === undefined ? {} : { deploymentId }, ...(signal ? { signal } : {}) });
  await finish(located, body, scopeOf(located), signal);
}

export async function listDeployments(session: DeploySession, operand: string | undefined, limit: number, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call("listDeployments", { path: { environment: located.environment.id }, query: { limit }, ...(signal ? { signal } : {}) });
  for (const deployment of body.items) {
    const marker = deployment.id === located.environment.currentDeploymentId ? "*" : " ";
    output().line(`${marker} ${deploymentLine(deployment)}`);
  }
  output().emit({ ok: true, ...scopeOf(located), currentDeploymentId: located.environment.currentDeploymentId, deployments: body.items, nextCursor: body.nextCursor });
}

export async function showDeployment(session: DeploySession, operand: string, id: string, signal?: AbortSignal): Promise<void> {
  const { located, deployment } = await locateByDeployment(session, operand, id);
  void signal;
  printScope(located.app, located.stage);
  const out = output();
  out.line(deploymentLine(deployment));
  if (deployment.provenance) {
    const { repository, commit, path, dirty, gitIgnoredFiles } = deployment.provenance;
    if (repository) out.line(`  repository  ${repository}`);
    if (commit) out.line(`  commit      ${commit}${gitIgnoredFiles ? ` + ${gitIgnoredFiles} git-ignored files` : ""}${dirty ? " (dirty)" : ""}`);
    if (path) out.line(`  path        ${path}`);
  }
  out.line(`  version     ${versionText(deployment.version)}`);
  if (deployment.version.type === "source" && deployment.version.archive) out.line(`  built       ${deployment.version.archive}`);
  if (deployment.origin) out.line(`  origin      ${deployment.origin.address} ${deployment.origin.deploymentId}${deployment.origin.stage ? ` (${deployment.origin.stage})` : ""}`);
  if (deployment.sourceDeploymentId) out.line(`  repeats     ${deployment.sourceDeploymentId}`);
  out.line(`  created     ${deployment.createdAt} by ${deployment.createdBy.name ?? deployment.createdBy.id}`);
  if (deployment.finishedAt) out.line(`  finished    ${deployment.finishedAt}`);
  if (deployment.spec) {
    for (const variable of deployment.spec.variables) out.line(`  variable    ${variable.name}${variable.secret ? " (secret)" : `=${variable.value ?? ""}`}`);
    out.line(`  replicas    ${deployment.spec.replicas}`);
  }
  if (deployment.error) printOutcome(deployment);
  out.emit({ ok: true, ...scopeOf(located), deployment });
}

export async function cancelDeployment(session: DeploySession, operand: string, id: string, signal?: AbortSignal): Promise<void> {
  const { located } = await locateByDeployment(session, operand, id);
  printScope(located.app, located.stage);
  const { body } = await located.controlPlane.call("cancelDeployment", { path: { deployment: id }, body: {}, ...(signal ? { signal } : {}) });
  output().line(`${body.id}  ${body.status}`);
  output().emit({ ok: true, ...scopeOf(located), deployment: body });
}
