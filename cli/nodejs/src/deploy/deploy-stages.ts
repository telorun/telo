import { randomUUID } from "node:crypto";
import type { Project, Stage, TargetEnvironment } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import type { DeployArgv, DeployCommandRegistration } from "./deploy-command-options.js";
import { pause, type ControlPlane } from "./control-plane-client.js";
import { ControlPlaneRefusal } from "./deploy-error.js";
import { followMoves, moveLine } from "./deploy-moves.js";
import { namingOffered, placementOf, type TargetPlacement } from "./deploy-placement.js";
import { allPages, type DeploySession } from "./deploy-session.js";
import { resolveDeployTarget } from "./deploy-settings.js";

/** `telo deploy stages`: a project's stages, their order and its default. */

function targetName(stage: Stage): string {
  return stage.placement.kind === "target" ? (stage.placement.name ?? stage.placement.targetId) : stage.placement.subscriptionId;
}

function placementText(stage: Stage): string {
  return stage.placement.kind === "target" ? `target ${stage.placement.name ?? stage.placement.targetId}${stage.placement.namespace ? `/${stage.placement.namespace}` : ""}` : `subscription ${stage.placement.subscriptionId}`;
}

function scope(controlPlane: ControlPlane, project: Project): Record<string, unknown> {
  return { controlPlane: controlPlane.address, project: { id: project.id, slug: project.slug } };
}

/** The stages the directory's marker sends to another control plane or project: never the default, always named. */
async function mappedElsewhere(session: DeploySession, controlPlane: ControlPlane, project: Project): Promise<Map<string, { controlPlane: string; project: string | null }>> {
  const settings = (await session.destination(undefined)).settings;
  const found = new Map<string, { controlPlane: string; project: string | null }>();
  if (!settings) return found;
  for (const name of Object.keys(settings.deploy.stages)) {
    const target = resolveDeployTarget(settings.deploy, name)!;
    if (target.controlPlane !== controlPlane.address || (target.project !== null && target.project !== project.id && target.project !== project.slug)) found.set(name, { controlPlane: target.controlPlane, project: target.project });
  }
  return found;
}

export async function listStages(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  void signal;
  const stages = await session.stages(controlPlane, project);
  const elsewhere = await mappedElsewhere(session, controlPlane, project);
  const out = output();
  for (const stage of stages) {
    const hidden = elsewhere.get(stage.slug);
    const marks = [stage.isDefault ? "default" : "", stage.protected ? "protected" : "", hidden ? `hidden: the marker sends ${stage.slug} to ${hidden.controlPlane}${hidden.project ? ` ${hidden.project}` : ""}` : ""].filter(Boolean);
    out.line(`${stage.position}. ${stage.slug}  ${stage.name}  ${placementText(stage)}${stage.role ? `  ${stage.role}` : ""}${marks.length ? `  (${marks.join(", ")})` : ""}`);
  }
  for (const [name, target] of elsewhere) {
    if (!stages.some((stage) => stage.slug === name)) out.line(`-  ${name}  elsewhere: ${target.controlPlane}${target.project ? ` ${target.project}` : ""}`);
  }
  out.emit({
    ok: true,
    ...scope(controlPlane, project),
    defaultStageId: project.defaultStageId,
    stages: stages.map((stage) => ({ ...stage, hiddenBy: elsewhere.get(stage.slug) ?? null })),
    elsewhere: [...elsewhere].map(([name, target]) => ({ name, ...target })),
  });
}

async function placementFor(controlPlane: ControlPlane, project: Project, changes: StageChanges, signal?: AbortSignal): Promise<(TargetPlacement & { namespace?: string }) | undefined> {
  if (changes.target === undefined) return undefined;
  const placement = await placementOf(controlPlane, changes.target, project, signal);
  return changes.namespace === undefined ? placement : { ...placement, namespace: changes.namespace };
}

