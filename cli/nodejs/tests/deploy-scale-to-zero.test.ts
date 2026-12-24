import { FEATURES } from "@telorun/deploy-protocol";
import { listen } from "@telorun/deploy-protocol/fixture-host";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fullHost } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** `telo deploy scale`, `status` and `logs` where an environment scales to zero, through the built CLI. */

const BIN = fileURLToPath(new URL("../bin/telo.mjs", import.meta.url));

vi.setConfig({ testTimeout: 60_000 });

/** The full host, and the `handle` that records each `scale` body before it answers. */
interface Wrapper {
  full: ReturnType<typeof fullHost>;
  handle(request: Request): Promise<Response>;
}
interface Served {
  host: Wrapper;
  address: string;
  sent: unknown[];
  close(): Promise<void>;
}

let dir: string;
const closers: (() => Promise<void>)[] = [];

/** A full host that records the body of each `scale` it is sent, running something in production. */
async function serve(features?: readonly string[], options?: { scaleToZero?: "required" | "optional" }): Promise<Served> {
  const sent: unknown[] = [];
  const served = await listen((address): Wrapper => {
    const full = fullHost(address, features, options);
    return {
      full,
      handle: async (request: Request) => {
        if (new URL(request.url).pathname.endsWith("/scale")) sent.push(await request.clone().json());
        return full.handle(request);
      },
    };
  });
  closers.push(served.close);
  const project = [...served.host.full.projects.values()][0]!;
  const app = served.host.full.addApp(project, "shop-admin", { type: "workspace", path: null, name: "ShopAdmin" });
  const environment = served.host.full.environmentOf(app.id, served.host.full.stagesOf(project.id).find((one) => one.slug === "production")!.id)!;
  const deployment = served.host.full.deploy(environment, { principal: { type: "token", id: "fixture", name: null }, role: "admin", projects: null, stages: null, expiresAt: null }, {
    trigger: "deploy",
    version: { type: "oci", ref: "registry.example.com/acme/shop-admin", version: "1.0.0", digest: null, integrity: null },
    runtime: served.host.full.runtimeOf("0.150.0"),
  });
  served.host.full.step(deployment);
  served.host.full.step(deployment);
  return { ...served, sent };
}

const environmentOf = (served: Served, stage = "production") => {
  const project = [...served.host.full.projects.values()][0]!;
  const app = served.host.full.appsOf(project.id).find((one) => one.slug === "shop-admin")!;
  return served.host.full.environmentOf(app.id, served.host.full.stagesOf(project.id).find((one) => one.slug === stage)!.id)!;
};

function telo(served: Served, args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [BIN, "deploy", ...args], {
    cwd: path.join(dir, "work"),
    env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: path.join(home, ".cache"), NO_COLOR: "1", TELO_DEPLOY_TOKEN: served.host.full.token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout!.setEncoding("utf8").on("data", (text: string) => (out += text));
  child.stderr!.setEncoding("utf8").on("data", (text: string) => (err += text));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout: out, stderr: err }));
  });
}

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-scale-to-zero-")));
  fs.mkdirSync(path.join(dir, "work"));
});

