import { decodeToken, TokenError, type Invitation, type InvitationOffer, type Project, type Role, type Stage, type TokenContent } from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import type { PromptInput } from "../application-input-prompt.js";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import { connectWithAccount, DEPLOY_TOKEN_ENV, environmentToken, type DeployAccess } from "./control-plane-connection.js";
import type { DeployArgv, DeployCommandRegistration } from "./deploy-command-options.js";
import { DeployCanceled, DeployError, DeployInvocationRefused } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { allPages, type DeploySession } from "./deploy-session.js";
import { stageLimitText, stagesNamedBy } from "./deploy-stage-limit.js";

/** `telo deploy invitations`: the links that add a person to a project, and accepting one. */

type InvitationRequest = "listInvitations" | "createInvitation";

/** The command's project, at a host that serves the request. */
async function invitingProject(session: DeploySession, request: InvitationRequest): Promise<{ controlPlane: ControlPlane; project: Project }> {
  const destination = await session.destination(undefined);
  const controlPlane = await session.controlPlane(destination.address);
  controlPlane.requireFeatures(request);
  return { controlPlane, project: (await session.project(destination))! };
}

function scope(controlPlane: ControlPlane, project: Project): Record<string, unknown> {
  return { controlPlane: controlPlane.address, project: { id: project.id, slug: project.slug } };
}

function invitationLine(invitation: Invitation, stages: readonly Stage[]): string {
  return [
    invitation.id,
    invitation.role,
    stageLimitText(invitation.stages, stages),
    `by ${invitation.createdBy.name ?? invitation.createdBy.id}`,
    `until ${invitation.expiresAt}`,
  ].join("  ");
}

/**
 * Makes an invitation and shows it this once: its link alone on stdout, or its token where the host
 * serves no page. Nothing is read between the two, since a failed read would lose the link.
 */
export async function createInvitation(session: DeploySession, options: { role: Role; allowStages: readonly string[] }, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await invitingProject(session, "createInvitation");
  const stages = await session.stagesNamed(controlPlane, project, options.allowStages);
  const body = { role: options.role, ...(stages.length ? { stages: stages.map((stage) => stage.id) } : {}) };
  const { body: created } = await controlPlane.call("createInvitation", { path: { project: project.id }, body, ...(signal ? { signal } : {}) });
  const { record, token, url } = created;
  const days = Math.round((Date.parse(record.expiresAt) - Date.parse(record.createdAt)) / 86_400_000);
  output().line(url ?? token);
  output().errLine(
    `  invites one person to ${project.slug} as ${record.role}${record.stages === null ? "" : ` in ${stageLimitText(record.stages, stages)}`}, within ${days} days; shown once`,
  );
  output().emit({ ok: true, ...scope(controlPlane, project), token, url, record });
}

