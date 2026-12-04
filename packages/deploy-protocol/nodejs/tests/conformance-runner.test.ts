import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { runConformance } from "../src/conformance/index.js";
import { Refusal, startFixtureHost, TenRequestHost } from "../src/fixture-host/index.js";
import { fullHost } from "./full-host.js";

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

  it("names the first placement when the host offers several and no default", async () => {
    const host = fullHost(address);
    const handlers = (host.core as any).host.handlers;
    const { listProjectPlacements, createProject } = handlers;
    handlers.listProjectPlacements = (request: any) => {
      const answer = listProjectPlacements(request);
      const [item] = answer.body.items;
      const items = [{ ...item, isDefault: false }, { ...item, isDefault: false, placement: { ...item.placement, targetId: "tgt_secondtarget" } }];
      return { ...answer, body: { ...answer.body, items } };
    };
    handlers.createProject = (request: any) => {
      if (request.body.placement === undefined) throw new Refusal("placement_required");
      return createProject(request);
    };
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
