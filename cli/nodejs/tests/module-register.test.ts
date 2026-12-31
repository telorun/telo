import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runModuleRegister, type ModuleRegisterArguments } from "../src/commands/module-register.js";
import { HubRegistrar } from "../src/hub/hub-registrar.js";
import { Output, installOutput } from "../src/output.js";
import { FakeHub, type FakeHubOptions } from "./__fixtures__/hub/fake-hub.js";
import { FakeTiming } from "./__fixtures__/hub/fake-timing.js";
import { HubWorkspace } from "./__fixtures__/hub/release-workspace.js";

const KEY = "apk_live_Zm9vYmFy";
const OTHER_KEY = "apk_live_c2Vjb25k";

let space: HubWorkspace;
let timing: FakeTiming;
const hubs: FakeHub[] = [];
const registries: InMemoryRegistry[] = [];

beforeEach(async () => {
  space = await HubWorkspace.create();
  timing = new FakeTiming();
});

afterEach(async () => {
  process.exitCode = undefined;
  await Promise.all(hubs.splice(0).map((hub) => hub.close()));
  await Promise.all(registries.splice(0).map((registry) => registry.close()));
  await space.remove();
});

async function hub(options: FakeHubOptions = {}): Promise<FakeHub> {
  const started = await FakeHub.start(options);
  hubs.push(started);
  return started;
}

/** The address of a hub that has stopped. */
async function stoppedHub(): Promise<string> {
  const stopped = await FakeHub.start();
  const address = stopped.url;
  await stopped.close();
  return address;
}

async function denying(options: Parameters<typeof startInMemoryRegistry>[0]): Promise<InMemoryRegistry> {
  const started = await startInMemoryRegistry(options);
  registries.push(started);
  return started;
}

const posts = (of: FakeHub) => of.requests.filter((request) => request.method === "POST");
const posted = (of: FakeHub) => posts(of).map((request) => (JSON.parse(request.body) as { ref: string }).ref);

async function register(args: ModuleRegisterArguments, env: NodeJS.ProcessEnv = {}) {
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
    await runModuleRegister(args, {
      env: space.env(env),
      cwd: space.root,
      timing,
      fetch: timing.fetch,
    });
  } finally {
    restore();
  }
  const document = stdout === "" ? null : JSON.parse(stdout);
  const exit = Number(process.exitCode ?? 0);
  const outcomes: Record<string, number> = {};
  for (const entry of document?.registrations ?? []) outcomes[entry.outcome] = (outcomes[entry.outcome] ?? 0) + 1;
  return { exit, document, stderr, outcomes, registrations: document?.registrations ?? [] };
}

describe("telo module register by ref", () => {
  it("registers a library and an application with no workspace, version dropped, and sends nothing the second time", async () => {
    const target = await hub();
    await space.release("weather");
    await space.release("app");

    const first = await register({
      modules: [`${space.ref("weather")}@1.0.0`, space.ref("app")],
      hubUrl: target.url,
    });

    expect(first.exit).toBe(0);
    expect(first.outcomes).toEqual({ registered: 2 });
    expect(posted(target).sort()).toEqual([space.ref("app"), space.ref("weather")]);
    expect(posts(target).map((request) => request.authorization)).toEqual([undefined, undefined]);
    expect(first.stderr).toContain(`${space.ref("weather")}: version 1.0.0 dropped; a hub tracks every version`);
    expect(first.registrations[0]).toMatchObject({
      hub: target.url,
      given: [`${space.ref("weather")}@1.0.0`],
      module: null,
      ok: true,
      indexing: { status: "pending" },
    });

    const second = await register({ modules: [space.ref("weather"), space.ref("app")], hubUrl: target.url });

    expect(second.exit).toBe(0);
    expect(second.outcomes).toEqual({ "already-registered": 2 });
    expect(posts(target)).toHaveLength(2);
  });

  it("registers against a hub that announces no sign-in", async () => {
    const target = await hub({ older: true });
    await space.release("weather");

    const result = await register(
      { modules: [`${space.ref("weather")}@sha256:${"a".repeat(64)}`] },
      { TELO_HUB_URL: target.url },
    );

    expect(result.exit).toBe(0);
    expect(posted(target)).toEqual([space.ref("weather")]);
  });
});

