import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { publish } from "../src/commands/publish.js";
import { HubCredentialsFile } from "../src/hub/hub-credentials-file.js";
import { Output, installOutput } from "../src/output.js";
import { FakeHub, type FakeHubOptions } from "./__fixtures__/hub/fake-hub.js";
import { FakeTiming } from "./__fixtures__/hub/fake-timing.js";
import { HubWorkspace } from "./__fixtures__/hub/release-workspace.js";

const KEY = "apk_live_Zm9vYmFy";

let space: HubWorkspace;
let timing: FakeTiming;
const hubs: FakeHub[] = [];

beforeEach(async () => {
  delete process.env.TELO_OCI_REGISTRY;
  space = await HubWorkspace.create();
  timing = new FakeTiming();
});

afterEach(async () => {
  process.exitCode = undefined;
  await Promise.all(hubs.splice(0).map((hub) => hub.close()));
  await space.remove();
});

async function hub(options: FakeHubOptions = {}): Promise<FakeHub> {
  const started = await FakeHub.start(options);
  hubs.push(started);
  return started;
}

async function stoppedHub(): Promise<string> {
  const stopped = await FakeHub.start();
  const address = stopped.url;
  await stopped.close();
  return address;
}

async function publishModule(name: string, env: NodeJS.ProcessEnv = {}, dryRun = false) {
  let stdout = "";
  let stderr = "";
  const restore = installOutput(
    new Output({
      format: "json",
      stdout: { write: (chunk: string) => (stdout += chunk) },
      stderr: { write: (chunk: string) => (stderr += chunk) },
      env: {},
    }),
  );
  process.exitCode = undefined;
  try {
    await publish(
      { paths: [space.ref(name), path.join(space.root, "modules", name)], dryRun, skipControllers: true },
      {
        registration: {
          env: space.env(env),
          timing,
          fetch: timing.fetch,
        },
      },
    );
  } finally {
    restore();
  }
  const document = JSON.parse(stdout);
  return { exit: Number(process.exitCode ?? 0), document, entry: document.modules[0], stderr };
}

const posts = (of: FakeHub) => of.requests.filter((request) => request.method === "POST");

