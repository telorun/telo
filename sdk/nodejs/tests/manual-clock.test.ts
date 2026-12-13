import { describe, expect, it } from "vitest";
import { ManualClock } from "../src/index.js";
import { describeVirtualClockContract } from "./clock-contract.js";

describeVirtualClockContract("ManualClock", {
  make: () => new ManualClock(1_000_000),
  pass: async (clock, ms) => (clock as ManualClock).advance(ms),
});

describe("ManualClock", () => {
  it("moves both readings by exactly what it is advanced, from the instant it starts at", () => {
    const clock = new ManualClock(1_000_000);
    const monotonic = clock.monotonicNow();
    clock.advance(250);
    expect(clock.now()).toBe(1_000_250);
    expect(clock.monotonicNow() - monotonic).toBe(250);
  });

  it("lets a listener's throw leave the advance, as a timer's does", () => {
    const clock = new ManualClock(1_000_000);
    clock.onMoved(() => {
      throw new Error("listener refused the move");
    });
    expect(() => clock.advance(5)).toThrow("listener refused the move");
  });

  describe("timerCount", () => {
    it("counts an armed timer, and drops it once it fires", () => {
      const clock = new ManualClock(1_000_000);
      expect(clock.timerCount()).toBe(0);
      clock.schedule(10, () => {});
      clock.schedule(20, () => {});
      expect(clock.timerCount()).toBe(2);
      clock.advance(10);
      expect(clock.timerCount()).toBe(1);
    });

    it("drops a disarmed timer, and ignores disarming one that already fired or was disarmed", () => {
      const clock = new ManualClock(1_000_000);
      const disarm = clock.schedule(10, () => {});
      const disarmFired = clock.schedule(5, () => {});
      clock.advance(5);
      disarmFired();
      expect(clock.timerCount()).toBe(1);
      disarm();
      disarm();
      expect(clock.timerCount()).toBe(0);
    });

    it("has a firing timer already removed when its fire runs", () => {
      const clock = new ManualClock(1_000_000);
      let seen = -1;
      clock.schedule(10, () => {
        seen = clock.timerCount();
      });
      clock.schedule(30, () => {});
      clock.advance(10);
      expect(seen).toBe(1);
    });

    it("never counts a background timer, which still fires on advance", () => {
      const clock = new ManualClock(1_000_000);
      const fired: string[] = [];
      clock.schedule(10, () => fired.push("background"), { background: true });
      expect(clock.timerCount()).toBe(0);
      clock.schedule(20, () => fired.push("pending"));
      expect(clock.timerCount()).toBe(1);
      clock.advance(20);
      expect(fired).toEqual(["background", "pending"]);
    });

    it("never moves the clock", () => {
      const clock = new ManualClock(1_000_000);
      clock.schedule(10, () => {});
      clock.timerCount();
      expect([clock.now(), clock.monotonicNow()]).toEqual([1_000_000, 0]);
    });
  });
});