afterAll(async () => {
  for (const close of closers) await close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("telo deploy scale", () => {
  it("sends only what is given: --scale-to-zero true, --no-scale-to-zero false, --replicas beside either", async () => {
    const served = await serve();
    const on = await telo(served, ["scale", "shop-admin", "--scale-to-zero", "--control-plane", served.address]);
    expect(on.status).toBe(0);
    expect(on.stdout).toBe("replicas 1  scales to zero  applied\n");
    const off = await telo(served, ["scale", "shop-admin", "--replicas", "2", "--no-scale-to-zero", "--control-plane", served.address]);
    expect(off.status).toBe(0);
    expect(off.stdout).toBe("replicas 2  always on  applied\n");
    const count = await telo(served, ["scale", "shop-admin", "--replicas", "3", "--control-plane", served.address]);
    expect(count.status).toBe(0);
    expect(count.stdout).toBe("replicas 3  always on  applied\n");
    expect(served.sent).toEqual([{ scaleToZero: true }, { replicas: 2, scaleToZero: false }, { replicas: 3 }]);
  });

  it("refuses naming none of the three as a usage error after the usage, sending nothing", async () => {
    const served = await serve();
    const run = await telo(served, ["scale", "shop-admin", "--control-plane", served.address]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("telo deploy scale [app] [options]");
    expect(run.stderr.trimEnd().endsWith("Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.")).toBe(true);
    expect(served.sent).toEqual([]);
  });

  it("prints the host's refusal of --no-scale-to-zero where every environment scales to zero, and exits 1", async () => {
    const served = await serve(undefined, { scaleToZero: "required" });
    const run = await telo(served, ["scale", "shop-admin", "--no-scale-to-zero", "--control-plane", served.address]);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain(`error  ${served.address}: The setting is refused. (scaleToZero: this placement scales every environment to zero)  validation_failed`);
    expect(served.sent).toEqual([{ scaleToZero: false }]);
  });

  it("fails before sending against a host that does not list scale.toZero", async () => {
    const served = await serve(Object.keys(FEATURES).filter((feature) => feature !== "scale.toZero"));
    const run = await telo(served, ["scale", "shop-admin", "--scale-to-zero", "--control-plane", served.address]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`error  ${served.address} does not serve scale.toZero (scaling to zero); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED`);
    expect(served.sent).toEqual([]);
  });

  it("carries the four members in -o json's environment, a failing start with its message and detail", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { readyReplicas: 0, scaledToZero: true, scaleStatus: "failing", scaleErrorCode: "rollout_failed", scaleErrorMessage: "The app's instances keep exiting (exit code 1).", scaleErrorDetail: "Error: connect ECONNREFUSED 10.0.3.7:5432" });
    const run = await telo(served, ["scale", "shop-admin", "--scale-to-zero", "-o", "json", "--control-plane", served.address]);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).environment).toMatchObject({ replicas: 1, readyReplicas: 0, scaleToZero: true, scaledToZero: true, scaleStatus: "failing", scaleErrorCode: "rollout_failed", scaleErrorMessage: "The app's instances keep exiting (exit code 1).", scaleErrorDetail: "Error: connect ECONNREFUSED 10.0.3.7:5432" });
    expect(served.sent).toEqual([{ scaleToZero: true }]);
  });

  it("prints the failing start on the scale line in text, and sends only the replica count", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaledToZero: true, readyReplicas: 0, scaleStatus: "failing", scaleErrorCode: "rollout_failed" });
    const run = await telo(served, ["scale", "shop-admin", "--replicas", "2", "--control-plane", served.address]);
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("replicas 2  scales to zero  failing  rollout_failed\n");
    expect(served.sent).toEqual([{ replicas: 2 }]);
  });
});

