import type { NeedOffering, Project } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import { withApp, withStage, type DeployArgv, type DeployCommandRegistration } from "./deploy-command-options.js";
import { DeployInvocationRefused, notFound } from "./deploy-error.js";
import { hostControlPlane } from "./deploy-targets.js";
import { allPages, type DeploySession } from "./deploy-session.js";

/**
 * `telo deploy offerings`: the provisioner applications a host registers to supply the needs its
 * apps declare. Projects are named by slug here and carried by id; an offering is named by its
 * name here and found by listing, since the host's ids are not what a person types.
 */

/** Who may make new claims from an offering, as the command line says it. */
export type Audience = { readonly kind: "projects"; readonly projects: readonly string[] } | { readonly kind: "all" } | { readonly kind: "closed" };

/** The audience `offerings update` names, or why it names none or several. */
export function audienceOf(options: { readonly allowProject?: readonly string[]; readonly allProjects?: boolean; readonly closed?: boolean }): Audience | { readonly problem: string } {
  const given: Audience[] = [];
  if (options.allowProject !== undefined && options.allowProject.length > 0) given.push({ kind: "projects", projects: options.allowProject });
  if (options.allProjects) given.push({ kind: "all" });
  if (options.closed) given.push({ kind: "closed" });
  return given.length === 1 ? given[0]! : { problem: "Give one of --allow-project, --all-projects or --closed." };
}

/** The projects an offering is open to, as the host's ids; each named by slug or id. */
async function projectIdsOf(controlPlane: ControlPlane, session: DeploySession, names: readonly string[]): Promise<string[]> {
  const projects = await session.projects(controlPlane);
  return names.map((name) => (projects.find((project) => project.slug === name || project.id === name) ?? missingProject(controlPlane, name)).id);
}

function missingProject(controlPlane: ControlPlane, name: string): never {
  throw notFound(controlPlane.address, `There is no project '${name}' that this credential may see.`);
}

async function allOfferings(controlPlane: ControlPlane, signal?: AbortSignal): Promise<NeedOffering[]> {
  return allPages((cursor) => controlPlane.call("listNeedOfferings", { query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
}

async function offeringNamed(controlPlane: ControlPlane, name: string, signal?: AbortSignal): Promise<NeedOffering> {
  const offerings = await allOfferings(controlPlane, signal);
  const found = offerings.find((offering) => offering.name === name);
  if (!found) throw notFound(controlPlane.address, `There is no offering named '${name}' (${offerings.map((offering) => offering.name).join(", ") || "there are none"}).`);
  return found;
}

/** Where an offering runs, by the names a person knows; an id where the host no longer lists the thing. */
interface Place {
  readonly app: string;
  readonly stage: string;
  readonly target: string;
  /** The slugs of the projects it is open to; null for every project. */
  readonly projects: readonly string[] | null;
}

async function placesOf(session: DeploySession, controlPlane: ControlPlane, offerings: readonly NeedOffering[], signal?: AbortSignal): Promise<Map<string, Place>> {
  const projects = await session.projects(controlPlane);
  const apps = new Map<string, Map<string, string>>();
  const stages = new Map<string, Map<string, string>>();
  const namesIn = async (project: Project, held: typeof apps, read: () => Promise<readonly { id: string; slug: string }[]>): Promise<Map<string, string>> => {
    if (!held.has(project.id)) held.set(project.id, new Map((await read()).map((one) => [one.id, one.slug])));
    return held.get(project.id)!;
  };
  const places = new Map<string, Place>();
  for (const offering of offerings) {
    const environment = (await controlPlane.call("getEnvironment", { path: { environment: offering.environmentId }, ...(signal ? { signal } : {}) })).body;
    const project = projects.find((one) => one.id === environment.projectId);
    const app = project ? (await namesIn(project, apps, () => session.apps(controlPlane, project))).get(environment.appId) : undefined;
    const stage = project ? (await namesIn(project, stages, () => session.stages(controlPlane, project))).get(environment.stageId) : undefined;
    const target = controlPlane.supports("targets") ? (await controlPlane.call("getTarget", { path: { target: offering.targetId }, ...(signal ? { signal } : {}) })).body.name : offering.targetId;
    places.set(offering.id, {
      app: app ?? environment.appId,
      stage: stage ?? environment.stageId,
      target,
      projects: offering.allowedProjectIds === null ? null : offering.allowedProjectIds.map((id) => projects.find((one) => one.id === id)?.slug ?? id),
    });
  }
  return places;
}

/** `postgres/DatabaseAccess`: the last segment of the module's location, and the need type's name. */
function typeText(type: NonNullable<NeedOffering["type"]>): string {
  return `${type.module.split("/").pop()}/${type.name}`;
}

function openTo(place: Place, closed: string): string {
  if (place.projects === null) return "open to all projects";
  return place.projects.length === 0 ? closed : `open to ${place.projects.join(", ")}`;
}

/** Before the host has had its first answer from the provisioner: nothing is known of what it supplies. */
function unanswered(offering: NeedOffering): boolean {
  return offering.type === null && offering.message === null;
}

function unavailableText(offering: NeedOffering): string | null {
  if (offering.available) return offering.message;
  return offering.message === null ? "unavailable" : `unavailable: ${offering.message}`;
}

/** One offering after it is made or changed: its name, where it runs, and what is known of it. Changed, the audience is what the change is, so it is always said. */
export function offeringLine(offering: NeedOffering, place: Place, after: "create" | "update" = "create"): string {
  const tail = after === "create" && unanswered(offering) ? "reading what it supplies" : openTo(place, "closed to new claims");
  return [offering.name, `${place.app} · ${place.stage}`, place.target, tail].join("  ");
}

/** The offerings, oldest first, in columns: name, app and stage, target, then what is known of each. */
export function offeringLines(offerings: readonly NeedOffering[], places: ReadonlyMap<string, Place>): string[] {
  const rows = offerings.map((offering) => {
    const place = places.get(offering.id)!;
    const tail = [
      unanswered(offering) ? "reading what it supplies" : offering.type === null ? null : typeText(offering.type),
      offering.version,
      offering.features !== null && offering.features.length > 0 ? `features ${offering.features.join(", ")}` : null,
      openTo(place, "closed"),
      unavailableText(offering),
    ].filter((part): part is string => part !== null);
    return { head: [offering.name, `${place.app} · ${place.stage}`, place.target], tail };
  });
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => row.head[column]!.length)));
  return rows.map((row) => [...row.head.map((text, column) => text.padEnd(widths[column]!)), ...row.tail].join("  "));
}

