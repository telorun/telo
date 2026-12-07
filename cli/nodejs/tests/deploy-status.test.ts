import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ReleaseBuild } from "../src/deploy/build-with-release.js";
import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { DeploySession } from "../src/deploy/deploy-session.js";
import { listStages } from "../src/deploy/deploy-stages.js";
import { status } from "../src/deploy/deploy-status.js";
import { Output, installOutput } from "../src/output.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { fullHost } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** `telo deploy status` where the commit cannot answer, and the stages of a marker that sends one elsewhere. */

const DIGEST = `sha256:${"a".repeat(64)}`;
const CALLER = { principal: { type: "token", id: "fixture", name: null }, role: "admin" as const, projects: null, stages: null, expiresAt: null };

let stdout: string[];
let restoreOutput: () => void;
let block: { host: TenRequestHost; address: string; close(): Promise<void> };
let elsewhere: { host: TenRequestHost; address: string; close(): Promise<void> };
let repository: string;
let access: DeployAccess;
let saved: Record<string, string | undefined>;
let head: string;

/** The app `orders` of `host`'s project, recorded at `apps/orders`, running what `stage` is given. */
function runs(host: TenRequestHost, stage: string, provenance: { commit: string; dirty?: boolean }): void {
  const project = [...host.projects.values()][0]!;
  const app = host.appsOf(project.id).find((one) => one.slug === "orders") ?? host.addApp(project, "orders", { type: "workspace", path: "apps/orders", name: "Orders" });
  const environment = host.environmentOf(app.id, host.stagesOf(project.id).find((one) => one.slug === stage)!.id)!;
  const deployment = host.deploy(environment, CALLER, {
    trigger: "deploy",
    version: { type: "archive", digest: DIGEST },
    runtime: host.runtimeOf("0.150.0"),
    provenance: { repository: null, commit: provenance.commit, path: "apps/orders", dirty: provenance.dirty ?? false, gitIgnoredFiles: 0 },
  });
  host.step(deployment);
  host.step(deployment);
}

beforeAll(async () => {
  block = await listen((address) => fullHost(address));
  elsewhere = await listen((address) => fullHost(address));
  repository = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-status-")));
  saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = path.join(repository, ".gitconfig-test");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n");
  const projectOf = (host: TenRequestHost) => [...host.projects.values()][0]!.id;
  fs.mkdirSync(path.join(repository, "apps", "orders"), { recursive: true });
  fs.writeFileSync(path.join(repository, "apps", "orders", "telo.yaml"), "kind: Telo.Application\nmetadata:\n  name: Orders\n  version: 1.0.0\n");
  fs.writeFileSync(
    path.join(repository, "telo-workspace.yaml"),
    `deploy:\n  controlPlane: ${block.address}\n  project: ${projectOf(block.host)}\n  stages:\n    production:\n      controlPlane: ${elsewhere.address}\n      project: ${projectOf(elsewhere.host)}\n`,
  );
  fs.writeFileSync(path.join(repository, ".gitignore"), ".telo/\n.gitconfig-test\n");
  execFileSync("git", ["init", "-q"], { cwd: repository });
  execFileSync("git", ["add", "."], { cwd: repository });
  execFileSync("git", ["commit", "-q", "-m", "orders"], { cwd: repository });
  head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();
  // Staging ran a commit this clone does not have; production, elsewhere, runs HEAD.
  runs(block.host, "staging", { commit: "f".repeat(40) });
  runs(elsewhere.host, "production", { commit: head });
  const env = { TELO_DEPLOY_TOKEN: `${block.host.token} ${elsewhere.host.token}` };
  const directory = path.join(repository, ".telo", "credentials");
  access = { env, credentials: new DeployCredentialsFile(directory), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory }) };
}, 30_000);

afterAll(async () => {
  await block.close();
  await elsewhere.close();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(repository, { recursive: true, force: true });
});

beforeEach(() => {
  stdout = [];
  restoreOutput = installOutput(new Output({ format: "json", stdout: { write: (chunk: string) => stdout.push(chunk) }, stderr: { write: () => true }, env: { NO_COLOR: "1" } }));
});

afterEach(() => {
  restoreOutput();
  process.exitCode = undefined;
});

/** A release build that answers the archive digest `digest` without building anything. */
function builtAs(digest: string): () => Promise<ReleaseBuild> {
  return async () => ({ document: { archive: { digest } } }) as unknown as ReleaseBuild;
}