export interface StageChanges {
  readonly name?: string;
  readonly slug?: string;
  readonly target?: string;
  readonly namespace?: string;
  readonly protected?: boolean;
}

export async function createStage(session: DeploySession, name: string, changes: StageChanges, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("createStage", { body: changes.protected !== undefined ? { protected: changes.protected } : {} });
  const placement = await placementFor(controlPlane, project, changes, signal);
  const body = { name, ...(changes.slug !== undefined ? { slug: changes.slug } : {}), ...(placement ? { placement } : {}), ...(changes.protected !== undefined ? { protected: changes.protected } : {}) };
  const { body: stage } = await namingOffered(controlPlane, project, changes.target, signal, () =>
    controlPlane.call("createStage", { path: { project: project.id }, body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) }),
  );
  output().line(`${stage.position}. ${stage.slug}  ${placementText(stage)}${stage.isDefault ? "  (default)" : ""}`);
  if (!stage.isDefault) output().errLine(`  not the default; make it so with telo deploy stages default ${stage.slug}`);
  output().emit({ ok: true, ...scope(controlPlane, project), stage });
}

export async function updateStage(session: DeploySession, name: string, changes: StageChanges, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("updateStage", { body: changes.protected !== undefined ? { protected: changes.protected } : {} });
  const stage = await session.stageOf(controlPlane, project, name);
  const placement = await placementFor(controlPlane, project, changes, signal);
  const body = {
    ...(changes.name !== undefined ? { name: changes.name } : {}),
    ...(changes.slug !== undefined ? { slug: changes.slug } : {}),
    ...(placement ? { placement } : {}),
    ...(changes.protected !== undefined ? { protected: changes.protected } : {}),
  };
  const current = await controlPlane.call("getStage", { path: { stage: stage.id }, ...(signal ? { signal } : {}) });
  let updated: Stage;
  try {
    updated = (await controlPlane.call("updateStage", { path: { stage: stage.id }, body, ifMatch: current.version ?? current.body.version, ...(signal ? { signal } : {}) })).body;
  } catch (error) {
    if (!(error instanceof ControlPlaneRefusal) || error.code !== "stage_in_use") throw error;
    // A host may refuse the change without serving the move that would make it.
    throw controlPlane.supports("stages.move") ? error.suggesting(moveCommand(session, stage, changes.target!)).plain() : error.plain();
  }
  output().line(`${updated.position}. ${updated.slug}  ${updated.name}  ${placementText(updated)}${updated.protected ? "  (protected)" : ""}`);
  if (stage.isDefault && updated.protected) output().errLine(`  protected, so the project has no default stage now; a command without -s is refused until telo deploy stages default <stage>`);
  output().emit({ ok: true, ...scope(controlPlane, project), stage: updated });
}

/** A name as a shell takes it as one word. */
function shellWord(name: string): string {
  return /^[\w.:/-]+$/.test(name) ? name : `'${name.replaceAll("'", "'\\''")}'`;
}

/** The `stages move` a person is told to run, on the project and control plane the command line named. */
function moveCommand(session: DeploySession, stage: Stage, target: string): string {
  const { project, controlPlane } = session.globals;
  const where = `${project === undefined ? "" : ` --project ${shellWord(project)}`}${controlPlane === undefined ? "" : ` --control-plane ${shellWord(controlPlane)}`}`;
  return `telo deploy stages move ${shellWord(stage.slug)} --target ${shellWord(target)}${where}`;
}

const nothingMoving = (items: readonly TargetEnvironment[]): boolean => items.every(({ move }) => move === null || move.status === "moved" || move.status === "blocked");

/**
 * Moves a stage and its apps to a target. Followed until nothing more moves by itself, unless
 * `noWait`; exits 1 while an app is blocked. Ctrl-C leaves the move running.
 */
