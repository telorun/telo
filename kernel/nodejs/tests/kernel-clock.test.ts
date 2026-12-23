import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { buildCelEnvironment, compileExpression } from "@telorun/templating";
import { celTimestampFromMillis, ManualClock, type CelTimestamp } from "@telorun/sdk";
import { EvaluationContext } from "../src/evaluation-context.js";
import { Kernel } from "../src/kernel.js";
import { clockOf, kernelClock } from "../src/kernel-clock.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";

/**
 * The kernel's clock: `TELO_HOST_CLOCK_START` shifts it once, at the first load,
 * every child application reads its parent's, and `ctx.now()` and a deadline a
 * controller arms read it — while the host value itself reaches no controller.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const LIB_DIR = path.resolve(here, "__fixtures__/kernel-clock");
const START = "2026-03-01T09:00:00Z";
const START_MS = Date.parse(START);
/** How far a clock may have advanced past its start while a test runs. */
const SLACK_MS = 60_000;

function appYaml(label: string): string {
  return `kind: Telo.Application
metadata:
  name: KernelClockApp
  version: 1.0.0
imports:
  Probe: ./lib/telo.yaml
targets: [!ref report]
---
kind: Probe.Probe
metadata:
  name: local
label: ${label}
---
kind: Probe.Report
metadata:
  name: report
`;
}

const dirs: string[] = [];

/** `realpath` because Windows' 8.3 temp path percent-encodes into the module URL. */
async function writeApp(label: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-kernel-clock-")));
  dirs.push(dir);
  await fs.cp(LIB_DIR, path.join(dir, "lib"), { recursive: true });
  const appPath = path.join(dir, "telo.yaml");
  await fs.writeFile(appPath, appYaml(label));
  return appPath;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

interface Reading {
  nowMillis: number;
  startSeen: string | null;
}

type Probe = {
  provide(): Promise<Reading> | Reading;
  clockReading(): { clockMillis: number; nowMillis: number };
  timer(ms: number): () => boolean;
  deadline(how: "at" | "after", ms: number, minted: boolean): () => boolean;
};

async function bootKernel(appPath: string, env: Record<string, string>, clock?: ManualClock): Promise<Kernel> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env, clock });
  await kernel.load(appPath);
  await kernel.boot();
  return kernel;
}

function probe(kernel: Kernel): Probe {
  const root = (kernel as unknown as { rootContext: { resourceInstances: Map<string, { instance: Probe }> } })
    .rootContext;
  return root.resourceInstances.get("local")!.instance;
}

function expectNearStart(nowMillis: number, start = START_MS): void {
  expect(nowMillis).toBeGreaterThanOrEqual(start);
  expect(nowMillis).toBeLessThan(start + SLACK_MS);
}

async function childReading(parent: Kernel, appPath: string, env?: Record<string, string>): Promise<Reading> {
  const run = await new KernelRuntimeSeam(parent).run(appPath, env ? { env } : undefined);
  let stdout = "";
  for await (const chunk of run.stdout) stdout += chunk;
  let stderr = "";
  for await (const chunk of run.stderr) stderr += chunk;
  expect(await run.exitCode, stderr).toBe(0);
  return JSON.parse(stdout.trim()) as Reading;
}

describe("one resource's expansion", () => {
  it("reads one instant for every field it evaluates, and a second expansion reads another", () => {
    const env = buildCelEnvironment();
    const ctx = new EvaluationContext("test", {}, async () => null, new Set(), async () => {});
    let reads = 0;
    ctx.clock = { ...kernelClock(0), now: () => celTimestampFromMillis(START_MS + 1000 * reads++) as CelTimestamp };
    const value = () => ({ a: compileExpression("clock.now", env), b: compileExpression("clock.now", env) });
    for (const paths of [["**"], ["a", "b"]]) {
      const first = ctx.expandPaths(value(), paths);
      expect(first.a).toEqual(first.b);
      const second = ctx.expandPaths(value(), paths);
      expect(second.a).toEqual(second.b);
      expect(second.a).not.toEqual(first.a);
    }
  });
});