describe("telo module register --workspace", () => {
  it("registers every released module, leaves unreleased ones and `hubs: []` out, and exits 0", async () => {
    const target = await hub();
    for (const name of ["lib", "tool", "candidate", "image", "secret"]) space.module(name);
    space.module("tool", "Application");
    space.marker({ hubs: [target.url] }, { secret: { hubs: [] } });
    await space.release("lib");
    await space.release("tool");
    await space.release("candidate", "1.0.0-rc.1");
    await space.release("secret");

    const result = await register({ workspace: true });

    expect(result.exit).toBe(0);
    expect(result.document.ok).toBe(true);
    expect(Object.fromEntries(result.registrations.map((entry: any) => [entry.module, entry.outcome]))).toEqual({
      "modules/candidate": "unpublished",
      "modules/image": "unpublished",
      "modules/lib": "registered",
      "modules/secret": "no-hub",
      "modules/tool": "registered",
    });
    expect(posted(target).sort()).toEqual([space.ref("lib"), space.ref("tool")]);

    const named = await register({ workspace: true, hubUrl: target.url });
    expect(named.registrations.find((entry: any) => entry.module === "modules/secret")).toMatchObject({
      hub: null,
      outcome: "no-hub",
      given: [],
    });
    expect(posts(target)).toHaveLength(2);
  });

  it("refuses a module with `hubs: []` named alone, and registers it where --hub-url names a hub too", async () => {
    const target = await hub();
    space.module("secret");
    space.marker({}, { secret: { hubs: [] } });
    await space.release("secret");

    for (const named of [space.ref("secret"), "modules/secret"]) {
      const refused = await register({ modules: [named] });
      expect(refused.exit).toBe(2);
      expect(refused.document).toBeNull();
      expect(refused.stderr).toContain("hubs: []");
    }
    expect(target.requests).toEqual([]);

    const result = await register({ modules: ["modules/secret", space.ref("secret")], hubUrl: target.url });

    expect(result.exit).toBe(0);
    expect(result.registrations).toEqual([
      expect.objectContaining({
        outcome: "registered",
        module: "modules/secret",
        given: ["modules/secret", space.ref("secret")],
      }),
    ]);
  });

  it("sends each hub only its own key, and a hub only the workspace file names none", async () => {
    const first = await hub({ keys: { [KEY]: { id: "a", keyId: "apk_a" } } });
    const second = await hub({ keys: { [OTHER_KEY]: { id: "b", keyId: "apk_b" } } });
    const fromFile = await hub();
    const fromShell = await hub();
    space.module("lib");
    space.module("own");
    space.marker({ hubs: [first.url, second.url] }, { own: { hubs: [fromFile.url] } });
    await space.release("lib");
    await space.release("own");

    const result = await register(
      { workspace: true },
      { TELO_HUB_API_KEY: `${first.url}=${KEY}\n${second.url}=${OTHER_KEY}`, TELO_HUB_URL: fromShell.url },
    );

    expect(result.exit).toBe(0);
    expect(posts(first).map((request) => request.authorization)).toEqual([`Bearer ${KEY}`]);
    expect(posts(second).map((request) => request.authorization)).toEqual([`Bearer ${OTHER_KEY}`]);
    expect(fromFile.requests.map((request) => request.authorization)).toEqual([undefined, undefined]);
    expect(fromShell.requests).toEqual([]);
    expect(result.document.hubs).toEqual([
      { address: first.url, credential: "environment", retryAfter: null },
      { address: second.url, credential: "environment", retryAfter: null },
      { address: fromFile.url, credential: null, retryAfter: null },
    ]);
  });

  it("registers with the hub that answers when another is stopped, and exits 75", async () => {
    const up = await hub();
    const down = await stoppedHub();
    for (let index = 0; index < 6; index++) {
      space.module(`lib-${index}`);
      await space.release(`lib-${index}`);
    }
    space.marker({ hubs: [down, up.url] });

    const result = await register({ workspace: true });

    expect(result.exit).toBe(75);
    expect(posted(up)).toHaveLength(6);
    const lost = result.registrations.filter((entry: any) => entry.hub === down);
    expect(lost.map((entry: any) => entry.error.code)).toEqual(Array(6).fill("hub_unavailable"));
    expect(lost.every((entry: any) => entry.error.temporary)).toBe(true);
    expect(lost.map((entry: any) => entry.error.message)).toContain("no answer after 4 attempts (ECONNREFUSED)");
  });
});