describe("telo publish with registerOnPublish", () => {
  it("registers what it pushed, with the hub's key", async () => {
    const target = await hub({ keys: { [KEY]: { id: "a", keyId: "apk_a" } } });
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });

    const result = await publishModule("lib", { TELO_HUB_API_KEY: `${target.url}=${KEY}` });

    expect(result.exit).toBe(0);
    expect(result.entry.registrations).toEqual([
      {
        hub: target.url,
        ref: space.ref("lib"),
        given: [],
        module: "modules/lib",
        ok: true,
        outcome: "registered",
        indexing: { status: "pending", latestVersion: null, error: null },
        error: null,
      },
    ]);
    expect(posts(target).map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
  });

  it("succeeds with a warning while the hub is stopped, and an identical publish heals it", async () => {
    const down = await stoppedHub();
    space.module("lib");
    space.marker({ hubs: [down], registerOnPublish: true });

    const first = await publishModule("lib");

    expect(first.exit).toBe(0);
    expect(first.document.ok).toBe(true);
    expect(first.entry.registrations[0]).toMatchObject({ ok: false, error: { code: "hub_unavailable" } });
    expect(first.stderr).toContain(
      `published, but not registered with ${down}: no answer after 4 attempts (ECONNREFUSED).  hub_unavailable`,
    );
    expect(first.stderr).toContain(`run: telo module register ${space.ref("lib")} --hub-url ${down}`);
    expect(timing.now()).toBeLessThan(30_000);

    const back = await hub();
    space.marker({ hubs: [back.url], registerOnPublish: true });
    const second = await publishModule("lib");

    expect(second.entry.identical).toBe(true);
    expect(second.entry.registrations[0].outcome).toBe("registered");
  });

  it("holds the whole step to 60 seconds when a registration is never answered", async () => {
    const target = await hub({
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        timing.expire();
        return "hang";
      },
    });
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });

    const result = await publishModule("lib");

    expect(result.exit).toBe(0);
    expect(result.entry.registrations[0].error.code).toBe("hub_unavailable");
    expect(result.entry.registrations[0].error.message).toContain("whether it was registered is unknown");
    expect(posts(target)).toHaveLength(2);
    expect(timing.now()).toBe(60_000);
  });

  it("does not sleep on a rate limit longer than the time left", async () => {
    const target = await hub({
      respond: (request) =>
        request.method === "POST" ? { status: 429, headers: { "retry-after": "600" } } : undefined,
    });
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });

    const result = await publishModule("lib");

    expect(result.exit).toBe(0);
    expect(result.entry.registrations[0]).toMatchObject({ outcome: "not-attempted", error: { code: "rate_limited" } });
    expect(timing.now()).toBe(0);
    expect(posts(target)).toHaveLength(1);
  });

  it("counts a rate limit as an attempt, however short a wait the hub asks for", async () => {
    const target = await hub({
      respond: (request) =>
        request.method === "POST" ? { status: 429, headers: { "retry-after": "0" } } : undefined,
    });
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });

    const result = await publishModule("lib");

    expect(result.entry.registrations[0]).toMatchObject({ outcome: "not-attempted", error: { code: "rate_limited" } });
    expect(posts(target)).toHaveLength(4);
  });

  it("sends at most 4 registrations whatever the mix of failures and rate limits", async () => {
    let sent = 0;
    const target = await hub({
      respond: (request) =>
        request.method === "POST" ? { status: ++sent === 4 ? 429 : 503 } : undefined,
    });
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });

    const result = await publishModule("lib");

    expect(posts(target)).toHaveLength(4);
    expect(result.entry.registrations[0]).toMatchObject({
      outcome: "failed",
      error: {
        code: "hub_unavailable",
        message: `${target.url} answered 429, after 4 attempts; whether it was registered is unknown`,
      },
    });
  });

  it("only warns, naming no hub, when TELO_HUB_URL is no hub address", async () => {
    space.module("lib");
    space.marker({ registerOnPublish: true });

    const result = await publishModule("lib", { TELO_HUB_URL: "not an address" });

    expect(result.exit).toBe(0);
    expect(result.entry.registrations[0]).toMatchObject({ hub: null, error: { code: "hub_answer_unexpected" } });
    expect(result.stderr).toContain("published, but not registered with a hub: TELO_HUB_URL is no hub address");
  });

  it("refuses a publish on a mistake in the workspace file, pushing nothing", async () => {
    space.module("lib");
    space.marker({ registerOnPublish: "yes" });

    const result = await publishModule("lib");

    expect(result.exit).toBe(1);
    expect(result.document.ok).toBe(false);
    expect(result.entry.error).toMatchObject({ code: "publish_failed" });
    expect(result.entry.error.message).toContain("registerOnPublish");
    expect(result.stderr).toContain("registerOnPublish");
    expect(space.registry.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it.each([
    ["TELO_HUB_API_KEY is malformed", { TELO_HUB_API_KEY: KEY }, false],
    ["the credential file does not read", {}, true],
  ])("only warns when %s", async (_, env, broken) => {
    const target = await hub();
    space.module("lib");
    space.marker({ hubs: ["https://hub.acme.test"], registerOnPublish: true });
    if (broken) space.write(path.relative(space.root, HubCredentialsFile.forUser(space.env())!.file), "not json");

    const result = await publishModule("lib", env);

    expect(result.exit).toBe(0);
    expect(result.document.ok).toBe(true);
    expect(result.entry.registrations[0]).toMatchObject({ outcome: "not-attempted", error: { code: "api_key_refused" } });
    expect(result.stderr).toContain("published, but not registered");
    expect(result.stderr).not.toContain(KEY);
    expect(target.requests).toEqual([]);
  });

  it("reads each status once on --dry-run and registers nothing", async () => {
    const target = await hub();
    const down = await stoppedHub();
    space.module("lib");
    space.marker({ hubs: [target.url, down], registerOnPublish: true });

    const result = await publishModule("lib", {}, true);

    expect(result.exit).toBe(0);
    expect(result.entry.registrations.map((entry: any) => entry.outcome)).toEqual(["would-register", "failed"]);
    expect(target.requests.map((request) => request.method)).toEqual(["GET"]);
    expect(timing.now()).toBe(0);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["the key is off", {}, "1.0.0"],
    ["hubs is []", { registerOnPublish: true, hubs: [] }, "1.0.0"],
    ["the version is a prerelease", { registerOnPublish: true }, "1.1.0-rc.1"],
  ])("registers nothing when %s", async (_, ecosystem, version) => {
    const target = await hub();
    space.module("lib", "Library", version);
    space.marker({ hubs: [target.url], ...ecosystem });

    const result = await publishModule("lib", { TELO_HUB_URL: target.url });

    expect(result.exit).toBe(0);
    expect(result.entry.registrations).toEqual([]);
    expect(target.requests).toEqual([]);
  });

  it("registers nothing for a push that failed", async () => {
    const target = await hub();
    space.module("lib");
    space.marker({ hubs: [target.url], registerOnPublish: true });
    await space.registry.close();

    const result = await publishModule("lib");

    expect(result.exit).toBe(1);
    expect(result.entry.registrations).toEqual([]);
    expect(target.requests).toEqual([]);
  });
});