describe("telo deploy status", () => {
  /** The lines beneath the production stage's row. */
  async function sublines(served: Served): Promise<string[]> {
    const run = await telo(served, ["status", "shop-admin", "--control-plane", served.address]);
    expect(run.status).toBe(0);
    const lines = run.stdout.split("\n");
    const row = lines.findIndex((line) => line.startsWith("production"));
    const rest: string[] = [];
    for (const line of lines.slice(row + 1)) {
      if (!line.startsWith(" ")) break;
      rest.push(line.replace(/^ {24}/, ""));
    }
    return rest;
  }

  it("prints no scale line where it is off, and the idle state where it is on", async () => {
    const served = await serve();
    expect((await sublines(served)).filter((line) => /state|scale/.test(line))).toEqual([]);
    Object.assign(environmentOf(served), { scaleToZero: true });
    expect(await sublines(served)).toContain("state  scales to zero when idle");
  });

  it("prints scaled to zero at zero, and a failed start with its message and each detail line", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaledToZero: true, readyReplicas: 0 });
    expect(await sublines(served)).toEqual(["state  scaled to zero"]);
    Object.assign(environmentOf(served), { scaleStatus: "failing", scaleErrorCode: "rollout_failed", scaleErrorMessage: "The app's instances keep exiting (exit code 1).", scaleErrorDetail: "Error: connect ECONNREFUSED 10.0.3.7:5432\nat connect" });
    expect(await sublines(served)).toEqual(["state  scaled to zero", "scale  failing  rollout_failed", "  The app's instances keep exiting (exit code 1).", "  Error: connect ECONNREFUSED 10.0.3.7:5432", "  at connect"]);
  });

  it("prints the scale lines alone for a failing scale while awake, and none for pending", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaleStatus: "failing", scaleErrorCode: "version_not_wakeable", scaleErrorMessage: "Nothing can start this app on demand: it declares no TCP port open to the network." });
    expect(await sublines(served)).toEqual(["scale  failing  version_not_wakeable", "  Nothing can start this app on demand: it declares no TCP port open to the network."]);
    Object.assign(environmentOf(served), { scaleStatus: "pending", scaleErrorCode: null, scaleErrorMessage: null });
    expect(await sublines(served)).toEqual(["state  scales to zero when idle"]);
  });

  it("prints only the suspension while suspended", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, suspended: true, suspendedReason: "requested" });
    expect(await sublines(served)).toEqual(["state  suspended"]);
  });

  it("carries the six members on every stage under -o json, as the host served them", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaledToZero: true });
    const run = await telo(served, ["status", "shop-admin", "--all-stages", "-o", "json", "--control-plane", served.address]);
    const stages = JSON.parse(run.stdout).stages as Record<string, unknown>[];
    const picked = stages.map((stage) => ({ stage: (stage.stage as { slug: string }).slug, scaleToZero: stage.scaleToZero, scaledToZero: stage.scaledToZero, scaleStatus: stage.scaleStatus, scaleErrorCode: stage.scaleErrorCode, scaleErrorMessage: stage.scaleErrorMessage, scaleErrorDetail: stage.scaleErrorDetail }));
    expect(picked).toEqual([
      { stage: "production", scaleToZero: true, scaledToZero: true, scaleStatus: "applied", scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null },
      { stage: "staging", scaleToZero: false, scaledToZero: false, scaleStatus: "applied", scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null },
    ]);
  });

  it("carries the six members as null on a stage the app is not in, and as served on the others", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaledToZero: true, readyReplicas: 0 });
    served.host.full.environments.delete(environmentOf(served, "staging").id);
    const run = await telo(served, ["status", "shop-admin", "--all-stages", "-o", "json", "--control-plane", served.address]);
    expect(run.status).toBe(0);
    const stages = JSON.parse(run.stdout).stages as Record<string, unknown>[];
    const picked = stages.map((stage) => ({ stage: (stage.stage as { slug: string }).slug, scaleToZero: stage.scaleToZero, scaledToZero: stage.scaledToZero, scaleStatus: stage.scaleStatus, scaleErrorCode: stage.scaleErrorCode, scaleErrorMessage: stage.scaleErrorMessage, scaleErrorDetail: stage.scaleErrorDetail }));
    expect(picked).toEqual([
      { stage: "production", scaleToZero: true, scaledToZero: true, scaleStatus: "applied", scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null },
      { stage: "staging", scaleToZero: null, scaledToZero: null, scaleStatus: null, scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null },
    ]);
  });
});

describe("telo deploy logs", () => {
  it("says the app is scaled to zero on stderr before the stream, and exits 0", async () => {
    const served = await serve();
    Object.assign(environmentOf(served), { scaleToZero: true, scaledToZero: true, readyReplicas: 0 });
    const run = await telo(served, ["logs", "shop-admin", "-s", "production", "--control-plane", served.address]);
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("shop-admin · production\nshop-admin is scaled to zero in production.\n");
    expect(run.stderr).not.toContain("runs nowhere");
    expect(run.stdout).toBe("a  hello\n");
  });
});
