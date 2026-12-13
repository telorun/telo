import { Kernel, LocalFileSource } from "@telorun/kernel";
import { ManualClock } from "@telorun/sdk";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FIXTURE = fileURLToPath(new URL("./__fixtures__/hour-delay.yaml", import.meta.url));
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("Timer.Delay on a kernel given a clock", () => {
  it("completes when the clock advances past its duration, with no real waiting", async () => {
    const clock = new ManualClock(Date.UTC(2030, 0, 1));
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, clock });
    await kernel.load(FIXTURE);
    await kernel.boot();
    try {
      let finished = false;
      const run = kernel.runTargets().then(() => (finished = true));
      // The delay's timer is the clock's only pending work once it is armed.
      while (clock.timerCount() === 0) await tick();
      clock.advance(3_600_000 - 1);
      await tick();
      expect(finished).toBe(false);
      clock.advance(1);
      await run;
      expect(clock.timerCount()).toBe(0);
    } finally {
      await kernel.teardown();
    }
  }, 120_000);
});
