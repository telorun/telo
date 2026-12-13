import { ManualClock } from "@telorun/sdk";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/** A Rust controller's timer, armed through `ctx.clock`, runs on the kernel's clock. */
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "rust-clock-probe");

describe("a Rust controller's timer on the kernel's clock", () => {
  it("fires when a manual clock advances", async () => {
    const clock = new ManualClock(Date.UTC(2030, 0, 1));
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, clock });
    await kernel.load(FIXTURE);
    await kernel.boot();
    try {
      expect(await kernel.invoke("Acme.ClockProbe.probe", { arm: 60_000 })).toEqual({ fired: false });
      clock.advance(60_000);
      expect(await kernel.invoke("Acme.ClockProbe.probe", {})).toEqual({ fired: true });
    } finally {
      await kernel.teardown();
    }
  }, 600_000);

  it("arms it as pending work, or as background when asked", async () => {
    const clock = new ManualClock(Date.UTC(2030, 0, 1));
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, clock });
    await kernel.load(FIXTURE);
    await kernel.boot();
    try {
      const before = clock.timerCount();
      await kernel.invoke("Acme.ClockProbe.probe", { arm: 60_000, background: true });
      expect(clock.timerCount()).toBe(before);
      await kernel.invoke("Acme.ClockProbe.probe", { arm: 60_000 });
      expect(clock.timerCount()).toBe(before + 1);
    } finally {
      await kernel.teardown();
    }
  }, 600_000);
});