export async function moveStage(session: DeploySession, name: string, options: { target: string; noWait: boolean }, signal?: AbortSignal): Promise<void> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  controlPlane.requireFeatures("moveStage");
  const project = (await session.project(destination))!;
  const stage = await session.stageOf(controlPlane, project, name);
  const placement = await placementOf(controlPlane, options.target, project, signal);
  const current = await controlPlane.call("getStage", { path: { stage: stage.id }, ...(signal ? { signal } : {}) });
  let accepted: Stage;
  try {
    accepted = (await controlPlane.call("moveStage", { path: { stage: stage.id }, body: { placement }, ifMatch: current.version ?? current.body.version, ...(signal ? { signal } : {}) })).body;
  } catch (error) {
    if (error instanceof ControlPlaneRefusal && (error.code === "need_offering_exists" || error.code === "feature_unsupported")) throw error.plain();
    throw error;
  }
  const read = (): Promise<TargetEnvironment[]> =>
    allPages((cursor) => controlPlane.call("listStageEnvironments", { path: { stage: stage.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  let environments = await read();
  const out = output();
  // A null move is an app this request did not move.
  const begun = environments.some((item) => item.move !== null);
  out.errLine(begun ? `  ${accepted.slug} moves to ${targetName(accepted)}; each app serves where it is until it runs there` : `  everything in ${accepted.slug} already runs on ${targetName(accepted)}`);
  if (begun && !options.noWait) environments = await followMoves(read, nothingMoving, (ms) => pause(ms, signal));
  // The stage may have been re-pointed while it was followed, by a drain of its target: what is said now is where it is.
  const moved = environments[0]?.stage ?? accepted;
  const blocked = environments.some((item) => item.move?.status === "blocked");
  if (begun && (!options.noWait || blocked)) for (const item of environments) out.line(moveLine(item));
  if (targetName(moved) !== targetName(accepted)) out.errLine(`  ${moved.slug} was re-pointed while it moved: it is on ${targetName(moved)} now`);
  out.emit({ ok: !blocked, ...scope(controlPlane, project), stage: moved, environments });
  if (blocked) {
    out.errLine(`Some apps could not be moved and serve where they were: free what they name, then run ${moveCommand(session, moved, targetName(moved))} again.`);
    process.exitCode = 1;
  }
}

export async function deleteStage(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("deleteStage");
  const stage = await session.stageOf(controlPlane, project, name);
  await controlPlane.call("deleteStage", { path: { stage: stage.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  deleted ${stage.slug}${stage.isDefault ? "; the project has no default stage now" : ""}`);
  output().emit({ ok: true, ...scope(controlPlane, project), deleted: { id: stage.id, slug: stage.slug } });
}

export async function setDefaultStage(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("setDefaultStage");
  const stage = await session.stageOf(controlPlane, project, name);
  const { body } = await controlPlane.call("setDefaultStage", { path: { project: project.id }, body: { stageId: stage.id }, ifMatch: project.version, ...(signal ? { signal } : {}) });
  output().errLine(`  ${stage.slug} is the default stage of ${body.slug}`);
  output().emit({ ok: true, ...scope(controlPlane, body), defaultStage: { id: stage.id, slug: stage.slug } });
}

export async function reorderStages(session: DeploySession, names: readonly string[], signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await session.locateProject();
  controlPlane.requireFeatures("setStageOrder");
  const stageIds: string[] = [];
  for (const name of names) stageIds.push((await session.stageOf(controlPlane, project, name)).id);
  const { body } = await controlPlane.call("setStageOrder", { path: { project: project.id }, body: { stageIds }, ifMatch: project.version, ...(signal ? { signal } : {}) });
  for (const stage of body.items) output().line(`${stage.position}. ${stage.slug}`);
  output().emit({ ok: true, ...scope(controlPlane, project), stages: body.items });
}

function stageOptions(yargs: import("yargs").Argv, update: boolean): import("yargs").Argv {
  return (update ? yargs.option("name", { type: "string", requiresArg: true, describe: "Its display name" }) : yargs)
    .option("slug", { type: "string", requiresArg: true, describe: "The name it is addressed by" })
    .option("target", { type: "string", requiresArg: true, describe: "The target, by its id or name, its apps run on; while an app is deployed in the stage, change it with stages move" })
    .option("namespace", { type: "string", requiresArg: true, describe: "The namespace of the target, where the target admits it" })
    .option("protected", { type: "boolean", describe: "Changing anything in it needs admin, or a deployer whose stage limit names it" })
    .check((argv) => {
      if (argv.namespace !== undefined && argv.target === undefined) throw new Error("--namespace is a namespace of the target --target names.");
      return true;
    });
}

function changesOf(argv: Record<string, unknown>): StageChanges {
  return {
    ...(argv.name !== undefined ? { name: argv.name as string } : {}),
    ...(argv.slug !== undefined ? { slug: argv.slug as string } : {}),
    ...(argv.target !== undefined ? { target: argv.target as string } : {}),
    ...(argv.namespace !== undefined ? { namespace: argv.namespace as string } : {}),
    ...(argv.protected !== undefined ? { protected: argv.protected as boolean } : {}),
  };
}

export const stagesCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("stages <command>", "List, create, change, move, delete and order the project's stages, and choose its default", (y) =>
    y
      .command(
        "list",
        "The project's stages in order, its default, and the stages the marker sends elsewhere",
        (yy) => yy,
        (argv) => context.run(() => listStages(context.session({ ...(argv as DeployArgv), stage: undefined }))),
      )
      .command(
        "create <name>",
        "Append a stage, with an environment for every app; it becomes the default only if it is the first",
        (yy) => stageOptions(yy.positional("name", { type: "string", demandOption: true, describe: "Its display name; its slug is derived from it when left out" }), false),
        (argv) => context.run(() => createStage(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.name as string, changesOf({ ...argv, name: undefined }))),
      )
      .command(
        "default <stage>",
        "Make a stage the project's default: what every command without -s acts on",
        (yy) => yy.positional("stage", { type: "string", demandOption: true, describe: "The stage, by its slug or id" }),
        (argv) => context.run(() => setDefaultStage(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.stage as string)),
      )
      .command(
        "update <stage>",
        "Change a stage; protecting the default leaves the project without one",
        (yy) =>
          stageOptions(yy.positional("stage", { type: "string", demandOption: true, describe: "The stage, by its slug or id" }), true).check((argv) => {
            if (["name", "slug", "target", "protected"].every((key) => argv[key] === undefined)) throw new Error("Give --name, --slug, --target or --protected.");
            return true;
          }),
        (argv) => context.run(() => updateStage(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.stage as string, changesOf(argv))),
      )
      .command(
        "move <stage>",
        "Move a stage and every app in it to another target, their addresses unchanged",
        (yy) =>
          yy
            .positional("stage", { type: "string", demandOption: true, describe: "The stage, by its slug or id" })
            .option("target", { type: "string", requiresArg: true, demandOption: true, describe: "The target to move it to, by its id or name" })
            .option("wait", { type: "boolean", default: true, describe: "Follow the moves until nothing more moves by itself; --no-wait returns once the move has begun" }),
        (argv) => context.run(() => moveStage(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.stage as string, { target: argv.target as string, noWait: !(argv.wait as boolean) })),
      )
      .command(
        "delete <stage>",
        "Delete a stage no app runs in",
        (yy) => yy.positional("stage", { type: "string", demandOption: true, describe: "The stage, by its slug or id" }),
        (argv) => context.run(() => deleteStage(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.stage as string)),
      )
      .command(
        "reorder <stages..>",
        "Put the project's stages in a new order: every stage, first to last",
        (yy) => yy.positional("stages", { type: "string", array: true, describe: "Every stage, by its slug or id" }),
        (argv) => context.run(() => reorderStages(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.stages as string[])),
      )
      .demandCommand(1, "Specify a stages subcommand (list, create, default, update, move, delete, reorder)"),
  );
