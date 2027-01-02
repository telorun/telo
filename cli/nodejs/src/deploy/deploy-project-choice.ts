import type { Project } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import { DeployCanceled, DeployError } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import type { DeployDestination, DeploySession } from "./deploy-session.js";
import { isSlug, slugOf } from "./deploy-slug.js";

/**
 * Which project a deploy goes to. One that is created is named by a person: `--project`, or an
 * answer at the terminal — never derived from where the deploy is run.
 */

export type ProjectChoice = { readonly existing: Project } | { readonly create: { readonly name: string; readonly slug: string } };

export interface ProjectChoiceRequest {
  readonly session: DeploySession;
  readonly controlPlane: ControlPlane;
  readonly destination: DeployDestination;
  /** The app's slug, as the question names it. */
  readonly app: string;
  /** `--create`. */
  readonly create: boolean;
  readonly holdsApp: (project: Project) => Promise<boolean>;
  /** Null where nobody is at a terminal. */
  readonly prompts: DeployPrompts | null;
  readonly signal?: AbortSignal;
}

export async function chooseProject({ session, controlPlane, destination, app, create, holdsApp, prompts, signal }: ProjectChoiceRequest): Promise<ProjectChoice> {
  if (destination.project !== null) {
    const found = await session.project(destination, { allowUnknownSlug: true });
    return found ? { existing: found } : { create: { name: destination.project, slug: destination.project } };
  }
  const projects = await session.projects(controlPlane);
  if (!prompts) {
    if (projects.length === 0) {
      const address = destination.address;
      throw new DeployError(
        "ERR_DEPLOY_PROJECT_REQUIRED",
        destination.projectRequired
          ? `Nothing was created: ${destination.from} sends this stage to ${address} and names no project there. Name one with --project <slug>, and pass --create to have it created.`
          : `Nothing was created: no project is named for ${address}. Name one with --project <slug>, and pass --create to have it created.`,
        { controlPlane: address },
      );
    }
    // The only project, else the refusal naming them or the marker that chose none.
    return { existing: (await session.project(destination))! };
  }
  if (projects.length === 0) {
    controlPlane.requireFeatures("createProject");
    return { create: await askNewProject(prompts) };
  }
  // A project is never chosen for a stage the marker sends to a control plane of its own.
  const only = projects.length === 1 && !destination.projectRequired ? projects[0]! : undefined;
  if (only && (create || (await holdsApp(only)))) return { existing: only };
  const offersNew = await mayCreateProject(controlPlane, signal);
  // Where no other can be made, the confirmation of what the deploy creates names the project.
  if (only && !offersNew) return { existing: only };
  const chosen = await prompts.choose(`Which project should ${app} go to?`, [...projects.map((project) => project.slug), ...(offersNew ? ["a new project"] : [])]);
  if (chosen === null) throw canceled();
  return chosen < projects.length ? { existing: projects[chosen]! } : { create: await askNewProject(prompts) };
}

/** Whether this credential may create a project: as the host says, else an admin limited to nothing. */
async function mayCreateProject(controlPlane: ControlPlane, signal: AbortSignal | undefined): Promise<boolean> {
  if (!controlPlane.supports("projects.create")) return false;
  const { body } = await controlPlane.call("getAccess", signal ? { signal } : {});
  if (body.canCreateProjects !== undefined) return body.canCreateProjects;
  return body.role === "admin" && body.projects === null && body.stages === null;
}

async function askNewProject(prompts: DeployPrompts): Promise<{ name: string; slug: string }> {
  const name = await askUntil(prompts, "Project name", (answer) => answer !== "" && answer.length <= 100, (answer) =>
    answer.length > 100 ? "  a project name has at most 100 characters" : undefined,
  );
  const derived = slugOf(name);
  return { name, slug: derived || (await askUntil(prompts, "Short name (lowercase letters, digits and dashes)", isSlug)) };
}

/** Asks until `accepts` takes the trimmed answer; `reasonOf` names why a refused one was, printed before asking again. */
async function askUntil(
  prompts: DeployPrompts,
  label: string,
  accepts: (answer: string) => boolean,
  reasonOf?: (answer: string) => string | undefined,
): Promise<string> {
  for (;;) {
    const answer = await prompts.ask(label, false);
    if (answer === null) throw canceled();
    if (accepts(answer.trim())) return answer.trim();
    const reason = reasonOf?.(answer.trim());
    if (reason !== undefined) output().errLine(reason);
  }
}

function canceled(): DeployCanceled {
  return new DeployCanceled("Nothing was created or deployed.");
}