/** A hub taking five registrations per ten minutes. */
async function limitedHub(): Promise<FakeHub> {
  let window = { end: 0, taken: 0 };
  return hub({
    respond: (request) => {
      if (request.method !== "POST") return undefined;
      if (timing.now() >= window.end) window = { end: timing.now() + 600_000, taken: 0 };
      if (++window.taken <= 5) return undefined;
      return { status: 429, headers: { "retry-after": "600" }, body: { error: "slow down" } };
    },
  });
}

async function eightModules(target: FakeHub): Promise<void> {
  for (let index = 0; index < 8; index++) {
    space.module(`lib-${index}`);
    await space.release(`lib-${index}`);
  }
  space.marker({ hubs: [target.url] });
}

describe("a rate limit", () => {
  it("leaves the rest not attempted, exits 75, and a run after the window completes them", async () => {
    const target = await limitedHub();
    await eightModules(target);

    const first = await register({ workspace: true });

    expect(first.exit).toBe(75);
    expect(first.outcomes).toEqual({ registered: 5, "not-attempted": 3 });
    expect(first.document.hubs[0].retryAfter).toBe(600);
    expect(first.stderr).toContain(`telo hub login ${target.url}, or TELO_HUB_API_KEY`);
    expect(first.stderr).toContain("--wait");

    timing.time += 600_000;
    const second = await register({ workspace: true });

    expect(second.exit).toBe(0);
    expect(second.outcomes).toEqual({ "already-registered": 5, registered: 3 });
  });

  it("on a status, asks the hub nothing more", async () => {
    const target = await hub({ respond: () => ({ status: 429, headers: { "retry-after": "600" } }) });
    await eightModules(target);

    const result = await register({ workspace: true });

    expect(result.exit).toBe(75);
    expect(result.outcomes).toEqual({ "not-attempted": 8 });
    expect(result.registrations.map((entry: any) => entry.error.code)).toEqual(Array(8).fill("rate_limited"));
    expect(result.document.hubs[0].retryAfter).toBe(600);
    // Four modules are asked at once; none after the hub said so.
    expect(target.requests.length).toBeLessThanOrEqual(4);
  });

  it("ends a wait at once when it is longer than the time left", async () => {
    const target = await limitedHub();
    await eightModules(target);

    const result = await register({ workspace: true, wait: true, timeout: "5m" });

    expect(result.exit).toBe(75);
    expect(timing.now()).toBeLessThan(600_000);
    expect(result.registrations.filter((entry: any) => entry.error.code === "rate_limited")).toHaveLength(3);
    expect(result.registrations.filter((entry: any) => entry.error.code === "indexing_timeout")).toHaveLength(5);
  });
});

/** A hub that answers each status of a known ref with `then`, from its second read on. */
async function indexingHub(then: "ready" | "failed", options: FakeHubOptions = {}): Promise<FakeHub> {
  const reads = new Map<string, number>();
  const target: FakeHub = await hub({
    ...options,
    respond: (request) => {
      const answered = options.respond?.(request);
      if (answered) return answered;
      const ref = new URL(request.url, "http://hub").searchParams.get("ref");
      if (request.method === "GET" && ref && target.registered.has(ref)) {
        const count = (reads.get(ref) ?? 0) + 1;
        reads.set(ref, count);
        if (count > 1) target.registered.set(ref, then);
      }
      return undefined;
    },
  });
  return target;
}

