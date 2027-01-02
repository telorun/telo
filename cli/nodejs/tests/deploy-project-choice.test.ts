import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { selfInvocation } from "../src/deploy/build-with-release.js";
import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { deployApplication, type DeployFlowOptions } from "../src/deploy/deploy-flow.js";
import { terminalPrompts } from "../src/deploy/deploy-prompts.js";
import { reportFailure } from "../src/deploy/deploy-report.js";
import { DeploySession, type DeployGlobals } from "../src/deploy/deploy-session.js";
import { Output, installOutput } from "../src/output.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost, fullHostWorld } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** Which project a first `telo deploy` goes to: asked of a person, never invented. */

let dir: string;
let stderr: string[];
let restoreOutput: () => void;
let served: { host: TenRequestHost; address: string; close(): Promise<void> };
let host: TenRequestHost;

beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-project-")));
  stderr = [];
  restoreOutput = installOutput(new Output({ format: "text", stdout: { write: () => true }, stderr: { write: (chunk: string) => stderr.push(chunk) }, env: { NO_COLOR: "1" } }));
  served = await listen((address) => fullHost(address));
  host = served.host;
  for (const held of [host.projects, host.stages, host.apps, host.environments]) held.clear();
});

afterEach(async () => {
  restoreOutput();
  process.exitCode = undefined;
  await served.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const reference = (app: string): string => `registry.example.com/acme/${app}`;

/** A project the host already holds, with the apps named. */
function holding(slug: string, ...apps: string[]): void {
  const project = host.addProject(slug);
  host.addStage(project, "production", { kind: "target", targetId: host.newId("target"), namespace: null, name: "fixture", provider: null });
  for (const app of apps) host.addApp(project, app, { type: "oci", ref: reference(app) });
}

interface Deploy extends Partial<DeployFlowOptions> {
  readonly app?: string;
  /** What is typed, a line each; left out, nobody is at a terminal. */
  readonly typed?: readonly string[];
  readonly globals?: DeployGlobals;
  readonly token?: string;
}

/** One `telo deploy` of a published application; what it printed on stderr. */
async function deploy({ app = "todo", typed, globals = {}, token = host.token, ...options }: Deploy = {}): Promise<string> {
  stderr.length = 0;
  const env = { TELO_DEPLOY_TOKEN: token };
  const access: DeployAccess = { env, credentials: new DeployCredentialsFile(path.join(dir, ".telo")), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(dir, ".telo") }) };
  let prompts = null;
  if (typed) {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    input.write(typed.map((line) => `${line}\n`).join(""));
    prompts = terminalPrompts(input, { isTTY: true });
  }
  await deployApplication(
    { target: `oci://${reference(app)}@1.0.0`, telo: "0.150.0", create: false, allowDirty: false, acceptSource: false, wait: false, ...options },
    { session: new DeploySession(globals, access, dir), prompts, running: { version: "0.150.0", invocation: selfInvocation } },
  ).catch((error: unknown) => reportFailure(error));
  return stderr.join("");
}

const projects = () => [...host.projects.values()].map(({ name, slug }) => ({ name, slug }));
const appsOf = (slug: string) => host.appsOf([...host.projects.values()].find((project) => project.slug === slug)!.id).map((app) => app.slug);

