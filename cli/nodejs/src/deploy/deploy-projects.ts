import { editDeployMarker } from "@telorun/analyzer";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { output } from "../output.js";
import { findWorkspaceRoot, WORKSPACE_FILENAME } from "../workspace-marker.js";
import type { DeployArgv, DeployCommandRegistration } from "./deploy-command-options.js";
import { namingOffered, placementOf } from "./deploy-placement.js";
import type { DeploySession } from "./deploy-session.js";
import { DEPLOY_LINK_FILE, DEPLOY_LINK_VERSION, DeploySettingsError, type DeployLink } from "./deploy-settings.js";
import { slugOf } from "./deploy-slug.js";

/** `telo deploy projects`: the projects a credential sees, making one, and linking a directory to one. */

export async function listProjects(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  void signal;
  const projects = await session.projects(controlPlane);
  for (const project of projects) {
    const linked = destination.project === project.id || destination.project === project.slug;
    output().line(`${project.slug}  ${project.id}  ${project.name}  ${project.role}${linked ? `  (${destination.from})` : ""}`);
  }
  output().emit({ ok: true, controlPlane: controlPlane.address, projects });
}

export async function createProject(session: DeploySession, name: string, options: { slug?: string; stage?: string; target?: string }, signal?: AbortSignal): Promise<void> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  controlPlane.requireFeatures("createProject");
  const placement = options.target === undefined ? undefined : await placementOf(controlPlane, options.target, null, signal);
  const body = {
    name,
    ...(options.slug !== undefined ? { slug: options.slug } : {}),
    ...(placement ? { placement } : {}),
    ...(options.stage !== undefined ? { stage: { name: options.stage } } : {}),
  };
  const { body: project } = await namingOffered(controlPlane, null, options.target, signal, () =>
    controlPlane.call("createProject", { body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) }),
  );
  output().line(`${project.slug}  ${project.id}  ${project.name}`);
  output().errLine(`  link a directory to it with telo deploy projects link ${project.slug}`);
  output().emit({ ok: true, controlPlane: controlPlane.address, project });
}

/**
 * Links the working directory to a project: inside a workspace the marker's `deploy:` block is
 * edited in place; anywhere else `.telo/deploy.json` is written. A marker is never created, since
 * one moves where every `telo run` below it reads env files and keeps state.
 */
export async function linkProject(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  void signal;
  const project = operand === undefined ? (await session.project({ ...destination, projectRequired: false }))! : await session.project({ ...destination, project: operand, projectRequired: false });
  const root = findWorkspaceRoot(session.cwd);
  let file: string;
  if (root !== undefined) {
    file = path.join(root, WORKSPACE_FILENAME);
    const text = fs.readFileSync(file, "utf8");
    let edited: string;
    try {
      edited = editDeployMarker(text, { deploy: { controlPlane: controlPlane.address, project: project!.id } });
    } catch (error) {
      throw new DeploySettingsError(file, [(error as Error).message]);
    }
    fs.writeFileSync(file, edited);
  } else {
    file = path.join(session.cwd, DEPLOY_LINK_FILE);
    const link: DeployLink = { version: DEPLOY_LINK_VERSION, controlPlane: controlPlane.address, project: project!.id };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(link, null, 2)}\n`);
  }
  output().errLine(`  linked to ${project!.slug} (${project!.id}) at ${controlPlane.address}: wrote ${path.relative(session.cwd, file) || file}`);
  output().emit({ ok: true, controlPlane: controlPlane.address, project: { id: project!.id, slug: project!.slug }, file });
}

export const projectsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("projects <command>", "List and create projects, and link a directory to one", (y) =>
    y
      .command(
        "list",
        "The projects the credential sees at the control plane",
        (yy) => yy,
        (argv) => context.run(() => listProjects(context.session(argv as DeployArgv))),
      )
      .command(
        "create <name>",
        "Create a project and its first stage, which is its default",
        (yy) =>
          yy
            .positional("name", { type: "string", demandOption: true, describe: "Its display name; its slug is derived from it when left out" })
            .option("slug", { type: "string", requiresArg: true, describe: "The name it is addressed by" })
            .option("stage", { type: "string", requiresArg: true, describe: "Its first stage's name; Production when left out" })
            .option("target", { type: "string", requiresArg: true, describe: "The target, by its id or name, its first stage runs on" })
            .check((argv) => {
              if (argv.slug === undefined && slugOf(argv.name as string) === "") throw new Error(`The name '${argv.name as string}' gives no slug: pass --slug <slug> (lowercase letters, digits and dashes).`);
              return true;
            }),
        (argv) =>
          context.run(() =>
            createProject(context.session({ ...(argv as DeployArgv), stage: undefined }), argv.name as string, {
              ...(argv.slug !== undefined ? { slug: argv.slug as string } : {}),
              ...(argv.stage !== undefined ? { stage: argv.stage as string } : {}),
              ...(argv.target !== undefined ? { target: argv.target as string } : {}),
            }),
          ),
      )
      .command(
        "link [project]",
        "Link this directory to a project: the workspace's marker, else .telo/deploy.json",
        (yy) => yy.positional("project", { type: "string", describe: "The project, by its slug or id; the only one the credential sees when left out" }),
        (argv) => context.run(() => linkProject(context.session(argv as DeployArgv), argv.project as string | undefined)),
      )
      .demandCommand(1, "Specify a projects subcommand (list, create, link)"),
  );