export async function createOffering(session: DeploySession, name: string, operand: string, options: { allowProject?: readonly string[] }, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("createNeedOffering");
  const located = await session.locate(operand);
  const allowedProjectIds = options.allowProject === undefined ? undefined : await projectIdsOf(controlPlane, session, options.allowProject);
  const { body: offering } = await controlPlane.call("createNeedOffering", {
    body: { name, environmentId: located.environment.id, ...(allowedProjectIds !== undefined ? { allowedProjectIds } : {}) },
    ...(signal ? { signal } : {}),
  });
  const place = (await placesOf(session, controlPlane, [offering], signal)).get(offering.id)!;
  output().line(offeringLine(offering, place));
  output().emit({ ok: true, controlPlane: controlPlane.address, offering, ...place });
}

export async function listOfferings(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const offerings = await allOfferings(controlPlane, signal);
  const places = await placesOf(session, controlPlane, offerings, signal);
  for (const line of offeringLines(offerings, places)) output().line(line);
  output().emit({ ok: true, controlPlane: controlPlane.address, offerings: offerings.map((offering) => ({ ...offering, ...places.get(offering.id)! })) });
}

export async function updateOffering(session: DeploySession, name: string, audience: Audience, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("updateNeedOffering");
  const offering = await offeringNamed(controlPlane, name, signal);
  const allowedProjectIds = audience.kind === "all" ? null : audience.kind === "closed" ? [] : await projectIdsOf(controlPlane, session, audience.projects);
  const { body: updated } = await controlPlane.call("updateNeedOffering", { path: { offering: offering.id }, body: { allowedProjectIds }, ...(signal ? { signal } : {}) });
  const place = (await placesOf(session, controlPlane, [updated], signal)).get(updated.id)!;
  output().line(offeringLine(updated, place, "update"));
  output().emit({ ok: true, controlPlane: controlPlane.address, offering: updated, ...place });
}

export async function deleteOffering(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("deleteNeedOffering");
  const offering = await offeringNamed(controlPlane, name, signal);
  await controlPlane.call("deleteNeedOffering", { path: { offering: offering.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  deleted ${offering.name}`);
  output().emit({ ok: true, controlPlane: controlPlane.address, offering: { id: offering.id, name: offering.name } });
}

export const offeringsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("offerings <command>", "Register, list, restrict and remove the applications a host supplies needs through", (y) =>
    y
      .command(
        "create <name> <app>",
        "Register the app's environment, which serves the provisioner protocol, as the offering of a need type",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("name", { type: "string", demandOption: true, describe: "The offering's name: a lowercase DNS label of at most 24 characters, unique on the host" })
            .option("allow-project", { type: "string", array: true, nargs: 1, requiresArg: true, describe: "A project, by slug, that may make new claims from it; repeat for each. Every project when left out" }),
        (argv) =>
          context.run(() =>
            createOffering(context.session(argv as DeployArgv), argv.name as string, argv.app as string, { ...(argv.allowProject !== undefined ? { allowProject: argv.allowProject as string[] } : {}) }),
          ),
      )
      .command(
        "list",
        "The host's offerings, oldest first: where each runs, what it supplies, who it is open to, and why it is unavailable",
        (yy) => yy,
        (argv) => context.run(() => listOfferings(context.session(argv as DeployArgv))),
      )
      .command(
        "update <name>",
        "Replace the projects an offering is open to, open it to every project, or close it to new claims",
        (yy) =>
          yy
            .positional("name", { type: "string", demandOption: true, describe: "The offering's name" })
            .option("allow-project", { type: "string", array: true, nargs: 1, requiresArg: true, describe: "A project, by slug, that may make new claims from it; repeat for each" })
            .option("all-projects", { type: "boolean", describe: "Open it to every project" })
            .option("closed", { type: "boolean", describe: "Close it to new claims; the claims it holds stay" })
            .check((argv) => {
              const audience = audienceOf({ allowProject: argv.allowProject as string[] | undefined, allProjects: argv.allProjects as boolean | undefined, closed: argv.closed as boolean | undefined });
              if ("problem" in audience) throw new Error(audience.problem);
              return true;
            }),
        (argv) =>
          context.run(async () => {
            const audience = audienceOf({ allowProject: argv.allowProject as string[] | undefined, allProjects: argv.allProjects as boolean | undefined, closed: argv.closed as boolean | undefined });
            if ("problem" in audience) throw new DeployInvocationRefused(audience.problem);
            await updateOffering(context.session(argv as DeployArgv), argv.name as string, audience);
          }),
      )
      .command(
        "delete <name>",
        "Remove an offering that holds no claims, detached ones included",
        (yy) => yy.positional("name", { type: "string", demandOption: true, describe: "The offering's name" }),
        (argv) => context.run(() => deleteOffering(context.session(argv as DeployArgv), argv.name as string)),
      )
      .demandCommand(1, "Specify an offerings subcommand (create, list, update, delete)"),
  );