/** The status of one stage, as JSON and as the text's code line. */
async function stageStatus(stage: string, digest: string): Promise<{ json: Record<string, any>; code: string | undefined }> {
  const at = () => new DeploySession({ stage }, access, repository);
  const json: string[] = [];
  restoreOutput();
  restoreOutput = installOutput(new Output({ format: "json", stdout: { write: (chunk: string) => json.push(chunk) }, stderr: { write: () => true }, env: { NO_COLOR: "1" } }));
  await status("./apps/orders", { allStages: false, exitCode: true }, { session: at(), build: builtAs(digest) });
  const text: string[] = [];
  restoreOutput();
  restoreOutput = installOutput(new Output({ format: "text", stdout: { write: (chunk: string) => text.push(chunk) }, stderr: { write: () => true }, env: { NO_COLOR: "1" } }));
  await status("./apps/orders", { allStages: false, exitCode: false }, { session: at(), build: builtAs(digest) });
  return { json: JSON.parse(json.join("")).stages[0], code: text.join("").split("\n").find((line) => line.trim().startsWith("code "))?.trim() };
}

describe("telo deploy status", () => {
  it("compares archive digests where the deployed commit is not in the clone, and says only same or different", async () => {
    const same = await stageStatus("staging", DIGEST);
    expect(same.json).toMatchObject({ stage: { slug: "staging" }, state: "up to date", code: { state: "same", basis: "digest", reason: "commitMissing" } });
    expect(same.code).toBe("code   same content; fffffff is not in this clone");
    expect(process.exitCode).toBeUndefined();

    const other = await stageStatus("staging", `sha256:${"b".repeat(64)}`);
    expect(other.json).toMatchObject({ state: "different", code: { state: "different", basis: "digest", reason: "commitMissing" } });
    expect(other.code).toBe("code   other content; fffffff is not in this clone");
  });

  it("compares archive digests for a deployment recorded dirty, never behind or ahead of its commit", async () => {
    runs(block.host, "staging", { commit: head, dirty: true });
    const other = await stageStatus("staging", `sha256:${"b".repeat(64)}`);
    expect(other.json).toMatchObject({ state: "different", code: { state: "different", basis: "digest", reason: "dirty" } });
    expect(other.code).toBe(`code   deployed with changes not in ${head.slice(0, 7)}`);
  });

  it("says a stage its user closed was closed by the user", async () => {
    const project = [...block.host.projects.values()][0]!;
    const app = block.host.appsOf(project.id).find((one) => one.slug === "orders")!;
    const environment = block.host.environmentOf(app.id, block.host.stagesOf(project.id).find((one) => one.slug === "staging")!.id)!;
    Object.assign(environment, { suspended: true, suspendedReason: "finished" });
    try {
      const closed = await stageStatus("staging", DIGEST);
      expect(closed.json.suspended).toEqual({ reason: "finished", text: "closed by the user" });
    } finally {
      Object.assign(environment, { suspended: false, suspendedReason: null });
    }
  });

  it("with --all-stages reads a stage the marker sends to another control plane there, marked elsewhere, and not the block's stage of that name", async () => {
    await status("./apps/orders", { allStages: true, exitCode: false }, { session: new DeploySession({}, access, repository), build: builtAs(DIGEST) });
    const stages = JSON.parse(stdout.join("")).stages as { stage: { slug: string; elsewhere: boolean }; state: string }[];
    expect(stages.map(({ stage }) => stage)).toMatchObject([
      { slug: "staging", elsewhere: false },
      { slug: "production", elsewhere: true },
    ]);
    expect(stages[1]).toMatchObject({ state: "up to date" });
  });
});

describe("telo deploy stages list", () => {
  it("marks the block's stage the marker hides by sending its name elsewhere, and lists where that stage is", async () => {
    await listStages(new DeploySession({}, access, repository));
    const listed = JSON.parse(stdout.join(""));
    expect(listed.stages.find((stage: { slug: string }) => stage.slug === "production").hiddenBy).toEqual({ controlPlane: elsewhere.address, project: [...elsewhere.host.projects.values()][0]!.id });
    expect(listed.stages.find((stage: { slug: string }) => stage.slug === "staging").hiddenBy).toBeNull();
  });
});

describe("a command printed for a stage", () => {
  it("names -s for a stage the marker sends elsewhere, though it is the default there", () => {
    const session = new DeploySession({}, access, repository);
    expect(session.nextCommand("redeploy orders", { slug: "production", isDefault: true })).toBe("telo deploy redeploy orders -s production");
    expect(session.nextCommand("redeploy orders", { slug: "staging", isDefault: true })).toBe("telo deploy redeploy orders");
  });
});
