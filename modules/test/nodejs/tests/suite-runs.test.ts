import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { createCancellationSource, HOST_CLOCK, ManualClock, celTimestampFromMillis } from "@telorun/sdk";
import type { RuntimeFailure } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "../src/suite.js";

interface FakeChild {
  stdout?: string[];
  stderr?: string[];
  exitCode?: number;
  failure?: RuntimeFailure;
  /** Never exits: a test blocked on a hold. */
  hangs?: boolean;
}

async function* chunks(parts: string[]): AsyncGenerator<string> {
  for (const part of parts) yield part;
}

const never = <T>() => new Promise<T>(() => {});

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-suite-runs-"));
  fs.mkdirSync(path.join(dir, "cases"));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

function harness(children: Record<string, FakeChild>, opts: { invoke?: (input: any) => Promise<unknown> } = {}) {
  for (const name of Object.keys(children)) fs.writeFileSync(path.join(dir, "cases", name), "");
  const stdout: string[] = [];
  const stderr: string[] = [];
  const received: any[] = [];
  const cancels: Array<{ file: string; reason: string | undefined }> = [];
  const runs: string[] = [];
  let exitRequested: number | undefined;
  const ctx: any = {
    stdout: { write: (t: string) => stdout.push(t) },
    stderr: { write: (t: string) => stderr.push(t) },
    env: {},
    now: () => celTimestampFromMillis(Date.now()),
    clock: HOST_CLOCK,
    resolveModuleFile: async () => pathToFileURL(dir + path.sep).href,
    ensureKindRef: (entry: { kind: string; name: string }) => entry,
    rootContext: () => ({ cancellation: { isCancelled: false } }),
    requestExit: (code: number) => {
      exitRequested = code;
    },
    invoke: async (_kind: string, _name: string, input: unknown) => {
      received.push(input);
      return opts.invoke ? opts.invoke(input) : undefined;
    },
    runtime: {
      run: async (file: string) => {
        runs.push(file);
        const child = children[path.basename(file)]!;
        return {
          stdout: chunks(child.stdout ?? []),
          stderr: chunks(child.stderr ?? []),
          exitCode: child.hangs ? never<number>() : Promise.resolve(child.exitCode ?? 0),
          failure: child.hangs ? never() : Promise.resolve(child.failure),
          cancel: async (reason?: string) => {
            cancels.push({ file, reason });
          },
        };
      },
    },
  };
  return { ctx, stdout, stderr, received, cancels, runs, exit: () => exitRequested };
}

async function runSuite(
  h: ReturnType<typeof harness>,
  manifest: Record<string, unknown> = {},
  invokeCtx?: any,
) {
  const suite = await create(
    { metadata: { name: "tests" }, include: ["cases/*.yaml"], exclude: [], reporters: [{ kind: "Acme.Reporter", name: "r" }], ...manifest } as any,
    h.ctx,
  );
  return suite.run(invokeCtx);
}

const MIB = "x".repeat(64 * 1024);
const mebibyte = Array.from({ length: 16 }, () => MIB);

describe("retained output", () => {
  it("keeps 64 KiB of a test printing 1 MiB, ending with the child's failure text, in the console block and for reporters", async () => {
    const h = harness({
      "a.yaml": { stdout: [...mebibyte, "boom\n"], exitCode: 1, failure: { message: "boom" } },
      "b.yaml": {},
    });
    await runSuite(h);
    const [result] = h.received;
    const failed = result.tests.find((t: any) => t.name === "cases/a.yaml");
    expect(Buffer.byteLength(failed.output.text)).toBe(64 * 1024);
    expect(failed.output.droppedBytes).toBe(1024 * 1024 + 5 - 64 * 1024);
    expect(failed.output.text.endsWith("boom\n")).toBe(true);
    expect(result.tests.find((t: any) => t.name === "cases/b.yaml").output).toBeUndefined();
    const block = h.stderr.join("");
    expect(block).toContain(`[… ${failed.output.droppedBytes} earlier bytes dropped …]\n`);
    expect(block.length).toBeLessThan(70 * 1024);
    expect(block.endsWith("boom\n")).toBe(true);
  });

  it("streams a one-test run live once, then its FAIL line, and still hands the tail to reporters", async () => {
    const h = harness({
      "a.yaml": { stdout: mebibyte, exitCode: 1, failure: { message: "boom" } },
    });
    await runSuite(h);
    expect(h.stdout.join("").length).toBe(1024 * 1024);
    expect(h.stderr).toHaveLength(1);
    expect(h.stderr[0]).toMatch(/^FAIL cases\/a\.yaml \(\d+ms\) boom\n$/);
    expect(h.received[0].tests[0].output.droppedBytes).toBe(1024 * 1024 - 64 * 1024);
  });
});