describe("--wait", () => {
  it("waits longer each time on a hub that keeps asking for no wait at all", async () => {
    const target = await hub({
      respond: (request) =>
        request.method === "POST" ? { status: 429, headers: { "retry-after": "0" } } : undefined,
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url, wait: true });

    expect(result.exit).toBe(75);
    expect(result.registrations[0].error.code).toBe("rate_limited");
    expect(posts(target)).toHaveLength(10);
  });

  it("waits out a rate limit and stays until every module is ready", async () => {
    let window = { end: 0, taken: 0 };
    const target = await indexingHub("ready", {
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        if (timing.now() >= window.end) window = { end: timing.now() + 600_000, taken: 0 };
        if (++window.taken <= 5) return undefined;
        return { status: 429, headers: { "retry-after": "600" } };
      },
    });
    await eightModules(target);

    const result = await register({ workspace: true, wait: true });

    expect(result.exit).toBe(0);
    expect(result.outcomes).toEqual({ registered: 8 });
    expect(result.registrations.map((entry: any) => entry.indexing.status)).toEqual(Array(8).fill("ready"));
    expect(timing.now()).toBeGreaterThanOrEqual(600_000);
  });

  it("waits out a rate limit on a status, the first read or a poll, that names no wait", async () => {
    let reads = 0;
    const target = await indexingHub("ready", {
      respond: (request) =>
        request.method === "GET" && [1, 3].includes(++reads) ? { status: 429 } : undefined,
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url, wait: true });

    expect(result.exit).toBe(0);
    expect(result.registrations[0]).toMatchObject({ outcome: "registered", indexing: { status: "ready" } });
  });

  it("fails the run when the hub fails to index, which alone is only a warning", async () => {
    const target = await hub();
    await space.release("weather");
    target.registered.set(space.ref("weather"), "failed");

    const plain = await register({ modules: [space.ref("weather")], hubUrl: target.url });
    expect(plain.exit).toBe(0);
    expect(plain.stderr).toContain("failed to index");

    const waited = await register({ modules: [space.ref("weather")], hubUrl: target.url, wait: true });
    expect(waited.exit).toBe(1);
    expect(waited.registrations[0].error).toMatchObject({ code: "indexing_failed", temporary: false });
    expect(posts(target)).toEqual([]);
  });

  it("exits 75 when the hub has not indexed by the timeout", async () => {
    const target = await hub();
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url, wait: true, timeout: "1m" });

    expect(result.exit).toBe(75);
    expect(result.registrations[0].error.code).toBe("indexing_timeout");
    expect(timing.now()).toBeLessThanOrEqual(60_000);
  });
});

