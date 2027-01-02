import type { Id, Member, Project, Role, Stage, UpdateMember } from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import type { Argv } from "yargs";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import type { DeployArgv, DeployCommandRegistration } from "./deploy-command-options.js";
import { allPages, type DeploySession } from "./deploy-session.js";
import { stageLimitText, stagesNamedBy } from "./deploy-stage-limit.js";

/** `telo deploy members`: the accounts that have a role in the command's project. */

type MemberRequest = "listMembers" | "addMember" | "updateMember" | "removeMember";

/** The command's project, at a host that serves the request. */
async function membersProject(session: DeploySession, request: MemberRequest): Promise<{ controlPlane: ControlPlane; project: Project }> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  controlPlane.requireFeatures(request);
  return { controlPlane, project: (await session.project(destination))! };
}

function scope(controlPlane: ControlPlane, project: Project): Record<string, unknown> {
  return { controlPlane: controlPlane.address, project: { id: project.id, slug: project.slug } };
}

function memberLine(member: Member, stages: readonly Stage[]): string {
  return [member.accountId, member.name, member.email, member.role, stageLimitText(member.stages, stages), member.status === "active" ? "" : `(${member.status})`]
    .filter(Boolean)
    .join("  ");
}

export async function listMembers(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await membersProject(session, "listMembers");
  const members = await allPages((cursor) =>
    controlPlane.call("listMembers", { path: { project: project.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body),
  );
  const stages = await stagesNamedBy(session, controlPlane, project, members.map((member) => member.stages));
  for (const member of members) output().line(memberLine(member, stages));
  output().emit({ ok: true, ...scope(controlPlane, project), members });
}

/** `stages` are read before the change: a read failing after it would report a failure of what happened. */
function printMember(controlPlane: ControlPlane, project: Project, member: Member, stages: readonly Stage[]): void {
  output().line(memberLine(member, stages));
  output().emit({ ok: true, ...scope(controlPlane, project), member });
}

export async function addMember(session: DeploySession, accountId: Id, options: { role: Role; allowStages: readonly string[] }, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await membersProject(session, "addMember");
  const stages = await session.stagesNamed(controlPlane, project, options.allowStages);
  const body = { accountId, role: options.role, ...(stages.length ? { stages: stages.map((stage) => stage.id) } : {}) };
  const { body: member } = await controlPlane.call("addMember", { path: { project: project.id }, body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) });
  printMember(controlPlane, project, member, stages);
}

export interface MemberChanges {
  readonly role?: Role;
  readonly allowStages: readonly string[];
  /** Lifts the stage limit. */
  readonly allStages: boolean;
}

export async function updateMember(session: DeploySession, accountId: Id, changes: MemberChanges, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await membersProject(session, "updateMember");
  const named = await session.stagesNamed(controlPlane, project, changes.allowStages);
  const limit = changes.allStages ? null : named.length ? named.map((stage) => stage.id) : undefined;
  // A role changed alone keeps the limit, which no name on the line says.
  const stages = limit === undefined ? await session.stages(controlPlane, project) : named;
  const body: UpdateMember = { ...(changes.role !== undefined ? { role: changes.role } : {}), ...(limit !== undefined ? { stages: limit } : {}) };
  const { body: member } = await controlPlane.call("updateMember", { path: { project: project.id, account: accountId }, body, ...(signal ? { signal } : {}) });
  printMember(controlPlane, project, member, stages);
}

export async function removeMember(session: DeploySession, accountId: Id, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await membersProject(session, "removeMember");
  await controlPlane.call("removeMember", { path: { project: project.id, account: accountId }, ...(signal ? { signal } : {}) });
  output().errLine(`  removed ${accountId} from ${project.slug}`);
  output().emit({ ok: true, ...scope(controlPlane, project), removed: accountId });
}

const ROLE = { type: "string", choices: ["viewer", "deployer", "admin"], requiresArg: true, describe: "Their role in the project: viewer, deployer or admin" } as const;
const ALLOW_STAGE = { type: "string", array: true, requiresArg: true, describe: "Only this stage, by its slug or id, and a viewer in every other; naming a protected one admits them; repeat it" } as const;

function accountPositional(yargs: Argv): Argv {
  return yargs.positional("account", { type: "string", demandOption: true, describe: "The account's id (acc_…), which `telo auth status` shows its owner" });
}

const namesOf = (value: unknown): string[] => ((value as unknown[] | undefined) ?? []).map(String);

export const membersCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("members <command>", "List, add, change and remove the project's members", (y) =>
    y
      .command(
        "list",
        "The project's members, their roles and the stages they are limited to",
        (yy) => yy,
        (argv) => context.run(() => listMembers(context.session(argv as DeployArgv))),
      )
      .command(
        "add <account>",
        "Make an account a member of the project",
        (yy) => accountPositional(yy).option("role", { ...ROLE, demandOption: true }).option("allow-stage", ALLOW_STAGE),
        (argv) => context.run(() => addMember(context.session(argv as DeployArgv), argv.account as string, { role: argv.role as Role, allowStages: namesOf(argv.allowStage) })),
      )
      .command(
        "update <account>",
        "Change a member's role or stage limit; what is not given stays",
        (yy) =>
          accountPositional(yy)
            .option("role", ROLE)
            .option("allow-stage", ALLOW_STAGE)
            .option("all-stages", { type: "boolean", describe: "Lift the stage limit" })
            .check((argv) => {
              if (argv.allStages && argv.allowStage !== undefined) throw new Error("--all-stages lifts the stage limit; it does not go with --allow-stage.");
              if (argv.role === undefined && argv.allowStage === undefined && !argv.allStages) throw new Error("Give --role, --allow-stage or --all-stages.");
              return true;
            }),
        (argv) =>
          context.run(() =>
            updateMember(context.session(argv as DeployArgv), argv.account as string, {
              ...(argv.role !== undefined ? { role: argv.role as Role } : {}),
              allowStages: namesOf(argv.allowStage),
              allStages: argv.allStages === true,
            }),
          ),
      )
      .command(
        "remove <account>",
        "Remove a member from the project; anybody may remove themselves",
        (yy) => accountPositional(yy),
        (argv) => context.run(() => removeMember(context.session(argv as DeployArgv), argv.account as string)),
      )
      .demandCommand(1, "Specify a members subcommand (list, add, update, remove)"),
  );
