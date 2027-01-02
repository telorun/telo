import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile, grantKey, type DeployGrant } from "../src/deploy/deploy-credentials-file.js";
import { acceptInvitation, createInvitation, listInvitations, revokeInvitation } from "../src/deploy/deploy-invitations.js";
import { addMember, listMembers, removeMember, updateMember } from "../src/deploy/deploy-members.js";
import { createProject, listProjects } from "../src/deploy/deploy-projects.js";
import { terminalPrompts } from "../src/deploy/deploy-prompts.js";
import { reportFailure } from "../src/deploy/deploy-report.js";
import { DeploySession } from "../src/deploy/deploy-session.js";
import { createStage, listStages } from "../src/deploy/deploy-stages.js";
import { Output, installOutput } from "../src/output.js";
import { DpopKey } from "../src/sign-in/dpop-key.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost, fullHostWorld } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** A project's members and invitations, as the people of one team meet them. */

const ISSUER = "https://accounts.example.test";

let dir: string;
/** Both streams, in the order written, as a terminal shows them. */
let printed: string[];
let restoreOutput: () => void;
let served: { address: string; close(): Promise<void> } | undefined;
let host: TenRequestHost;
let address: string;
let invitationPage: boolean;
/** Each request the host was sent, and what said who sent it. */
let sent: { path: string; authorization: string }[];
/** Where set, the stages are listed this many more times, and then the host fails every listing. */
let stageListings: number | null;
/** An account sign-in's access token, and the host's credential for that account. */
const signIns = new Map<string, string>();

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-members-")));
  printed = [];
  sent = [];
  signIns.clear();
  invitationPage = true;
  stageListings = null;
  const write = (chunk: string) => printed.push(chunk) > 0;
  restoreOutput = installOutput(new Output({ format: "text", stdout: { write }, stderr: { write }, env: { NO_COLOR: "1" } }));
});

