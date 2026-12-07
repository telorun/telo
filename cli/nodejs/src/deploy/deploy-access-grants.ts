import type { CreateTrust, Role, Token, Trust } from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { output } from "../output.js";
import type { ControlPlane } from "./control-plane-client.js";
import type { DeployArgv, DeployCommandContext, DeployCommandRegistration } from "./deploy-command-options.js";
import { DeployCanceled, DeployInvocationRefused } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { allPages, type DeploySession } from "./deploy-session.js";
import { git, GitError } from "./git.js";

/**
 * `telo deploy tokens` and `telo deploy trusts`: what may deploy without a person. Both are limited
 * to the command's project unless `--all-projects`, and to the stages `--allow-stage` names.
 */

export interface AccessLimits {
  readonly allProjects: boolean;
  readonly allowStages: readonly string[];
}

const ROLES = ["viewer", "deployer", "admin"] as const;

/** The instant `--expires` names: an RFC 3339 instant, a date (its start, UTC), or `<n>d` from now. */
export function expiresAtOf(value: string, now: Date = new Date()): string | { problem: string } {
  const days = /^([1-9]\d*)d$/.exec(value);
  if (days) return new Date(now.getTime() + Number(days[1]) * 86_400_000).toISOString();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value;
  const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(date) ? Date.parse(date) : Number.NaN;
  if (Number.isNaN(instant)) return { problem: `--expires '${value}' is neither an RFC 3339 date or instant nor a number of days such as 30d` };
  if (instant <= now.getTime()) return { problem: `--expires '${value}' has passed` };
  return new Date(instant).toISOString();
}

/** The project and stage ids a token or trust is limited to. */
async function limitsOf(session: DeploySession, controlPlane: ControlPlane, limits: AccessLimits): Promise<{ projects?: string[]; stages?: string[]; shown: string }> {
  if (limits.allProjects) return { shown: "every project" };
  const { project } = await session.locateProject();
  const stages = [];
  for (const name of limits.allowStages) stages.push(await session.stageOf(controlPlane, project, name));
  return {
    projects: [project.id],
    ...(stages.length ? { stages: stages.map((stage) => stage.id) } : {}),
    shown: `project ${project.slug}${stages.length ? `, stages ${stages.map((stage) => stage.slug).join(", ")}` : ""}`,
  };
}

async function hostControlPlane(session: DeploySession): Promise<ControlPlane> {
  return session.controlPlane((await session.destination(undefined)).address);
}

function limitText(limit: { projects: readonly string[] | null; stages: readonly string[] | null }): string {
  const projects = limit.projects === null ? "every project" : limit.projects.length === 0 ? "no project" : `projects ${limit.projects.join(",")}`;
  return `${projects}${limit.stages === null ? "" : `, stages ${limit.stages.join(",")}`}`;
}

function tokenLine(token: Token): string {
  return [token.id, token.role, token.name, limitText(token), token.lastUsedAt ? `used ${token.lastUsedAt}` : "never used", token.expiresAt ? `until ${token.expiresAt}` : ""].filter(Boolean).join("  ");
}

