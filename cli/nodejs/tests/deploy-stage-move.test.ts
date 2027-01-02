import { FEATURES, type RequestId } from "@telorun/deploy-protocol";
import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { createProject } from "../src/deploy/deploy-projects.js";
import { reportFailure } from "../src/deploy/deploy-report.js";
import { DeploySession, type DeployGlobals } from "../src/deploy/deploy-session.js";
import { createStage, moveStage, updateStage } from "../src/deploy/deploy-stages.js";
import { deleteTarget, drainTarget } from "../src/deploy/deploy-targets.js";
import { Output, installOutput } from "../src/output.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost, fullHostWorld, type FullHostOptions } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** Moving a stage to another target, and where every `--target` of a project or a stage is looked up. */

const OWNER = { principal: { type: "token", id: "fixture", name: null }, role: "admin" as const, projects: null, stages: null, expiresAt: null };

let dir: string;
/** Both streams, in the order written, as a terminal shows them. */
let printed: string[];
let restoreOutput: () => void;
let served: { address: string; close(): Promise<void> } | undefined;
let host: TenRequestHost;
let address: string;
/** What somebody else does at the host before it reads a request. */
let meanwhile: (request: Request) => Promise<void>;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-move-")));
  printed = [];
  meanwhile = async () => {};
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

/** A host with the project `acme` and nothing in it. */
async function serve(options: FullHostOptions = {}, features: readonly string[] = Object.keys(FEATURES)): Promise<void> {
  served = await listen((at) => {
    host = fullHost(at, features, options);
    return {
      handle: async (request: Request) => {
        await meanwhile(request);
        return host.handle(request);
      },
    };
  });
  address = served.address;
  for (const held of [host.stages, host.apps, host.environments]) held.clear();
}

const project = () => [...host.projects.values()][0]!;

/** An app deployed in every stage the project has. */
function running(slug: string): void {
  const app = host.addApp(project(), slug, { type: "oci", ref: `registry.example.com/acme/${slug}` });
  for (const one of host.stagesOf(project().id)) {
    const deployment = host.deploy(host.environmentOf(app.id, one.id)!, OWNER, {
      trigger: "deploy",
      version: { type: "oci", ref: `registry.example.com/acme/${slug}`, version: "1.0.0", digest: null, integrity: null },
      runtime: host.runtimeOf("0.150.0"),
    });
    host.step(deployment);
    host.step(deployment);
  }
}

/** A host whose `production` stage on another target runs three apps. */
async function start(options: FullHostOptions = {}, features?: readonly string[]): Promise<void> {
  await serve(options, features);
  host.addStage(project(), "production", { kind: "target", targetId: host.newId("target"), namespace: null, name: "old", provider: null });
  for (const slug of ["billing", "reports", "todo"]) running(slug);
}

const stage = () => [...host.stages.values()].find((one) => one.slug === "production")!;
const placedOn = () => (stage().placement as { name: string }).name;

/** One command; what it printed. Nothing names the control plane but the only sign-in, unless `globals` does. */
async function run(command: (session: DeploySession) => Promise<void>, { token = host.token, globals = {} }: { token?: string; globals?: DeployGlobals } = {}): Promise<string[]> {
  printed.length = 0;
  const env = { TELO_DEPLOY_TOKEN: token };
  const access: DeployAccess = { env, credentials: new DeployCredentialsFile(path.join(dir, ".telo")), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(dir, ".telo") }) };
  await command(new DeploySession(globals, access, dir)).catch((error: unknown) => reportFailure(error));
  return printed.join("").split("\n").slice(0, -1);
}

/** One request to the host beside the command under test. */
async function ask(request: RequestId, options: { path?: Record<string, string>; body?: object; ifMatch?: number; idempotencyKey?: string }): Promise<any> {
  let answer: unknown;
  await run(async (session) => {
    answer = (await (await session.controlPlane(address)).call(request as "getTarget", options as never)).body;
  });
  return answer;
}

const move = (target: string, noWait = false, name = "production") => (session: DeploySession) => moveStage(session, name, { target, noWait });