describe("the clock a kernel reads", () => {
  it("is the environment's start, else the inherited offset, else the host's", () => {
    const shifted = clockOf({ TELO_HOST_CLOCK_START: START }, 5_000);
    expectNearStart(Number(shifted.now().seconds) * 1000);
    expect(clockOf({}, 5_000).offsetMs).toBe(5_000);
    expect(clockOf({}, undefined).offsetMs).toBe(0);
  });

  it("refuses a start that is no RFC 3339 instant, naming the variable", async () => {
    expect(() => clockOf({ TELO_HOST_CLOCK_START: "yesterday" }, undefined)).toThrow(
      expect.objectContaining({ code: "ERR_CLOCK_START_INVALID", message: expect.stringContaining("TELO_HOST_CLOCK_START") }),
    );
    const appPath = await writeApp("one");
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: { TELO_HOST_CLOCK_START: "yesterday" } });
    await expect(kernel.load(appPath)).rejects.toMatchObject({ code: "ERR_CLOCK_START_INVALID" });
  });

  it("is what ctx.now() reads, while the host value reaches no controller", async () => {
    const kernel = await bootKernel(await writeApp("one"), { TELO_HOST_CLOCK_START: START });
    const reading = await probe(kernel).provide();
    expectNearStart(reading.nowMillis);
    expect(reading.startSeen).toBeNull();
    await kernel.teardown();
  }, 30_000);

  it("is kept by a reconcile", async () => {
    const appPath = await writeApp("one");
    const kernel = await bootKernel(appPath, { TELO_HOST_CLOCK_START: START });
    const offset = kernel.clock.offsetMs;
    await fs.writeFile(appPath, appYaml("two"));
    const outcome = await kernel.reconcile();
    expect(outcome.reinitialized).toContain("Probe.Probe/local");
    expect(kernel.clock.offsetMs).toBe(offset);
    expectNearStart((await probe(kernel).provide()).nowMillis);
    await kernel.teardown();
  }, 30_000);

  it("is a child application's too, unless the environment handed to it names a start", async () => {
    const appPath = await writeApp("one");
    const parent = await bootKernel(appPath, { TELO_HOST_CLOCK_START: START });

    const inherited = await childReading(parent, appPath);
    expectNearStart(inherited.nowMillis);
    expect(inherited.startSeen).toBeNull();

    const own = await childReading(parent, appPath, { TELO_HOST_CLOCK_START: "2030-06-01T00:00:00Z" });
    expectNearStart(own.nowMillis, Date.parse("2030-06-01T00:00:00Z"));

    await parent.teardown();
  }, 60_000);

  it.each([
    ["at", true],
    ["after", true],
    ["at", false],
    ["after", false],
  ] as const)("is the one a deadline armed with cancel%s runs on (minted by the context: %s)", async (how, minted) => {
    // Shifted to an instant long past: read on the host's real time, the deadline would trip at once.
    const clock = new ManualClock(Date.parse("2031-01-01T00:00:00Z"));
    const kernel = await bootKernel(await writeApp("one"), { TELO_HOST_CLOCK_START: START }, clock);
    const tripped = probe(kernel).deadline(how, 300, minted);
    clock.advance(299);
    expect(tripped()).toBe(false);
    clock.advance(1);
    expect(tripped()).toBe(true);
    await kernel.teardown();
  }, 30_000);

  it("is ctx.clock, which reads the instant ctx.now() reads", async () => {
    const clock = new ManualClock(Date.parse("2031-01-01T00:00:00Z"));
    const kernel = await bootKernel(await writeApp("one"), { TELO_HOST_CLOCK_START: START }, clock);
    expect(probe(kernel).clockReading()).toEqual({ clockMillis: START_MS, nowMillis: START_MS });
    await kernel.teardown();
  }, 30_000);

  it("arms a controller's timer on ctx.clock", async () => {
    const clock = new ManualClock(Date.parse("2031-01-01T00:00:00Z"));
    const kernel = await bootKernel(await writeApp("one"), {}, clock);
    const fired = probe(kernel).timer(1000);
    clock.advance(999);
    expect(fired()).toBe(false);
    clock.advance(1);
    expect(fired()).toBe(true);
    await kernel.teardown();
  }, 30_000);
});
