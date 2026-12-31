import { execFile } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../bin/telo.ts");
const FIXTURES = path.join(HERE, "__fixtures__/pending-work");
const VIA_CMD = process.platform === "win32";
const quote = (arg: string) => (VIA_CMD ? `"${arg}"` : arg);
const OUT_OF_WORK = "telo run: the process ran out of work before the application finished";

/** `telo run` of a fixture as a process of its own; the test's bound is the hang guard. */
function run(fixture: string): Promise<{ stderr: string; status: number }> {
  return new Promise((resolve) => {
    execFile(
      "bun",
      [CLI, "run", path.join(FIXTURES, fixture)].map(quote),
      { encoding: "utf8", shell: VIA_CMD },
      (error, stdout, stderr) => resolve({ stderr, status: error ? Number(error.code ?? 1) : 0 }),
    );
  });
}

/** A process ends when nothing pending is left: a timer a call awaits counts, background work does not. */
describe("telo run, with nothing left pending", () => {
  it("fails a boot target nothing can settle with the out-of-work diagnosis", async () => {
    const { stderr, status } = await run("waits.yaml");
    expect(status).toBe(1);
    expect(stderr).toContain(OUT_OF_WORK);
  }, 60_000);

  it("diagnoses it the same with a metric sink's export interval armed, rather than hanging", async () => {
    const { stderr, status } = await run("waits-with-metrics.yaml");
    expect(status).toBe(1);
    expect(stderr).toContain(OUT_OF_WORK);
  }, 60_000);

  it("waits out a step's timeout, which ends the call as ERR_STEP_TIMEOUT", async () => {
    const { stderr, status } = await run("waits-under-timeout.yaml");
    expect(status).toBe(1);
    expect(stderr).toMatch(/Step 'waits' exceeded its timeout of 50ms and was cancelled {2}ERR_STEP_TIMEOUT/);
    expect(stderr).not.toContain(OUT_OF_WORK);
  }, 60_000);

  it("exits once stopped, though a detached task it abandoned still waits an hour on the kernel's clock", async () => {
    const { stderr, status } = await run("detached-wait.yaml");
    expect(status).toBe(0);
    expect(stderr).toContain('"event_name":"background.task.abandoned"');
    expect(stderr).not.toContain(OUT_OF_WORK);
  }, 60_000);

  it("keeps running while a resource holds the application open, though nothing else is pending", async () => {
    const { stderr, status } = await run("held-open.yaml");
    expect(stderr).not.toContain(OUT_OF_WORK);
    expect(status).toBe(0);
  }, 60_000);
});