const environmentOf = (slug: string) => host.environmentOf([...host.apps.values()].find((one) => one.slug === slug)!.id, stage().id)!;
/** Whether the destination has room for `billing`, whose move fails while it has none. */
const room = (has: boolean): void => fullHostWorld(host).room(environmentOf("billing").id, has);

const BLOCKED = "  billing · production  blocked capacity_exceeded There is no room for this where the environment runs. (512 MiB asked, 128 MiB free)";
const advice = (target: string, where = "") => `Some apps could not be moved and serve where they were: free what they name, then run telo deploy stages move production --target ${target}${where} again.`;

describe("telo deploy stages move", () => {
  it("follows the move, exits 1 while an app is blocked, and sent again moves the one that stayed", async () => {
    await start();
    const moves = "  production moves to eu-2; each app serves where it is until it runs there";
    room(false);
    const first = await run(move("eu-2"));
    expect(first[0]).toBe(moves);
    expect(first.slice(1, -1).sort()).toEqual([BLOCKED, "  reports · production  moved", "  todo · production  moved"]);
    expect(first.at(-1)).toBe(advice("eu-2"));
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    room(true);
    const again = await run(move("eu-2"));
    expect(again[0]).toBe(moves);
    expect(again.slice(1).sort()).toEqual(["  billing · production  moved", "  reports · production", "  todo · production"]);

    expect(await run(move("eu-2"))).toEqual(["  everything in production already runs on eu-2"]);
    expect(process.exitCode).toBeUndefined();
  });

  it("returns once the move has begun with --no-wait", async () => {
    await start();
    expect(await run(move("eu-2", true))).toEqual(["  production moves to eu-2; each app serves where it is until it runs there"]);
    expect([...host.deployments.values()].filter((deployment) => deployment.trigger === "move" && deployment.finishedAt === null)).toHaveLength(3);
    expect(process.exitCode).toBeUndefined();
  });

  it("names the target the stage is on when a drain re-points it while it is followed", async () => {
    await start({ listedPlacements: true, placements: ["eu-1", "eu-2", "eu-3"] });
    room(false);
    let drained = false;
    meanwhile = async (request) => {
      if (drained || !new URL(request.url).pathname.endsWith("/environments")) return;
      // Before the move's environments are first read: its destination is drained.
      drained = true;
      const authorization = { authorization: `Bearer ${host.token}`, "content-type": "application/json" };
      const { items } = (await (await host.handle(new Request(`${address}/deploy/v1/targets`, { headers: authorization }))).json()) as { items: { id: string; name: string }[] };
      const id = (name: string): string => items.find((one) => one.name === name)!.id;
      await host.handle(new Request(`${address}/deploy/v1/targets/${id("eu-2")}/drain`, { method: "PUT", headers: authorization, body: JSON.stringify({ toTargetId: id("eu-3") }) }));
    };
    const said = await run(move("eu-2"));
    expect(said.slice(-2)).toEqual(["  production was re-pointed while it moved: it is on eu-3 now", advice("eu-3")]);
    expect(process.exitCode).toBe(1);
  });

  it("repeats --project and --control-plane in the commands it prints, and quotes a name a shell would split", async () => {
    await start({ placements: ["eu-1", "eu west"] });
    const globals = { project: "acme", controlPlane: address };
    const where = ` --project acme --control-plane ${address}`;
    expect((await run((session) => updateStage(session, "production", { target: "eu west" }), { globals }))[1]).toBe(`  telo deploy stages move production --target 'eu west'${where}`);
    room(false);
    expect((await run(move("eu west"), { globals })).at(-1)).toBe(advice("'eu west'", where));
  });

  it("refuses a host without stages.move by name, before anything is sent", async () => {
    await start({}, Object.keys(FEATURES).filter((feature) => feature !== "stages.move"));
    // A token the host does not know: any request carrying it would be refused for it instead.
    const token = host.mint(OWNER);
    host.callers.delete(token);
    expect(await run(move("eu-2"), { token })).toEqual([
      `error  ${address} does not serve stages.move (${FEATURES["stages.move"]}); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED`,
    ]);
    expect(placedOn()).toBe("old");
  });

  it("prints a refusal of the whole request as its sentence", async () => {
    await start();
    fullHostWorld(host).provision(environmentOf("billing").id, { type: { module: "sql-postgres", name: "Database" }, version: "1.0.0" });
    await ask("createNeedOffering", { body: { name: "pg", environmentId: environmentOf("billing").id } });
    expect(await run(move("eu-2"))).toEqual(["error  The environment holds the need offering pg.  need_offering_exists"]);
    expect(process.exitCode).toBe(1);
  });

  it("is named by `stages update --target`, refused while an app is deployed in the stage", async () => {
    await start();
    expect(await run((session) => updateStage(session, "production", { target: "eu-2" }))).toEqual([
      "error  An app was deployed in the stage, so its placement is changed by moving it.  stage_in_use",
      "  telo deploy stages move production --target eu-2",
    ]);
    expect(placedOn()).toBe("old");
  });
});

