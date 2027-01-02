import { listen, startFixtureHost, TenRequestHost, Refusal, type ListeningHost } from "@telorun/deploy-protocol/fixture-host";
import { encodeToken, type Deployment } from "@telorun/deploy-protocol";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { runAuthLogin, runAuthLogout, runAuthStatus } from "../src/commands/auth.js";
import { selfInvocation } from "../src/deploy/build-with-release.js";
import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { deployApplication, type DeployFlowOptions } from "../src/deploy/deploy-flow.js";
import { logs } from "../src/deploy/deploy-logs.js";
import { promote } from "../src/deploy/deploy-promote.js";
import { status } from "../src/deploy/deploy-status.js";
import { reportFailure } from "../src/deploy/deploy-report.js";
import { DeploySession } from "../src/deploy/deploy-session.js";
import { Output, installOutput } from "../src/output.js";
import { defaultCliServices } from "../src/share/cli-services.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { FakeAccounts } from "./__fixtures__/sign-in/fake-accounts.js";
// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/**
 * `telo deploy` and `telo auth login` against hosts of the deploy protocol: the ten-request fixture
 * host through the built CLI, and the deploy protocol's full in-memory host in process.
 */

const BIN = fileURLToPath(new URL("../bin/telo.mjs", import.meta.url));
const SECRET = Buffer.alloc(32, 7).toString("base64url");

let dir: string;
let stdout: string[];
let stderr: string[];
let restoreOutput: () => void;

function capture(format: "text" | "json"): void {
  restoreOutput?.();
  stdout = [];
  stderr = [];
  restoreOutput = installOutput(new Output({ format, stdout: { write: (chunk: string) => stdout.push(chunk) }, stderr: { write: (chunk: string) => stderr.push(chunk) }, env: { NO_COLOR: "1" } }));
}

function envelope(): Record<string, any> {
  return JSON.parse(stdout.join(""));
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-command-")));
  capture("json");
});

afterEach(() => {
  restoreOutput();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The built CLI, run as a child that does not block the hosts this process serves. */
function telo(args: readonly string[], env: NodeJS.ProcessEnv, cwd = dir): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: path.join(home, ".cache"), NO_COLOR: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
  child.stderr.setEncoding("utf8").on("data", (text: string) => (err += text));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout: out, stderr: err }));
  });
}

describe("the built CLI against the ten-request host", () => {
  let host: ListeningHost;
  beforeAll(async () => {
    host = await startFixtureHost();
  });
  afterAll(() => host.close());

  it("deploys a published application with no file edited before, follows it to healthy and writes the marker lines", async () => {
    const run = await telo(["deploy", "oci://registry.example.com/acme/shop@1.0.0", "--telo", "0.150.0", "-o", "json"], { TELO_DEPLOY_TOKEN: host.token });
    expect(run.stderr).toContain("shop · production · telo 0.150.0 (--telo)");
    expect(run.status).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result).toMatchObject({ ok: true, app: { slug: "shop" }, stage: { slug: "production" }, telo: { version: "0.150.0", source: "--telo" }, deployment: { status: "healthy", version: { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0" } } });
    expect(fs.readFileSync(path.join(dir, "telo-workspace.yaml"), "utf8")).toBe(`deploy:\n  controlPlane: ${host.address}\n  project: ${result.project.id}\n`);
  }, 60_000);

  it("sends a published application's pin, written as Telo writes it, in the form the protocol carries", async () => {
    const digest = Buffer.alloc(32, 0xab);
    const run = await telo(["deploy", `oci://registry.example.com/acme/shop@1.0.0#sha256-${digest.toString("base64url")}`, "--telo", "0.150.0", "-o", "json"], { TELO_DEPLOY_TOKEN: host.token });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).deployment.version).toMatchObject({ type: "oci", integrity: `sha256-${digest.toString("hex")}` });
  }, 60_000);

  it("refuses a bare word that names no command, sending nothing", async () => {
    const run = await telo(["deploy", "shop"], { TELO_DEPLOY_TOKEN: host.token });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("telo deploy redeploy shop");
  }, 60_000);

  it("refuses before sending what the host does not advertise", async () => {
    const run = await telo(["deploy", "rollback", "shop", "-o", "json"], { TELO_DEPLOY_TOKEN: host.token });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout).problem).toMatchObject({ code: "ERR_DEPLOY_FEATURE_UNSUPPORTED", details: { features: ["rollback"] } });
  }, 60_000);
});