describe("a host with no project", () => {
  it("asks for the name at a terminal, and the next app of the workspace goes to that project", async () => {
    const first = await deploy({ typed: ["Acme", ""] });
    expect(first).toContain(`Project name: Create at ${served.address}: project 'Acme' (acme) with stage 'production', app 'todo' and write deploy: into telo-workspace.yaml? [Y/n] `);
    const second = await deploy({ app: "billing", typed: ["y"] });
    expect(second).toContain(`Create at ${served.address}: app 'billing' in project 'acme'? [y/N] `);
    expect(projects()).toEqual([{ name: "Acme", slug: "acme" }]);
    expect(appsOf("acme")).toEqual(["todo", "billing"]);
  });

  it("asks again on an empty name, and for a short name where the name gives no slug; --create asks nothing more", async () => {
    const said = await deploy({ create: true, typed: ["", "日本", "Ni Hon", "nihon"] });
    expect(said).toContain("Project name: Project name: Short name (lowercase letters, digits and dashes): Short name (lowercase letters, digits and dashes): ");
    expect(said).not.toContain("Create at");
    expect(projects()).toEqual([{ name: "日本", slug: "nihon" }]);
  });

  it("says why it asks again for a name over 100 characters", async () => {
    const said = await deploy({ create: true, typed: ["a".repeat(101), "Fine"] });
    // A piped answer is not echoed, so the reason follows the prompt on its line.
    expect(said).toContain("Project name:   a project name has at most 100 characters\nProject name: ");
    expect(said).not.toContain("Short name");
    expect(projects()).toEqual([{ name: "Fine", slug: "fine" }]);
  });

  it("creates nothing without a terminal, --create alone included, until --project names one", async () => {
    const refused = await deploy({ app: "billing", create: true });
    expect(refused).toBe(`error  Nothing was created: no project is named for ${served.address}. Name one with --project <slug>, and pass --create to have it created.  ERR_DEPLOY_PROJECT_REQUIRED\n`);
    expect(process.exitCode).toBe(1);
    expect(projects()).toEqual([]);
    process.exitCode = undefined;
    await deploy({ app: "billing", create: true, globals: { project: "acme" } });
    expect(process.exitCode).toBeUndefined();
    expect(projects()).toEqual([{ name: "acme", slug: "acme" }]);
  });
});

describe("a project named that the host does not hold", () => {
  it("is created with that name and slug after the question at a terminal", async () => {
    const said = await deploy({ globals: { project: "acme" }, typed: ["y"] });
    expect(said).toContain("project 'acme' (acme) with stage 'production', app 'todo'");
    expect(projects()).toEqual([{ name: "acme", slug: "acme" }]);
  });
});

describe("a host with one project", () => {
  it("uses it where it holds the app, asking nothing", async () => {
    holding("default", "todo");
    const said = await deploy({ typed: [] });
    expect(said).not.toContain("?");
    expect(process.exitCode).toBeUndefined();
    expect(host.deployments.size).toBe(1);
  });

  it("asks whether an app it does not hold goes there or to a new project", async () => {
    holding("default");
    const said = await deploy({ typed: ["2", "Acme", "y"] });
    expect(said).toContain("Which project should todo go to?\n  1) default\n  2) a new project\nChoose 1–2: Project name: ");
    expect(said).toContain("project 'Acme' (acme) with stage 'production', app 'todo'");
    expect(appsOf("acme")).toEqual(["todo"]);
    expect(appsOf("default")).toEqual([]);
  });

  it("offers no new project to a credential that may not create one, and confirms the app into the one", async () => {
    holding("default");
    const token = host.mint({ principal: { type: "token", id: host.newId("token"), name: "ci" }, role: "deployer", projects: null, stages: null, expiresAt: null });
    const said = await deploy({ token, typed: ["y"] });
    expect(said).not.toContain("Which project");
    expect(said).toContain("app 'todo' in project 'default' and write deploy: into telo-workspace.yaml? [y/N] ");
    expect(appsOf("default")).toEqual(["todo"]);
  });

  it("looks up no --target where the deploy creates only an app, which a deployer may", async () => {
    holding("default");
    const token = host.mint({ principal: { type: "token", id: host.newId("token"), name: "ci" }, role: "deployer", projects: null, stages: null, expiresAt: null });
    await deploy({ token, create: true, placement: "eu-1" });
    expect(process.exitCode).toBeUndefined();
    expect(appsOf("default")).toEqual(["todo"]);
  });

  it("uses it with --create at a terminal, asking nothing", async () => {
    holding("default");
    const said = await deploy({ create: true, typed: [] });
    expect(said).not.toContain("?");
    expect(appsOf("default")).toEqual(["todo"]);
  });

  it("uses it without a terminal", async () => {
    holding("default");
    await deploy({ create: true });
    expect(process.exitCode).toBeUndefined();
    expect(appsOf("default")).toEqual(["todo"]);
  });
});

