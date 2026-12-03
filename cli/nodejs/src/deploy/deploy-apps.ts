import type { App, AppSourceChoice } from "@telorun/deploy-protocol";
import * as path from "node:path";
import { output } from "../output.js";
import { withApp, withStage, type DeployArgv, type DeployCommandRegistration } from "./deploy-command-options.js";
import { DeployCanceled, DeployError, notFound } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { printScope } from "./deploy-report.js";
import { allPages, ociRepository, operandKind, type DeploySession } from "./deploy-session.js";
import { applicationManifest, workspacePath } from "./deploy-settings.js";

/** `telo deploy apps`: the project's apps, across its stages. */

function sourceText(app: App): string {
  return app.source.type === "oci" ? `oci://${app.source.ref}` : `${app.source.path ?? "(no workspace)"} (${app.source.name})`;
}

function projectScope(controlPlane: { address: string }, project: { id: string; slug: string }): Record<string, unknown> {
  return { controlPlane: controlPlane.address, project: { id: project.id, slug: project.slug } };
}

export async function listApps(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  void signal;
  const apps = await session.apps(controlPlane, project);
  for (const app of apps) output().line(`${app.slug}  ${app.name}  ${sourceText(app)}`);
  output().emit({ ok: true, ...projectScope(controlPlane, project), apps });
}

/** What `--source` records: the Application at a path, or a published application's repository. */
export function sourceChoiceOf(source: string, cwd: string): AppSourceChoice {
  if (operandKind(source) === "oci") return { type: "oci", ref: ociRepository(source) };
  const found = applicationManifest(path.resolve(cwd, source));
  if ("problem" in found) throw new DeployError("ERR_DEPLOY_APP_REQUIRED", `--source ${found.problem}; name the directory of an Application, or oci://<host>/<repository>.`);
  const at = workspacePath(found.manifest);
  return { type: "workspace", name: found.name, ...(at !== null ? { path: at } : {}) };
}

export async function updateApp(session: DeploySession, operand: string, changes: { name?: string; slug?: string; source?: string }, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("updateApp");
  const app = await session.appOf(controlPlane, project, operand);
  const body = {
    ...(changes.name !== undefined ? { name: changes.name } : {}),
    ...(changes.slug !== undefined ? { slug: changes.slug } : {}),
    ...(changes.source !== undefined ? { source: sourceChoiceOf(changes.source, session.cwd) } : {}),
  };
  const current = await controlPlane.call("getApp", { path: { app: app.id }, ...(signal ? { signal } : {}) });
  const { body: updated } = await controlPlane.call("updateApp", { path: { app: app.id }, body, ifMatch: current.version ?? current.body.version, ...(signal ? { signal } : {}) });
  output().line(`${updated.slug}  ${updated.name}  ${sourceText(updated)}`);
  output().emit({ ok: true, ...projectScope(controlPlane, project), app: updated });
}

/**
 * Deletes the app from one stage, or with `--all-stages` everywhere: it stops and its addresses are
 * released, restorable for 30 days unless purged. A person at a terminal confirms; anyone else passes
 * `--yes`, which the command line demands before this runs.
 */
export async function deleteApp(session: DeploySession, operand: string, options: { allStages: boolean; purge: boolean; yes: boolean }, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const consequence = options.purge ? "Its data, values and history are destroyed now." : "It stops and its addresses are released; it can be restored for 30 days.";
  const confirm = async (question: string): Promise<void> => {
    if (options.yes) return;
    if (prompts === null) throw new DeployCanceled("Nothing was deleted: pass --yes where nobody is at a terminal.");
    if (!(await prompts.confirm(`${question} ${consequence}`, false))) throw new DeployCanceled("Nothing was deleted.");
  };
  const query = options.purge ? { purge: true } : undefined;
  if (options.allStages) {
    const { controlPlane, project } = await session.locateProject();
    controlPlane.requireFeatures("deleteApp", { query });
    const app = await session.appOf(controlPlane, project, operand);
    await confirm(`Delete ${app.slug} in every stage?`);
    const { body } = await controlPlane.call("deleteApp", { path: { app: app.id }, ...(query ? { query } : {}), ...(signal ? { signal } : {}) });
    output().errLine(`  deleted ${body.slug}${body.restorableUntil ? `, restorable until ${body.restorableUntil}` : ""}`);
    output().emit({ ok: true, ...projectScope(controlPlane, project), app: body });
    return;
  }
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  located.controlPlane.requireFeatures("deleteEnvironment", { query });
  await confirm(`Delete ${located.app.slug} in ${located.stage.slug}?`);
  const { body } = await located.controlPlane.call("deleteEnvironment", { path: { environment: located.environment.id }, ...(query ? { query } : {}), ...(signal ? { signal } : {}) });
  output().errLine(`  deleted ${located.app.slug} in ${located.stage.slug}${body.restorableUntil ? `, restorable until ${body.restorableUntil}` : ""}`);
  output().emit({ ok: true, ...projectScope(located.controlPlane, located.project), stage: { id: located.stage.id, slug: located.stage.slug }, app: { id: located.app.id, slug: located.app.slug }, environment: body });
}