describe("a checkout deployed and promoted across control planes", () => {
  const closers: (() => Promise<void>)[] = [];
  let staging: Awaited<ReturnType<typeof listen<TenRequestHost>>>;
  let production: Awaited<ReturnType<typeof listen<TenRequestHost>>>;
  let repository: string;
  let saved: Record<string, string | undefined>;
  let access: DeployAccess;
  let deployed: Deployment;

  beforeAll(async () => {
    staging = await listen((address) => fullHost(address));
    production = await listen((address) => fullHost(address));
    closers.push(staging.close, production.close);
    repository = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-checkout-")));
    saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = path.join(repository, ".gitconfig-test");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n");
    const project = (host: TenRequestHost) => [...host.projects.values()][0]!.id;
    fs.mkdirSync(path.join(repository, "apps", "orders"), { recursive: true });
    fs.writeFileSync(path.join(repository, "apps", "orders", "telo.yaml"), "kind: Telo.Application\nmetadata:\n  name: Orders\n  version: 1.0.0\n");
    fs.writeFileSync(
      path.join(repository, "telo-workspace.yaml"),
      `deploy:\n  controlPlane: ${staging.address}\n  project: ${project(staging.host)}\n  stages:\n    production:\n      controlPlane: ${production.address}\n      project: ${project(production.host)}\n`,
    );
    fs.writeFileSync(path.join(repository, ".gitignore"), ".telo/\n.gitconfig-test\n");
    execFileSync("git", ["init", "-q"], { cwd: repository });
    execFileSync("git", ["add", "."], { cwd: repository });
    execFileSync("git", ["commit", "-q", "-m", "orders"], { cwd: repository });
    const env = { TELO_DEPLOY_TOKEN: `${staging.host.token} ${production.host.token}` };
    access = { env, credentials: new DeployCredentialsFile(path.join(repository, ".telo", "credentials")), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(repository, ".telo", "credentials") }) };
  }, 30_000);

  afterAll(async () => {
    for (const close of closers) await close();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(repository, { recursive: true, force: true });
  });

  const options = (extra: Partial<DeployFlowOptions> = {}): DeployFlowOptions => ({ target: "./apps/orders", stage: "staging", telo: "0.150.0", create: true, allowDirty: false, acceptSource: false, wait: true, ...extra });
  const running = { version: "0.150.0", invocation: selfInvocation };

  it("builds the archive with the deployment's telo, uploads it and records the commit and the workspace path", async () => {
    await deployApplication(options(), { session: new DeploySession({ stage: "staging" }, access, repository), prompts: null, running });
    expect(process.exitCode).toBeUndefined();
    const result = envelope();
    expect(result).toMatchObject({ ok: true, created: ["app orders"], app: { slug: "orders" }, stage: { slug: "staging" }, deployment: { status: "healthy", version: { type: "archive" } } });
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();
    expect(result.deployment.provenance).toMatchObject({ commit: head, path: "apps/orders", dirty: false, gitIgnoredFiles: 0 });
    deployed = staging.host.deployments.get(result.deployment.id)!;
  }, 120_000);

  it("records the app's path in the workspace a first deploy's marker lines make", async () => {
    const checkout = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-first-")));
    const first = await listen((address) => fullHost(address));
    try {
      fs.mkdirSync(path.join(checkout, "apps", "orders"), { recursive: true });
      fs.writeFileSync(path.join(checkout, "apps", "orders", "telo.yaml"), "kind: Telo.Application\nmetadata:\n  name: Orders\n  version: 1.0.0\n");
      fs.writeFileSync(path.join(checkout, ".gitignore"), ".telo/\n");
      execFileSync("git", ["init", "-q"], { cwd: checkout });
      execFileSync("git", ["add", "."], { cwd: checkout });
      execFileSync("git", ["commit", "-q", "-m", "orders"], { cwd: checkout });
      const env = { TELO_DEPLOY_TOKEN: first.host.token };
      const firstAccess = { env, credentials: new DeployCredentialsFile(path.join(checkout, ".telo", "credentials")), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(checkout, ".telo", "credentials") }) };
      await deployApplication(options({ stage: undefined }), { session: new DeploySession({}, firstAccess, checkout), prompts: null, running });
      const result = envelope();
      expect(result).toMatchObject({ ok: true, deployment: { status: "healthy", provenance: { path: "apps/orders" } } });
      expect([...first.host.apps.values()].map((app) => app.source).filter((source) => source.type === "workspace")).toEqual([{ type: "workspace", name: "Orders", path: "apps/orders" }]);
      expect(fs.existsSync(path.join(checkout, "telo-workspace.yaml"))).toBe(true);
    } finally {
      await first.close();
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  }, 120_000);

  it("creates the project --project names when the host has none of that name, and refuses an unknown one that is no slug", async () => {
    const checkout = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-named-")));
    const first = await listen((address) => fullHost(address));
    try {
      fs.mkdirSync(path.join(checkout, "apps", "orders"), { recursive: true });
      fs.writeFileSync(path.join(checkout, "apps", "orders", "telo.yaml"), "kind: Telo.Application\nmetadata:\n  name: Orders\n  version: 1.0.0\n");
      fs.writeFileSync(path.join(checkout, ".gitignore"), ".telo/\n");
      execFileSync("git", ["init", "-q"], { cwd: checkout });
      execFileSync("git", ["add", "."], { cwd: checkout });
      execFileSync("git", ["commit", "-q", "-m", "orders"], { cwd: checkout });
      const env = { TELO_DEPLOY_TOKEN: first.host.token };
      const firstAccess = { env, credentials: new DeployCredentialsFile(path.join(checkout, ".telo", "credentials")), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(checkout, ".telo", "credentials") }) };
      await deployApplication(options({ stage: undefined }), { session: new DeploySession({ project: "orders-team" }, firstAccess, checkout), prompts: null, running });
      expect(envelope()).toMatchObject({ ok: true, created: expect.arrayContaining(["project orders-team"]), deployment: { status: "healthy" } });

      capture("json");
      await deployApplication(options({ stage: undefined }), { session: new DeploySession({ project: "prj_unknown" }, firstAccess, checkout), prompts: null, running }).catch((error: unknown) => reportFailure(error));
      expect(envelope().problem).toMatchObject({ message: expect.stringContaining("There is no project 'prj_unknown'") });
    } finally {
      await first.close();
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  }, 120_000);

  it("refuses a file the commit does not fix, uploading nothing", async () => {
    fs.appendFileSync(path.join(repository, "apps", "orders", "telo.yaml"), "# edited\n");
    try {
      const before = staging.host.deployments.size;
      await deployApplication(options(), { session: new DeploySession({ stage: "staging" }, access, repository), prompts: null, running }).catch((error: unknown) => reportFailure(error));
      expect(envelope().problem).toMatchObject({ code: "ERR_DEPLOY_SOURCE_NOT_COMMITTED", details: { total: 1, files: [{ path: "apps/orders/telo.yaml", reason: "modified" }] } });
      expect(staging.host.deployments.size).toBe(before);
    } finally {
      execFileSync("git", ["checkout", "--", "apps/orders/telo.yaml"], { cwd: repository });
    }
  }, 120_000);

  it("promotes what staging runs to a stage another control plane holds: the archive copied by digest, an origin named, no value crossing", async () => {
    await promote(new DeploySession({}, access, repository), "orders", "production", { from: "staging", create: true }, null);
    expect(process.exitCode).toBeUndefined();
    const result = envelope();
    expect(result.controlPlane).toBe(production.address);
    const promoted = production.host.deployments.get(result.deployment.id)!;
    expect(promoted.version).toEqual(deployed.version);
    expect(promoted.runtime?.telo).toBe("0.150.0");
    expect(promoted.origin).toEqual({ address: staging.address, deploymentId: deployed.id, stage: "staging" });
  }, 60_000);
  it("promotes a source version across control planes as the archive built from it, and refuses one not built yet", async () => {
    const recorded = staging.host.deployments.get(deployed.id)!;
    const archive = deployed.version as { type: "archive"; digest: string };
    const source = `sha256:${"5".repeat(64)}`;
    try {
      recorded.version = { type: "source", digest: source, archive: archive.digest };
      await promote(new DeploySession({}, access, repository), "orders", "production", { from: "staging", create: true }, null);
      const promoted = production.host.deployments.get(envelope().deployment.id)!;
      expect(promoted.version).toEqual({ type: "archive", digest: archive.digest });
      recorded.version = { type: "source", digest: source, archive: null };
      capture("json");
      await promote(new DeploySession({}, access, repository), "orders", "production", { from: "staging", create: true }, null).catch((error: unknown) => reportFailure(error));
      expect(envelope().problem).toMatchObject({ code: "ERR_DEPLOY_PROMOTION_SOURCE_UNAVAILABLE" });
      expect(envelope().problem.message).toContain("its source is not built yet");
    } finally {
      recorded.version = deployed.version;
    }
  }, 60_000);

  it("says a stage is behind by the commits made since it was deployed, and --exit-code exits 1", async () => {
    fs.writeFileSync(path.join(repository, "apps", "orders", "README.md"), "Orders.\n");
    execFileSync("git", ["add", "."], { cwd: repository });
    execFileSync("git", ["commit", "-q", "-m", "readme"], { cwd: repository });
    await status("./apps/orders", { allStages: false, exitCode: true }, { session: new DeploySession({ stage: "staging" }, access, repository) });
    expect(process.exitCode).toBe(1);
    expect(envelope().stages).toMatchObject([{ stage: { slug: "staging" }, state: "behind", code: { state: "behind", commits: 1 } }]);
  });

  it("prints what the app's instances write, one JSON document per event", async () => {
    await logs(new DeploySession({ stage: "staging" }, access, repository), "orders", { follow: false });
    expect(stdout.join("").trim().split("\n").map((line) => JSON.parse(line))).toMatchObject([{ type: "line", text: "hello" }, { type: "end", code: "complete" }]);
  });
});

