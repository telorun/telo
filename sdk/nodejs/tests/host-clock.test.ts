import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { HOST_CLOCK } from "../src/index.js";
import { describeClockContract } from "./clock-contract.js";

// Real time is what this clock is, so the contract waits on it.
describeClockContract("HOST_CLOCK", {
  make: () => HOST_CLOCK,
  // Armed after the clock's own timers, so it fires after every one due within `ms`.
  pass: (clock, ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

// A URL, not a path: `import()` reads a Windows drive letter as a scheme.
const CLOCK_SOURCE = new URL("../src/clock.ts", import.meta.url).href;
const execFileAsync = promisify(execFile);

/** Runs a process whose only work is one `HOST_CLOCK` timer printing `fired`. */
async function processArming(ms: number, background: boolean): Promise<string> {
  const program =
    `const { HOST_CLOCK } = await import(${JSON.stringify(CLOCK_SOURCE)});` +
    `HOST_CLOCK.schedule(${ms}, () => process.stdout.write("fired"), { background: ${background} });`;
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", program]);
  return stdout;
}

describe("HOST_CLOCK in a process of its own", () => {
  it("keeps the process alive until a pending timer fires", async () => {
    expect(await processArming(50, false)).toBe("fired");
  }, 30_000);

  it("lets the process exit with a background timer still armed", async () => {
    // The exit is the sync point: a held process would print after 60 s, past the test's bound.
    expect(await processArming(60_000, true)).toBe("");
  }, 30_000);
});
