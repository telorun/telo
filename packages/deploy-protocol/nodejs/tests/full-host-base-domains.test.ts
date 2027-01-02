// The rules of the full test host that a live host cannot be driven to in the conformance run:
// base domains and forwards (README §14), a placement nobody can choose, and what a repeat answers.
import { describe, expect, it } from "vitest";
import { ConformanceClient } from "../src/conformance/client.js";
import type { Forward, Stage, Target } from "../src/generated/shapes.js";
import { fullHost, fullHostWorld, type FullHostOptions } from "./full-host.js";

const address = "https://telo.example.com";
const source = { type: "workspace", path: "apps/todo", name: "todo" };

function start(options: FullHostOptions = {}) {
  const host = fullHost(address, undefined, { listedPlacements: true, placements: ["eu-1", "eu-2", "eu-3"], ...options });
  const client = new ConformanceClient(address, host.token, async (input, init) => host.handle(new Request(input as string, init)));
  client.discovery = host.core.discovery();
  let keys = 0;
  const key = (): string => `key ${++keys}`;
  return { host, client, key };
}

/** `todo`, running in `production` and `staging`, both on `eu-1`, which holds `eu.acme.example`. */
async function shop() {
  const { host, client, key } = start();
  const targets = new Map<string, Target>((await client.all("listTargets")).map((target: Target) => [target.name, target]));
  const id = (name: string): string => targets.get(name)!.id;
  const on = (name: string) => ({ placement: { kind: "target", targetId: id(name) } });
  const target = (name: string): Promise<Target> => client.ok("getTarget", { parameters: { target: id(name) } });
  await client.ok("updateTarget", { parameters: { target: id("eu-1") }, body: { baseDomains: ["eu.acme.example"] }, ifMatch: 1 });
  const project = await client.ok("createProject", { body: { name: "Shop", ...on("eu-1") }, key: key() });
  await client.ok("createStage", { parameters: { project: project.id }, body: { name: "Staging", slug: "staging", ...on("eu-1") }, key: key() });
  const app = await client.ok("createApp", { parameters: { project: project.id }, body: { name: "todo", source }, key: key() });
  const stages: Stage[] = (await client.ok("listStages", { parameters: { project: project.id } })).items;
  for (const stage of stages) {
    const { environment } = await client.ok("lookup", { query: { project: project.id, stage: stage.id, app: app.id } });
    fullHostWorld(host).declare(environment.id, { addresses: [{ need: "url", primary: true }] });
    const { id: deployment } = await client.ok("createDeployment", { parameters: { environment: environment.id }, body: { version: { type: "oci", ref: "registry.example.com/acme/todo", version: "1.0.0" } }, key: key() });
    for (let read = 0; read < 2; read++) await client.ok("getDeployment", { parameters: { deployment } });
  }
  const move = async (slug: string, to: string): Promise<void> => {
    const stage = (await client.ok("listStages", { parameters: { project: project.id } })).items.find((one: Stage) => one.slug === slug)!;
    await client.ok("moveStage", { parameters: { stage: stage.id }, body: on(to), ifMatch: stage.version });
    for (let read = 0; read < 2; read++) await client.all("listStageEnvironments", { parameters: { stage: stage.id } });
  };
  const forwards = async (name: string): Promise<string[][]> =>
    (await client.all("listForwards", { parameters: { target: id(name) } })).map((forward: Forward) => [forward.address, forward.record!]);
  return { client, id, target, move, forwards };
}

const production = "https://todo-production.eu.acme.example";
const staging = "https://todo-staging.eu.acme.example";

describe("a base domain of a target whose apps moved off it", () => {
  it("is forwarded by name, stops the deletion while several targets run it, and is handed over by a drain", async () => {
    const it = await shop();
    await it.move("production", "eu-2");
    await it.move("staging", "eu-3");
    expect(await it.forwards("eu-1")).toEqual([[production, "todo-production.eu.acme.example"], [staging, "todo-staging.eu.acme.example"]]);
    await it.client.refused("deleteTarget", "environment_exists", { parameters: { target: it.id("eu-1") } });

    const drained: Target = await it.client.ok("drainTarget", { parameters: { target: it.id("eu-1") }, body: { toTargetId: it.id("eu-2") } });
    expect([drained.drain!.remaining, drained.forwarding, drained.baseDomains]).toEqual([0, 2, []]);
    expect((await it.target("eu-2")).baseDomains).toEqual(["eu.acme.example"]);
    expect(await it.forwards("eu-1")).toEqual([[production, "*.eu.acme.example"], [staging, "*.eu.acme.example"]]);

    await it.client.ok("deleteTarget", { parameters: { target: it.id("eu-1") } });
    expect((await it.target("eu-2")).baseDomains).toEqual(["eu.acme.example"]);
  });

  it("goes with a deletion to the one target running apps under it", async () => {
    const it = await shop();
    await it.move("production", "eu-2");
    await it.move("staging", "eu-2");
    await it.client.ok("deleteTarget", { parameters: { target: it.id("eu-1") } });
    expect((await it.target("eu-2")).baseDomains).toEqual(["eu.acme.example"]);
  });
});

describe("a placement nobody named", () => {
  it("is required where several targets can run it, none is the default and the host does not choose", async () => {
    const { client, key } = start({ choosesPlacement: false });
    await client.refused("createProject", "placement_required", { body: { name: "Shop" }, key: key() });
    const [, second] = await client.all("listProjectPlacements");
    await client.ok("setDefaultPlacement", { body: { placement: { kind: "target", targetId: second!.placement.targetId } } });
    const project = await client.ok("createProject", { body: { name: "Shop" }, key: key() });
    const [stage] = (await client.ok("listStages", { parameters: { project: project.id } })).items;
    expect(stage.placement.targetId).toBe(second!.placement.targetId);
  });
});

describe("a stage and its project", () => {
  it("keep the namespace named with another target, answer a repeat of what is gone with not_found, and go together", async () => {
    const { host, client, key } = start();
    const [first, second] = (await client.all("listProjectPlacements")).map(({ placement }) => placement.targetId);
    const project = await client.ok("createProject", { body: { name: "Shop", placement: { kind: "target", targetId: first } }, key: key() });
    const made = { parameters: { project: project.id }, body: { name: "Demo" }, key: key() };
    const stage: Stage = await client.ok("createStage", made);
    const moved: Stage = await client.ok("updateStage", { parameters: { stage: stage.id }, body: { placement: { kind: "target", targetId: second, namespace: "shop" } }, ifMatch: stage.version });
    expect(moved.placement).toMatchObject({ targetId: second, namespace: "shop" });

    await client.ok("deleteStage", { parameters: { stage: stage.id } });
    await client.refused("createStage", "not_found", made);

    await client.ok("deleteProject", { parameters: { project: project.id } });
    expect([...host.stages.values()].filter((one) => one.projectId === project.id)).toEqual([]);
  });
});