describe("telo auth login", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  function accessIn(env: NodeJS.ProcessEnv = {}): DeployAccess {
    return { env, credentials: new DeployCredentialsFile(dir), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: dir }) };
  }

  it("exchanges a sign-in code at the address it names and keeps the token there, which logout forgets", async () => {
    let code = "";
    const served = await listen(
      (address) =>
        new TenRequestHost({ address }, (host) => ({
          authorization: [{ type: "sign-in-code", url: `${address}/deploy/sign-in` }],
          outside: async (request, url) => {
            if (url.pathname !== "/deploy/sign-in") return null;
            const { code: given } = (await request.json()) as { code: string };
            if (given !== code) throw new Refusal("unauthorized");
            code = "";
            return Response.json({ token: host.mint({ principal: { type: "token", id: "tok_0123456789abcdef", name: "laptop" }, role: "deployer", projects: null, stages: null, expiresAt: null }), expiresAt: null });
          },
        })),
    );
    closers.push(served.close);
    code = encodeToken({ kind: "sign-in-code", address: served.address, secret: SECRET });
    const access = accessIn();
    await runAuthLogin({ target: code }, defaultCliServices({}), access);
    expect(envelope()).toMatchObject({ ok: true, address: served.address, verified: true, role: "deployer", principal: { name: "laptop" } });
    expect(Object.keys((await access.credentials!.read()).controlPlanes)).toEqual([served.address]);
    expect(stderr.join("")).not.toContain("tdt_");

    capture("json");
    await runAuthLogout(defaultCliServices({}), served.address, access);
    expect(envelope()).toEqual({ ok: true, address: served.address, signedIn: false });
    expect((await access.credentials!.read()).controlPlanes).toEqual({});
    expect(stderr.join("")).toContain("telo deploy tokens revoke tok_0123456789abcdef");
  });

  it("lists each control plane signed in to in telo auth status, confirmed with it", async () => {
    const served = await startFixtureHost();
    closers.push(served.close);
    const access = accessIn();
    await access.credentials!.update((document) => ({ document: { ...document, controlPlanes: { [served.address]: { token: served.token, expiresAt: null, signedInAt: new Date().toISOString() } } }, result: undefined }));
    await runAuthStatus({ ...defaultCliServices({}), signIn: access.signIn, credentials: access.signIn }, access);
    expect(envelope().controlPlanes).toEqual([{ address: served.address, verified: true, role: "admin", principal: expect.objectContaining({ type: "token" }) }]);
    expect(stderr.join("")).toContain(served.address);
    expect(stderr.join("")).not.toContain("tdt_");
  });

  it("authorizes a host offering oauth at its issuer and sends the token as it is bound, with a proof per request", async () => {
    const accounts = await FakeAccounts.start();
    closers.push(() => accounts.close());
    const proofs: string[] = [];
    const served = await listen((address) => {
      const host = new TenRequestHost({ address }, () => ({ authorization: [{ type: "oauth", issuer: accounts.url, clientId: "telo-cli", resource: `${address}/deploy`, scopes: ["openid", "offline_access"] }] }));
      // The fixture reads only Bearer deploy tokens: a DPoP-bound access token stands for its admin here.
      return {
        handle: async (request: Request) => {
          const authorization = request.headers.get("authorization") ?? "";
          if (!authorization.startsWith("DPoP access-")) return host.handle(request);
          proofs.push(request.headers.get("dpop") ?? "");
          const headers = new Headers(request.headers);
          headers.set("authorization", `Bearer ${host.token}`);
          return host.handle(new Request(request.url, { method: request.method, headers }));
        },
      };
    });
    closers.push(served.close);
    const approving = setInterval(() => {
      const shown = /Enter the code (\S+) at/.exec(stderr.join(""));
      if (shown) accounts.approveDevice(shown[1]!);
    }, 20);
    try {
      await runAuthLogin({ target: served.address, deviceCode: true }, defaultCliServices({}), accessIn());
    } finally {
      clearInterval(approving);
    }
    expect(envelope()).toMatchObject({ ok: true, address: served.address, verified: true, role: "admin" });
    expect(accounts.deviceAuthorizations[0]!.resource).toBe(`${served.address}/deploy`);
    expect(proofs.length).toBeGreaterThan(0);
    expect(proofs.every((proof) => proof.split(".").length === 3)).toBe(true);
  });
});
