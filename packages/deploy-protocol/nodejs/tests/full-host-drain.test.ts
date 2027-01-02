// What a drain does to a stage's move is held to the full test host: no machine enrolls in the
// conformance run, so a live host's drain has nothing to move there.
import { describe, expect, it } from "vitest";
import { ConformanceClient } from "../src/conformance/client.js";
import type { Deployment, Environment, Stage, Target, TargetEnvironment } from "../src/generated/shapes.js";
import { fullHost } from "./full-host.js";

const address = "https://telo.example.com";
const version = { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0" };

/** A stage on `eu-1` with an app of each name running in it, on a host listing the targets it offers. */
async function running(names: readonly string[], placements: readonly string[] = ["eu-1", "eu-2"]) {
  const host = fullHost(address, undefined, { listedPlacements: true, placements });
  const client = new ConformanceClient(address, host.token, async (input, init) => host.handle(new Request(input as string, init)));
  client.discovery = host.core.discovery();
  let keys = 0;
  const key = (): string => `key ${++keys}`;
  const [first, second, third]: string[] = (await client.all("listProjectPlacements")).map(({ placement }) => placement.targetId);
  const on = (targetId: string) => ({ placement: { kind: "target", targetId } });
  const project = await client.ok("createProject", { body: { name: "Shop", ...on(first!) }, key: key() });
  const stage = async (): Promise<Stage> => (await client.ok("listStages", { parameters: { project: project.id } })).items[0];
  const { id: stageId } = await stage();
  /** Each read of a deployment is one step of it. */
  const deployment = (id: string): Promise<Deployment> => client.ok("getDeployment", { parameters: { deployment: id } });
  const environment = (id: string): Promise<Environment> => client.ok("getEnvironment", { parameters: { environment: id } });
  const finish = async (id: string): Promise<void> => void [await deployment(id), await deployment(id)];
  const apps: string[] = [];
  for (const name of names) {
    const app = await client.ok("createApp", { parameters: { project: project.id }, body: { name, source: { type: "workspace", path: `apps/${name}`, name } }, key: key() });
    const { environment: one } = await client.ok("lookup", { query: { project: project.id, stage: stageId, app: app.id } });
    await finish((await client.ok("createDeployment", { parameters: { environment: one.id }, body: { version }, key: key() })).id);
    apps.push(one.id);
  }
  const sent = async (id: string): Promise<string> => (await environment(id)).latestDeploymentId!;
  const move = async (targetId: string): Promise<void> => void (await client.ok("moveStage", { parameters: { stage: stageId }, body: on(targetId), ifMatch: (await stage()).version }));
  const drain = (from: string, to: string): Promise<Target> => client.ok("drainTarget", { parameters: { target: from }, body: { toTargetId: to } });
  const made = async (): Promise<string> => (await client.ok("createTarget", { body: { name: "eu-3" }, key: key() })).id;
  const listed = async (request: "listStageEnvironments" | "listTargetEnvironments", parameters: Record<string, string>): Promise<Map<string, TargetEnvironment>> =>
    new Map((await client.all(request, { parameters })).map((item: TargetEnvironment) => [item.environment.id, item]));
  const ofStage = () => listed("listStageEnvironments", { stage: stageId });
  const ofTarget = (target: string) => listed("listTargetEnvironments", { target });
  return { client, first: first!, second: second!, offered: third, apps, stageId, stage, deployment, environment, finish, sent, move, drain, made, ofStage, ofTarget, on };
}

/** A stage on `eu-1` moving to `eu-2` with three apps: one moved, one still moving, one blocked. */
async function halfMoved() {
  const staged = await running(["moved", "moving", "blocked"]);
  const [moved, moving, blocked] = staged.apps as [string, string, string];
  await staged.move(staged.second);
  const moves = { moved: await staged.sent(moved), moving: await staged.sent(moving), blocked: await staged.sent(blocked) };
  await staged.finish(moves.moved);
  await staged.client.ok("cancelDeployment", { parameters: { deployment: moves.blocked } });
  return { ...staged, moved, moving, blocked, moves };
}

const targetOf = (held: { placement: unknown }): string => (held.placement as { targetId: string }).targetId;

describe("draining the target a stage is moving to", () => {
  it("sends what the move has not finished to the drain's destination, and drains what already runs there", async () => {
    const it = await halfMoved();
    const before = await it.stage();
    const third = await it.made();
    await it.drain(it.second, third);

    const after = await it.stage();
    expect([targetOf(after), after.version > before.version]).toEqual([third, true]);
    expect((await it.deployment(it.moves.moving)).status).toBe("canceled");

    await it.ofStage();
    await it.ofStage();
    const items = await it.ofStage();
    for (const id of [it.moving, it.blocked]) {
      const { move, environment } = items.get(id)!;
      expect([move?.status, move?.deployment?.trigger, targetOf(environment)]).toEqual(["moved", "move", third]);
    }

    const drained = await it.sent(it.moved);
    expect(items.get(it.moved)!.move?.deployment?.id).toBe(it.moves.moved);
    expect((await it.deployment(drained)).trigger).toBe("drain");
    await it.finish(drained);
    expect(targetOf(await it.environment(it.moved))).toBe(third);
    await it.client.refused("deleteTarget", "environment_exists", { parameters: { target: third } });
  });

  it("leaves what is still where the drain goes back to, and refuses the drained target as a placement", async () => {
    const it = await halfMoved();
    await it.drain(it.second, it.first);

    const items = await it.ofStage();
    for (const id of [it.moving, it.blocked]) expect([items.get(id)!.move, targetOf(items.get(id)!.environment)]).toEqual([null, it.first]);
    expect((await it.deployment(it.moves.moving)).status).toBe("canceled");
    const drained = await it.sent(it.moved);
    await it.finish(drained);
    expect([(await it.deployment(drained)).trigger, targetOf(await it.environment(it.moved))]).toEqual(["drain", it.first]);

    const { version: current } = await it.stage();
    for (const request of ["moveStage", "updateStage"] as const) {
      await it.client.refused(request, "placement_required", { parameters: { stage: it.stageId }, body: it.on(it.second), ifMatch: current });
    }
  });
});

describe("draining the target a stage is moving from", () => {
  it("counts and lists what is still moving and leaves it to the move, taking only what ended blocked", async () => {
    const it = await halfMoved();
    const third = await it.made();
    expect((await it.drain(it.first, third)).drain).toMatchObject({ remaining: 2, moving: 2, blocked: 0 });

    const draining = await it.ofTarget(it.first);
    expect([...draining.keys()].sort()).toEqual([it.moving, it.blocked].sort());
    expect([draining.get(it.moving)!.move?.deployment?.id, draining.get(it.blocked)!.move?.deployment?.trigger]).toEqual([it.moves.moving, "drain"]);

    await it.ofTarget(it.first);
    await it.ofTarget(it.first);
    expect([targetOf(await it.environment(it.moving)), targetOf(await it.environment(it.blocked))]).toEqual([it.second, third]);
  });
});

describe("moving a stage whose app a drain is moving", () => {
  it("cancels the drain's move to another target than the one named, and moves the app there", async () => {
    const it = await running(["shop"], ["eu-1", "eu-2", "eu-3"]);
    const [app] = it.apps as [string];
    const third = it.offered!;
    await it.drain(it.first, it.second);
    const draining = await it.sent(app);
    await it.move(third);

    expect((await it.deployment(draining)).status).toBe("canceled");
    await it.ofStage();
    await it.ofStage();
    const { move, environment } = (await it.ofStage()).get(app)!;
    expect([targetOf(await it.stage()), targetOf(environment), move?.status]).toEqual([third, third, "moved"]);
  });

  it("leaves the app to the drain again once the stage's move of it ends blocked", async () => {
    const it = await running(["shop"], ["eu-1", "eu-2", "eu-3"]);
    const [app] = it.apps as [string];
    await it.drain(it.first, it.second);
    await it.move(it.offered!);
    await it.client.ok("cancelDeployment", { parameters: { deployment: await it.sent(app) } });

    await it.ofTarget(it.first);
    const retaken = await it.deployment(await it.sent(app));
    expect([retaken.trigger, targetOf(retaken)]).toEqual(["drain", it.second]);
  });

  it("takes over the drain's move to the target named, which stopping the drain leaves to arrive", async () => {
    const it = await running(["shop"]);
    const [app] = it.apps as [string];
    await it.drain(it.first, it.second);
    const draining = await it.sent(app);
    await it.move(it.second);
    await it.client.ok("undrainTarget", { parameters: { target: it.first } });

    expect(await it.sent(app)).toBe(draining);
    await it.ofStage();
    await it.ofStage();
    const { move, environment } = (await it.ofStage()).get(app)!;
    expect([targetOf(environment), move?.status, move?.deployment?.id, move?.deployment?.trigger]).toEqual([it.second, "moved", draining, "drain"]);
  });
});