export async function listTokens(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("listTokens");
  const tokens = await allPages((cursor) => controlPlane.call("listTokens", { query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  for (const token of tokens) output().line(tokenLine(token));
  output().emit({ ok: true, controlPlane: controlPlane.address, tokens });
}

/** Makes a deploy token and shows it this once: alone on stdout, so a script can take it. */
export async function createToken(session: DeploySession, name: string, options: AccessLimits & { role: Role; expiresAt?: string }, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("createToken");
  const limits = await limitsOf(session, controlPlane, options);
  const body = {
    name,
    role: options.role,
    ...(limits.projects ? { projects: limits.projects } : {}),
    ...(limits.stages ? { stages: limits.stages } : {}),
    ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
  };
  const { body: created } = await controlPlane.call("createToken", { body, ...(signal ? { signal } : {}) });
  output().errLine(`  ${created.record.id}  ${created.record.role} of ${limits.shown}${created.record.expiresAt ? `, until ${created.record.expiresAt}` : ", until 90 days unused"}; shown once:`);
  output().line(created.token);
  output().emit({ ok: true, controlPlane: controlPlane.address, token: created.token, record: created.record });
}

export async function revokeToken(session: DeploySession, id: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  await controlPlane.call("revokeToken", { path: { token: id }, ...(signal ? { signal } : {}) });
  output().errLine(`  revoked ${id}`);
  output().emit({ ok: true, controlPlane: controlPlane.address, revoked: id });
}

function trustLine(trust: Trust): string {
  const claims = Object.entries(trust.claims).map(([claim, values]) => `${claim}=${values.join("|")}`).join(" ");
  return [trust.id, trust.type, trust.name, trust.role, limitText(trust), claims].filter(Boolean).join("  ");
}

export async function listTrusts(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("listTrusts");
  const trusts = await allPages((cursor) => controlPlane.call("listTrusts", { query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  for (const trust of trusts) output().line(trustLine(trust));
  output().emit({ ok: true, controlPlane: controlPlane.address, trusts });
}

/** `owner/name` of a github.com remote URL, in any of the forms git writes; undefined for another host. */
export function githubRepositoryOf(remote: string): string | undefined {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([A-Za-z0-9-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return match?.[1];
}

/** The repository `trusts add github` trusts: the one named, else the checkout's `origin`, which a person confirms. */
async function repositoryToTrust(session: DeploySession, named: string | undefined, prompts: DeployPrompts | null): Promise<string> {
  if (named !== undefined) {
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(named)) throw new DeployInvocationRefused(`'${named}' is not a GitHub repository, owner/name.`);
    return named;
  }
  let remote: string;
  try {
    remote = await git(session.cwd, ["remote", "get-url", "origin"]);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    throw new DeployInvocationRefused(`This directory has no origin remote to read the repository from (${error.message}); name it: telo deploy trusts add github <owner/name>.`);
  }
  const repository = githubRepositoryOf(remote);
  if (repository === undefined) throw new DeployInvocationRefused(`origin is not a github.com repository; name it: telo deploy trusts add github <owner/name>.`);
  if (prompts === null) throw new DeployInvocationRefused(`Nobody is at a terminal to confirm ${repository}; name it: telo deploy trusts add github ${repository}.`);
  if (!(await prompts.confirm(`Trust GitHub Actions of ${repository} to deploy?`, false))) throw new DeployCanceled("Nothing was trusted.");
  return repository;
}

export interface GitHubTrustOptions extends AccessLimits {
  readonly repository?: string;
  readonly role: Role;
  readonly ref?: string;
  readonly environment?: string;
  readonly issuer?: string;
  readonly name?: string;
}

export interface OidcTrustOptions extends AccessLimits {
  /** A grant of no project (`projects: []`): the account it provisions may hold sessions and reach nothing. */
  readonly noProjects?: boolean;
  readonly issuer: string;
  readonly claims: readonly string[];
  readonly jwks?: string;
  readonly ca?: string;
  readonly role: Role;
  readonly name?: string;
}

async function addTrust(controlPlane: ControlPlane, body: CreateTrust, shown: string, signal?: AbortSignal): Promise<void> {
  const { body: trust } = await controlPlane.call("createTrust", { body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) });
  output().line(trustLine(trust));
  const carrying = Object.keys(trust.claims).length === 0 ? "every token of" : "a token carrying these claims of";
  output().errLine(`  ${carrying} ${trust.issuer} now deploys as ${trust.role} of ${shown}`);
  if (trust.type === "oidc") output().errLine(`  where ${trust.issuer} is the control plane's identity provider, its users who match sign in with that grant`);
  output().emit({ ok: true, controlPlane: controlPlane.address, trust });
}

export async function addGitHubTrust(session: DeploySession, options: GitHubTrustOptions, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("createTrust");
  const repository = await repositoryToTrust(session, options.repository, prompts);
  const limits = await limitsOf(session, controlPlane, options);
  const body: CreateTrust = {
    type: "github",
    name: options.name ?? `GitHub ${repository}`,
    repository,
    role: options.role,
    ...(options.ref !== undefined ? { ref: options.ref } : {}),
    ...(options.environment !== undefined ? { environment: options.environment } : {}),
    ...(options.issuer !== undefined ? { issuer: options.issuer } : {}),
    ...(limits.projects ? { projects: limits.projects } : {}),
    ...(limits.stages ? { stages: limits.stages } : {}),
  };
  await addTrust(controlPlane, body, limits.shown, signal);
}

/** `--claim name=value`, repeated: a name given twice may hold either value. */
export function claimsOf(claims: readonly string[]): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const claim of claims) {
    const at = claim.indexOf("=");
    if (at <= 0) throw new DeployInvocationRefused(`--claim ${claim} is not <name>=<value>.`);
    (found[claim.slice(0, at)] ??= []).push(claim.slice(at + 1));
  }
  return found;
}

function readFlagFile(flag: string, file: string, cwd: string): string {
  try {
    return fs.readFileSync(path.resolve(cwd, file), "utf8");
  } catch (error) {
    throw new DeployInvocationRefused(`${flag} ${file} cannot be read: ${(error as Error).message}`);
  }
}

export async function addOidcTrust(session: DeploySession, options: OidcTrustOptions, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("createTrust");
  const claims = claimsOf(options.claims);
  let jwks: Record<string, unknown> | undefined;
  if (options.jwks !== undefined) {
    try {
      jwks = JSON.parse(readFlagFile("--jwks", options.jwks, session.cwd)) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof DeployInvocationRefused) throw error;
      throw new DeployInvocationRefused(`--jwks ${options.jwks} is not JSON: ${(error as Error).message}`);
    }
  }
  const ca = options.ca === undefined ? undefined : readFlagFile("--ca", options.ca, session.cwd);
  const limits = options.noProjects ? { projects: [], shown: "no project" } : await limitsOf(session, controlPlane, options);
  const body: CreateTrust = {
    type: "oidc",
    name: options.name ?? options.issuer.replace(/^https?:\/\//, "").slice(0, 100),
    issuer: options.issuer,
    claims,
    role: options.role,
    ...(jwks !== undefined ? { jwks } : {}),
    ...(ca !== undefined ? { ca } : {}),
    ...(limits.projects ? { projects: limits.projects } : {}),
    ...("stages" in limits && limits.stages ? { stages: limits.stages } : {}),
  };
  await addTrust(controlPlane, body, limits.shown, signal);
}

export async function removeTrust(session: DeploySession, id: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  await controlPlane.call("deleteTrust", { path: { trust: id }, ...(signal ? { signal } : {}) });
  output().errLine(`  removed ${id}, and every token obtained by it`);
  output().emit({ ok: true, controlPlane: controlPlane.address, removed: id });
}

type Argv = import("yargs").Argv;

function withLimits(yargs: Argv): Argv {
  return yargs
    .option("all-projects", { type: "boolean", default: false, describe: "Every project, instead of the command's project alone" })
    .option("allow-stage", { type: "string", array: true, requiresArg: true, describe: "Only this stage of the project; naming a protected one admits it; repeat it" })
    .check((argv) => {
      if (argv.allProjects && argv.allowStage !== undefined) throw new Error("--allow-stage limits a token to stages of the command's project; it does not go with --all-projects.");
      return true;
    });
}

function limitsFrom(argv: Record<string, unknown>): AccessLimits {
  return { allProjects: argv.allProjects as boolean, allowStages: ((argv.allowStage as unknown[] | undefined) ?? []).map(String) };
}

const ROLE = { type: "string", choices: ROLES, describe: "What it may do: viewer, deployer or admin" } as const;

function sessionOf(context: DeployCommandContext, argv: unknown): DeploySession {
  return context.session({ ...(argv as DeployArgv), stage: undefined });
}

export const tokensCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("tokens <command>", "List, make and revoke deploy tokens", (y) =>
    y
      .command(
        "list",
        "Deploy tokens, without their secrets",
        (yy) => yy,
        (argv) => context.run(() => listTokens(sessionOf(context, argv))),
      )
      .command(
        "create <name>",
        "Make a deploy token and show it once",
        (yy) =>
          withLimits(
            yy
              .positional("name", { type: "string", demandOption: true, describe: "What to call it" })
              .option("role", { ...ROLE, demandOption: true })
              .option("expires", { type: "string", requiresArg: true, describe: "When it ends: an RFC 3339 date or instant, or days as 30d; 90 days unused when left out" })
              .check((argv) => {
                const expires = argv.expires === undefined ? undefined : expiresAtOf(String(argv.expires));
                if (typeof expires === "object") throw new Error(expires.problem);
                return true;
              }),
          ),
        (argv) =>
          context.run(() =>
            createToken(sessionOf(context, argv), argv.name as string, {
              ...limitsFrom(argv),
              role: argv.role as Role,
              ...(argv.expires !== undefined ? { expiresAt: expiresAtOf(String(argv.expires)) as string } : {}),
            }),
          ),
      )
      .command(
        "revoke <token>",
        "End a token at once",
        (yy) => yy.positional("token", { type: "string", demandOption: true, describe: "The token's id (tok_…)" }),
        (argv) => context.run(() => revokeToken(sessionOf(context, argv), argv.token as string)),
      )
      .demandCommand(1, "Specify a tokens subcommand (list, create, revoke)"),
  );

export const trustsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("trusts <command>", "List, add and remove the identity token issuers trusted to deploy", (y) =>
    y
      .command(
        "list",
        "Trusts, with the claims a token must carry",
        (yy) => yy,
        (argv) => context.run(() => listTrusts(sessionOf(context, argv))),
      )
      .command("add <type>", "Trust GitHub Actions, or any OpenID Connect issuer, to deploy without a secret", (yy) =>
        yy
          .command(
            "github [repository]",
            "Trust a GitHub repository's Actions jobs; the checkout's origin, confirmed, when left out",
            (yyy) =>
              withLimits(
                yyy
                  .positional("repository", { type: "string", describe: "owner/name" })
                  .option("role", { ...ROLE, default: "deployer" })
                  .option("ref", { type: "string", requiresArg: true, describe: "Only jobs of this ref, refs/heads/main" })
                  .option("environment", { type: "string", requiresArg: true, describe: "Only jobs of this GitHub environment" })
                  .option("issuer", { type: "string", requiresArg: true, describe: "A GitHub Enterprise Server's issuer" })
                  .option("name", { type: "string", requiresArg: true, describe: "What to call it" })
                  .check((argv) => {
                    if (argv.repository === undefined && context.prompts() === null) throw new Error("Nobody is at a terminal to confirm the checkout's repository: name it, telo deploy trusts add github <owner/name>.");
                    return true;
                  }),
              ),
            (argv) =>
              context.run(() =>
                addGitHubTrust(
                  sessionOf(context, argv),
                  {
                    ...limitsFrom(argv),
                    role: argv.role as Role,
                    ...(argv.repository !== undefined ? { repository: argv.repository as string } : {}),
                    ...(argv.ref !== undefined ? { ref: argv.ref as string } : {}),
                    ...(argv.environment !== undefined ? { environment: argv.environment as string } : {}),
                    ...(argv.issuer !== undefined ? { issuer: argv.issuer as string } : {}),
                    ...(argv.name !== undefined ? { name: argv.name as string } : {}),
                  },
                  context.prompts(),
                ),
              ),
          )
          .command(
            "oidc",
            "Trust an OpenID Connect issuer's tokens that carry exactly the claims named, every token of it with none",
            (yyy) =>
              withLimits(
                yyy
                  .option("issuer", { type: "string", demandOption: true, requiresArg: true, describe: "Exactly the tokens' iss" })
                  .option("claim", { type: "string", array: true, requiresArg: true, describe: "A claim a token must carry, <name>=<value>; a name repeated takes either value; none matches every token" })
                  .option("no-projects", { type: "boolean", describe: "A grant of no project: who matches may sign in and reach nothing" })
                  // What yargs reads `--no-projects` into; declared so strict parsing knows it.
                  .option("projects", { type: "boolean", hidden: true })
                  .check((argv) => {
                    if (argv.projects === true) throw new Error("There is no --projects; --no-projects grants no project.");
                    if (argv.projects === false && (argv.allProjects || argv.allowStage !== undefined)) {
                      throw new Error("--no-projects grants no project; it does not go with --all-projects or --allow-stage.");
                    }
                    return true;
                  })
                  .option("jwks", { type: "string", requiresArg: true, describe: "A file of the issuer's keys (RFC 7517), for an issuer the control plane cannot reach" })
                  .option("ca", { type: "string", requiresArg: true, describe: "A file of PEM certificates the issuer's must chain to" })
                  .option("role", { ...ROLE, demandOption: true })
                  .option("name", { type: "string", requiresArg: true, describe: "What to call it" }),
              ),
            (argv) =>
              context.run(() =>
                addOidcTrust(sessionOf(context, argv), {
                  ...limitsFrom(argv),
                  ...(argv.projects === false ? { noProjects: true } : {}),
                  issuer: argv.issuer as string,
                  claims: ((argv.claim as unknown[] | undefined) ?? []).map(String),
                  role: argv.role as Role,
                  ...(argv.jwks !== undefined ? { jwks: argv.jwks as string } : {}),
                  ...(argv.ca !== undefined ? { ca: argv.ca as string } : {}),
                  ...(argv.name !== undefined ? { name: argv.name as string } : {}),
                }),
              ),
          )
          .demandCommand(1, "Specify what to trust (github, oidc)"),
      )
      .command(
        "remove <trust>",
        "End a trust, and every token obtained by it",
        (yy) => yy.positional("trust", { type: "string", demandOption: true, describe: "The trust's id (tru_…)" }),
        (argv) => context.run(() => removeTrust(sessionOf(context, argv), argv.trust as string)),
      )
      .demandCommand(1, "Specify a trusts subcommand (list, add, remove)"),
  );