afterEach(async () => {
  restoreOutput();
  process.exitCode = undefined;
  await served?.close();
  served = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Person {
  readonly name: string;
  readonly id: string;
  readonly token: string;
}

/** A host with no project, signing people in through one `oauth` entry for the CLI. */
async function start(): Promise<void> {
  served = await listen((at) => {
    host = fullHost(at, undefined, {
      now: () => new Date("2027-01-01T10:00:00Z"),
      invitationPage,
      authorization: [{ type: "oauth", issuer: ISSUER, clientId: "telo-cli", resource: at, scopes: [] }],
    });
    // The host reads deploy tokens alone: an account's DPoP-bound access token stands for the account here.
    return {
      handle: async (request: Request) => {
        const authorization = request.headers.get("authorization") ?? "";
        sent.push({ path: new URL(request.url).pathname, authorization });
        if (stageListings !== null && request.method === "GET" && new URL(request.url).pathname.endsWith("/stages") && stageListings-- <= 0) {
          return new Response("{}", { status: 500 });
        }
        const token = authorization.startsWith("DPoP ") ? signIns.get(authorization.slice("DPoP ".length)) : undefined;
        if (token === undefined) return host.handle(request);
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${token}`);
        return host.handle(new Request(request.url, { method: request.method, headers, body: await request.text() || null }));
      },
    };
  });
  address = served.address;
  for (const held of [host.projects, host.stages, host.apps, host.environments]) held.clear();
}

const person = (name: string, settings?: { canCreateProjects?: boolean; email?: string | null; blocked?: boolean }): Person => ({ name, ...fullHostWorld(host).account(name, settings) });

const accessOf = (home: string, env: NodeJS.ProcessEnv): DeployAccess => {
  const directory = path.join(dir, home);
  return { env, credentials: new DeployCredentialsFile(directory), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory }) };
};

/** One command of the person whose credential is `token`; what it printed. */
async function as(who: Person, command: (session: DeploySession) => Promise<void>, project: string | null = "shop"): Promise<string[]> {
  printed.length = 0;
  const session = new DeploySession({ controlPlane: address, ...(project === null ? {} : { project }) }, accessOf(who.name, { TELO_DEPLOY_TOKEN: who.token }), dir);
  await command(session).catch((error: unknown) => reportFailure(error));
  return lines();
}

const lines = (): string[] => printed.join("").split("\n").slice(0, -1);

/** The account sign-in `telo auth login` would keep in `home`. */
async function signedIn(home: string, who: Person): Promise<void> {
  const accessToken = `access-${who.name}`;
  signIns.set(accessToken, who.token);
  const grant: DeployGrant = {
    issuer: ISSUER,
    clientId: "telo-cli",
    dpopKey: DpopKey.generate().jwk,
    refreshToken: null,
    resources: { [address]: address },
    account: { sub: who.id },
    accessTokens: { [address]: { token: accessToken, tokenType: "DPoP", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
    signedInAt: new Date().toISOString(),
  };
  await accessOf(home, {}).credentials!.update((document) => ({ document: { ...document, grants: { [grantKey(ISSUER, "telo-cli")]: grant } }, result: undefined }));
}

/** `telo deploy invitations accept`: `typed` at a terminal, a line each, or `piped` on standard input. */
async function accept(home: string, given: { typed: readonly string[] } | { piped: string }, env: NodeJS.ProcessEnv = {}): Promise<string[]> {
  printed.length = 0;
  const input = Object.assign(new PassThrough(), "typed" in given ? { isTTY: true } : {});
  const prompts = "typed" in given ? terminalPrompts(input, { isTTY: true }) : null;
  if ("typed" in given) input.write(given.typed.map((line) => `${line}\n`).join(""));
  else input.end(given.piped);
  await acceptInvitation({ access: accessOf(home, env), prompts, input }).catch((error: unknown) => reportFailure(error));
  return lines();
}

/** Ana's project `shop`, its stage `staging` open and `production` protected. */
async function shop(): Promise<Person> {
  const ana = person("Ana", { canCreateProjects: true, email: "ana@acme.com" });
  await as(ana, (session) => createProject(session, "Shop", { slug: "shop", stage: "Staging", target: "eu-1" }), null);
  await as(ana, (session) => createStage(session, "Production", { protected: true, target: "eu-1" }));
  return ana;
}

const invite = (allowStages: readonly string[] = ["staging"]) => (session: DeploySession) => createInvitation(session, { role: "deployer", allowStages });

describe("telo deploy invitations", () => {
  it("shows a link once, which its reader accepts at the prompt and then sees what they may do in each stage", async () => {
    await start();
    const ana = await shop();
    const made = await as(ana, invite());
    expect(made[0]).toMatch(new RegExp(`^${address}/#invitation=tpi_`));
    expect(made.slice(1)).toEqual(["  invites one person to shop as deployer in staging, within 7 days; shown once"]);
    const listed = await as(ana, (session) => listInvitations(session));
    expect(listed).toEqual([expect.stringMatching(/^inv_\w{22} {2}deployer {2}staging {2}by Ana {2}until 2027-01-08T10:00:00\.000Z$/)]);

    const bo = person("octocat", { email: null });
    await signedIn("bo", bo);
    const project = [...host.projects.values()][0]!;
    expect(await accept("bo", { typed: [made[0]!, "n"] })).toEqual(["Invitation: ", "Ana invites you to Shop as deployer in Staging. Accept? [y/N] Nothing was accepted."]);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    expect(await accept("bo", { typed: [made[0]!, "y"] })).toEqual(["Invitation: ", `Ana invites you to Shop as deployer in Staging. Accept? [y/N] shop  ${project.id}  Shop`]);

    expect(await as(bo, listProjects, null)).toEqual([`shop  ${project.id}  Shop  deployer`]);
    expect(await as(bo, listStages)).toEqual(["1. staging  Staging  target eu-1  deployer  (default)", "2. production  Production  target eu-1  viewer  (protected)"]);
    expect(await as(ana, (session) => listInvitations(session))).toEqual([]);
  });

  it("takes the link or its token from standard input without asking, and contacts the token's host alone", async () => {
    await start();
    const ana = await shop();
    const project = [...host.projects.values()][0]!;
    const token = (await as(ana, invite()))[0]!.split("#invitation=")[1]!;
    const dan = person("Dan");
    await signedIn("dan", dan);
    expect(await accept("dan", { piped: `https://elsewhere.example.test/#invitation=${token}\n` })).toEqual([`shop  ${project.id}  Shop`]);

    // A host that serves no page for it prints the token alone.
    await served!.close();
    invitationPage = false;
    await start();
    const owner = await shop();
    const alone = (await as(owner, invite()))[0]!;
    expect(alone).toMatch(/^tpi_[\w-]+$/);
    const cleo = person("Cleo");
    await signedIn("cleo", cleo);
    expect(await accept("cleo", { piped: `${alone}\n` })).toEqual([`shop  ${[...host.projects.values()][0]!.id}  Shop`]);
  });

  it("refuses what is no invitation before anything is sent, without repeating it", async () => {
    await start();
    const refusal = "error  That is no invitation: give the link you were sent, or its token, tpi_ and what follows.  ERR_DEPLOY_INVITATION_INVALID";
    expect(await accept("bo", { piped: "hello\n" })).toEqual([refusal]);
    // A token of another kind is no invitation either.
    expect(await accept("bo", { piped: `${host.token}\n` })).toEqual([refusal]);
    expect(sent).toEqual([]);
  });

  it("uses an account sign-in alone: a deploy token is neither sent nor an error, and is noted once the project is joined", async () => {
    await start();
    const ana = await shop();
    const project = [...host.projects.values()][0]!;
    const invitation = (await as(ana, invite()))[0]!;
    const env = { TELO_DEPLOY_TOKEN: host.token, TELO_DEPLOY_ID_TOKEN: `x.${Buffer.from(JSON.stringify({ aud: address })).toString("base64url")}.x` };
    const keep = (home: string) =>
      accessOf(home, {}).credentials!.update((document) => ({
        document: { ...document, controlPlanes: { [address]: { token: host.token, expiresAt: null, signedInAt: new Date().toISOString() } } },
        result: undefined,
      }));
    await keep("dan");
    sent.length = 0;
    expect(await accept("dan", { piped: invitation }, env)).toEqual([
      `error  Not signed in to ${address} with an account. Run \`telo auth login ${address}\`.  ERR_DEPLOY_NOT_SIGNED_IN`,
    ]);
    process.exitCode = undefined;

    const dan = person("Dan");
    await signedIn("dan", dan);
    await keep("dan");
    expect(await accept("dan", { piped: invitation }, env)).toEqual([
      `shop  ${project.id}  Shop`,
      `  TELO_DEPLOY_TOKEN goes before your account at ${address}: unset it to work on Shop`,
      `  the deploy token kept for ${address} goes before your account: run \`telo auth login ${address}\` to replace it`,
    ]);
    expect(process.exitCode).toBeUndefined();
    expect(sent.filter((request) => request.path.endsWith("/id-token") || request.authorization === `Bearer ${host.token}`)).toEqual([]);
  });

  it("reads deploy-credentials.json before joining: an unreadable one refuses the join, and no member is added", async () => {
    await start();
    const ana = await shop();
    const invitation = (await as(ana, invite()))[0]!;
    const bo = person("octocat", { email: null });
    // The account's sign-in is kept in credentials.json, so the join needs no deploy-credentials.json.
    signIns.set("access-octocat", bo.token);
    const home = path.join(dir, "bo");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, "credentials.json"),
      JSON.stringify({
        version: 1,
        signIns: {
          [ISSUER]: {
            clientId: "telo-cli",
            dpopKey: DpopKey.generate().jwk,
            refreshToken: "refresh-octocat",
            resources: { cloud: address, runner: address },
            account: { sub: bo.id, username: "octocat" },
            accessTokens: { [address]: { token: "access-octocat", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
            signedInAt: new Date().toISOString(),
          },
        },
      }),
    );
    fs.writeFileSync(path.join(home, "deploy-credentials.json"), "{not json");

    // An unexpected failure is not reported as an envelope: the command rejects, as the reader's message says.
    await expect(accept("bo", { piped: `${invitation}\n` }, { TELO_ACCOUNTS_URL: ISSUER })).rejects.toThrow("is not valid JSON");
    expect(await as(bo, listProjects, null)).toEqual([]);
    expect(await as(ana, (session) => listInvitations(session))).toEqual([expect.stringMatching(/^inv_/)]);
  });
});

describe("telo deploy members", () => {
  it("adds, limits, lifts and removes members, and says which admin is blocked or the last", async () => {
    await start();
    const ana = await shop();
    const bo = person("octocat", { email: null });
    const cleo = person("Cleo", { email: "cleo@example.net" });
    const admin = `${ana.id}  Ana  ana@acme.com  admin  all stages`;

    expect(await as(ana, (session) => addMember(session, bo.id, { role: "deployer", allowStages: ["staging"] }))).toEqual([`${bo.id}  octocat  deployer  staging`]);
    expect(await as(ana, (session) => updateMember(session, bo.id, { allStages: true, allowStages: [] }))).toEqual([`${bo.id}  octocat  deployer  all stages`]);
    expect(await as(ana, (session) => updateMember(session, bo.id, { allStages: false, allowStages: ["staging", "production"] }))).toEqual([
      `${bo.id}  octocat  deployer  staging, production`,
    ]);
    expect(await as(ana, (session) => addMember(session, cleo.id, { role: "viewer", allowStages: [] }))).toEqual([`${cleo.id}  Cleo  cleo@example.net  viewer  all stages`]);
    // A change of the role alone leaves the limit as it is.
    expect(await as(ana, (session) => updateMember(session, bo.id, { role: "viewer", allStages: false, allowStages: [] }))).toEqual([`${bo.id}  octocat  viewer  staging, production`]);

    const last = `error  ${address}: Ana is the last admin of Shop: make somebody else its admin first.  last_project_admin`;
    expect(await as(ana, (session) => removeMember(session, ana.id))).toEqual([last]);
    await as(ana, (session) => updateMember(session, cleo.id, { role: "admin", allStages: false, allowStages: [] }));
    fullHostWorld(host).setAccount(cleo.id, { blocked: true });
    expect(await as(ana, listMembers)).toEqual([admin, `${bo.id}  octocat  viewer  staging, production`, `${cleo.id}  Cleo  cleo@example.net  admin  all stages  (blocked)`]);
    process.exitCode = undefined;

    expect(await as(bo, (session) => removeMember(session, bo.id))).toEqual([`  removed ${bo.id} from shop`]);
    expect(process.exitCode).toBeUndefined();
  });

  it("reads the stages once and before a change, so a listing that fails afterwards loses no link and reports no failure", async () => {
    await start();
    const ana = await shop();
    const bo = person("octocat", { email: null });
    /** One command with the host answering a single listing of the stages. */
    const once = (command: (session: DeploySession) => Promise<void>) => ((stageListings = 1), as(ana, command));

    expect((await once(invite(["staging", "production"])))[1]).toBe("  invites one person to shop as deployer in staging, production, within 7 days; shown once");
    expect(await once((session) => addMember(session, bo.id, { role: "deployer", allowStages: ["staging", "production"] }))).toEqual([`${bo.id}  octocat  deployer  staging, production`]);
    expect(await once((session) => updateMember(session, bo.id, { role: "viewer", allStages: false, allowStages: [] }))).toEqual([`${bo.id}  octocat  viewer  staging, production`]);
    expect(await once((session) => updateMember(session, bo.id, { allStages: false, allowStages: ["production", "staging"] }))).toEqual([`${bo.id}  octocat  viewer  production, staging`]);
    expect(process.exitCode).toBeUndefined();
  });

  it("revokes an invitation by its id", async () => {
    await start();
    const ana = await shop();
    await as(ana, invite([]));
    const id = (await as(ana, (session) => listInvitations(session)))[0]!.split("  ")[0]!;
    expect(await as(ana, (session) => revokeInvitation(session, id))).toEqual([`  revoked ${id}`]);
    expect(await as(ana, (session) => listInvitations(session))).toEqual([]);
  });
});
