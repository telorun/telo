import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { runConformance } from "../src/conformance/index.js";
import { Refusal, startFixtureHost, TenRequestHost } from "../src/fixture-host/index.js";
import { fullHost, fullHostWorld } from "./full-host.js";

const address = "https://telo.example.com/acme";
const version = { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0" } as const;
const run = (host: TenRequestHost, options = {}) => runConformance({ address, token: host.token, version, pollMs: 0, fetch: async (input, init) => host.handle(new Request(input as string, init)), ...options });
const failures = (report: Awaited<ReturnType<typeof run>>) => report.checks.filter(({ outcome }) => outcome === "failed").map(({ id, detail }) => `${id}: ${detail}`);

describe("the conformance runner", () => {
  it("passes on the ten-request host, every required check made", async () => {
    const report = await run(new TenRequestHost({ address }));
    expect(failures(report)).toEqual([]);
    expect(report.checks.filter(({ outcome }) => outcome === "skipped")).toEqual([]);
    expect(report.features).toEqual([]);
  });

  it("makes every check of every feature on a host that has them all", async () => {
    const report = await run(fullHost(address));
    expect(failures(report)).toEqual([]);
    // It deploys every type of version, so there is none to refuse.
    expect(report.checks.filter(({ outcome }) => outcome === "skipped").map(({ id }) => id)).toEqual(["createDeployment.version_types"]);
  });

  it("holds a placement that requires scale to zero to it, and puts back what it stored where it is optional", async () => {
    const checked = (report: Awaited<ReturnType<typeof run>>) => report.checks.find(({ id }) => id === "scale.toZero.cap")?.outcome;
    const required = await run(fullHost(address, undefined, { scaleToZero: "required" }));
    expect([failures(required), checked(required)]).toEqual([[], "passed"]);
    const sent: unknown[] = [];
    const optional = fullHost(address, undefined, { handlers: (own) => ({ scale: (request) => (request.body.scaleToZero !== undefined && sent.push(request.body.scaleToZero), own.scale!(request)) }) });
    expect(checked(await run(optional))).toBe("passed");
    expect(sent).toEqual([true, false]);
  });

  it("fails a host that lets the setting be turned off where it is required", async () => {
    const host: TenRequestHost = fullHost(address, undefined, { scaleToZero: "required", handlers: (own) => ({ scale: (request) => (request.body.scaleToZero === undefined ? own.scale!(request) : { status: 200, body: Object.assign(host.environments.get(request.parameters.environment)!, { scaleToZero: false }) }) }) });
    expect(failures(await run(host))).toEqual(["scale.toZero.cap: scale answered 200  where validation_failed was due"]);
  });

  it("fails a host that ignores a turn-off where the setting is optional", async () => {
    const host: TenRequestHost = fullHost(address, undefined, { handlers: (own) => ({ scale: (request) => (request.body.scaleToZero === false ? { status: 200, body: Object.assign(host.environments.get(request.parameters.environment)!, { scaleToZero: true }) } : own.scale!(request)) }) });
    expect(failures(await run(host))).toEqual(["scale.toZero.cap: the setting was not put back"]);
  });

  it("skips the cap check, not fails it, where the deployed version declares no TCP port open to the network", async () => {
    const host = fullHost(address, undefined, {
      handlers: (own) => ({
        scale: (request) => {
          if (request.body.scaleToZero === true) throw new Refusal("version_not_wakeable");
          return own.scale!(request);
        },
      }),
    });
    const report = await run(host);
    expect([failures(report), report.checks.find(({ id }) => id === "scale.toZero.cap")?.outcome]).toEqual([[], "skipped"]);
  });

  it("fails a host that refuses a turn-off where the setting is required with 400 rather than 422", async () => {
    const host = fullHost(address, undefined, {
      scaleToZero: "required",
      handlers: (own) => ({
        scale: (request) => {
          if (request.body.scaleToZero === false) throw new Refusal("validation_failed", undefined, { status: 400 });
          return own.scale!(request);
        },
      }),
    });
    expect(failures(await run(host))).toEqual(["scale.toZero.cap: scaleToZero false was not refused with 422 at /body/scaleToZero"]);
  });

  it("judges Environment.needOfferings against the offerings a new claim can be made from", async () => {
    const host = fullHost(address);
    const [{ id: environmentId }] = [...host.environments.values()];
    fullHostWorld(host).provision(environmentId!, { type: { module: "oci://ghcr.io/acme/postgres", name: "DatabaseAccess" }, version: "17.2.0" });
    const made = await host.handle(new Request(`${host.core.discovery().generations[0]!.url}/need-offerings`, { method: "POST", headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "postgres", environmentId }) }));
    expect(made.status).toBe(201);
    expect(failures(await run(host))).toEqual([]);
    const hidden = fullHost(address, undefined, { handlers: () => ({ listNeedOfferings: () => ({ status: 200, body: { items: [], nextCursor: null } }) }) });
    fullHostWorld(hidden).provision([...hidden.environments.values()][0]!.id, { type: { module: "oci://ghcr.io/acme/postgres", name: "DatabaseAccess" }, version: "17.2.0" });
    await hidden.handle(new Request(`${hidden.core.discovery().generations[0]!.url}/need-offerings`, { method: "POST", headers: { authorization: `Bearer ${hidden.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "postgres", environmentId: [...hidden.environments.values()][0]!.id }) }));
    expect(failures(await run(hidden))).toEqual(["needOfferings.listed: Environment.needOfferings holds postgres, which no new claim of the project can be made from"]);
  });

  it("fails a host that accepts an offering nobody registered", async () => {
    const host = fullHost(address, undefined, { handlers: (own) => ({ setNeed: (request) => (request.body.offering === "conformancenone" ? { status: 200, body: { need: request.parameters.need, fields: [], offering: "conformancenone", updatedAt: new Date().toISOString(), updatedBy: { type: "token", id: "x", name: null } } } : own.setNeed!(request)) }) });
    expect(failures(await run(host))).toEqual(["needOfferings.named: setNeed answered 200  where validation_failed was due"]);
  });

  it("names the first placement when the host offers several and no default", async () => {
    const host = fullHost(address, undefined, {
      handlers: (own) => ({
        listProjectPlacements: (request) => {
          const answer = own.listProjectPlacements!(request) as { status: number; body: { items: any[] } };
          const [item] = answer.body.items;
          const items = [{ ...item, isDefault: false }, { ...item, isDefault: false, placement: { ...item.placement, targetId: "tgt_secondtarget" } }];
          return { ...answer, body: { ...answer.body, items } };
        },
        createProject: (request) => {
          if (request.body.placement === undefined) throw new Refusal("placement_required");
          return own.createProject!(request);
        },
      }),
    });
    expect(failures(await run(host))).toEqual([]);
  });

  it("works over HTTP against a listening host", async () => {
    const host = await startFixtureHost();
    try {
      const report = await runConformance({ address: host.address, token: host.token, version, pollMs: 0 });
      expect(failures(report)).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it("fails what does not hold, and says why", async () => {
    const host = new TenRequestHost({ address }, () => ({
      handlers: { listStages: () => ({ status: 200, body: { items: "none" } }), createDeployment: () => ({ status: 202, body: {} }) },
    }));
    const report = await run(host);
    expect(report.passed).toBe(false);
    expect(failures(report)).toContain("workspace.found: listStages answered a StageList whose /items is not array");
  });

  it("stops at a host of another address", async () => {
    const host = new TenRequestHost({ address: "https://elsewhere.example.com" });
    const report = await runConformance({ address: "https://elsewhere.example.com", token: host.token, fetch: async () => Response.json({ ...host.core.discovery(), address: "https://evil.example.com" }) });
    expect(report.checks.map(({ id, outcome }) => [id, outcome])).toEqual([["discover.document", "failed"]]);
  });
});

describe("telo-deploy-conformance", () => {
  it("refuses to start without a token", async () => {
    const bin = fileURLToPath(new URL("../bin/telo-deploy-conformance.mjs", import.meta.url));
    const { TELO_DEPLOY_TOKEN: unset, ...env } = process.env;
    await expect(promisify(execFile)(process.execPath, [bin, address], { env })).rejects.toMatchObject({ code: 2 });
  });
});