describe("failure cause", () => {
  it("is `exited with code N` for a child that exits with a bare non-zero code", async () => {
    const h = harness({ "a.yaml": { exitCode: 3 }, "b.yaml": {} });
    await runSuite(h);
    const failed = h.received[0].tests[0];
    expect(failed.failure).toEqual({ message: "exited with code 3" });
    expect(failed.cause).toBe("exited with code 3");
    expect(h.stderr.join("")).toMatch(/\nexited with code 3\n$/);
    expect(failed.output).toEqual({ text: "exited with code 3\n", droppedBytes: 0 });
    expect(h.exit()).toBe(1);
  });

  it("repeats every failed test sorted by name under the counts", async () => {
    const h = harness({
      "b.yaml": { exitCode: 1, failure: { code: "ERR_B", message: "b broke" } },
      "a.yaml": { exitCode: 1, failure: { message: "a broke" } },
      "c.yaml": {},
    });
    await runSuite(h);
    const lines = h.stdout.join("").split("\n");
    const recap = lines.slice(lines.findIndex((l) => l.includes("Passed:")));
    expect(recap[0]).toContain("Passed: 1");
    expect(recap[1]).toMatch(/^FAIL cases\/a\.yaml \(\d+ms\) a broke$/);
    expect(recap[2]).toMatch(/^FAIL cases\/b\.yaml \(\d+ms\) \[ERR_B\] b broke$/);
  });
});

describe("a cancelled run", () => {
  it("cancels the running child, reports it failed, counts the tests never started and ends cancelled", async () => {
    const h = harness({ "a.yaml": { hangs: true }, "b.yaml": {}, "c.yaml": {} });
    const source = createCancellationSource(new ManualClock(0));
    const done = runSuite(h, { concurrency: 1 }, source.context);
    const settled = done.then(
      () => undefined,
      (err) => err,
    );
    await vi.waitFor(() => expect(h.runs).toHaveLength(1));
    source.cancel("interrupted");
    const err = await settled;
    expect(err.code).toBe("ERR_INVOKE_CANCELLED");

    expect(h.cancels).toEqual([{ file: path.join(dir, "cases", "a.yaml"), reason: "interrupted" }]);
    const [result] = h.received;
    expect(result.cancelled).toEqual({ reason: "interrupted", notStarted: 2 });
    expect(result.tests).toHaveLength(1);
    expect(result.tests[0]).toMatchObject({
      name: "cases/a.yaml",
      status: "failed",
      failure: { code: "ERR_INVOKE_CANCELLED", message: "cancelled before it finished: interrupted" },
      cause: "[ERR_INVOKE_CANCELLED] cancelled before it finished: interrupted",
    });
    expect(h.stdout.join("")).toContain("Total: 1 (cancelled: interrupted, 2 not started)");
  });

  it("names a reporter that does not finish within 5 seconds, and any after it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness({ "a.yaml": { hangs: true } }, { invoke: () => never() });
    const source = createCancellationSource(new ManualClock(0));
    const settled = runSuite(
      h,
      { reporters: [{ kind: "Acme.Slow", name: "slow" }, { kind: "Acme.After", name: "after" }] },
      source.context,
    ).then(
      () => undefined,
      (err) => err,
    );
    await vi.advanceTimersByTimeAsync(0);
    source.cancel("timed out");
    await vi.advanceTimersByTimeAsync(5000);
    const err = await settled;
    expect(err.code).toBe("ERR_INVOKE_CANCELLED");
    expect(h.received).toHaveLength(1);
    const text = h.stderr.join("");
    expect(text).toContain("reporters[0] (Acme.Slow) failed: did not finish within 5s");
    expect(text).toContain("reporters[1] (Acme.After) failed: did not finish within 5s");
  });
});