describe("--target of a project or a stage", () => {
  it("is found on any page of the placements offered, for someone who may not read the host's targets", async () => {
    await start({ maxPageSize: 1 });
    const token = host.mint({ principal: { type: "token", id: host.newId("token"), name: "ana" }, role: "admin", projects: [project().id], stages: null, expiresAt: null });
    await run((session) => createStage(session, "QA", { slug: "qa", target: "eu-2" }), { token });
    await run((session) => updateStage(session, "qa", { target: "eu-1" }), { token });
    await run((session) => createStage(session, "Demo", { slug: "demo", target: "eu-2" }), { token });
    expect(host.stagesOf(project().id).map((one) => [one.slug, (one.placement as { name: string }).name])).toEqual([["production", "old"], ["qa", "eu-1"], ["demo", "eu-2"]]);
    expect(process.exitCode).toBeUndefined();
  });

  it("is listed where a placement is required and none was named", async () => {
    await start({ choosesPlacement: false });
    expect(await run((session) => createProject(session, "Shop", { slug: "shop" }))).toEqual([
      `error  ${address}: Several targets can run it and none is the default. Name one with --target: eu-1, eu-2.  placement_required`,
    ]);
    process.exitCode = undefined;
    await run((session) => createProject(session, "Shop", { slug: "shop", target: "eu-2" }));
    expect(process.exitCode).toBeUndefined();
    expect([...host.projects.values()].map((one) => one.slug)).toContain("shop");
  });
});

describe("targets that forward what a moved stage left", () => {
  /** `todo` in `production` and `staging`, both moved off `eu-1`, the holder of `eu.acme.example`. */
  async function movedOff(): Promise<void> {
    await serve({ listedPlacements: true, placements: ["eu-1", "eu-2", "eu-3"] });
    const targets = new Map<string, { id: string; version: number }>((await ask("listTargets", {})).items.map((one: { name: string }) => [one.name, one]));
    const eu1 = targets.get("eu-1")!;
    await ask("updateTarget", { path: { target: eu1.id }, body: { baseDomains: ["eu.acme.example"] }, ifMatch: eu1.version });
    for (const slug of ["production", "staging"]) host.addStage(project(), slug, { kind: "target", targetId: eu1.id, namespace: null, name: "eu-1", provider: null });
    running("todo");
    for (const environment of host.environments.values()) fullHostWorld(host).declare(environment.id, { addresses: [{ need: "url", primary: true }] });
    fullHostWorld(host).routes(targets.get("eu-2")!.id, ["203.0.113.20"]);
    await run(move("eu-2"));
    await run(move("eu-3", false, "staging"));
  }

  it("is told to be drained where it cannot be deleted, and the drain says which records to change", async () => {
    await movedOff();
    expect((await run((session) => deleteTarget(session, "eu-1", { yes: true, noWait: false }, null))).slice(-2)).toEqual([
      "error  Apps on several targets have addresses under eu.acme.example, a base domain of this target.  environment_exists",
      "  telo deploy targets drain eu-1",
    ]);
    expect(await run((session) => drainTarget(session, "eu-1", { to: "eu-2", noWait: false }))).toEqual([
      "  draining to eu-2: 0 left, 0 moving, 0 blocked, 2 addresses forwarding",
      "Point these records at eu-2 (203.0.113.20), then delete eu-1:",
      "  *.eu.acme.example  (https://todo-production.eu.acme.example, https://todo-staging.eu.acme.example)",
      "  telo deploy targets delete eu-1",
    ]);
  });
});
