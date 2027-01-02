import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Target } from "@telorun/deploy-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { followDrain, followTeardown, recordLines, sessionLines, sessionsUpdateLine, stillLost, targetState, TEARDOWN_SILENCE_MS, TEARDOWN_WAIT_MS } from "../src/deploy/deploy-targets.js";
import { moveLine } from "../src/deploy/deploy-moves.js";

// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost, fullHostWorld } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/**
 * The management commands of `telo deploy` through the built CLI against the full host: one
 * representative write of each noun, and the refusals the command line makes before sending.
 */

const BIN = fileURLToPath(new URL("../bin/telo.mjs", import.meta.url));

// Each command is a fresh process (about 1 s to start on Linux, 2 s on Windows), and a case runs several.
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
let served: { host: TenRequestHost; address: string; close(): Promise<void> };
let host: TenRequestHost;

function telo(args: readonly string[], options: { cwd?: string; stdin?: string; token?: string } = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [BIN, "deploy", ...args], {
    cwd: options.cwd ?? path.join(dir, "work"),
    env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: path.join(home, ".cache"), NO_COLOR: "1", TELO_DEPLOY_TOKEN: options.token ?? host.token },
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (options.stdin !== undefined) child.stdin!.end(options.stdin);
  let out = "";
  let err = "";
  child.stdout!.setEncoding("utf8").on("data", (text: string) => (out += text));
  child.stderr!.setEncoding("utf8").on("data", (text: string) => (err += text));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout: out, stderr: err }));
  });
}

function json(run: { stdout: string }): Record<string, any> {
  return JSON.parse(run.stdout);
}

const project = () => [...host.projects.values()][0]!;
const stage = (slug: string) => host.stagesOf(project().id).find((one) => one.slug === slug)!;
const shop = () => host.appsOf(project().id).find((app) => app.slug === "shop")!;
const environment = (slug = "production") => host.environmentOf(shop().id, stage(slug).id)!;

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-management-")));
  fs.mkdirSync(path.join(dir, "work"));
  served = await listen((address) => fullHost(address));
  host = served.host;
  // Something runs in production, so a write can be redeployed.
  const deployment = host.deploy(environment(), { principal: { type: "token", id: "fixture", name: null }, role: "admin", projects: null, stages: null, expiresAt: null }, {
    trigger: "deploy",
    version: { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0", digest: null, integrity: null },
    runtime: host.runtimeOf("0.150.0"),
  });
  host.step(deployment);
  host.step(deployment);
});