/** Brings back an app deleted everywhere, else the app's environment deleted in the stage; either comes back suspended. */
export async function restoreApp(session: DeploySession, operand: string, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  const live = await session.apps(controlPlane, project);
  const named = (app: App): boolean => app.id === operand || app.slug === operand;
  const app = live.find(named);
  if (!app) {
    controlPlane.requireFeatures("restoreApp");
    const deleted = await allPages((cursor) => controlPlane.call("listApps", { path: { project: project.id }, query: { cursor, limit: 100, deleted: true }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
    const found = deleted.find(named);
    if (!found) throw notFound(controlPlane.address, `There is no deleted app '${operand}' in project ${project.slug} that can still be restored.`);
    const { body } = await controlPlane.call("restoreApp", { path: { app: found.id }, ...(signal ? { signal } : {}) });
    output().errLine(`  restored ${body.slug} in every stage it was deleted from, each suspended: resume it with telo deploy resume ${body.slug} -s <stage>`);
    output().emit({ ok: true, ...projectScope(controlPlane, project), app: body });
    return;
  }
  controlPlane.requireFeatures("restoreEnvironment");
  const { body: lookup } = await controlPlane.call("lookup", { query: { project: project.id, app: app.id, stage: session.globals.stage }, ...(signal ? { signal } : {}) });
  if (!lookup.stage) throw notFound(controlPlane.address, `There is no stage '${session.globals.stage ?? "(default)"}' in project ${project.slug}.`);
  const stage = lookup.stage;
  printScope(app, stage);
  const deleted = await allPages((cursor) => controlPlane.call("listEnvironments", { path: { app: app.id }, query: { cursor, limit: 100, deleted: true }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  const environment = deleted.find((candidate) => candidate.stageId === stage.id);
  if (!environment) throw notFound(controlPlane.address, `${app.slug} was not deleted in ${stage.slug}, or can no longer be restored there.`);
  const { body } = await controlPlane.call("restoreEnvironment", { path: { environment: environment.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  restored ${app.slug} in ${stage.slug}, suspended: resume it with ${session.nextCommand(`resume ${app.slug}`, stage)}`);
  output().emit({ ok: true, ...projectScope(controlPlane, project), stage: { id: stage.id, slug: stage.slug }, app: { id: app.id, slug: app.slug }, environment: body });
}

export const appsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("apps <command>", "List, change, delete and restore the project's apps", (y) =>
    y
      .command(
        "list",
        "The project's apps and where each comes from",
        (yy) => yy,
        (argv) => context.run(() => listApps(context.session(argv as DeployArgv))),
      )
      .command(
        "update <app>",
        "Change an app's name or slug, or say it is the same app, moved or renamed",
        (yy) =>
          withApp(yy, true)
            .option("name", { type: "string", requiresArg: true, describe: "Its display name" })
            .option("slug", { type: "string", requiresArg: true, describe: "The name it is addressed by" })
            .option("source", { type: "string", requiresArg: true, describe: "Where it comes from now: the path of its Application, or oci://<host>/<repository>" })
            .check((argv) => {
              if (argv.name === undefined && argv.slug === undefined && argv.source === undefined) throw new Error("Give --name, --slug or --source.");
              return true;
            }),
        (argv) =>
          context.run(() =>
            updateApp(context.session(argv as DeployArgv), argv.app as string, {
              ...(argv.name !== undefined ? { name: argv.name as string } : {}),
              ...(argv.slug !== undefined ? { slug: argv.slug as string } : {}),
              ...(argv.source !== undefined ? { source: argv.source as string } : {}),
            }),
          ),
      )
      .command(
        "delete <app>",
        "Delete an app from a stage, or everywhere: it stops and its addresses are released",
        (yy) =>
          withStage(withApp(yy, true))
            .option("all-stages", { type: "boolean", default: false, describe: "Delete the app in every stage" })
            .option("purge", { type: "boolean", default: false, describe: "Destroy its data, values and history now instead of keeping them restorable for 30 days" })
            .option("yes", { type: "boolean", default: false, describe: "Delete without asking" })
            .check((argv) => {
              if (!argv.yes && context.prompts() === null) throw new Error("Nobody is at a terminal to confirm the deletion: pass --yes.");
              return true;
            }),
        (argv) =>
          context.run(() =>
            deleteApp(context.session(argv as DeployArgv), argv.app as string, { allStages: argv.allStages as boolean, purge: argv.purge as boolean, yes: argv.yes as boolean }, context.prompts()),
          ),
      )
      .command(
        "restore <app>",
        "Bring back a deleted app, or the app in a stage it was deleted from, suspended",
        (yy) => withStage(withApp(yy, true)),
        (argv) => context.run(() => restoreApp(context.session(argv as DeployArgv), argv.app as string)),
      )
      .demandCommand(1, "Specify an apps subcommand (list, update, delete, restore)"),
  );