describe("failures", () => {
  it("retries a 503, asking the status before registering again", async () => {
    let refusals = 1;
    const target = await hub({
      respond: (request) =>
        request.method === "POST" && refusals-- > 0
          ? { status: 503, body: { error: "the module registry is temporarily unavailable, try again" } }
          : undefined,
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url });

    expect(result.exit).toBe(0);
    expect(target.requests.map((request) => request.method)).toEqual(["GET", "POST", "GET", "POST"]);
  });

  it("takes a registration whose answer was lost as made", async () => {
    const target: FakeHub = await hub({
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        target.registered.set((JSON.parse(request.body) as { ref: string }).ref, "pending");
        return { status: 502 };
      },
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url });

    expect(result.outcomes).toEqual({ registered: 1 });
    expect(posts(target)).toHaveLength(1);
  });

  /** A hub that answers its first `POST` never, its second with a 429, and takes any later one. */
  async function lossyHub(): Promise<FakeHub> {
    let sent = 0;
    return indexingHub("ready", {
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        if (++sent === 1) {
          timing.expire();
          return "hang";
        }
        return sent === 2 ? { status: 429, headers: { "retry-after": "600" } } : undefined;
      },
    });
  }

  const lost = {
    outcome: "failed",
    error: { code: "hub_unavailable", temporary: true, message: expect.stringContaining("whether it was registered is unknown") },
  };

  it("keeps a lost registration unknown through a rate limit on the next one", async () => {
    const target = await lossyHub();
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url });

    expect(result.exit).toBe(75);
    expect(result.registrations[0]).toMatchObject(lost);
    expect(target.requests.map((request) => request.method)).toEqual(["GET", "POST", "GET", "POST"]);
  });

  it("keeps a lost registration unknown through a rate limit on its status", async () => {
    let sent = false;
    const target = await hub({
      respond: (request) => {
        if (request.method === "POST") {
          sent = true;
          timing.expire();
          return "hang";
        }
        return sent ? { status: 429, headers: { "retry-after": "600" } } : undefined;
      },
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url });

    expect(result.exit).toBe(75);
    expect(result.registrations[0]).toMatchObject(lost);
    expect(target.requests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("asks the status again after waiting out a rate limit, before registering a lost one", async () => {
    const target = await lossyHub();
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url, wait: true });

    expect(result.exit).toBe(0);
    expect(result.outcomes).toEqual({ registered: 1 });
    expect(target.requests.slice(0, 6).map((request) => request.method)).toEqual([
      "GET",
      "POST",
      "GET",
      "POST",
      "GET",
      "POST",
    ]);
    expect(timing.now()).toBeGreaterThanOrEqual(600_000);
  });

  it("stops at a refused key, never retrying anonymously, and exits 1", async () => {
    const target = await hub();
    await eightModules(target);

    const result = await register({ workspace: true }, { TELO_HUB_API_KEY: `${target.url}=${KEY}` });

    expect(result.exit).toBe(1);
    expect(result.registrations.map((entry: any) => entry.error.code)).toEqual(Array(8).fill("api_key_refused"));
    expect(posts(target).every((request) => request.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(posts(target).length).toBeLessThanOrEqual(4);
  });

  it("reports a registry that cannot answer as a failure, never as unpublished", async () => {
    const target = await hub();
    space.module("weather");
    space.marker();
    await space.registry.close();

    const result = await register({ workspace: true, hubUrl: target.url });

    expect(result.exit).toBe(75);
    expect(result.registrations[0]).toMatchObject({
      outcome: "failed",
      error: { code: "registry_unavailable", temporary: true },
    });
    expect(posts(target)).toEqual([]);
  });

  it("reads a busy token service as temporary, not as a denial", async () => {
    const target = await hub();
    const registry = await denying({ bearer: true, tokenStatus: 503 });
    space.module("weather");
    space.marker({ registry: `oci://${registry.host}/acme` });

    const result = await register({ workspace: true, hubUrl: target.url });

    expect(result.exit).toBe(75);
    expect(result.registrations[0].error).toMatchObject({ code: "registry_unavailable", temporary: true });
  });

  it.each([401, 403] as const)(
    "leaves a module its registry answers %i for out as unreadable, warning once for two hubs",
    async (status) => {
      const [first, second] = [await hub(), await hub()];
      const registry = await denying({ denyStatus: status });
      const ref = `oci://${registry.host}/acme/weather`;
      space.module("weather");
      space.marker({ registry: `oci://${registry.host}/acme`, hubs: [first.url, second.url] });

      const result = await register({ workspace: true, wait: true });

      expect(result.exit).toBe(0);
      expect(result.document.ok).toBe(true);
      expect(result.registrations).toEqual(
        [first, second].map((each) =>
          expect.objectContaining({ hub: each.url, ref, outcome: "unreadable", ok: true, error: null }),
        ),
      );
      expect([...posts(first), ...posts(second)]).toEqual([]);
      expect(result.stderr.match(/was left out/g)).toHaveLength(1);
      expect(result.stderr).toContain(`${ref} was left out: ${registry.host} denied access to it (${status})`);
    },
  );

  it.each([401, 403] as const)(
    "sends a module named by ref to the hub though its registry answers %i, and exits 1 when refused",
    async (status) => {
      const registry = await denying({ denyStatus: status });
      const ref = `oci://${registry.host}/acme/weather`;
      const target = await hub({
        respond: (request) => (request.method === "POST" ? { status: 400, body: { error: "cannot read it" } } : undefined),
      });

      const result = await register({ modules: [ref], hubUrl: target.url });

      expect(result.exit).toBe(1);
      expect(result.registrations[0].error.code).toBe("module_rejected");
      expect(posted(target)).toEqual([ref]);
      expect(result.stderr).toContain(`check that ${ref} is published and public.`);
    },
  );

  it("reports a workspace module with no destination and exits 1", async () => {
    const target = await hub();
    space.module("lib");
    space.write("telo-workspace.yaml", "release:\n  units:\n    - { path: modules/*, ecosystem: telo }\n");

    const result = await register({ workspace: true, hubUrl: target.url });

    expect(result.exit).toBe(1);
    expect(result.registrations[0]).toMatchObject({ ref: null, outcome: "failed", error: { code: "destination_unknown" } });
  });

  it("reports a registration Ctrl-C cut short as failed, its outcome unknown", async () => {
    const target = await hub({
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        process.emit("SIGINT");
        return "hang";
      },
    });
    await space.release("weather");

    const result = await register({ modules: [space.ref("weather")], hubUrl: target.url });

    expect(result.exit).toBe(1);
    expect(result.registrations[0]).toMatchObject({
      outcome: "failed",
      error: { code: "hub_unavailable", temporary: true },
    });
    expect(result.registrations[0].error.message).toContain("whether it was registered is unknown");
  });

  it("lets a registration under way finish when another ends the hub's work", async () => {
    let arrived!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (arrived = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const target = await hub({
      respond: (request) => {
        if (request.method !== "POST") return undefined;
        const { ref } = JSON.parse(request.body) as { ref: string };
        if (ref.endsWith("/second")) return { status: 401, body: { error: "API key refused" } };
        arrived();
        return released.then(() => ({ status: 202, body: { ref, status: "pending" } }));
      },
    });
    const registrar = new HubRegistrar({
      address: target.url,
      key: KEY,
      policy: {
        dryRun: false,
        attempts: 4,
        statusTimeoutMs: 1_000,
        registerTimeoutMs: 1_000,
        requestWindowMs: 10_000,
        waitForRateLimit: false,
        rateLimitIsAttempt: false,
      },
      timing,
      signal: new AbortController().signal,
    });
    const register = (name: string) =>
      registrar.register(space.ref(name), Number.POSITIVE_INFINITY, async () => null);

    const first = register("first");
    await held;
    expect(await register("second")).toMatchObject({ error: { code: "api_key_refused" } });
    release();

    expect(await first).toMatchObject({ outcome: "registered" });
  });

  it("sends nothing inside a rate limit another registration has extended", async () => {
    let arrived!: () => void;
    let extend!: () => void;
    let resent!: () => void;
    const held = new Promise<void>((resolve) => (arrived = resolve));
    const extended = new Promise<void>((resolve) => (extend = resolve));
    const again = new Promise<void>((resolve) => (resent = resolve));
    const sentAt: number[] = [];
    let slow = 0;
    const target = await hub({
      respond: async (request): Promise<any> => {
        if (request.method !== "POST") return undefined;
        const { ref } = JSON.parse(request.body) as { ref: string };
        if (ref.endsWith("/slow")) {
          if (++slow > 1) return undefined;
          arrived();
          await extended;
          return { status: 429, headers: { "retry-after": "8" } };
        }
        sentAt.push(timing.now());
        if (sentAt.length === 1) return { status: 429, headers: { "retry-after": "2" } };
        resent();
        return undefined;
      },
    });
    let sleeps = 0;
    const clock = new (class extends FakeTiming {
      override async sleep(ms: number, signal: AbortSignal): Promise<void> {
        const call = ++sleeps;
        // While the first one waits, the other's answer extends the limit; its own wait comes second.
        if (call === 1) {
          extend();
          await expect.poll(() => sleeps).toBe(2);
        }
        if (call === 2) await again;
        await super.sleep(ms, signal);
      }
    })();
    timing = clock;
    const registrar = new HubRegistrar({
      address: target.url,
      key: null,
      policy: {
        dryRun: false,
        attempts: 4,
        statusTimeoutMs: 1_000,
        registerTimeoutMs: 1_000,
        requestWindowMs: 10_000,
        waitForRateLimit: true,
        rateLimitIsAttempt: false,
      },
      timing: clock,
      signal: new AbortController().signal,
    });
    const register = (name: string) => registrar.register(space.ref(name), Number.POSITIVE_INFINITY, async () => null);

    const waiting = register("slow");
    await held;
    expect(await register("quick")).toMatchObject({ outcome: "registered" });
    expect(await waiting).toMatchObject({ outcome: "registered" });

    expect(sentAt).toEqual([0, 8_000]);
  });

  it("stops on Ctrl-C, leaving the rest not attempted", async () => {
    const target = await hub({
      respond: () => {
        process.emit("SIGINT");
        return "hang";
      },
    });
    await eightModules(target);

    const result = await register({ workspace: true });

    expect(result.exit).toBe(1);
    expect(result.document.ok).toBe(false);
    expect(result.outcomes).toEqual({ "not-attempted": 8 });
    expect(result.stderr).toContain("registration cancelled");
    expect(posts(target)).toEqual([]);
  });
});

describe("a refused invocation", () => {
  it.each<[string, ModuleRegisterArguments, NodeJS.ProcessEnv]>([
    ["nothing named", {}, {}],
    ["refs beside --workspace", { modules: ["oci://ghcr.io/acme/a"], workspace: true }, {}],
    ["--wait with --dry-run", { modules: ["oci://ghcr.io/acme/a"], wait: true, dryRun: true }, {}],
    ["a plain http ref", { modules: ["http://acme.test/telo.yaml"] }, {}],
    ["a manifest outside a release workspace", { modules: ["loose"] }, {}],
    ["--workspace with no workspace", { workspace: true }, {}],
    ["a bare TELO_HUB_API_KEY", { modules: ["oci://ghcr.io/acme/a"] }, { TELO_HUB_API_KEY: KEY }],
  ])("exits 2 for %s", async (_, args, env) => {
    space.write("loose/telo.yaml", "kind: Telo.Library\nmetadata: { name: Loose, version: 1.0.0 }\n");

    const result = await register(args, env);

    expect(result.exit).toBe(2);
    expect(result.document).toBeNull();
    expect(result.stderr).not.toContain(KEY);
  });
});