describe("an account", () => {
  it("is offered a new project where the host says it may create one, whatever its role", async () => {
    holding("default");
    const { token } = fullHostWorld(host).account("Bo", { role: "deployer", canCreateProjects: true });
    const said = await deploy({ token, typed: ["1", "y"] });
    expect(said).toContain("Which project should todo go to?\n  1) default\n  2) a new project\n");
  });

  it("is offered none by a role that differs by project, where the host does not say whether it may create one", async () => {
    await served.close();
    served = await listen((address) => fullHost(address, undefined, { tellsProjectCreation: false }));
    host = served.host;
    for (const held of [host.projects, host.stages, host.apps, host.environments]) held.clear();
    holding("default");
    const bo = fullHostWorld(host).account("Bo");
    const path = `${served.address}/deploy/v1/projects/${[...host.projects.keys()][0]}/members`;
    const joined = await fetch(path, { method: "POST", headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" }, body: JSON.stringify({ accountId: bo.id, role: "deployer" }) });
    expect(joined.status).toBe(201);
    const said = await deploy({ token: bo.token, typed: ["y"] });
    expect(said).not.toContain("Which project");
    expect(appsOf("default")).toEqual(["todo"]);
  });

  it("that may not create one reads the host's sentence once it confirms, and nothing is created or written", async () => {
    const { token } = fullHostWorld(host).account("Bo");
    const said = await deploy({ token, typed: ["Acme", "y"] });
    expect(said).toContain(
      `error  ${served.address}: This account may not create projects here. Ask for an invitation to one, or ask the host's admin to let you create them.  insufficient_role\n`,
    );
    expect(projects()).toEqual([]);
    expect(host.deployments.size).toBe(0);
    expect(fs.existsSync(path.join(dir, "telo-workspace.yaml"))).toBe(false);
  });
});

describe("a host with several projects", () => {
  it("asks which, naming every one by its slug, with --create too", async () => {
    holding("default", "todo");
    holding("acme");
    const said = await deploy({ create: true, typed: ["2"] });
    expect(said).toContain("Which project should todo go to?\n  1) default\n  2) acme\n  3) a new project\nChoose 1–3: ");
    expect(said).not.toContain("Create at");
    expect(appsOf("acme")).toEqual(["todo"]);
  });

  it("refuses without a terminal, naming them", async () => {
    holding("default");
    holding("acme");
    const said = await deploy({ create: true });
    expect(said).toMatch(/sees 2 projects: default \(prj_\w+\), acme \(prj_\w+\)\. Name one with --project\. {2}ERR_DEPLOY_PROJECT_REQUIRED/);
    expect(host.deployments.size).toBe(0);
  });
});

describe("a stage the marker sends to a control plane of its own, naming no project there", () => {
  const marker = () => path.join(dir, "telo-workspace.yaml");
  beforeEach(() => {
    holding("default", "todo");
    fs.writeFileSync(marker(), `deploy:\n  controlPlane: https://deploy.example.test\n  stages:\n    production:\n      controlPlane: ${served.address}\n`);
  });

  it("asks at a terminal even where the only project holds the app, and records the answer for the stage", async () => {
    const said = await deploy({ stage: "production", globals: { stage: "production" }, typed: ["1"] });
    expect(said).toContain("Which project should todo go to?\n  1) default\n  2) a new project\n");
    expect(fs.readFileSync(marker(), "utf8")).toContain(`project: ${[...host.projects.values()][0]!.id}`);
  });

  it("refuses without a terminal, --create or not", async () => {
    const said = await deploy({ stage: "production", globals: { stage: "production" }, create: true });
    expect(said).toContain("ERR_DEPLOY_PROJECT_REQUIRED");
    expect(host.deployments.size).toBe(0);
  });
});
