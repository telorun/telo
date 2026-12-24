import type { NeedClaim } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import { withApp, withStage, type DeployArgv, type DeployCommandRegistration } from "./deploy-command-options.js";
import { ControlPlaneRefusal } from "./deploy-error.js";
import { scopeOf } from "./deploy-operations.js";
import { printScope } from "./deploy-report.js";
import { allPages, type DeploySession } from "./deploy-session.js";

/** `telo deploy claims`: what an environment's needs are supplied through, which outlives what runs. */

/** A claim's id, what holds it, the offering it is made from, its state and, where the host gives one, why. */
export function claimLine(claim: NeedClaim, place?: string): string {
  const what = claim.need ?? `detached from ${claim.detachedFrom ?? "a need"}${claim.deletesAt ? `, deleted ${claim.deletesAt}` : ""}`;
  return [claim.id, place, what, claim.offering, claim.state, claim.message].filter((part): part is string => part !== undefined && part !== null).join("  ");
}

/** An app's claims in a stage; without an app, every claim of the project (of the stage, with `-s`). */
export async function listClaims(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  if (operand !== undefined) return listAppClaims(session, operand, signal);
  const destination = await session.destination();
  const controlPlane = await session.controlPlane(destination.address);
  const project = (await session.project(destination))!;
  const stage = session.globals.stage === undefined ? undefined : await session.stageOf(controlPlane, project, session.globals.stage);
  const stages = new Map((await session.stages(controlPlane, project)).map((one) => [one.id, one.slug]));
  const apps = new Map((await session.apps(controlPlane, project)).map((one) => [one.id, one.slug]));
  const claims = await allPages((cursor) => controlPlane.call("listProjectNeedClaims", { path: { project: project.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  const environments = new Map<string, string | null>();
  /** The stage of a claim's environment; null for one the host no longer holds, a purged environment whose claim is still being deleted. */
  const stageOf = async (claim: NeedClaim): Promise<string | null> => {
    if (!environments.has(claim.environmentId)) {
      try {
        environments.set(claim.environmentId, (await controlPlane.call("getEnvironment", { path: { environment: claim.environmentId }, ...(signal ? { signal } : {}) })).body.stageId);
      } catch (error) {
        if (!(error instanceof ControlPlaneRefusal && error.code === "not_found")) throw error;
        environments.set(claim.environmentId, null);
      }
    }
    return environments.get(claim.environmentId)!;
  };
  const shown: NeedClaim[] = [];
  const places = new Map<string, string>();
  for (const claim of claims) {
    const stageId = await stageOf(claim);
    if (stage !== undefined && stageId !== stage.id) continue;
    shown.push(claim);
    places.set(claim.id, `${apps.get(claim.appId) ?? claim.appId} · ${stageId === null ? claim.environmentId : (stages.get(stageId) ?? stageId)}`);
  }
  output().errLine(output().stderr.dim(`${project.slug}${stage ? ` · ${stage.slug}` : ""}`));
  for (const claim of shown) output().line(claimLine(claim, places.get(claim.id)));
  output().emit({ ok: true, controlPlane: controlPlane.address, project: { id: project.id, slug: project.slug }, claims: shown });
}

async function listAppClaims(session: DeploySession, operand: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const claims = await allPages((cursor) => located.controlPlane.call("listNeedClaims", { path: { environment: located.environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  for (const claim of claims) output().line(claimLine(claim));
  output().emit({ ok: true, ...scopeOf(located), claims });
}

export async function deleteClaim(session: DeploySession, operand: string, claimId: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body: claim } = await located.controlPlane.call("deleteNeedClaim", { path: { environment: located.environment.id, claim: claimId }, ...(signal ? { signal } : {}) });
  output().errLine(`  deleting ${claim.id} and its data`);
  output().emit({ ok: true, ...scopeOf(located), claim });
}

export const claimsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("claims <command>", "List and delete what an app's needs are supplied through", (y) =>
    y
      .command(
        "list [app]",
        "The app's need claims in a stage, the detached ones until they are deleted; without an app, the project's",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listClaims(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "delete <app> <claim>",
        "Delete a detached claim and what it holds now; there is no restore",
        (yy) => withStage(withApp(yy, true)).positional("claim", { type: "string", demandOption: true, describe: "The claim's id" }),
        (argv) => context.run(() => deleteClaim(context.session(argv as DeployArgv), argv.app as string, argv.claim as string)),
      )
      .demandCommand(1, "Specify a claims subcommand (list, delete)"),
  );