export async function listInvitations(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const { controlPlane, project } = await invitingProject(session, "listInvitations");
  const invitations = await allPages((cursor) =>
    controlPlane.call("listInvitations", { path: { project: project.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body),
  );
  const stages = await stagesNamedBy(session, controlPlane, project, invitations.map((invitation) => invitation.stages));
  for (const invitation of invitations) output().line(invitationLine(invitation, stages));
  output().emit({ ok: true, ...scope(controlPlane, project), invitations });
}

/** The request names the invitation alone, so no project is looked up. */
export async function revokeInvitation(session: DeploySession, id: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await session.controlPlane((await session.destination(undefined)).address);
  await controlPlane.call("revokeInvitation", { path: { invitation: id }, ...(signal ? { signal } : {}) });
  output().errLine(`  revoked ${id}`);
  output().emit({ ok: true, controlPlane: controlPlane.address, revoked: id });
}

const LINK_FRAGMENT = "#invitation=";

/**
 * The token of what a person was sent: a link, of which only the token is taken, or the token
 * itself. The host it goes to is the one the token names, wherever the link's page is. The refusal
 * never quotes what was given.
 */
function invitationOf(given: string): { token: string; content: TokenContent } {
  const text = given.trim();
  const fragment = URL.canParse(text) ? new URL(text).hash : "";
  const token = fragment.startsWith(LINK_FRAGMENT) ? fragment.slice(LINK_FRAGMENT.length) : text;
  const invalid = new DeployError("ERR_DEPLOY_INVITATION_INVALID", "That is no invitation: give the link you were sent, or its token, tpi_ and what follows.");
  let content: TokenContent;
  try {
    content = decodeToken(token);
  } catch (error) {
    if (!(error instanceof TokenError)) throw error;
    throw invalid;
  }
  if (content.kind !== "project-invitation") throw invalid;
  return { token, content };
}

async function readAll(input: PromptInput): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** `Ana invites you to Shop as deployer in Staging. Accept?` */
function offerQuestion(offer: InvitationOffer): string {
  const where = offer.stageNames === null ? "" : ` in ${offer.stageNames.join(", ") || "no stage"}`;
  return `${offer.invitedBy.name ?? offer.invitedBy.id} invites you to ${offer.projectName} as ${offer.role}${where}. Accept?`;
}

/** Whether `deploy-credentials.json` keeps a deploy token for the host; read before a join, so an unreadable file refuses it with nothing done. */
async function keepsDeployToken(address: string, access: DeployAccess): Promise<boolean> {
  return access.credentials !== null && (await access.credentials.read()).controlPlanes[address] !== undefined;
}

/** Says where a deploy token goes before the account that just joined, as later commands would not find the project with it. */
function noteDeployTokens(address: string, project: Project, keptDeployToken: boolean, access: DeployAccess): void {
  const out = output();
  try {
    if (environmentToken(address, access.env) !== undefined) {
      out.errLine(`  ${DEPLOY_TOKEN_ENV} goes before your account at ${address}: unset it to work on ${project.name}`);
    }
  } catch (error) {
    // Accepting sends the variable nowhere, so what it holds does not fail this command; later ones refuse it.
    if (!(error instanceof DeployError) || error.code !== "ERR_DEPLOY_TOKEN_INVALID") throw error;
    out.errLine(`${out.stderr.warn("warning")}  ${error.message} Later commands refuse it.`);
  }
  if (keptDeployToken) {
    out.errLine(`  the deploy token kept for ${address} goes before your account: run \`telo auth login ${address}\` to replace it`);
  }
}

export interface AcceptDependencies {
  readonly access: DeployAccess;
  /** Null where nobody is at a terminal. */
  readonly prompts: DeployPrompts | null;
  /** Standard input, read whole when it is no terminal. */
  readonly input: PromptInput;
  readonly signal?: AbortSignal;
}

/**
 * Accepts an invitation as the account signed in at the host its token names. Asked at the terminal,
 * the offer is shown and confirmed first; given on standard input, nothing is asked.
 */
export async function acceptInvitation({ access, prompts, input, signal }: AcceptDependencies): Promise<void> {
  const piped = input.isTTY !== true;
  if (!piped && !prompts) throw new DeployInvocationRefused("Nobody is at a terminal to ask for the invitation: give it on standard input.");
  let given: string;
  if (piped) given = await readAll(input);
  else {
    const answer = await prompts!.ask("Invitation", true, { unmarked: true });
    if (answer === null) throw new DeployCanceled("Nothing was accepted.");
    given = answer;
  }
  const { token, content } = invitationOf(given);
  const controlPlane = await connectWithAccount(content.address, content.ca, access, signal);
  controlPlane.requireFeatures("acceptInvitation");
  const request = { body: { token }, ...(signal ? { signal } : {}) };
  if (!piped) {
    const { body: offer } = await controlPlane.call("readInvitation", request);
    if (!(await prompts!.confirm(offerQuestion(offer), false))) throw new DeployCanceled("Nothing was accepted.");
  }
  const keptDeployToken = await keepsDeployToken(controlPlane.address, access);
  const { body: project } = await controlPlane.call("acceptInvitation", { ...request, idempotencyKey: randomUUID() });
  output().line(`${project.slug}  ${project.id}  ${project.name}`);
  noteDeployTokens(controlPlane.address, project, keptDeployToken, access);
  output().emit({ ok: true, ...scope(controlPlane, project) });
}

export const invitationsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("invitations <command>", "Invite people to the project, and accept an invitation", (y) =>
    y
      .command(
        "create",
        "Make an invitation to the project and show it once: it works once, for 7 days",
        (yy) =>
          yy
            .option("role", { type: "string", choices: ["viewer", "deployer", "admin"], requiresArg: true, demandOption: true, describe: "The role it gives: viewer, deployer or admin" })
            .option("allow-stage", { type: "string", array: true, requiresArg: true, describe: "Only this stage, by its slug or id, and a viewer in every other; naming a protected one admits them; repeat it" }),
        (argv) =>
          context.run(() =>
            createInvitation(context.session(argv as DeployArgv), { role: argv.role as Role, allowStages: ((argv.allowStage as unknown[] | undefined) ?? []).map(String) }),
          ),
      )
      .command(
        "list",
        "The invitations that can still be accepted",
        (yy) => yy,
        (argv) => context.run(() => listInvitations(context.session(argv as DeployArgv))),
      )
      .command(
        "revoke <id>",
        "End an invitation at once",
        (yy) => yy.positional("id", { type: "string", demandOption: true, describe: "The invitation's id (inv_…)" }),
        (argv) => context.run(() => revokeInvitation(context.session(argv as DeployArgv), argv.id as string)),
      )
      .command(
        "accept",
        "Join a project as the account signed in: asks for the link or token, or reads it from standard input",
        (yy) =>
          yy
            .hide("project")
            .hide("control-plane")
            .check((argv) => {
              if (argv.project !== undefined || argv.controlPlane !== undefined) {
                throw new Error("The invitation names its control plane and project; --project and --control-plane do not go with accept.");
              }
              return true;
            }),
        (argv) =>
          context.run(() => acceptInvitation({ access: context.session(argv as DeployArgv).access, prompts: context.prompts(), input: process.stdin })),
      )
      .demandCommand(1, "Specify an invitations subcommand (create, list, revoke, accept)"),
  );