afterAll(async () => {
  await served.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("variables and needs", () => {
  it("saves a secret given on the command line, prints no value, and redeploys with --redeploy", async () => {
    const run = await telo(["variables", "set", "shop", "STRIPE_KEY=sk_live_42", "--secret", "--redeploy", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(run.stdout + run.stderr).not.toContain("sk_live_42");
    expect(json(run)).toMatchObject({ ok: true, saved: ["STRIPE_KEY"], stage: { slug: "production" }, deployment: { status: "healthy", trigger: "redeploy" } });
    const listed = await telo(["variables", "list", "shop", "-o", "json"]);
    expect(json(listed).variables).toMatchObject([{ name: "STRIPE_KEY", secret: true, value: null }]);
  });

  it("reads the one bare NAME's value from --from-file, a trailing line break dropped", async () => {
    fs.writeFileSync(path.join(dir, "work", "key.txt"), "from a file\n");
    const run = await telo(["variables", "set", "shop", "GREETING", "--from-file", "key.txt", "-s", "staging", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("nothing runs in staging yet");
    const listed = await telo(["variables", "list", "shop", "-s", "staging", "-o", "json"]);
    expect(json(listed).variables).toMatchObject([{ name: "GREETING", value: "from a file" }]);
  });

  it("refuses a bare NAME as an invocation where nobody is at a terminal to ask, sending nothing", async () => {
    const run = await telo(["variables", "set", "shop", "TOKEN", "-o", "json"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("TOKEN has no value, and nobody is at a terminal to ask");
    expect(run.stdout).toBe("");
  });

  it("sets every field of a need and says which fields the replacement drops", async () => {
    await telo(["needs", "set", "shop", "Orders.database", "url=postgres://db", "password=hunter2"]);
    const run = await telo(["needs", "set", "shop", "Orders.database", "url=postgres://other", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("drops password");
    expect(json(run)).toMatchObject({ need: { need: "Orders.database", fields: ["url"] }, dropped: ["password"] });
    expect(run.stdout + run.stderr).not.toContain("postgres://other");
  });
});

describe("projects", () => {
  it("refuses a project name that gives no slug unless --slug does, sending nothing", async () => {
    const before = host.projects.size;
    const run = await telo(["projects", "create", "日本"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("The name '日本' gives no slug: pass --slug <slug>");
    expect(host.projects.size).toBe(before);
  });
});

describe("members and invitations", () => {
  it("refuses a change that names nothing or both a limit and its lifting, as an invocation", async () => {
    const both = await telo(["members", "update", "acc_00000000", "--all-stages", "--allow-stage", "staging"]);
    expect(both.status).toBe(2);
    expect(both.stderr).toContain("it does not go with --allow-stage");
    expect((await telo(["members", "update", "acc_00000000"])).status).toBe(2);
  });

  it("reads an invitation from standard input, asking nothing", async () => {
    for (const flag of [["--project", "shop"], ["--control-plane", served.address]]) {
      const named = await telo(["invitations", "accept", ...flag], { stdin: "hello\n" });
      expect(named.status).toBe(2);
      expect(named.stderr).toContain("The invitation names its control plane and project; --project and --control-plane do not go with accept.");
    }
    const run = await telo(["invitations", "accept"], { stdin: "hello\n" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("ERR_DEPLOY_INVITATION_INVALID");
  });
});

describe("addresses, domains and volumes", () => {
  it("lists why an address is not routed: on the address, its domains and its wanted rollout, with the detail where given", async () => {
    fullHostWorld(host).declare(environment().id, {
      addresses: [{ need: "site", primary: true, customDomains: true, error: { code: "public_url_unreachable", message: "The address is routed, and it has no valid certificate.", detail: "acme: rate limited (dns)" } }],
      volumes: [{ need: "data", sizeGib: 1 }],
    });
    const run = await telo(["addresses", "list", "shop"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("site (primary)  https://shop-production.apps.example.test  routed, tls failed");
    expect(run.stdout).toContain("error  public_url_unreachable  The address is routed, and it has no valid certificate.");
    expect(run.stdout).toContain("acme: rate limited (dns)");
  });

  it("adds a domain, shows the record to create, and once verified the host assigns it and rolls out", async () => {
    const added = await telo(["domains", "add", "shop", "shop.example.com", "-o", "json"]);
    expect(added.status).toBe(0);
    expect(added.stdout).toContain('"records"');
    expect(json(added)).toMatchObject({ domain: { domain: "shop.example.com", verified: false, assignment: { need: "site", use: "address" } }, records: [{ type: "TXT", name: "_telo.shop.example.com" }] });
    expect(added.stderr).toContain("check it now: telo deploy domains verify shop shop.example.com\n");
    fullHostWorld(host).prove("shop.example.com");
    const verified = await telo(["domains", "verify", "shop", "shop.example.com", "-o", "json"]);
    expect(json(verified).domain).toMatchObject({ verified: true });
    const listed = await telo(["addresses", "list", "shop", "-o", "json"]);
    expect(json(listed).addresses[0]).toMatchObject({ need: "site", wanted: { value: "https://shop.example.com" }, domains: [{ domain: "shop.example.com", use: "address" }] });
  });

  it("makes a verified domain an address and follows the rollout it makes", async () => {
    await telo(["domains", "add", "shop", "www.example.com", "--extra"]);
    fullHostWorld(host).prove("www.example.com");
    await telo(["domains", "verify", "shop", "www.example.com"]);
    const run = await telo(["addresses", "set", "shop", "site", "www.example.com", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run)).toMatchObject({ address: { wanted: { value: "https://www.example.com" } }, deployment: { trigger: "addresses", status: "healthy" } });
  });

  it("sizes a volume in Gi, and refuses a size that is not whole GiB before sending", async () => {
    const refused = await telo(["volumes", "set", "shop", "data", "--size", "512Mi"]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("not whole GiB");
    const run = await telo(["volumes", "set", "shop", "data", "--size", "10Gi", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run).volume).toMatchObject({ need: "data", sizeGib: 10 });
  });
});

describe("apps, stages and projects", () => {
  it("refuses deleting without --yes where nobody is at a terminal, and deletes the app in one stage with it", async () => {
    const refused = await telo(["apps", "delete", "shop", "-s", "staging"]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("pass --yes");
    const run = await telo(["apps", "delete", "shop", "-s", "staging", "--yes", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run).environment.deletedAt).not.toBeNull();
    const restored = await telo(["apps", "restore", "shop", "-s", "staging", "-o", "json"]);
    expect(json(restored).environment).toMatchObject({ deletedAt: null, suspended: true });
  });

  it("creates a stage that is not the default, and makes it the default", async () => {
    const created = await telo(["stages", "create", "QA", "--slug", "qa", "-o", "json"]);
    expect(json(created).stage).toMatchObject({ slug: "qa", isDefault: false });
    const moved = await telo(["stages", "move", "qa", "--target", "eu-2", "--no-wait", "-o", "json"]);
    expect(moved.status).toBe(0);
    expect(json(moved)).toMatchObject({ ok: true, stage: { slug: "qa", placement: { name: "eu-2" } }, environments: [{ app: { slug: "shop" } }] });
    const made = await telo(["stages", "default", "qa", "-o", "json"]);
    expect(made.status).toBe(0);
    expect(project().defaultStageId).toBe(stage("qa").id);
    await telo(["stages", "default", "production"]);
  });

  it("links a workspace by editing its marker's deploy block, keeping every other line", async () => {
    const workspace = path.join(dir, "workspace");
    fs.mkdirSync(path.join(workspace, "apps"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "telo-workspace.yaml"), "# what telo run reads\nenv:\n  files: [.env]\n");
    const run = await telo(["projects", "link"], { cwd: path.join(workspace, "apps") });
    expect(run.status).toBe(0);
    expect(fs.readFileSync(path.join(workspace, "telo-workspace.yaml"), "utf8")).toBe(`# what telo run reads\nenv:\n  files: [.env]\n\ndeploy:\n  controlPlane: ${served.address}\n  project: ${project().id}\n`);
    expect(fs.existsSync(path.join(workspace, "apps", ".telo"))).toBe(false);
  });

  it("links a directory outside a workspace in .telo/deploy.json, creating no marker", async () => {
    const linked = path.join(dir, "linked");
    fs.mkdirSync(linked);
    const run = await telo(["projects", "link", "acme"], { cwd: linked });
    expect(run.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(linked, ".telo", "deploy.json"), "utf8"))).toEqual({ version: 1, controlPlane: served.address, project: project().id });
    expect(fs.existsSync(path.join(linked, "telo-workspace.yaml"))).toBe(false);
  });
});

describe("targets, tokens and trusts", () => {
  it("turns sessions on with --max-sessions, saying who may now run code there", async () => {
    await telo(["targets", "enroll", "lab-1"]);
    const target = json(await telo(["targets", "show", "lab-1", "-o", "json"])).target;
    expect((await telo(["targets", "show", "lab-1"])).stdout).toContain("  sessions 0 of 0  unavailable: sessions_unavailable — no base domain\n  desktopHost  unavailable: desktop_host_unavailable — Only This computer runs desktop apps.\n");
    fullHostWorld(host).sessions(target.id, [], { status: "available", code: null, message: "wildcard *.apps.example.com" });
    const run = await telo(["targets", "update", "lab-1", "--max-sessions", "4"]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("Any account of this control plane, viewers included, may now run code on lab-1, isolated from its environments.");
    expect(run.stdout).toBe("lab-1  no driver yet  sessions 0 of 4  available: wildcard *.apps.example.com\n");
    expect((await telo(["targets", "update", "lab-1", "--max-sessions", "-1"])).status).toBe(2);
  });

  it("names each session a deletion deletes, and asks for --yes where nobody can confirm", async () => {
    await telo(["targets", "enroll", "lab-2"]);
    const target = json(await telo(["targets", "show", "lab-2", "-o", "json"])).target;
    const session = (id: string, name: string, workspace: string, status: "running" | "suspended") =>
      ({ id, workspace, owner: { type: "user", id: `acc_${id}`, name }, status, createdAt: "2026-12-01T10:00:00.000Z", lastActiveAt: "2026-12-01T10:00:00.000Z" });
    fullHostWorld(host).sessions(target.id, [session("k3x9q2", "ana@example.com", "shop", "running"), session("m7p2w4", "bo@example.com", "billing", "suspended")]);
    const refused = await telo(["targets", "delete", "lab-2"]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("lab-2 holds 2 sessions, deleted with it: confirm at a terminal, or pass --yes.");
    expect((await telo(["targets", "delete", "lab-2", "--yes"])).status).toBe(0);
  });

  it("writes a target's sessions as the transcripts show them", () => {
    const target = { name: "eu-1", driver: "systemd", isolated: true, sessions: { max: 4, running: 0 }, capabilities: { sessions: { status: "available", code: null, message: "behind a proxy of yours" } } } as unknown as Target;
    expect(sessionsUpdateLine(target)).toBe("eu-1  systemd  isolated  sessions 0 of 4  available: behind a proxy of yours");
    const session = (name: string, workspace: string, status: "running" | "suspended") =>
      ({ id: "s", workspace, owner: { type: "user" as const, id: "a", name }, status, createdAt: "", lastActiveAt: "" });
    expect(sessionLines(target, [session("ana@example.com", "shop", "running"), session("bo@example.com", "billing", "suspended")])).toEqual([
      "eu-1 holds 2 sessions, deleted with it:",
      "  ana@example.com  shop     running",
      "  bo@example.com   billing  suspended",
    ]);
  });

  it("enrolls a new target: the install command and the single-use token, apart", async () => {
    const run = await telo(["targets", "enroll", "eu-1", "--base-domain", "eu.example.com"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("  docker  curl -fsSL https://telo.example.com/agent/docker.sh -o docker.sh && sudo sh docker.sh");
    expect(run.stdout).toMatch(/^Enrollment token \(shown once\): tet_\S+$/m);
    expect(run.stderr).toContain("created target eu-1");
  });

  it("refuses --set before anything is sent while the target's driver has reported no settings", async () => {
    const run = await telo(["targets", "update", "eu-1", "--set", "proxy.memoryMiB=256"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("has not reported its settings yet");
  });

  it("deletes a target no machine enrolled as at once, and says so in its envelope", async () => {
    await telo(["targets", "enroll", "eu-9"]);
    const run = await telo(["targets", "delete", "eu-9", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run)).toMatchObject({ ok: true, removed: true, command: null, target: { name: "eu-9", deletedAt: expect.any(String) } });
    expect((await telo(["targets", "show", "eu-9"])).status).toBe(1);
  });

  it("drains a target to another, lists it draining, and undrains it", async () => {
    await telo(["targets", "enroll", "eu-3"]);
    await telo(["targets", "enroll", "eu-4"]);
    const run = await telo(["targets", "drain", "eu-3", "--to", "eu-4", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run)).toMatchObject({ ok: true, target: { name: "eu-3", drain: { remaining: 0, blocked: 0 } }, environments: [] });
    expect((await telo(["targets", "list"])).stdout).toMatch(/^eu-3 +\S+ +no driver yet +draining/m);
    const undrained = await telo(["targets", "undrain", "eu-3"]);
    expect(undrained.status).toBe(0);
    expect(undrained.stdout).not.toContain("draining");
  });

  it("takes --no-wait on a drain and a delete, and returns without following", async () => {
    await telo(["targets", "enroll", "eu-5"]);
    await telo(["targets", "enroll", "eu-6"]);
    const drained = await telo(["targets", "drain", "eu-5", "--to", "eu-6", "--no-wait", "-o", "json"]);
    expect(drained.status).toBe(0);
    expect(json(drained)).toMatchObject({ ok: true, target: { name: "eu-5", drain: { remaining: 0 } } });
    await telo(["targets", "undrain", "eu-5"]);
    const deleted = await telo(["targets", "delete", "eu-5", "--no-wait", "-o", "json"]);
    expect(deleted.status).toBe(0);
    expect(json(deleted)).toMatchObject({ ok: true, target: { name: "eu-5", deletedAt: expect.any(String) } });
  });

  it("makes a token limited to the project and one stage, shown once on stdout", async () => {
    const run = await telo(["tokens", "create", "ci", "--role", "deployer", "--allow-stage", "staging", "--expires", "30d"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^tdt_\S+\n$/);
    const listed = await telo(["tokens", "list", "-o", "json"]);
    expect(json(listed).tokens).toMatchObject([{ name: "ci", role: "deployer", projects: [project().id], stages: [stage("staging").id] }]);
  });

  it("names the stage a token limited to another may not act in", async () => {
    const token = (await telo(["tokens", "create", "ci-only-staging", "--role", "deployer", "--allow-stage", "staging"])).stdout.trim();
    const run = await telo(["redeploy", "shop", "-s", "production"], { token });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`insufficient_role`);
    expect(run.stderr).toContain(`It takes the role deployer in stage ${stage("production").id}, which this credential is not limited to, or which is protected.`);
  });

  it("trusts a named GitHub repository's jobs for one stage, and refuses an unnamed one where nobody can confirm it", async () => {
    const refused = await telo(["trusts", "add", "github"]);
    expect(refused.status).toBe(2);
    const run = await telo(["trusts", "add", "github", "acme/shop", "--allow-stage", "production", "-o", "json"]);
    expect(run.status).toBe(0);
    expect(json(run).trust).toMatchObject({ type: "github", role: "deployer", claims: { repository: ["acme/shop"] }, projects: [project().id], stages: [stage("production").id] });
  });

  it("trusts every token of an issuer with no claim, and grants no project with --no-projects", async () => {
    const refused = await telo(["trusts", "add", "oidc", "--issuer", "https://accounts.example.com", "--role", "viewer", "--no-projects", "--all-projects"]);
    expect(refused.status).toBe(2);
    const run = await telo(["trusts", "add", "oidc", "--issuer", "https://accounts.example.com", "--role", "viewer", "--no-projects", "-o", "json"]);
    expect(run.status, run.stderr).toBe(0);
    expect(json(run).trust).toMatchObject({ type: "oidc", role: "viewer", claims: {}, projects: [], stages: null });
    expect(run.stderr).toContain("every token of https://accounts.example.com now deploys as viewer of no project");
  });
});

describe("following a drain", () => {
  const drained = (remaining: number, blocked: number): Target => ({ drain: { remaining, blocked } }) as unknown as Target;

  it("follows until what is left is blocked, or nothing is", async () => {
    const answers = [drained(3, 0), drained(2, 1), drained(1, 1)];
    let paused = 0;
    expect((await followDrain(async () => answers.shift()!, async () => void paused++)).drain).toMatchObject({ remaining: 1, blocked: 1 });
    expect(paused).toBe(2);
  });

  it("prints each environment's move", () => {
    const item = (move: unknown) => ({ app: { slug: "shop" }, stage: { slug: "production" }, environment: { deletedAt: null }, move }) as never;
    expect(moveLine(item({ status: "moving", deployment: { status: "preparing" }, error: null }))).toBe("  shop · production  moving (preparing)");
    expect(moveLine(item({ status: "blocked", deployment: null, error: { code: "capacity_exceeded", message: "There is no room for this where the environment runs.", detail: "2 instances of 512 MiB" } }))).toBe(
      "  shop · production  blocked capacity_exceeded There is no room for this where the environment runs. (2 instances of 512 MiB)",
    );
    expect(moveLine(item({ status: "moved", deployment: null, error: null }))).toBe("  shop · production  moved");
  });

  it("names each record that still leads a forwarded address to the drained target, and the addresses it leads", () => {
    const source = { name: "eu-1" } as unknown as Target;
    const destination = { name: "eu-2", routingAddresses: ["198.51.100.7"] } as unknown as Target;
    const forward = (address: string, record: string | null, resolvesHere: boolean | null) => ({ address, record, resolvesHere }) as never;
    const forwards = [
      forward("https://shop.eu.example.com", "*.eu.example.com", true),
      forward("https://blog.eu.example.com", "*.eu.example.com", null),
      forward("https://example.com", "example.com", true),
      forward("https://moved.eu.example.com", "*.eu.example.com", false),
      forward("https://203.0.113.7:20001", null, true),
    ];
    expect(recordLines(source, destination, forwards)).toEqual([
      "Point these records at eu-2 (198.51.100.7), then delete eu-1:",
      "  *.eu.example.com  (https://shop.eu.example.com, https://blog.eu.example.com)",
      "  example.com  (https://example.com)",
      "  https://203.0.113.7:20001 answers through eu-1 until it is deleted",
      "  telo deploy targets delete eu-1",
    ]);
    expect(targetState({ deletedAt: null, drain: null, forwarding: 2, status: "ready" } as unknown as Target)).toBe("forwarding");
  });
});

describe("following a deleted target", () => {
  const target = (state: "connected" | "disconnected"): Target => ({ agent: { state } }) as unknown as Target;
  /** A clock that moves only as it is paused. */
  const clock = () => {
    let now = 0;
    return { now: () => now, pause: async (ms: number) => void (now += ms) };
  };

  it("ends once the target is gone", async () => {
    const answers = [target("connected"), target("connected"), null];
    expect(await followTeardown(async () => answers.shift()!, clock())).toBe(true);
  });

  it("stops after its agent has not been connected for a minute, and after ten minutes however connected", async () => {
    const silent = clock();
    expect(await followTeardown(async () => target("disconnected"), silent)).toBe(false);
    expect(silent.now()).toBe(TEARDOWN_SILENCE_MS);
    const talking = clock();
    expect(await followTeardown(async () => target("connected"), talking)).toBe(false);
    expect(talking.now()).toBe(TEARDOWN_WAIT_MS);
  });

  it("names what its machine runs that the control plane does not know, and every address it still forwards, as what would be lost", () => {
    const checks = [
      { code: "orphaned_environment", status: "fail", message: "shop runs here and belongs to nothing." },
      { code: "agent_connected", status: "fail", message: "The agent is not connected." },
      { code: "orphaned_volume", status: "pass", message: "none" },
    ];
    expect(stillLost({ checks } as unknown as Target)).toEqual(["shop runs here and belongs to nothing."]);
    expect(stillLost({ checks: null } as unknown as Target)).toEqual([]);
    const forwards = [
      { address: "https://shop.eu.example.com", record: "*.eu.example.com", resolvesHere: true },
      { address: "https://moved.eu.example.com", record: "*.eu.example.com", resolvesHere: false },
    ] as never[];
    expect(stillLost({ name: "eu-1", checks: null } as unknown as Target, forwards)).toEqual([
      "https://shop.eu.example.com still leads here (*.eu.example.com), and stops answering once eu-1 is gone.",
      "https://moved.eu.example.com leads elsewhere now, but a resolver may still hold the record that led here (*.eu.example.com): it stops answering through eu-1 once eu-1 is gone.",
    ]);
  });
});

describe("the commands it prints", () => {
  const production = { principal: { type: "token", id: "fixture", name: null }, role: "admin" as const, projects: null, stages: null, expiresAt: null };

  it("name -s exactly where the stage acted on is not the project's default", async () => {
    const deployment = host.deploy(environment(), production, { trigger: "deploy", version: { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.1", digest: null, integrity: null }, runtime: host.runtimeOf("0.150.0") });
    host.step(deployment);
    host.step(deployment);
    const named = (run: { stderr: string }) => run.stderr.split("\n").filter((line) => / -s\b/.test(line));
    const onDefault = [await telo(["rollback", "shop"]), await telo(["variables", "set", "shop", "PRINTED=1"])];
    expect(onDefault.map((run) => run.status)).toEqual([0, 0]);
    expect(onDefault[1]!.stderr).toContain("saved, not deployed: telo deploy redeploy shop\n");
    expect(onDefault.flatMap(named)).toEqual([]);

    await telo(["stages", "default", "staging"]);
    const saved = await telo(["variables", "set", "shop", "PRINTED=2", "-s", "production"]);
    expect(saved.stderr).toContain("saved, not deployed: telo deploy redeploy shop -s production\n");
    const added = await telo(["domains", "add", "shop", "printed.example.com", "-s", "production"]);
    expect(added.stderr).toContain("check it now: telo deploy domains verify shop printed.example.com -s production\n");
    await telo(["apps", "delete", "shop", "-s", "production", "--yes"]);
    const restored = await telo(["apps", "restore", "shop", "-s", "production"]);
    expect(restored.stderr).toContain("resume it with telo deploy resume shop -s production\n");

    await telo(["stages", "default", "production"]);
    await telo(["apps", "delete", "shop", "--yes"]);
    const again = await telo(["apps", "restore", "shop"]);
    expect(again.stderr).toContain("resume it with telo deploy resume shop\n");
    expect(named(again)).toEqual([]);
  }, 60_000);

  it("name the app and -s by the same rule in the redeploy a rollback refused for an erased value leaves to run", async () => {
    expect((await telo(["resume", "shop"])).status).toBe(0);
    // A deployment recording the value, then one past it that erases it: rolling back would need it.
    const erase = async (name: string, stageArgs: string[]) => {
      expect((await telo(["variables", "set", "shop", `${name}=leaked`, "--secret", "--redeploy", ...stageArgs])).status).toBe(0);
      const recorded = environment().currentDeploymentId!;
      expect((await telo(["variables", "unset", "shop", name, "--erase-recorded", "--redeploy", ...stageArgs])).status).toBe(0);
      return recorded;
    };

    await telo(["stages", "default", "staging"]);
    const recorded = await erase("LEAKED_ONE", ["-s", "production"]);
    const refused = await telo(["rollback", "shop", "-s", "production"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`Redeploy instead: \`telo deploy redeploy shop --deployment ${recorded} -s production\`.`);
    const redeployed = await telo(["redeploy", "shop", "--deployment", recorded, "-s", "production", "-o", "json"]);
    expect(redeployed.status).toBe(0);
    expect(json(redeployed)).toMatchObject({ stage: { slug: "production" }, deployment: { trigger: "redeploy", status: "healthy" } });

    await telo(["stages", "default", "production"]);
    const again = await erase("LEAKED_TWO", []);
    const onDefault = await telo(["rollback", "shop"]);
    expect(onDefault.stderr).toContain(`Redeploy instead: \`telo deploy redeploy shop --deployment ${again}\`.`);
  }, 60_000);
});
